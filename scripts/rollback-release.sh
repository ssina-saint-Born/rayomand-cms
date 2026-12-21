#!/usr/bin/env bash
# Rayomand CMS — emergency CLI rollback.
#
#   sudo bash scripts/rollback-release.sh --list
#   sudo bash scripts/rollback-release.sh --to <releaseId>
#   sudo bash scripts/rollback-release.sh --to previous
#
# This is the SSH-only escape hatch for when the dashboard is unreachable. It
# deliberately does not reimplement the swap: it resolves the target release and
# then delegates to scripts/blue-green-update.sh in rollback mode, so a CLI
# rollback and a dashboard rollback run exactly the same code — same lock, same
# unit rewriting, same Caddy cutover, same health checks and same history.
#
# Requirements: root (or passwordless sudo), and a managed install with the
# releases/ + shared/ layout produced by blue-green-update.sh.

set -euo pipefail

# Captured before any parsing so a privilege re-exec keeps the real arguments.
ORIG_ARGS=("$@")

APP_DIR="$(cd "$(dirname "$0")/.." && pwd)"
UPDATE_SCRIPT="$APP_DIR/scripts/blue-green-update.sh"
# data/ is a symlink to <base>/shared/data in the modern layout and a real
# directory in a legacy one, so the app-relative path is correct for both.
HISTORY_FILE="$APP_DIR/data/system-update-history.json"
LOCK_FILE="$APP_DIR/data/system-update.lock"
STATE_FILE="$APP_DIR/data/system-update-state.json"
SERVICE_NAME="rayomand"
UNIT_FILE="/etc/systemd/system/$SERVICE_NAME.service"

# Resolve the base root the same way blue-green-update.sh does: walk up to a
# "releases" ancestor, otherwise the install directory is the base itself.
BASE_DIR=""
_dir="$APP_DIR"
while [ "$_dir" != "/" ] && [ -n "$_dir" ]; do
    if [ "$(basename "$_dir")" = "releases" ]; then
        BASE_DIR="$(dirname "$_dir")"
        break
    fi
    _dir="$(dirname "$_dir")"
done
[ -n "$BASE_DIR" ] || BASE_DIR="$APP_DIR"
RELEASES_DIR="$BASE_DIR/releases"

MODE=""
TARGET=""
while [ "$#" -gt 0 ]; do
    case "$1" in
        --list) MODE="list"; shift ;;
        --to) TARGET="${2:-}"; MODE="rollback"; shift 2 ;;
        --to=*) TARGET="${1#*=}"; MODE="rollback"; shift ;;
        -h|--help) MODE="help"; shift ;;
        *) echo "Unknown argument: $1" >&2; exit 2 ;;
    esac
done

usage() {
    cat <<'USAGE'
Rayomand CMS emergency rollback

  --list              print the recorded releases (id, version, date, schema, size, status)
  --to <releaseId>    roll back to that recorded release
  --to previous       roll back to the release recorded as "previous"

The target must be a release directory under <install>/releases/ that already
contains a built .next/BUILD_ID. Rolling back never restores the database: a
pre-update snapshot may exist under <install>/shared/backups/, but applying it
is a deliberate operator action, not part of this command.
USAGE
}

# ── History helpers ──────────────────────────────────────────────────────────
# Read-only JSON access. Never writes the history file.
history_list() { # history_list <node expression body>
    [ -f "$HISTORY_FILE" ] || return 1
    HISTORY_FILE_IN="$HISTORY_FILE" node -e '
const fs = require("fs");
let list = [];
try {
    const parsed = JSON.parse(fs.readFileSync(process.env.HISTORY_FILE_IN, "utf8"));
    if (Array.isArray(parsed)) list = parsed.filter((e) => e && typeof e === "object");
} catch { list = []; }
process.stdout.write(JSON.stringify(list));
'
}

do_list() {
    if [ ! -f "$HISTORY_FILE" ]; then
        echo "No update history found at $HISTORY_FILE."
        echo "Releases are recorded by scripts/blue-green-update.sh once an install uses the releases/ layout."
        return 0
    fi
    local rows
    rows="$(history_list)" || { echo "Could not read $HISTORY_FILE." >&2; return 1; }
    ROWS_JSON="$rows" node -e '
const rows = JSON.parse(process.env.ROWS_JSON);
if (!rows.length) { console.log("No releases recorded yet."); process.exit(0); }
const pad = (s, n) => String(s).padEnd(n);
console.log(pad("STATUS", 12) + pad("VERSION", 26) + pad("INSTALLED (UTC)", 22) + pad("SCHEMA", 16) + pad("SIZE", 12) + "RELEASE ID");
console.log("-".repeat(112));
for (const r of rows) {
    const before = r.schemaVersionBefore == null ? "?" : String(r.schemaVersionBefore);
    const after = r.schemaVersionAfter == null ? "?" : String(r.schemaVersionAfter);
    const size = r.sizeBytes ? `${(r.sizeBytes / 1048576).toFixed(1)} MB` : "-";
    const when = r.installedAt ? String(r.installedAt).replace("T", " ").slice(0, 19) : "-";
    console.log(pad(r.status || "?", 12) + pad(r.version || "?", 26) + pad(when, 22) + pad(`${before}->${after}`, 16) + pad(size, 12) + (r.id || "?"));
}
'
}

# Resolve "previous" (or pass an explicit id through) to a concrete release id.
resolve_target() {
    local wanted="$1"
    if [ "$wanted" != "previous" ]; then
        echo "$wanted"
        return 0
    fi
    [ -f "$HISTORY_FILE" ] || { echo "No update history at $HISTORY_FILE; cannot resolve \"previous\"." >&2; return 1; }
    HISTORY_FILE_IN="$HISTORY_FILE" node -e '
const fs = require("fs");
let list = [];
try {
    const parsed = JSON.parse(fs.readFileSync(process.env.HISTORY_FILE_IN, "utf8"));
    if (Array.isArray(parsed)) list = parsed.filter((e) => e && typeof e === "object");
} catch { list = []; }
// Only a release recorded as "previous" is a valid target for "previous":
// never the active release and never a failed one.
const pick = list.find((e) => e && e.id && e.status === "previous");
if (!pick) process.exit(1);
process.stdout.write(String(pick.id));
'
}

# ── Main ─────────────────────────────────────────────────────────────────────
if [ "$MODE" = "help" ] || [ -z "$MODE" ]; then
    usage
    [ "$MODE" = "help" ] && exit 0 || exit 2
fi

if [ "$MODE" = "list" ]; then
    # Listing is read-only and needs no privileges.
    do_list
    exit 0
fi

[ -n "$TARGET" ] || { echo "--to requires a release id or \"previous\"." >&2; exit 2; }
[ -f "$UPDATE_SCRIPT" ] || { echo "Update script not found at $UPDATE_SCRIPT." >&2; exit 1; }
[ -f "$UNIT_FILE" ] || { echo "The $SERVICE_NAME systemd unit is not installed at $UNIT_FILE." >&2; exit 1; }

RELEASE_ID="$(resolve_target "$TARGET")" || { echo "Could not resolve \"$TARGET\" to a release id." >&2; exit 1; }
[ -n "$RELEASE_ID" ] || { echo "Could not resolve \"$TARGET\" to a release id." >&2; exit 1; }
echo "$RELEASE_ID" | grep -Eq '^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$' || { echo "Invalid release id: $RELEASE_ID" >&2; exit 1; }

TARGET_DIR="$RELEASES_DIR/$RELEASE_ID"
[ -d "$TARGET_DIR" ] || { echo "Release directory not found: $TARGET_DIR" >&2; exit 1; }
[ -f "$TARGET_DIR/.next/BUILD_ID" ] || { echo "Release $RELEASE_ID has no .next/BUILD_ID; it is not a usable build." >&2; exit 1; }

# Refuse to "roll back" to the release that is already being served.
SERVED_DIR="$(sed -nE 's|^WorkingDirectory=(.*)$|\1|p' "$UNIT_FILE" 2>/dev/null | tail -1)"
if [ -n "$SERVED_DIR" ] && [ "$(readlink -f "$SERVED_DIR" 2>/dev/null || echo "$SERVED_DIR")" = "$(readlink -f "$TARGET_DIR" 2>/dev/null || echo "$TARGET_DIR")" ]; then
    echo "Release $RELEASE_ID is already the one being served; nothing to do." >&2
    exit 1
fi

# Same privilege rules as the updater: refuse silently under NoNewPrivileges,
# escalate once through passwordless sudo when available, else fail closed.
if [ "$(id -u)" -ne 0 ]; then
    if grep -q '^NoNewPrivileges:[[:space:]]*1$' /proc/self/status 2>/dev/null; then
        echo "Cannot escalate to root: this shell runs with NoNewPrivileges. Run as root or from the server console." >&2
        exit 1
    fi
    if sudo -n true 2>/dev/null; then
        exec sudo -n bash "$0" "${ORIG_ARGS[@]}"
    fi
    echo "Root privileges are required to control $SERVICE_NAME. Nothing was changed." >&2
    exit 1
fi

STANDBY_PORT="${UPDATE_STANDBY_PORT:-3132}"
echo "Rolling back $SERVICE_NAME to release $RELEASE_ID ..."
echo "  History : $HISTORY_FILE"
echo "  Target  : $TARGET_DIR"
echo "  Standby : port $STANDBY_PORT (the active site keeps serving until the cutover)"

# Delegate. blue-green-update.sh takes the lock, consumes its own arguments,
# health-checks the standby before touching Caddy, and records the outcome in
# the history and state files. A failed standby leaves the live site untouched.
exec bash "$UPDATE_SCRIPT" \
    --app-dir "$APP_DIR" \
    --state-file "$STATE_FILE" \
    --lock-file "$LOCK_FILE" \
    --standby-port "$STANDBY_PORT" \
    --rollback-to "$RELEASE_ID"