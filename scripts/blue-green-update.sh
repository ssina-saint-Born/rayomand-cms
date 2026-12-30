#!/usr/bin/env bash
# Rayomand CMS — bare-metal zero-downtime (blue-green) update.
#
# Spawned detached by lib/system/updater.ts with fixed, validated arguments:
#
#   bash scripts/blue-green-update.sh --repo owner/name --ref <tag|branch> \
#        --app-dir /path/to/install --state-file /abs/state.json \
#        --lock-file /abs/lock --standby-port 3132
#
#   bash scripts/blue-green-update.sh --request-file /abs/data/system-update-request.json
#
# Request-file mode is what the installed `rayomand-update.path` unit uses: a
# root oneshot service consumes data/system-update-request.json (written by
# lib/system/updater.ts) so the non-root web app never needs sudo. The request
# carries repo, ref, activePort, standbyPort and appDir; every field is
# validated with the same rules as the CLI flags and the file is removed right
# after the lock is taken so the .path unit cannot re-trigger on it.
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

# Captured before the parsing loop shifts everything away, so every re-exec
# (sudo escalation, systemd-run cgroup escape) relaunches with the real
# arguments instead of silently starting an argument-less copy.
ORIG_ARGS=("$@")

PHASE="preflight"
GREEN_PID=""
UNIT_BACKUP=""
CADDY_CUT=0
# Set while unwinding a failed promotion: rollback must never re-enter itself
# (a Caddy failure inside rollback would otherwise recurse through die()).
IN_ROLLBACK=0
# Set the moment the promote phase starts. A failed release may only be
# cleaned up while this is 0: after promotion the release is (or was about to
# be) the live one and must never be removed.
PROMOTE_STARTED=0

REPO="" REF="" APP_DIR="" STATE_FILE="" LOCK_FILE="" STANDBY_PORT=""
REQUEST_FILE=""
# Active port requested by the caller; empty means "read it from the unit".
ACTIVE_PORT_HINT=""
# Unprivileged account that owns the install; untrusted build steps run as it.
UNPRIV_USER="" UNPRIV_GROUP=""
# Update action: "update" (default) or "rollback". Backward compatible — a
# request or command line that omits the action is still a plain update.
ACTION="update"
TARGET_RELEASE_ID=""
# A release directory being installed or rolled back to. Kept under the old
# STAGING_DIR name so every existing phase reads the same variable.
RELEASE_DIR="" STAGING_DIR=""
# Persistent layout roots, resolved in preflight.
BASE_DIR="" SHARED_DIR="" RELEASES_DIR="" HISTORY_FILE="" BACKUP_DIR=""
# Identity of the release being installed or rolled back to, and of the one it
# displaces (read from the unit before anything is touched).
RELEASE_ID="" CURRENT_RELEASE="" INCOMING=""
# Pre-update schema/backup bookkeeping for the release being installed.
SCHEMA_BEFORE="" SCHEMA_AFTER="" DB_SNAPSHOT="" NEW_VERSION="" NEW_SHA=""
# Retention: keep the active release plus this many older ones, and drop
# anything past this age regardless. Both must be positive integers; anything
# else falls back to the documented default.
RETAIN_PREVIOUS="${UPDATE_RETAIN_PREVIOUS:-3}"
case "$RETAIN_PREVIOUS" in ''|*[!0-9]*) RETAIN_PREVIOUS=3 ;; *) RETAIN_PREVIOUS=$((10#$RETAIN_PREVIOUS)) ;; esac
[ "$RETAIN_PREVIOUS" -ge 1 ] 2>/dev/null || RETAIN_PREVIOUS=3
RETAIN_MAX_AGE_DAYS="${UPDATE_RETAIN_MAX_AGE_DAYS:-60}"
case "$RETAIN_MAX_AGE_DAYS" in ''|*[!0-9]*) RETAIN_MAX_AGE_DAYS=60 ;; *) RETAIN_MAX_AGE_DAYS=$((10#$RETAIN_MAX_AGE_DAYS)) ;; esac
[ "$RETAIN_MAX_AGE_DAYS" -ge 1 ] 2>/dev/null || RETAIN_MAX_AGE_DAYS=60

die() { # die <message> — records failure state, rolls back if mid-promotion, exits 1
    local msg="$1"
    echo "[update] FAIL ($PHASE): $msg" >&2
    write_state 0 "$PHASE: $msg"
    # Consume the request file on every failure path after it became known. A
    # systemd .path unit with PathExists= re-checks after the triggered service
    # exits, so a leftover bad request would be retried in a loop (and keep
    # the watcher permanently satisfied, blocking future requests). The
    # lock-contention path exits earlier without calling die(), so a request
    # belonging to a swap that holds the lock is never removed here.
    if [ -n "$REQUEST_FILE" ]; then
        rm -f "$REQUEST_FILE" 2>/dev/null || true
    fi
    # A half-built release is not a usable one: mark it in the history so the
    # dashboard never offers it as a rollback target. Never fatal from here.
    if [ -n "$RELEASE_DIR" ] && [ -n "$HISTORY_FILE" ] && [ "$ACTION" = "update" ]; then
        history_mark "$(basename "$RELEASE_DIR")" "failed" || true
    fi
    # The half-built release directory itself is dead weight: remove it so
    # broken builds never pile up on disk. Guarded to never touch the active,
    # displaced, or rolled-back-to release. Never fatal from here. Runs after
    # cleanup_green so the standby process is gone before its tree is removed.
    cleanup_green
    cleanup_failed_release || true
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
        # The recorded pid can be the runuser/setsid wrapper rather than the node
        # process itself, so take the children down with it.
        pkill -TERM -P "$GREEN_PID" 2>/dev/null || true
        kill -TERM "$GREEN_PID" 2>/dev/null || true
        for _ in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15; do
            kill -0 "$GREEN_PID" 2>/dev/null || break
            sleep 1
        done
        pkill -KILL -P "$GREEN_PID" 2>/dev/null || true
        kill -KILL "$GREEN_PID" 2>/dev/null || true
    fi
    GREEN_PID=""
}

# Remove the release directory a failed update was building, so broken builds
# never pile up on disk. Only ever the release this run created: it must sit
# directly under releases/ with a valid id, the promotion must not have
# started (after promotion the release is live or being rolled back from), and
# it must not be the directory the unit is serving from. The active release,
# a rollback target, and any pre-existing backup outside the failed release
# are never touched.
cleanup_failed_release() {
    [ "$ACTION" = "update" ] || return 0
    [ "$PROMOTE_STARTED" = "0" ] || return 0
    [ -n "$RELEASE_DIR" ] || return 0
    local name cur
    name="$(basename "$RELEASE_DIR")"
    release_id_ok "$name" || return 0
    case "$RELEASE_DIR" in
        "$RELEASES_DIR"/*) : ;;
        *) return 0 ;;
    esac
    # Never remove what the unit is serving, even if the ids somehow match.
    cur="$(active_release_dir 2>/dev/null || true)"
    if [ -n "$cur" ] \
        && [ "$(readlink -f "$cur" 2>/dev/null || echo "$cur")" = "$(readlink -f "$RELEASE_DIR" 2>/dev/null || echo "$RELEASE_DIR")" ]; then
        return 0
    fi
    if rm -rf "$RELEASE_DIR"; then
        echo "[update] Removed failed release $name from $RELEASES_DIR."
        # The directory is gone, so the history entry (already marked failed
        # by die()) would point at a path that no longer exists.
        history_drop "$name" || true
    else
        echo "[update] WARN: could not remove failed release $RELEASE_DIR." >&2
    fi
    return 0
}

restore_caddy() { # point Caddy back at the active port (no-op when not cut yet)
    if [ "$CADDY_CUT" = "1" ] && [ -n "$CADDY_BIN_CONFIG" ]; then
        cut_caddy_over "$ACTIVE_PORT" || true
    fi
    CADDY_CUT=0
}

caddy_fail() { # caddy_fail <message> — fatal normally, tolerated while unwinding
    echo "[update] FAIL ($PHASE): $1" >&2
    if [ "$IN_ROLLBACK" = "1" ]; then
        # Never re-enter die() from inside rollback_promotion(): a Caddy reload
        # that fails here would otherwise recurse until the script dies mid-way
        # through unwinding, leaving the proxy pointed at a dead standby.
        echo "[update] WARN: Caddy failure during rollback ignored; verify the proxy manually." >&2
        return 1
    fi
    die "$1"
}

rollback_promotion() {
    # Re-entry guard: die() calls this while unwinding a failed promotion, and
    # nothing inside rollback may start another unwind.
    if [ "$IN_ROLLBACK" = "1" ]; then
        return 0
    fi
    IN_ROLLBACK=1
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
    restore_caddy || true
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
        || caddy_fail "Caddy configuration failed for port $port."
    if systemctl reload caddy >/dev/null 2>&1 || systemctl restart caddy >/dev/null 2>&1; then
        CADDY_CUT=1
    else
        [ -f "$prev" ] && cp -f "$prev" "$CADDY_CONFIG" 2>/dev/null || true
        caddy_fail "Caddy reload failed for port $port."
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

# ── Layout, history, schema and retention helpers ────────────────────────────

release_id_ok() { # release_id_ok <id> — tight allowlist, no path traversal
    echo "$1" | grep -Eq '^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$'
}

path_safe() { # path_safe <path> — space-free absolute, no ".." segments
    case "$1" in
        *"/../"*|*"/.."|".."*|"../"*) return 1 ;;
    esac
    echo "$1" | grep -Eq '^/[A-Za-z0-9/._-]+$'
}

# Resolve the persistent layout roots. A managed release lives directly under
# <base>/releases/<id>; only that exact shape is trusted. A legacy flat install
# runs from <base> itself. Nothing here may ever let RELEASES_DIR equal APP_DIR,
# and an unrelated ancestor directory that happens to be called "releases" is
# never treated as the root.
resolve_layout() {
    BASE_DIR=""
    local parent leaf base
    parent="$(dirname "$APP_DIR")"
    leaf="$(basename "$APP_DIR")"
    if [ "$(basename "$parent")" = "releases" ]; then
        base="$(dirname "$parent")"
        if [ "$base" != "/" ] && [ "$base" != "$parent" ] && [ "$base" != "$APP_DIR" ] \
            && { [ -d "$base/shared" ] || release_id_ok "$leaf"; }; then
            BASE_DIR="$base"
        fi
    fi
    [ -n "$BASE_DIR" ] || BASE_DIR="$APP_DIR"
    [ "$BASE_DIR" != "/" ] || die "Refusing to use / as the release base directory."
    SHARED_DIR="$BASE_DIR/shared"
    RELEASES_DIR="$BASE_DIR/releases"
    [ "$RELEASES_DIR" != "$APP_DIR" ] || die "Refusing to treat $APP_DIR as its own releases directory."
    HISTORY_FILE="$SHARED_DIR/data/system-update-history.json"
    BACKUP_DIR="$SHARED_DIR/backups"
}

# First run on a legacy flat install: move the persistent items into shared/ and
# leave symlinks behind so the still-running site never sees a missing path.
# `mv` of a directory is a rename on the same filesystem, and shared/ lives
# inside the base, so this is atomic per item. Fail closed on any error.
migrate_shared() {
    mkdir -p "$SHARED_DIR" || die "Could not create $SHARED_DIR."
    local item
    for item in .env data public/uploads public/downloads public/frontends; do
        local src="$APP_DIR/$item" dst="$SHARED_DIR/$item"
        [ -e "$src" ] || [ -L "$src" ] || continue
        if [ -L "$src" ]; then
            # The legacy path may already be an operator-managed symlink. Do not
            # skip it: shared/ must end up holding (or pointing at) the real
            # data, otherwise new releases would link to a missing path and the
            # existing data would be orphaned.
            local resolved
            resolved="$(readlink -f "$src" 2>/dev/null || true)"
            [ -n "$resolved" ] || resolved="$(readlink "$src" 2>/dev/null || true)"
            [ -n "$resolved" ] || die "Could not resolve existing symlink $src."
            case "$resolved" in
                "$SHARED_DIR"/*)
                    :
                    ;;
                *)
                    if [ ! -e "$dst" ] && [ ! -L "$dst" ]; then
                        mkdir -p "$(dirname "$dst")" || die "Could not prepare $dst."
                        ln -s "$resolved" "$dst" || die "Could not preserve $item symlink in $SHARED_DIR."
                    fi
                    ln -sfn "$dst" "$src" || die "Could not repoint $item into $SHARED_DIR."
                    ;;
            esac
            continue
        fi
        if [ -e "$dst" ]; then
            die "Refusing to migrate $item: $dst already exists outside this install."
        fi
        mkdir -p "$(dirname "$dst")" || die "Could not prepare $dst."
        mv "$src" "$dst" || die "Could not move $item into $SHARED_DIR."
        ln -s "$dst" "$src" || die "Could not link $item back into $APP_DIR."
    done
    mkdir -p "$SHARED_DIR/data" "$BACKUP_DIR" || die "Could not prepare shared data/backups."
}

# Provision TWO_FACTOR_KEY in the shared .env when it is missing or empty.
# Runs only for real updates (never rollback) after the build succeeds and
# before the standby starts, so a failed install/build leaves .env untouched
# and the new release reads the updated file through its shared symlink. A
# too-short existing value is refused instead of being overwritten; the value
# itself is never printed. The rewrite manages only TWO_FACTOR_KEY so comments,
# unrelated keys and legacy settings stay byte-for-byte intact.
ensure_two_factor_key() {
    local env_path out
    if [ -e "$SHARED_DIR/.env" ] || [ -L "$SHARED_DIR/.env" ]; then
        env_path="$SHARED_DIR/.env"
    elif [ -e "$APP_DIR/.env" ] || [ -L "$APP_DIR/.env" ]; then
        env_path="$APP_DIR/.env"
    else
        die "No .env found in $SHARED_DIR or $APP_DIR; cannot provision TWO_FACTOR_KEY."
    fi
    if ! out="$(
        ENV_TARGET_PATH="$env_path" DEPLOY_ENV_MODULE="$STAGING_DIR/scripts/deployment-env.mjs" \
            node -e '
            const fs = require("fs");
            const crypto = require("crypto");
            const path = require("path");
            const { pathToFileURL } = require("url");
            (async () => {
                const modulePath = process.env.DEPLOY_ENV_MODULE || "";
                const requested = process.env.ENV_TARGET_PATH || "";
                if (!modulePath || !requested) throw new Error("Missing deployment-env module or .env path.");
                const { parseEnv, renderEnv } = await import(pathToFileURL(modulePath).href);
                let real;
                try {
                    real = fs.realpathSync(requested);
                } catch {
                    throw new Error("Could not resolve target .env: " + requested);
                }
                const st = fs.lstatSync(real);
                if (!st.isFile()) throw new Error("Target .env is not a regular file: " + requested);
                const text = fs.readFileSync(real, "utf8");
                const values = parseEnv(text);
                const existing = (values.get("TWO_FACTOR_KEY") || "").trim();
                if (existing.length > 0) {
                    if (Buffer.byteLength(existing, "utf8") >= 32) {
                        process.stdout.write("[update] TWO_FACTOR_KEY is already configured.\n");
                        return;
                    }
                    throw new Error("TWO_FACTOR_KEY is shorter than 32 bytes; refusing to overwrite it automatically.");
                }
                const key = crypto.randomBytes(32).toString("hex");
                const next = renderEnv(text, [["TWO_FACTOR_KEY", key]], new Set(["TWO_FACTOR_KEY"]));
                const dir = path.dirname(real);
                const base = path.basename(real);
                const tmp = path.join(dir, "." + base + ".tmp-" + process.pid + "-" + crypto.randomBytes(8).toString("hex"));
                let fd = null;
                try {
                    fd = fs.openSync(tmp, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL, st.mode & 0o777);
                    fs.writeSync(fd, next, null, "utf8");
                    fs.fsyncSync(fd);
                    fs.closeSync(fd);
                    fd = null;
                    if (typeof process.getuid === "function" && process.getuid() === 0) {
                        const cur = fs.statSync(tmp);
                        if (cur.uid !== st.uid || cur.gid !== st.gid) fs.chownSync(tmp, st.uid, st.gid);
                    }
                    fs.chmodSync(tmp, st.mode & 0o777);
                    fs.renameSync(tmp, real);
                } catch (err) {
                    if (fd !== null) { try { fs.closeSync(fd); } catch {} }
                    try { fs.unlinkSync(tmp); } catch {}
                    throw err;
                }
                process.stdout.write("[update] Generated missing TWO_FACTOR_KEY in shared .env.\n");
            })().catch((err) => {
                process.stderr.write((err && err.message ? err.message : String(err)) + "\n");
                process.exit(1);
            });
        ' 2>&1
    )"; then
        die "${out:-Could not provision TWO_FACTOR_KEY in $env_path.}"
    fi
    [ -z "$out" ] || printf '%s\n' "$out"
}

# Read a variable from .env, preferring the shared copy once migrated. Both
# single- and double-quoted values are unwrapped; node is already required by
# the preflight by the time anything calls this.
env_value() { # env_value <NAME>
    local file
    for file in "$SHARED_DIR/.env" "$APP_DIR/.env"; do
        [ -f "$file" ] || continue
        ENV_FILE_IN="$file" ENV_KEY_IN="$1" node -e '
const fs = require("fs");
let text = "";
try { text = fs.readFileSync(process.env.ENV_FILE_IN, "utf8"); } catch { process.exit(0); }
const key = process.env.ENV_KEY_IN;
const quote = String.fromCharCode(39);
let out = "";
for (const raw of text.split(/\r?\n/)) {
    const m = /^\s*([A-Za-z0-9_]+)\s*=\s*(.*)\s*$/.exec(raw);
    if (!m || m[1] !== key) continue;
    let v = m[2];
    if (v.length >= 2 && v.startsWith("\"") && v.endsWith("\"")) v = v.slice(1, -1);
    else if (v.length >= 2 && v.startsWith(quote) && v.endsWith(quote)) v = v.slice(1, -1);
    out = v;
}
process.stdout.write(out);
' 2>/dev/null || true
        return 0
    done
    return 0
}

# Mirror lib/db.ts: DATABASE_URL_FILE wins when readable and non-empty, then
# DATABASE_URL. The value itself is never printed.
db_url() {
    local file url
    file="${DATABASE_URL_FILE:-}"
    [ -n "$file" ] || file="$(env_value DATABASE_URL_FILE)"
    if [ -n "$file" ] && [ -r "$file" ]; then
        url="$(tr -d '\r\n' < "$file")"
        if [ -n "$url" ]; then printf '%s' "$url"; return 0; fi
    fi
    url="${DATABASE_URL:-}"
    [ -n "$url" ] || url="$(env_value DATABASE_URL)"
    printf '%s' "$url"
}

# Split the password out of the connection URL so it never appears on argv
# (visible to every local user through ps/ /proc/<pid>/cmdline).
db_url_password() {
    DB_URL_IN="$1" node -e '
try {
    const u = new URL(process.env.DB_URL_IN);
    process.stdout.write(decodeURIComponent(u.password || ""));
} catch { /* not a URL: nothing to extract */ }
' 2>/dev/null || true
}

db_url_nopass() {
    DB_URL_IN="$1" node -e '
try {
    const u = new URL(process.env.DB_URL_IN);
    u.password = "";
    process.stdout.write(u.toString());
} catch {
    process.stdout.write(process.env.DB_URL_IN || "");
}
' 2>/dev/null || true
}

psql_safe() {
    local url="$1"; shift
    local pass no
    pass="$(db_url_password "$url")"
    no="$(db_url_nopass "$url")"
    if [ -n "$pass" ]; then PGPASSWORD="$pass" psql "$no" "$@"; else psql "$no" "$@"; fi
}

# Best effort, never fatal: an unreadable DB or a missing psql just records null.
capture_schema_version() {
    local url
    url="$(db_url)"
    [ -n "$url" ] || return 0
    command -v psql >/dev/null 2>&1 || return 0
    psql_safe "$url" -X -w -q -tAc "SELECT coalesce(max(version),0) FROM schema_migrations" 2>/dev/null \
        | tr -d '[:space:]' || true
}

# Best effort compressed snapshot. Never aborts an update, never restored
# automatically: a rollback must not overwrite live user data. Written under a
# restrictive umask so the dump is never group/world readable mid-copy.
take_db_snapshot() { # take_db_snapshot <destination>
    local dest="$1"
    command -v pg_dump >/dev/null 2>&1 || return 1
    local url tmp pass no
    url="$(db_url)"
    [ -n "$url" ] || return 1
    pass="$(db_url_password "$url")"
    no="$(db_url_nopass "$url")"
    tmp="$dest.tmp"
    rm -f "$tmp"
    (
        umask 077
        if [ -n "$pass" ]; then
            PGPASSWORD="$pass" pg_dump "$no" 2>/dev/null | gzip -c > "$tmp"
        else
            pg_dump "$no" 2>/dev/null | gzip -c > "$tmp"
        fi
    ) || { rm -f "$tmp"; return 1; }
    [ -s "$tmp" ] || { rm -f "$tmp"; return 1; }
    mv -f "$tmp" "$dest" || { rm -f "$tmp"; return 1; }
    chmod 600 "$dest" 2>/dev/null || true
    return 0
}

HISTORY_JS='
const fs = require("fs");
const file = process.env.HISTORY_FILE_OUT;
let list = [];
try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
    if (Array.isArray(parsed)) list = parsed.filter((e) => e && typeof e === "object");
} catch { /* fresh history */ }
const mode = process.env.HISTORY_MODE;
const num = (v) => (v === "" || v === undefined || v === null ? null : Number(v));
if (mode === "add") {
    const entry = {
        id: process.env.H_ID,
        version: process.env.H_VERSION,
        ref: process.env.H_REF,
        sha: process.env.H_SHA,
        path: process.env.H_PATH,
        installedAt: new Date().toISOString(),
        schemaVersionBefore: num(process.env.H_SCHEMA_BEFORE),
        schemaVersionAfter: num(process.env.H_SCHEMA_AFTER),
        dbBackupPath: process.env.H_BACKUP || null,
        status: process.env.H_STATUS || "active",
        sizeBytes: num(process.env.H_SIZE) || 0,
    };
    list = list.filter((e) => e.id !== entry.id);
    if (entry.status === "active")
        list = list.map((e) => (e.status === "active" ? Object.assign({}, e, { status: "previous" }) : e));
    list.unshift(entry);
}
else if (mode === "status") {
    list = list.map((e) => (e.id === process.env.H_ID ? Object.assign({}, e, { status: process.env.H_STATUS }) : e));
}
else if (mode === "drop") {
    list = list.filter((e) => e && e.id !== process.env.H_ID);
}
const tmp = file + ".tmp";
fs.writeFileSync(tmp, JSON.stringify(list.slice(0, 50), null, 2));
fs.renameSync(tmp, file);
'

history_write() { # history_write <mode> <id> <version> <ref> <sha> <path> <schemaBefore> <schemaAfter> <backup> <status> <sizeBytes>
    local mode="$1" id="$2" version="$3" ref="$4" sha="$5" dir="$6" before="$7" after="$8" backup="$9" status="${10}" size="${11}"
    [ -n "$HISTORY_FILE" ] || return 0
    mkdir -p "$(dirname "$HISTORY_FILE")" 2>/dev/null || return 0
    HISTORY_MODE="$mode" HISTORY_FILE_OUT="$HISTORY_FILE" H_ID="$id" H_VERSION="$version" H_REF="$ref" \
    H_SHA="$sha" H_PATH="$dir" H_SCHEMA_BEFORE="$before" H_SCHEMA_AFTER="$after" H_BACKUP="$backup" \
    H_STATUS="$status" H_SIZE="$size" \
        node -e "$HISTORY_JS" 2>/dev/null || echo "[update] WARN: could not update the release history." >&2
}

history_has() { # history_has <id> — true when the history file records this release
    local id="$1"
    release_id_ok "$id" || return 1
    [ -f "$HISTORY_FILE" ] || return 1
    HISTORY_FILE_IN="$HISTORY_FILE" HISTORY_ID_IN="$id" node -e '
const fs = require("fs");
let list = [];
try { const p = JSON.parse(fs.readFileSync(process.env.HISTORY_FILE_IN, "utf8")); if (Array.isArray(p)) list = p; } catch { /* none */ }
process.exit(list.some((e) => e && e.id === process.env.HISTORY_ID_IN) ? 0 : 1);
' 2>/dev/null
}

find_release_dir() { # find_release_dir <id> — echoes the absolute dir or nothing
    local id="$1" d
    release_id_ok "$id" || return 1
    d="$RELEASES_DIR/$id"
    [ -d "$d" ] || return 1
    echo "$d"
}

# Keep the active release plus RETAIN_PREVIOUS newer ones, and drop anything
# older than RETAIN_MAX_AGE_DAYS. Only directories directly under releases/
# whose name passes the release-id allowlist are ever candidates.
apply_retention() {
    local active="$1" displaced="$2"
    [ -d "$RELEASES_DIR" ] || return 0
    # Leftover clone scratch directories from an earlier failed run are dead
    # weight; only this run's own scratch directory (if any) is left alone.
    local inc
    for inc in "$RELEASES_DIR"/.incoming-*; do
        [ -e "$inc" ] || [ -L "$inc" ] || continue
        [ "$(basename "$inc")" = ".incoming-$$" ] && continue
        case "$inc" in
            */releases/.incoming-*) rm -rf "$inc" || true ;;
        esac
    done
    local now d name age mtime idx=0
    now=$(date +%s)
    local -a dirs=()
    while IFS= read -r d; do
        [ -n "$d" ] || continue
        # Never a candidate: the release being served, the one it replaced, or
        # anything that is not directly under releases/ with a valid id.
        [ "$d" = "$active" ] && continue
        [ -n "$displaced" ] && [ "$d" = "$displaced" ] && continue
        dirs+=("$d")
    done < <(ls -1dt "$RELEASES_DIR"/*/ 2>/dev/null | sed 's:/$::')
    if [ "${#dirs[@]}" -gt 0 ]; then
        for d in "${dirs[@]}"; do
            idx=$((idx + 1))
            name=$(basename "$d")
            release_id_ok "$name" || continue
            mtime=$(stat -c %Y "$d" 2>/dev/null || echo "")
            [ -n "$mtime" ] || continue
            age=$(( (now - mtime) / 86400 ))
            if [ "$idx" -le "$RETAIN_PREVIOUS" ] && [ "$age" -le "$RETAIN_MAX_AGE_DAYS" ]; then
                continue
            fi
            echo "[update] Retention: removing old release $name (rank $idx, ${age}d old)."
            if rm -rf "$d"; then
                history_drop "$name" || true
            else
                echo "[update] WARN: could not remove $d" >&2
            fi
            local snap="$BACKUP_DIR/pre-update-$name.sql.gz"
            if [ -f "$snap" ]; then rm -f "$snap" || true; fi
        done
    fi
    # Snapshots whose release is gone are dead weight.
    local f
    for f in "$BACKUP_DIR"/pre-update-*.sql.gz; do
        [ -f "$f" ] || continue
        local rid
        rid=$(basename "$f"); rid=${rid#pre-update-}; rid=${rid%.sql.gz}
        if [ ! -d "$RELEASES_DIR/$rid" ]; then
            rm -f "$f" || true
        fi
    done
}

# ── Request-file mode (used by the rayomand-update.path unit) ────────────────
# The JSON is parsed and validated by node with the same rules as the CLI flags,
# then emitted as key<TAB>value lines that are read back without eval. Unknown
# fields are rejected so a future caller cannot smuggle anything in.
REQUEST_JS='
const fs = require("fs");
const file = process.env.REQUEST_FILE_IN;
let raw;
try { raw = JSON.parse(fs.readFileSync(file, "utf8")); }
catch (e) { console.error("unreadable or invalid JSON: " + e.message); process.exit(1); }
if (!raw || typeof raw !== "object" || Array.isArray(raw)) { console.error("request is not a JSON object"); process.exit(1); }
const allowed = ["repo", "ref", "appDir", "activePort", "standbyPort", "requestedAt", "reason", "action", "targetReleaseId"];
for (const key of Object.keys(raw)) {
    if (!allowed.includes(key)) { console.error("unknown field: " + key); process.exit(1); }
}
const str = (v) => (typeof v === "string" && v.trim() ? v.trim() : null);
const clean = (v) => String(v).replace(/[\t\r\n]/g, " ");
// action is optional so older writers keep working; anything else is rejected.
const action = raw.action === undefined || raw.action === null || raw.action === "" ? "update" : str(raw.action);
if (action !== "update" && action !== "rollback") { console.error("invalid action"); process.exit(1); }
const targetReleaseId = action === "rollback" ? str(raw.targetReleaseId) : null;
if (action === "rollback") {
    if (!targetReleaseId) { console.error("targetReleaseId is required for a rollback"); process.exit(1); }
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(targetReleaseId)) { console.error("invalid targetReleaseId"); process.exit(1); }
}
const repo = str(raw.repo);
const ref = str(raw.ref);
const appDir = str(raw.appDir);
const repoRe = /^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/;
const refRe = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,127}$/;
if (action === "update") {
    if (!repo || !repoRe.test(repo)) { console.error("invalid repo"); process.exit(1); }
    if (!ref || !refRe.test(ref)) { console.error("invalid ref"); process.exit(1); }
}
else {
    // A rollback clones nothing, but any repo/ref still sent must be well formed.
    if (repo !== null && !repoRe.test(repo)) { console.error("invalid repo"); process.exit(1); }
    if (ref !== null && !refRe.test(ref)) { console.error("invalid ref"); process.exit(1); }
}
if (!appDir || !/^\/[A-Za-z0-9\/._-]+$/.test(appDir) || appDir.split("/").some((seg) => seg === "..")) { console.error("invalid appDir"); process.exit(1); }
const port = (v) => { const n = Number(v); return Number.isInteger(n) && n >= 1 && n <= 65535 ? String(n) : null; };
const hasActive = raw.activePort !== undefined && raw.activePort !== null && raw.activePort !== "";
const activePort = hasActive ? port(raw.activePort) : "";
if (hasActive && !activePort) { console.error("invalid activePort"); process.exit(1); }
const standbyPort = port(raw.standbyPort);
if (!standbyPort) { console.error("invalid standbyPort"); process.exit(1); }
const rows = [
    ["repo", repo || ""], ["ref", ref || ""], ["appDir", appDir], ["standbyPort", standbyPort],
    ["activePort", activePort], ["action", action], ["targetReleaseId", targetReleaseId || ""],
    ["requestedAt", str(raw.requestedAt) ? clean(str(raw.requestedAt)) : ""],
    ["reason", str(raw.reason) ? clean(str(raw.reason)).slice(0, 200) : ""],
];
for (const row of rows) process.stdout.write(row[0] + "\t" + row[1] + "\n");
'

read_request_file() {
    path_safe "$REQUEST_FILE" || die "Request file must be a space-free absolute path without .. segments."
    if [ ! -f "$REQUEST_FILE" ]; then
        # Benign race: the .path unit fired for a request that was already
        # consumed. Nothing to do and nothing to report as a failure.
        echo "[update] No update request at $REQUEST_FILE; nothing to do." >&2
        exit 0
    fi
    # The request sits beside the state and lock files, so derive both before
    # anything else: every later die() must be able to report its failure.
    local dir
    dir=$(dirname "$REQUEST_FILE")
    STATE_FILE="$dir/system-update-state.json"
    LOCK_FILE="$dir/system-update.lock"
    local parsed key value line
    if ! parsed=$(REQUEST_FILE_IN="$REQUEST_FILE" node -e "$REQUEST_JS" 2>&1); then
        die "Update request rejected: $parsed"
    fi
    while IFS= read -r line; do
        [ -n "$line" ] || continue
        key=${line%%$'\t'*}
        value=${line#*$'\t'}
        case "$key" in
            repo) REPO="$value" ;;
            ref) REF="$value" ;;
            appDir) APP_DIR="$value" ;;
            standbyPort) STANDBY_PORT="$value" ;;
            activePort) ACTIVE_PORT_HINT="$value" ;;
            action) ACTION="$value" ;;
            targetReleaseId) TARGET_RELEASE_ID="$value" ;;
            # Recorded for the operator log only; never used as a value.
            requestedAt|reason) : ;;
            *) die "Unknown field in the update request: $key." ;;
        esac
    done <<< "$parsed"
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
        --request-file) REQUEST_FILE="${2:-}"; shift 2 ;;
        --rollback-to) ACTION="rollback"; TARGET_RELEASE_ID="${2:-}"; shift 2 ;;
        *) die "Unknown argument." ;;
    esac
done

if [ -n "$REQUEST_FILE" ]; then
    read_request_file
else
    [ -n "$APP_DIR" ] && [ -n "$STATE_FILE" ] && [ -n "$LOCK_FILE" ] && [ -n "$STANDBY_PORT" ] \
        || die "Missing required arguments."
fi

if [ "$ACTION" = "rollback" ]; then
    [ -n "$TARGET_RELEASE_ID" ] || die "A rollback needs a target release id."
    release_id_ok "$TARGET_RELEASE_ID" || die "Invalid target release id."
    # A rollback clones nothing, so repo/ref stay optional; validate them only
    # when a caller supplied them.
    if [ -n "$REPO" ]; then echo "$REPO" | grep -Eq '^[A-Za-z0-9._-]+/[A-Za-z0-9._-]+$' || die "Invalid repository reference."; fi
    if [ -n "$REF" ]; then echo "$REF" | grep -Eq '^[A-Za-z0-9][A-Za-z0-9._/-]{0,127}$' || die "Invalid ref."; fi
else
    [ -n "$REPO" ] && [ -n "$REF" ] || die "Missing required arguments."
    echo "$REPO" | grep -Eq '^[A-Za-z0-9._-]+/[A-Za-z0-9._-]+$' || die "Invalid repository reference."
    echo "$REF" | grep -Eq '^[A-Za-z0-9][A-Za-z0-9._/-]{0,127}$' || die "Invalid ref."
fi
echo "$STANDBY_PORT" | grep -Eq '^[0-9]{1,5}$' || die "Invalid standby port."
STANDBY_PORT=$((10#$STANDBY_PORT))
[ "$STANDBY_PORT" -ge 1 ] && [ "$STANDBY_PORT" -le 65535 ] || die "Standby port out of range."
# Paths are fixed server-side values; require space-free absolute paths with no
# ".." segments so the sed/WorkingDirectory rewrite stays unambiguous.
path_safe "$APP_DIR" || die "App dir must be a space-free absolute path without .. segments."
path_safe "$STATE_FILE" || die "State file must be a space-free absolute path without .. segments."
path_safe "$LOCK_FILE" || die "Lock file must be a space-free absolute path without .. segments."
if [ -n "$ACTIVE_PORT_HINT" ]; then
    echo "$ACTIVE_PORT_HINT" | grep -Eq '^[0-9]{1,5}$' || die "Invalid active port in the request."
    ACTIVE_PORT_HINT=$((10#$ACTIVE_PORT_HINT))
    [ "$ACTIVE_PORT_HINT" -ge 1 ] && [ "$ACTIVE_PORT_HINT" -le 65535 ] || die "Active port out of range."
fi

SERVICE_NAME="rayomand"
UNIT_FILE="/etc/systemd/system/$SERVICE_NAME.service"

# ── Preflight ────────────────────────────────────────────────────────────────
PHASE="preflight"
[ -d "$APP_DIR" ] && [ -f "$APP_DIR/package.json" ] && [ -f "$APP_DIR/.env" ] \
    || die "Managed layout not found (missing $APP_DIR/package.json or .env)."
command -v node >/dev/null 2>&1 || die "node is required."
# A rollback serves an already-built release, so it needs neither git nor npm.
if [ "$ACTION" = "update" ]; then
    command -v git >/dev/null 2>&1 || die "git is required."
    command -v npm >/dev/null 2>&1 || die "npm is required."
fi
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
        die "Cannot escalate to root: this process runs with NoNewPrivileges, so sudo cannot gain privileges. Install the rayomand-update.path trigger (install.sh does this) or run the updater as root. Nothing was changed."
    fi
    if sudo -n true 2>/dev/null; then
        exec sudo -n bash "$0" "${ORIG_ARGS[@]}"
    fi
    die "Root privileges are required (passwordless sudo unavailable); nothing was changed. Install the rayomand-update.path trigger (install.sh does this), or run the updater as root."
fi

# When spawned by the managed service, this script lives inside the unit's
# cgroup — `systemctl stop` during promotion would kill the update itself.
# Escape into a transient unit first; refuse to continue if that is impossible.
# The installed rayomand-update.service already runs outside that cgroup, so in
# request-file mode this branch is normally not taken.
if grep -qs "rayomand\.service" /proc/self/cgroup; then
    if command -v systemd-run >/dev/null 2>&1; then
        exec systemd-run --unit="rm-bgv-update-$$" --collect --working-directory="$APP_DIR" \
            /bin/bash "$0" "${ORIG_ARGS[@]}"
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

# From here on this process owns the lock, so any exit (including an
# unexpected `set -e` abort) must consume the request file: a leftover file
# keeps rayomand-update.path's PathExists= satisfied and re-triggers the
# oneshot service in a loop. Lock-contention exits happen above this point.
if [ -n "$REQUEST_FILE" ]; then
    trap 'rm -f "$REQUEST_FILE" 2>/dev/null || true' EXIT
fi

# Consume the request only now that the lock is held, so the .path unit cannot
# see the file again and re-trigger the oneshot service for a swap in progress.
if [ -n "$REQUEST_FILE" ]; then
    rm -f "$REQUEST_FILE" 2>/dev/null \
        || echo "[update] WARN: could not remove $REQUEST_FILE; the trigger may fire again, but the lock still prevents a second swap." >&2
fi

# Resolve the persistent layout, then migrate a legacy flat install into
# shared/ — only under the lock, so two runs can never migrate at once. The
# migration is idempotent: items that are already symlinks are left alone.
resolve_layout
migrate_shared
mkdir -p "$RELEASES_DIR" "$BACKUP_DIR" || die "Could not create $RELEASES_DIR or $BACKUP_DIR."

# The unit's Environment=PORT= is what the active instance actually listens on,
# so it wins over .env; the request hint and .env are fallbacks. Keeping all
# three in step is what stops promote from drifting onto the wrong port.
unit_active_port() {
    sed -nE 's/^Environment=PORT="?([0-9]+)"?$/\1/p; s/^Environment="PORT=([0-9]+)"$/\1/p' "$UNIT_FILE" 2>/dev/null | tail -1
}
# The directory the service is serving from right now, per the unit file.
active_release_dir() {
    sed -nE 's|^WorkingDirectory=(.*)$|\1|p' "$UNIT_FILE" 2>/dev/null | tail -1
}
# Mark a recorded release with a new status. Unused arguments are ignored by the
# "status" mode, so callers only supply the id and the status.
history_mark() { # history_mark <id> <status>
    history_write "status" "$1" "" "" "" "" "" "" "" "$2" "0"
}

# Drop a release from the history once its directory has been pruned, so the
# dashboard never offers a rollback to a release that no longer exists.
history_drop() { # history_drop <id>
    local id="$1"
    release_id_ok "$id" || return 0
    [ -n "$HISTORY_FILE" ] || return 0
    [ -f "$HISTORY_FILE" ] || return 0
    HISTORY_MODE="drop" HISTORY_FILE_OUT="$HISTORY_FILE" H_ID="$id" \
    H_VERSION="" H_REF="" H_SHA="" H_PATH="" H_SCHEMA_BEFORE="" H_SCHEMA_AFTER="" H_BACKUP="" H_STATUS="" H_SIZE="" \
        node -e "$HISTORY_JS" 2>/dev/null || true
}

# Repoint ExecStart at the release being promoted. install.sh bakes an absolute
# tsx path from install time, so without this the promoted instance would still
# be started by the previous release's CLI. Only the two shapes install.sh
# generates are rewritten; anything else is left alone and reported.
rewrite_exec_start() { # rewrite_exec_start <release_dir>
    local release_dir="$1" tsx cur node_bin
    tsx="$release_dir/node_modules/tsx/dist/cli.mjs"
    cur="$(sed -nE 's|^ExecStart=(.*)$|\1|p' "$UNIT_FILE" 2>/dev/null | tail -1)"
    case "$cur" in
        *"node_modules/tsx/dist/cli.mjs"*)
            if [ ! -f "$tsx" ]; then
                echo "[update] FAIL: no tsx CLI at $tsx; refusing to leave ExecStart pointing at an older release." >&2
                return 1
            fi
            node_bin="${cur%% *}"
            if ! echo "$node_bin" | grep -Eq '^/[A-Za-z0-9/._-]+$'; then
                node_bin="$(command -v node)"
            fi
            sed -i "s|^ExecStart=.*|ExecStart=$node_bin $tsx scripts/serve.ts|" "$UNIT_FILE" || return 1
            grep -qF "ExecStart=$node_bin $tsx scripts/serve.ts" "$UNIT_FILE" || return 1
            ;;
        "/usr/bin/env npm run serve")
            # Installer fallback shape: the working directory selects the
            # release, so there is nothing to rewrite.
            return 0
            ;;
        *)
            echo "[update] WARN: unrecognized ExecStart; leaving it untouched." >&2
            return 0
            ;;
    esac
    return 0
}

# Rewrite every service directive that identifies the served release, so the
# unit can never drift away from the tree, port and writable paths in use.
rewrite_unit_directives() { # rewrite_unit_directives <release_dir>
    local release_dir="$1"
    sed -i "s|^WorkingDirectory=.*|WorkingDirectory=$release_dir|" "$UNIT_FILE" || return 1
    grep -q "^WorkingDirectory=$release_dir$" "$UNIT_FILE" || return 1

    sed -i -E 's/^(Environment=)"?PORT=[0-9]+"?$/\1PORT='"$ACTIVE_PORT"'/' "$UNIT_FILE" || return 1
    if ! grep -q "^Environment=PORT=$ACTIVE_PORT$" "$UNIT_FILE"; then
        sed -i "/^WorkingDirectory=/a Environment=PORT=$ACTIVE_PORT" "$UNIT_FILE" || return 1
    fi
    grep -q "^Environment=PORT=$ACTIVE_PORT$" "$UNIT_FILE" || return 1

    rewrite_exec_start "$release_dir" || return 1

    # Under ProtectHome=read-only the service may only write where it is told,
    # so shared/ and the active release both have to be listed for .next/cache
    # and the linked user-data directories to stay usable.
    sed -i "s|^ReadWritePaths=.*|ReadWritePaths=$SHARED_DIR $release_dir|" "$UNIT_FILE" || return 1
    if ! grep -q "^ReadWritePaths=$SHARED_DIR $release_dir$" "$UNIT_FILE"; then
        sed -i "/^WorkingDirectory=/a ReadWritePaths=$SHARED_DIR $release_dir" "$UNIT_FILE" || return 1
    fi
    grep -q "^ReadWritePaths=$SHARED_DIR $release_dir$" "$UNIT_FILE" || return 1
    return 0
}

# Keep the root trigger unit pointing at the release that is actually serving,
# so future updates and rollbacks execute the current blue-green-update.sh
# instead of the legacy flat-install copy that would otherwise go stale.
sync_update_unit() { # sync_update_unit <release_dir>
    local release_dir="$1"
    local unit="/etc/systemd/system/rayomand-update.service"
    [ -f "$unit" ] || return 0
    local script="$release_dir/scripts/blue-green-update.sh"
    [ -f "$script" ] || return 0
    local req="$release_dir/data/system-update-request.json"
    sed -i "s|^WorkingDirectory=.*|WorkingDirectory=$release_dir|" "$unit" 2>/dev/null || true
    sed -i "s|^ExecStart=.*|ExecStart=/bin/bash $script --request-file $req|" "$unit" 2>/dev/null || true
    return 0
}
ACTIVE_PORT="$(unit_active_port)"
if [ -z "$ACTIVE_PORT" ]; then ACTIVE_PORT="$ACTIVE_PORT_HINT"; fi
if [ -z "$ACTIVE_PORT" ]; then ACTIVE_PORT=$(sed -nE 's/^WEB_PORT="?([0-9]+)"?$/\1/p' "$APP_DIR/.env" | tail -1); fi
ACTIVE_PORT=${ACTIVE_PORT:-3131}
echo "$ACTIVE_PORT" | grep -Eq '^[0-9]{1,5}$' || ACTIVE_PORT=3131
ACTIVE_PORT=$((10#$ACTIVE_PORT))

# Untrusted steps (git clone payload, npm postinstall, the production build and
# the standby) must never run as root. Prefer the account the installer recorded
# in the unit's environment, then the unit's own User=, then the caller.
resolve_unpriv_user() {
    if [ -n "${RAYOMAND_UPDATE_RUN_USER:-}" ]; then
        UNPRIV_USER="$RAYOMAND_UPDATE_RUN_USER"
    else
        UNPRIV_USER="$(sed -nE 's/^User=([^[:space:]]+).*$/\1/p' "$UNIT_FILE" 2>/dev/null | tail -1)"
    fi
    [ -n "$UNPRIV_USER" ] || UNPRIV_USER="$(id -un)"
    if [ -n "${RAYOMAND_UPDATE_RUN_GROUP:-}" ]; then
        UNPRIV_GROUP="$RAYOMAND_UPDATE_RUN_GROUP"
    else
        UNPRIV_GROUP="$(id -gn "$UNPRIV_USER" 2>/dev/null || true)"
    fi
    [ -n "$UNPRIV_GROUP" ] || UNPRIV_GROUP="$UNPRIV_USER"
}
resolve_unpriv_user

as_unpriv() { # as_unpriv <cmd…> — drop to the service account when we are root
    if [ "$(id -u)" -eq 0 ] && [ "$UNPRIV_USER" != "root" ] && [ -n "$UNPRIV_USER" ] && command -v runuser >/dev/null 2>&1; then
        runuser -u "$UNPRIV_USER" -- "$@"
    else
        "$@"
    fi
}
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

# ── Stage the release (active site keeps serving throughout) ─────────────────
PHASE="stage"
if [ "$ACTION" = "rollback" ]; then
    # A rollback serves a release that was already built and health-checked once.
    RELEASE_DIR="$(find_release_dir "$TARGET_RELEASE_ID")" \
        || die "Target release '$TARGET_RELEASE_ID' was not found under $RELEASES_DIR."
    [ -f "$RELEASE_DIR/.next/BUILD_ID" ] \
        || die "Target release '$TARGET_RELEASE_ID' has no .next/BUILD_ID; it is not a usable build."
    # Rolling back to what the service is already serving is a no-op that would
    # stop the live instance for nothing; refuse it up front.
    CUR_SERVE="$(active_release_dir)"
    if [ -n "$CUR_SERVE" ] \
        && [ "$(readlink -f "$CUR_SERVE" 2>/dev/null || echo "$CUR_SERVE")" = "$(readlink -f "$RELEASE_DIR" 2>/dev/null || echo "$RELEASE_DIR")" ]; then
        die "Refusing to roll back to the release that is already being served."
    fi
    STAGING_DIR="$RELEASE_DIR"
    RELEASE_ID="$TARGET_RELEASE_ID"
else
    # Clone into a scratch name first: the release id embeds the version and the
    # commit, and neither is known until the clone has landed.
    INCOMING="$RELEASES_DIR/.incoming-$$"
    case "$INCOMING" in
        */releases/.incoming-*) rm -rf "$INCOMING" ;;
        *) die "Refusing to remove an unexpected staging path." ;;
    esac
    git clone --depth 1 --branch "$REF" "https://github.com/$REPO.git" "$INCOMING" \
        || die "Could not clone $REPO@$REF."
    NEW_VERSION="$(PKG_IN="$INCOMING/package.json" node -p "try{require(process.env.PKG_IN).version}catch(e){''}" 2>/dev/null || echo "")"
    NEW_SHA="$(git -C "$INCOMING" rev-parse --short=7 HEAD 2>/dev/null || echo "")"
    # The id is written into a systemd unit, so keep it to a tight allowlist.
    NEW_VERSION="$(printf '%s' "$NEW_VERSION" | tr -c 'A-Za-z0-9._-' '-' | sed 's/--*/-/g; s/^-//; s/-$//')"
    [ -n "$NEW_VERSION" ] || NEW_VERSION="unknown"
    [ -n "$NEW_SHA" ] || NEW_SHA="0000000"
    RELEASE_ID="${NEW_VERSION}-$(date -u +%Y%m%d%H%M%S)-${NEW_SHA}"
    release_id_ok "$RELEASE_ID" || die "Derived release id '$RELEASE_ID' is not a valid identifier."
    RELEASE_DIR="$RELEASES_DIR/$RELEASE_ID"
    if [ -e "$RELEASE_DIR" ] || [ -L "$RELEASE_DIR" ]; then
        die "Release directory $RELEASE_DIR already exists; refusing to overwrite it."
    fi
    mv "$INCOMING" "$RELEASE_DIR" || die "Could not finalize the release directory."
    STAGING_DIR="$RELEASE_DIR"
fi

# Hand a freshly built tree to the service account before anything else touches
# it, so node_modules, .next and .next/cache stay writable for the promoted
# instance. -h keeps chown from dereferencing symlinks the repository tracks.
# A rollback tree was already assigned when it was built, so it is left alone.
if [ "$ACTION" = "update" ] && { [ "$UNPRIV_USER" != "root" ] || [ "$UNPRIV_GROUP" != "root" ]; }; then
    chown -R -h "$UNPRIV_USER:$UNPRIV_GROUP" "$STAGING_DIR" \
        || die "Could not assign $STAGING_DIR to $UNPRIV_USER:$UNPRIV_GROUP."
fi

# Shared persistent state lives in shared/ and is linked, never copied, so a
# release directory stays disposable and retention can never reach user data.
# -n keeps ln from treating an existing symlink-to-directory as the destination.
ln -sfn "$SHARED_DIR/.env" "$STAGING_DIR/.env"
for shared in data public/uploads public/downloads public/frontends; do
    if [ -e "$SHARED_DIR/$shared" ] || [ -L "$SHARED_DIR/$shared" ]; then
        mkdir -p "$(dirname "$STAGING_DIR/$shared")" 2>/dev/null || true
        ln -sfn "$SHARED_DIR/$shared" "$STAGING_DIR/$shared"
    fi
done
mkdir -p "$STAGING_DIR/data/logs" 2>/dev/null || true

# npm runs untrusted lifecycle scripts, so it must not run as root and must not
# depend on root's HOME. A private cache/home inside the staging tree keeps both
# true and leaves nothing root-owned behind for the service account to trip on.
NPM_HOME="$STAGING_DIR/.npm-home"
NPM_CACHE="$STAGING_DIR/.npm-cache"
npm_unpriv() { # npm_unpriv <npm args…>
    ( cd "$STAGING_DIR" && as_unpriv env HOME="$NPM_HOME" npm_config_cache="$NPM_CACHE" npm "$@" ) >/dev/null 2>&1
}

# Build-only caches are dead weight in a promoted release: npm recreates its
# caches on the next install and Next.js recreates .next/cache on demand.
# Pruning them reclaims hundreds of MB before promotion. Every path is verified
# (after symlink resolution) to stay strictly inside the release directory,
# and symlinked paths are skipped entirely so shared/ data is never touched.
prune_build_caches() { # prune_build_caches <release_dir>
    local release="$1" sub target real
    [ -n "$release" ] && [ -d "$release" ] || return 0
    for sub in .npm-home .npm-cache .next/cache; do
        target="$release/$sub"
        [ -L "$target" ] && continue
        real="$(readlink -f "$target" 2>/dev/null || true)"
        [ -n "$real" ] || continue
        case "$real" in
            "$release"/*) rm -rf "$target" ;;
        esac
    done
    return 0
}

# A rollback serves a release that is already installed and built, so the whole
# dependency/build block is skipped; only the standby and promote steps run.
if [ "$ACTION" = "update" ]; then
    mkdir -p "$NPM_HOME" "$NPM_CACHE"
    chown -R -h "$UNPRIV_USER:$UNPRIV_GROUP" "$NPM_HOME" "$NPM_CACHE" 2>/dev/null || true
    PHASE="install"
    npm_unpriv ci --no-audit --no-fund \
        || npm_unpriv install --no-audit --no-fund \
        || die "Dependency install failed in the staging directory."

    PHASE="build"
    npm_unpriv run build \
        || die "Production build failed in the staging directory."

    # Provision the 2FA sealing key before the new release can read .env.
    PHASE="env"
    ensure_two_factor_key

    # Safety net: if runuser was unavailable the build ran as root and left
    # root-owned artifacts. -h keeps chown from following the persistent symlinks
    # (.env, data, public/*) into the shared install.
    if [ "$UNPRIV_USER" != "root" ] || [ "$UNPRIV_GROUP" != "root" ]; then
        chown -R -h "$UNPRIV_USER:$UNPRIV_GROUP" "$STAGING_DIR" 2>/dev/null \
            || echo "[update] WARN: could not re-assign $STAGING_DIR to $UNPRIV_USER:$UNPRIV_GROUP." >&2
    fi

    # Reclaim the build-only caches now, while the release is still being
    # staged: the promoted instance never needs npm's caches and Next.js
    # recreates .next/cache on demand. Best effort — never fatal.
    prune_build_caches "$RELEASE_DIR" || true
fi

# Record the schema the outgoing release is on and snapshot the database BEFORE
# the standby release can boot: a standby health-check may trigger lazy
# initialize() migrations, which would otherwise make the "before" reading lie.
# Both are best effort: a missing psql/pg_dump records null rather than failing
# a valid update. A snapshot is never restored automatically.
SCHEMA_BEFORE="$(capture_schema_version)"
if [ "$ACTION" = "update" ]; then
    DB_SNAPSHOT="$BACKUP_DIR/pre-update-${RELEASE_ID}.sql.gz"
    if take_db_snapshot "$DB_SNAPSHOT"; then
        echo "[update] Pre-update database snapshot: $DB_SNAPSHOT"
    else
        DB_SNAPSHOT=""
        echo "[update] WARN: no database snapshot taken (pg_dump unavailable or the database unreachable)." >&2
    fi
fi

# ── Standby instance: HTTP only, mail ports stay with the active release ─────
PHASE="standby"
TSX_CLI="$STAGING_DIR/node_modules/tsx/dist/cli.mjs"
[ -f "$TSX_CLI" ] || TSX_CLI="$STAGING_DIR/node_modules/.bin/tsx"
(
    cd "$STAGING_DIR"
    # The variables go through `env` rather than a prefix assignment so they
    # survive the runuser hop and reach node regardless of how it sanitises the
    # inherited environment.
    as_unpriv env SKIP_MAIL_DAEMON=1 SKIP_UPDATE_SCHEDULER=1 PORT="$STANDBY_PORT" NODE_ENV=production \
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
# From here the release is being made live (or is already live): failed-release
# cleanup must never remove it again.
PROMOTE_STARTED=1
UNIT_BACKUP="$UNIT_FILE.bak-bluegreen"
cp -f "$UNIT_FILE" "$UNIT_BACKUP"
# Remember what is being displaced, before the unit stops describing it.
CURRENT_RELEASE="$(active_release_dir)"

systemctl stop "$SERVICE_NAME" || die "Could not stop the old instance."
rewrite_unit_directives "$STAGING_DIR" || die "Unit rewrite failed."
systemctl daemon-reload
systemctl start "$SERVICE_NAME" || die "Promoted instance failed to start."
health_check "$ACTIVE_PORT" 90 || die "Promoted instance on port $ACTIVE_PORT never became healthy."

# The promoted release is healthy: keep the root trigger unit in step with it.
sync_update_unit "$STAGING_DIR"
systemctl daemon-reload >/dev/null 2>&1 || true

if [ -n "$CADDY_BIN_CONFIG" ]; then
    cut_caddy_over "$ACTIVE_PORT"
fi

# The schema the incoming release actually migrated to. Read after the new
# instance has served a request-capable boot; null when the database is unreachable.
SCHEMA_AFTER="$(capture_schema_version)"

# ── Release history ──────────────────────────────────────────────────────────
PHASE="history"
if [ "$ACTION" = "rollback" ]; then
    # Demote the displaced release first, then make the target the active one.
    if [ -n "$CURRENT_RELEASE" ] && [ "$CURRENT_RELEASE" != "$STAGING_DIR" ]; then
        DISP="$(basename "$CURRENT_RELEASE")"
        if release_id_ok "$DISP"; then history_mark "$DISP" "previous"; fi
    fi
    history_mark "$RELEASE_ID" "active"
else
    SIZE="$(du -sb "$STAGING_DIR" 2>/dev/null | cut -f1 || true)"
    [ -n "$SIZE" ] || SIZE="0"
    history_write "add" "$RELEASE_ID" "$NEW_VERSION" "$REF" "$NEW_SHA" "$STAGING_DIR" \
        "$SCHEMA_BEFORE" "$SCHEMA_AFTER" "$DB_SNAPSHOT" "active" "$SIZE"
fi

# ── Retention: active + 3 previous, nothing older than 60 days ───────────────
apply_retention "$STAGING_DIR" "$CURRENT_RELEASE"

PHASE="finish"
cleanup_green
if ss -ltn "sport = :$STANDBY_PORT" 2>/dev/null | grep -q LISTEN; then
    echo "[update] WARN: something is still listening on the standby port $STANDBY_PORT after cleanup." >&2
fi
if [ "$ACTION" = "rollback" ]; then
    write_state 1 "Rolled back to release $RELEASE_ID; now serving from $STAGING_DIR on port $ACTIVE_PORT."
    echo "[update] OK: rolled back to $RELEASE_ID from $STAGING_DIR (port $ACTIVE_PORT)."
else
    write_state 1 "Update to $REF completed; now serving from $STAGING_DIR on port $ACTIVE_PORT."
    echo "[update] OK: serving $REF as release $RELEASE_ID from $STAGING_DIR (port $ACTIVE_PORT)."
fi
exit 0