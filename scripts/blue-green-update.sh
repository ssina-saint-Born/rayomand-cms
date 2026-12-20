#!/usr/bin/env bash
# Rayomand CMS — bare-metal zero-downtime (blue-green) update.
#
# Spawned detached by lib/system/updater.ts with fixed, validated arguments:
#
#   bash scripts/blue-green-update.sh --repo owner/name --ref <tag|branch> \
#        --app-dir /path/to/install --state-file /abs/state.json \
#        --lock-file /abs/lock --standby-port 3132
#
# Flow: clone the target ref into a staging sibling directory, npm ci + build
# there while the active site keeps serving, start a mail-less standby on the
# standby port, health-check it, cut Caddy over, stop the old instance, promote
# the staging directory as the systemd WorkingDirectory, health-check the
# promoted instance, cut Caddy back, and release the standby. Any failure
# before the promotion rolls back to the untouched active release; failures
# inside the promotion roll the unit file back. The active site and Caddy are
# never modified until the staging build and health check have passed.
#
# Requirements: root (or passwordless sudo), git, node, npm, curl, and the
# managed layout (systemd unit `rayomand`, `.env` in the app dir).

set -euo pipefail

PHASE="preflight"
GREEN_PID=""
UNIT_BACKUP=""
CADDY_CUT=0

REPO="" REF="" APP_DIR="" STATE_FILE="" LOCK_FILE="" STANDBY_PORT=""

die() { # die <message> — records failure state, rolls back if mid-promotion, exits 1
    local msg="$1"
    echo "[update] FAIL ($PHASE): $msg" >&2
    write_state 0 "$PHASE: $msg"
    cleanup_green
    if [ "$PHASE" = "promote" ]; then
        rollback_promotion
    fi
    exit 1
}

write_state() { # write_state <0|1> <message> — atomic merge into the state file
    local ok="$1" msg="$2"
    [ -n "$STATE_FILE" ] || return 0
    mkdir -p "$(dirname "$STATE_FILE")" 2>/dev/null || return 0
    UPDATE_STATE_OK="$ok" UPDATE_STATE_MSG="$msg" STATE_FILE_OUT="$STATE_FILE" \
        node -e '
const fs = require("fs");
const file = process.env.STATE_FILE_OUT;
let state = {};
try { state = JSON.parse(fs.readFileSync(file, "utf8")); } catch { /* fresh state */ }
const ok = process.env.UPDATE_STATE_OK === "1";
state.status = ok ? "success" : "failed";
state.updateAvailable = false;
// Preserve notifiedRef on failure so a persistently failing ref is not
// re-notified every poll; only clear it on success.
if (ok) state.notifiedRef = null;
state.lastResult = { at: new Date().toISOString(), ok, message: String(process.env.UPDATE_STATE_MSG || "").slice(0, 500) };
if (!ok) state.lastError = state.lastResult.message;
const tmp = file + ".tmp";
fs.writeFileSync(tmp, JSON.stringify(state, null, 2));
fs.renameSync(tmp, file);
' 2>/dev/null || true
}

cleanup_green() {
    if [ -n "$GREEN_PID" ] && kill -0 "$GREEN_PID" 2>/dev/null; then
        kill -TERM "$GREEN_PID" 2>/dev/null || true
        for _ in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15; do
            kill -0 "$GREEN_PID" 2>/dev/null || break
            sleep 1
        done
        kill -KILL "$GREEN_PID" 2>/dev/null || true
    fi
    GREEN_PID=""
}

restore_caddy() { # point Caddy back at the active port (no-op when not cut yet)
    if [ "$CADDY_CUT" = "1" ] && [ -n "$CADDY_BIN_CONFIG" ]; then
        cut_caddy_over "$ACTIVE_PORT" || true
    fi
    CADDY_CUT=0
}

rollback_promotion() {
    # Only reached after the old unit was stopped: restore the previous unit,
    # bring the old release back up, and return Caddy to the active port.
    if [ -n "$UNIT_BACKUP" ] && [ -f "$UNIT_BACKUP" ]; then
        # A broken/flapping active unit can make `systemctl start` a no-op, so
        # stop and reset-failed first (tolerating non-zero when already stopped).
        systemctl stop "$SERVICE_NAME" 2>/dev/null || true
        systemctl reset-failed "$SERVICE_NAME" 2>/dev/null || true
        cp -f "$UNIT_BACKUP" "$UNIT_FILE" || true
        systemctl daemon-reload || true
        systemctl start "$SERVICE_NAME" || true
    fi
    restore_caddy
}

cut_caddy_over() { # cut_caddy_over <port> — regenerate the Caddyfile atomically and reload
    local port="$1"
    [ -n "$CADDY_BIN_CONFIG" ] || return 0
    # Snapshot the current Caddyfile so a failed reload cannot leave the on-disk
    # config pointing at a dead standby port.
    local prev="$CADDY_CONFIG.bak-bluegreen"
    if [ -f "$CADDY_CONFIG" ]; then
        cp -f "$CADDY_CONFIG" "$prev" 2>/dev/null || true
    fi
    ( cd "$STAGING_DIR" && bash scripts/configure-caddy.sh \
        --domain "$CADDY_DOMAIN" --upstream "127.0.0.1:$port" \
        --output "$CADDY_CONFIG" --tls-dir /etc/rayomand/tls ) >/dev/null 2>&1 \
        || die "Caddy configuration failed for port $port."
    if systemctl reload caddy >/dev/null 2>&1 || systemctl restart caddy >/dev/null 2>&1; then
        CADDY_CUT=1
    else
        [ -f "$prev" ] && cp -f "$prev" "$CADDY_CONFIG" 2>/dev/null || true
        die "Caddy reload failed for port $port."
    fi
}

health_check() { # health_check <port> <timeout-seconds>
    local port="$1" timeout="$2" waited=0 code
    while [ "$waited" -lt "$timeout" ]; do
        code=$(curl -s -o /dev/null -w '%{http_code}' --max-time 5 "http://127.0.0.1:$port/" 2>/dev/null || echo 000)
        case "$code" in
            2??|3??) return 0 ;;
        esac
        sleep 2
        waited=$((waited + 2))
    done
    return 1
}

# ── Argument parsing (values are validated below; nothing reaches a shell) ──
while [ "$#" -gt 0 ]; do
    case "$1" in
        --repo) REPO="${2:-}"; shift 2 ;;
        --ref) REF="${2:-}"; shift 2 ;;
        --app-dir) APP_DIR="${2:-}"; shift 2 ;;
        --state-file) STATE_FILE="${2:-}"; shift 2 ;;
        --lock-file) LOCK_FILE="${2:-}"; shift 2 ;;
        --standby-port) STANDBY_PORT="${2:-}"; shift 2 ;;
        *) die "Unknown argument." ;;
    esac
done

[ -n "$REPO" ] && [ -n "$REF" ] && [ -n "$APP_DIR" ] && [ -n "$STATE_FILE" ] && [ -n "$LOCK_FILE" ] && [ -n "$STANDBY_PORT" ] \
    || die "Missing required arguments."
echo "$REPO" | grep -Eq '^[A-Za-z0-9._-]+/[A-Za-z0-9._-]+$' || die "Invalid repository reference."
echo "$REF" | grep -Eq '^[A-Za-z0-9][A-Za-z0-9._/-]{0,127}$' || die "Invalid ref."
echo "$STANDBY_PORT" | grep -Eq '^[0-9]{1,5}$' || die "Invalid standby port."
STANDBY_PORT=$((10#$STANDBY_PORT))
[ "$STANDBY_PORT" -ge 1 ] && [ "$STANDBY_PORT" -le 65535 ] || die "Standby port out of range."
# Paths are fixed server-side values; require space-free absolute paths so the
# sed/WorkingDirectory rewrite stays unambiguous.
echo "$APP_DIR" | grep -Eq '^/[A-Za-z0-9/._-]+$' || die "App dir must be a space-free absolute path."
echo "$STATE_FILE" | grep -Eq '^/[A-Za-z0-9/._-]+$' || die "State file must be a space-free absolute path."
echo "$LOCK_FILE" | grep -Eq '^/[A-Za-z0-9/._-]+$' || die "Lock file must be a space-free absolute path."

SERVICE_NAME="rayomand"
UNIT_FILE="/etc/systemd/system/$SERVICE_NAME.service"

# ── Preflight ────────────────────────────────────────────────────────────────
PHASE="preflight"
[ -d "$APP_DIR" ] && [ -f "$APP_DIR/package.json" ] && [ -f "$APP_DIR/.env" ] \
    || die "Managed layout not found (missing $APP_DIR/package.json or .env)."
command -v git >/dev/null 2>&1 || die "git is required."
command -v node >/dev/null 2>&1 || die "node is required."
command -v npm >/dev/null 2>&1 || die "npm is required."
command -v curl >/dev/null 2>&1 || die "curl is required."
command -v systemctl >/dev/null 2>&1 || die "systemd is required for the managed service."
[ -f "$UNIT_FILE" ] || die "The $SERVICE_NAME systemd unit is not installed."

# Privileged steps (stopping the unit, rewriting /etc and /etc/caddy) need root;
# re-exec once through passwordless sudo when available, else fail closed.
# Under NoNewPrivileges (e.g. a hardened systemd unit) sudo cannot escalate, so
# detect that first and give an actionable message instead of a confusing sudo
# failure. Never weaken systemd security silently.
if [ "$(id -u)" -ne 0 ]; then
    if grep -q '^NoNewPrivileges:[[:space:]]*1$' /proc/self/status 2>/dev/null; then
        die "Cannot escalate to root: this process runs with NoNewPrivileges, so sudo cannot gain privileges. Run the updater outside a NoNewPrivileges context, or provide a dedicated root/polkit helper for the update. Nothing was changed."
    fi
    if sudo -n true 2>/dev/null; then
        exec sudo -n bash "$0" "$@"
    fi
    die "Root privileges are required (passwordless sudo unavailable); nothing was changed. Grant passwordless sudo for this user, or run the updater outside a NoNewPrivileges context."
fi

# When spawned by the managed service, this script lives inside the unit's
# cgroup — `systemctl stop` during promotion would kill the update itself.
# Escape into a transient unit first; refuse to continue if that is impossible.
if grep -qs "rayomand\.service" /proc/self/cgroup; then
    if command -v systemd-run >/dev/null 2>&1; then
        exec systemd-run --unit="rm-bgv-update-$$" --collect --working-directory="$APP_DIR" \
            /bin/bash "$0" "$@"
    fi
    die "Running inside the service cgroup without systemd-run; refusing to continue."
fi

# Single-flight lock: a second update can never run beside the first. If the
# lock is held, another update is actively running; exit non-zero WITHOUT
# touching the state file so the running update's status is preserved.
exec 9>"$LOCK_FILE"
if ! flock -n 9; then
    echo "[update] FAIL (preflight): Another update is already running (lock held); state left untouched." >&2
    exit 1
fi

ACTIVE_PORT=$(sed -nE 's/^WEB_PORT="?([0-9]+)"?$/\1/p' "$APP_DIR/.env" | tail -1)
ACTIVE_PORT=${ACTIVE_PORT:-3131}
echo "$ACTIVE_PORT" | grep -Eq '^[0-9]{1,5}$' || ACTIVE_PORT=3131
ACTIVE_PORT=$((10#$ACTIVE_PORT))
[ "$STANDBY_PORT" -ne "$ACTIVE_PORT" ] || die "Standby port must differ from the active port ($ACTIVE_PORT)."
if ss -ltn "sport = :$STANDBY_PORT" 2>/dev/null | grep -q LISTEN; then
    die "Standby port $STANDBY_PORT is already in use."
fi

# Caddy presence decides the cutover mechanics; direct mode means a short gap.
CADDY_BIN_CONFIG=""
CADDY_DOMAIN=""
CADDY_CONFIG="/etc/caddy/Caddyfile"
if command -v caddy >/dev/null 2>&1 && [ -f "$CADDY_CONFIG" ]; then
    CADDY_BIN_CONFIG=1
    CADDY_DOMAIN=$(sed -nE 's/^RAYOMAND_DOMAIN="?([^"]+)"?$/\1/p' "$APP_DIR/.env" | tail -1)
    if [ -z "$CADDY_DOMAIN" ]; then
        CADDY_DOMAIN=$(sed -nE 's/^PUBLIC_ORIGIN="?([^"]+)"?$/\1/p' "$APP_DIR/.env" | tail -1 | sed -E 's#^[a-zA-Z][a-zA-Z0-9+.-]*://##; s#/.*$##')
    fi
fi

STAGING_DIR="$APP_DIR.staging"

# ── Stage the new release (active site keeps serving throughout) ─────────────
PHASE="stage"
# -L catches a dangling symlink that -e would miss, so git clone is not left
# pointing at a broken path. rm -rf (no trailing slash) removes the link itself.
if [ -e "$STAGING_DIR" ] || [ -L "$STAGING_DIR" ]; then
    case "$STAGING_DIR" in
        *.staging) rm -rf "$STAGING_DIR" ;;
        *) die "Refusing to remove unexpected staging path." ;;
    esac
fi
git clone --depth 1 --branch "$REF" "https://github.com/$REPO.git" "$STAGING_DIR" \
    || die "Could not clone $REPO@$REF."

# Shared persistent state stays in the original install: link, never copy.
ln -s "$APP_DIR/.env" "$STAGING_DIR/.env"
for shared in data public/uploads public/downloads public/frontends; do
    if [ -e "$APP_DIR/$shared" ] || [ -L "$APP_DIR/$shared" ]; then
        ln -s "$(readlink -f "$APP_DIR/$shared")" "$STAGING_DIR/$shared"
    fi
done
mkdir -p "$STAGING_DIR/data/logs" 2>/dev/null || true

PHASE="install"
( cd "$STAGING_DIR" && npm ci --no-audit --no-fund ) >/dev/null 2>&1 \
    || ( cd "$STAGING_DIR" && npm install --no-audit --no-fund ) >/dev/null 2>&1 \
    || die "Dependency install failed in the staging directory."

PHASE="build"
( cd "$STAGING_DIR" && npm run build ) >/dev/null 2>&1 \
    || die "Production build failed in the staging directory."

# ── Standby instance: HTTP only, mail ports stay with the active release ─────
PHASE="standby"
TSX_CLI="$STAGING_DIR/node_modules/tsx/dist/cli.mjs"
[ -f "$TSX_CLI" ] || TSX_CLI="$STAGING_DIR/node_modules/.bin/tsx"
(
    cd "$STAGING_DIR"
    SKIP_MAIL_DAEMON=1 SKIP_UPDATE_SCHEDULER=1 PORT="$STANDBY_PORT" NODE_ENV=production \
        setsid node "$TSX_CLI" scripts/serve.ts >/dev/null 2>&1 &
    echo $! > "$STAGING_DIR/.standby.pid"
)
GREEN_PID=$(cat "$STAGING_DIR/.standby.pid" 2>/dev/null || echo "")
health_check "$STANDBY_PORT" 90 || die "Standby instance on port $STANDBY_PORT never became healthy."

# ── Cutover: Caddy -> standby (zero gap), then promote under systemd ─────────
PHASE="cutover"
if [ -n "$CADDY_BIN_CONFIG" ]; then
    cut_caddy_over "$STANDBY_PORT"
fi

PHASE="promote"
UNIT_BACKUP="$UNIT_FILE.bak-bluegreen"
cp -f "$UNIT_FILE" "$UNIT_BACKUP"
systemctl stop "$SERVICE_NAME" || die "Could not stop the old instance."
sed -i "s|^WorkingDirectory=.*|WorkingDirectory=$STAGING_DIR|" "$UNIT_FILE"
grep -q "^WorkingDirectory=$STAGING_DIR$" "$UNIT_FILE" || die "Unit rewrite failed."
systemctl daemon-reload
systemctl start "$SERVICE_NAME" || die "Promoted instance failed to start."
health_check "$ACTIVE_PORT" 90 || die "Promoted instance on port $ACTIVE_PORT never became healthy."

if [ -n "$CADDY_BIN_CONFIG" ]; then
    cut_caddy_over "$ACTIVE_PORT"
fi

PHASE="finish"
cleanup_green
write_state 1 "Update to $REF completed; now serving from $STAGING_DIR on port $ACTIVE_PORT."
echo "[update] OK: serving $REF from $STAGING_DIR (port $ACTIVE_PORT); previous release kept at $APP_DIR for rollback."
exit 0