#!/usr/bin/env bash
# Rayomand CMS installer — interactive, non-fatal on soft checks.
#
#   ./install.sh                 run interactively
#   ./install.sh --yes           accept defaults, no prompts (for automation)
#   ./install.sh --uninstall     stop the service and remove the systemd unit
#
# What it does:
#   1. Preflight: Node, database URL, free ports, write access, outbound port 25
#   2. Normalizes .env around one DATABASE_URL plus independent setup/mail secrets
#   3. Installs dependencies and builds the app
#   4. Checks the database; migrations run on first request
#   5. Writes a systemd unit that runs `npm start` (web + mail under one parent)
#   6. Installs Caddy as the reverse proxy on 80/443 in front of the app:
#      https://<domain> with automatic Let's Encrypt for a domain (direct
#      DNS, or Cloudflare-proxied on Full / Full (Strict)), custom
#      certificates from /etc/rayomand/tls when fullchain.pem + key.pem are
#      present, or plain HTTP on :80 for IP-only installs. Next.js itself
#      keeps listening on 127.0.0.1:$WEB_PORT (default 3131) behind it.
#
# Use scripts/provision-postgres.sh first if the server needs PostgreSQL too.
# Set RAYOMAND_DOMAIN=<domain> (or PUBLIC_ORIGIN=https://<domain>) for HTTPS.
# Set RAYOMAND_NO_CADDY=1 to skip the proxy step entirely (direct HTTP).

set -uo pipefail
cd "$(dirname "$0")"
source scripts/env-file.sh
env_file_reject_nul .env || exit 1

YES=0
UNINSTALL=0
WITH_MCP=1
for arg in "$@"; do
    case "$arg" in
        --yes|-y) YES=1 ;;
        --uninstall) UNINSTALL=1 ;;
        --no-mcp) WITH_MCP=0 ;;
        --help|-h) sed -n '2,20p' "$0"; exit 0 ;;
    esac
done

BOLD=$'\033[1m'; DIM=$'\033[2m'; RED=$'\033[31m'; GREEN=$'\033[32m'; YELLOW=$'\033[33m'; RESET=$'\033[0m'
ok()   { echo "${GREEN}✓${RESET} $*"; }
warn() { echo "${YELLOW}!${RESET} $*"; }
err()  { echo "${RED}✗${RESET} $*"; }
step() { echo; echo "${BOLD}$*${RESET}"; }
ask() { # ask <prompt> <default> -> echoes value
    local prompt="$1" def="${2:-}" reply
    if [ "$YES" = 1 ]; then echo "$def"; return; fi
    read -r -p "$prompt${def:+ [$def]}: " reply </dev/tty || reply=""
    echo "${reply:-$def}"
}

SERVICE_NAME="rayomand"
# Blue-green updater trigger: a root oneshot unit started by a .path unit that
# watches a request file inside data/. The web app stays non-root and only ever
# writes that file; no sudoers and no polkit are involved.
UPDATE_PATH_UNIT="rayomand-update.path"
UPDATE_SERVICE_UNIT="rayomand-update.service"
UPDATE_REQUEST_REL="data/system-update-request.json"
APP_DIR="$(pwd)"
RUN_USER="${SUDO_USER:-$(id -un)}"
RUN_GROUP="$(id -gn "$RUN_USER" 2>/dev/null || id -gn)"

# The README recommends `sudo ./install.sh`, but some minimal hosts have no
# sudo at all. When already root, run privileged commands directly.
SUDO=()
if [ "$(id -u)" -ne 0 ]; then
    if command -v sudo >/dev/null 2>&1; then
        SUDO=(sudo)
    else
        err "Run as root or install sudo."
        exit 1
    fi
fi

# ── Uninstall ───────────────────────────────────────────────────────────────
if [ "$UNINSTALL" = 1 ]; then
    step "Removing service"
    if command -v systemctl >/dev/null 2>&1; then
        # The trigger goes first so a removal can never leave a watcher that
        # starts the updater against a half-uninstalled tree.
        "${SUDO[@]}" systemctl stop "$UPDATE_PATH_UNIT" 2>/dev/null || true
        "${SUDO[@]}" systemctl stop "$UPDATE_SERVICE_UNIT" 2>/dev/null || true
        "${SUDO[@]}" systemctl disable "$UPDATE_PATH_UNIT" 2>/dev/null || true
        "${SUDO[@]}" systemctl disable "$UPDATE_SERVICE_UNIT" 2>/dev/null || true
        "${SUDO[@]}" rm -f "/etc/systemd/system/$UPDATE_PATH_UNIT" "/etc/systemd/system/$UPDATE_SERVICE_UNIT" && ok "update trigger units removed"
        "${SUDO[@]}" systemctl reset-failed "$UPDATE_PATH_UNIT" "$UPDATE_SERVICE_UNIT" 2>/dev/null || true
        "${SUDO[@]}" rm -f "$APP_DIR/$UPDATE_REQUEST_REL" 2>/dev/null || true
        "${SUDO[@]}" systemctl stop "$SERVICE_NAME" 2>/dev/null && ok "stopped" || warn "service was not running"
        "${SUDO[@]}" systemctl disable "$SERVICE_NAME" 2>/dev/null
        "${SUDO[@]}" rm -f "/etc/systemd/system/$SERVICE_NAME.service" && ok "unit removed"
        "${SUDO[@]}" systemctl daemon-reload
    else
        warn "systemctl not found; nothing to remove"
    fi
    warn "The database and .env were left intact. Delete them manually if you want a clean slate."
    exit 0
fi

step "Rayomand CMS installer"

# ── 1. Preflight ────────────────────────────────────────────────────────────
step "1/6  Checking your system"

node_ready() {
    command -v node >/dev/null 2>&1 || return 1
    local version major minor
    version=$(node -p "process.versions.node" 2>/dev/null || printf '0')
    major=${version%%.*}
    minor=$(printf '%s' "$version" | cut -d. -f2)
    [ "$major" -gt 24 ] || { [ "$major" -eq 24 ] && [ "$minor" -ge 15 ]; }
}

# A fresh server has no Node at all, and the mobile installer promises that
# only an IP address and a password are needed, so install the current LTS
# from the official tarball (distro-agnostic, no repository keys). Set
# RAYOMAND_INSTALL_NODE=0 to keep the old "bring your own Node" behaviour.
install_node() {
    local arch tarball
    case "$(uname -m)" in
        x86_64) arch=x64 ;;
        aarch64|arm64) arch=arm64 ;;
        armv7l) arch=armv7l ;;
        *) err "Unsupported architecture $(uname -m) for the Node runtime."; return 1 ;;
    esac
    command -v curl >/dev/null 2>&1 || "${SUDO[@]}" apt-get install -y curl ca-certificates >/dev/null 2>&1 || true
    tarball=$(curl -fsSL https://nodejs.org/dist/latest-v24.x/ 2>/dev/null | grep -o "node-v24[0-9.]*-linux-$arch\.tar\.xz" | head -1 || true)
    if [ -z "$tarball" ]; then
        err "Could not resolve a Node 24 tarball for $arch; install Node 24.15+ yourself."
        return 1
    fi
    ok "Installing Node ($tarball)…"
    curl -fsSL "https://nodejs.org/dist/latest-v24.x/$tarball" | "${SUDO[@]}" tar -xJ --strip-components=1 -C /usr/local || {
        err "Downloading or unpacking Node failed."
        return 1
    }
    hash -r
}

if node_ready; then
    ok "Node.js $(node -v)"
elif [ "${RAYOMAND_INSTALL_NODE:-1}" = "0" ]; then
    err "Node.js 24.15 or newer is required; RAYOMAND_INSTALL_NODE=0 skipped the automatic install."
    exit 1
elif install_node && node_ready; then
    ok "Node.js $(node -v)"
else
    err "Node.js 24.15 or newer is required. Install it, then rerun."
    exit 1
fi
NODE_VERSION=$(node -p "process.versions.node")

if command -v npm >/dev/null 2>&1; then ok "npm $(npm -v)"; else err "npm is missing"; exit 1; fi

# PostgreSQL: prefer psql/pg_isready, but the app only needs a reachable server.
if command -v psql >/dev/null 2>&1; then
    ok "PostgreSQL client $(psql --version | awk '{print $3}')"
else
    warn "psql not found on PATH — the CMS will still work if a server is reachable."
fi

if [ ! -w "$APP_DIR" ]; then err "No write access to $APP_DIR"; exit 1; fi
ok "Write access to $APP_DIR"

# Free ports: the web port and the mail daemon ports must be available unless
# the operator is upgrading in place.
check_port() {
    local p="$1" label="$2"
    if command -v ss >/dev/null 2>&1; then
        if ss -ltn "sport = :$p" 2>/dev/null | grep -q LISTEN; then warn "Port $p ($label) is already in use."; return 1; fi
    elif command -v lsof >/dev/null 2>&1; then
        if lsof -iTCP:"$p" -sTCP:LISTEN >/dev/null 2>&1; then warn "Port $p ($label) is already in use."; return 1; fi
    fi
    return 0
}
# Caddy as a static binary. Sanctioned hosts often have no distro package
# (Ubuntu 20.04 ships none) and the Cloudsmith CDN is blocked, while GitHub
# releases stay reachable — the same shape as the Docker static bundle
# further down. Returns 0 when the binary exists afterwards.
caddy_static_install() {
    command -v caddy >/dev/null 2>&1 && return 0
    local arch ver tgz
    case "$(uname -m)" in
        x86_64) arch=amd64 ;;
        aarch64|arm64) arch=arm64 ;;
        *) return 1 ;;
    esac
    ver=$(curl -fsSL --max-time 20 https://api.github.com/repos/caddyserver/caddy/releases/latest 2>/dev/null | grep -m1 '"tag_name"' | sed -E 's/.*"v?([0-9][^"]*)".*/\1/')
    [ -n "$ver" ] || return 1
    tgz=$(mktemp -d)
    if ! curl -fsSL --max-time 180 "https://github.com/caddyserver/caddy/releases/download/v${ver}/caddy_${ver}_linux_${arch}.tar.gz" | tar -xz -C "$tgz" 2>/dev/null; then
        rm -rf "$tgz"
        return 1
    fi
    if [ ! -f "$tgz/caddy" ]; then
        rm -rf "$tgz"
        return 1
    fi
    "${SUDO[@]}" install -m 0755 "$tgz/caddy" /usr/local/bin/caddy
    rm -rf "$tgz"
    command -v caddy >/dev/null 2>&1
}
# With Caddy in front, Next.js binds loopback on the internal port and the
# proxy owns the public 80/443. WEB_PORT remains the internal port; the
# mobile installer drives it as 80 for legacy direct mode only when
# RAYOMAND_NO_CADDY=1 is not set... in proxy mode the ask default is 3131.
PROXY_DOMAIN=$(printf '%s' "${RAYOMAND_DOMAIN:-}" | sed -E 's#^[a-zA-Z][a-zA-Z0-9+.-]*://##; s#/.*$##; s#^[^/@]*@##; s/\.$//' | tr '[:upper:]' '[:lower:]')
if [ -z "$PROXY_DOMAIN" ] && [ -n "${PUBLIC_ORIGIN:-}" ]; then
    PROXY_DOMAIN=$(printf '%s' "$PUBLIC_ORIGIN" | sed -E 's#^[a-zA-Z][a-zA-Z0-9+.-]*://##; s#/.*$##; s#^[^/@]*@##; s/\.$//' | tr '[:upper:]' '[:lower:]')
fi
if ! printf '%s' "$PROXY_DOMAIN" | grep -Eq '^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$' 2>/dev/null \
    || printf '%s' "$PROXY_DOMAIN" | grep -Eq '^[0-9]+(\.[0-9]+){3}$' 2>/dev/null; then
    PROXY_DOMAIN=""
fi
# No explicit domain: reuse a domain PUBLIC_ORIGIN already in .env.
if [ -z "$PROXY_DOMAIN" ] && [ -f .env ]; then
    _env_domain=$(env_get PUBLIC_ORIGIN .env | sed -E 's#^[a-zA-Z][a-zA-Z0-9+.-]*://##; s#/.*$##; s#^[^/@]*@##; s/\.$//' | tr '[:upper:]' '[:lower:]')
    if printf '%s' "$_env_domain" | grep -Eq '^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$' 2>/dev/null \
        && ! printf '%s' "$_env_domain" | grep -Eq '^[0-9]+(\.[0-9]+){3}$' 2>/dev/null; then
        PROXY_DOMAIN="$_env_domain"
    fi
fi
# Proxy mode needs Caddy on 80/443. When this server has no Caddy package
# anywhere and the official release binary cannot be downloaded either,
# proxy mode would strand the app on an internal port that nobody can reach:
# the installer would print a login link that answers nothing. Check before
# choosing the mode and degrade to direct HTTP on the public port instead.
if [ "${RAYOMAND_NO_CADDY:-0}" != "1" ]; then
    if ! command -v caddy >/dev/null 2>&1 && ! caddy_static_install >/dev/null 2>&1; then
        warn "Caddy cannot be installed on this server (no distro package and the release download failed)."
        warn "Continuing in direct HTTP mode on port 80 so the site stays reachable. Set RAYOMAND_NO_CADDY=1 to skip this check."
        RAYOMAND_NO_CADDY=1
        # A 3131 request is the mobile installer's internal port for proxy
        # mode; without a proxy it must become the public port.
        case "${WEB_PORT:-}" in ""|3131) WEB_PORT=80 ;; esac
    fi
fi

# Proxy mode (default): app on loopback 3131, Caddy on public 80/443.
# Direct mode (RAYOMAND_NO_CADDY=1): app on the asked WEB_PORT as before.
# An explicit WEB_PORT=80 with no domain and no opt-out keeps the historic
# direct-on-80 shape for operators who manage their own proxy.
if [ "${RAYOMAND_NO_CADDY:-0}" = "1" ]; then
    WEB_PORT=$(ask "Web port" "${WEB_PORT:-80}")
    PROXY_MODE=0
elif [ -n "$PROXY_DOMAIN" ]; then
    WEB_PORT=$(ask "Web port (internal, behind Caddy)" "${WEB_PORT:-3131}")
    PROXY_MODE=1
elif [ -n "${WEB_PORT:-}" ] && [ "$WEB_PORT" != "80" ]; then
    # An explicit non-80 port means the operator already runs (or wants) a
    # proxy in front; keep Caddy on 80/443 -> that internal port.
    WEB_PORT=$(ask "Web port (internal, behind Caddy)" "${WEB_PORT:-3131}")
    PROXY_MODE=1
elif [ -n "${WEB_PORT:-}" ] && [ "$WEB_PORT" = "80" ]; then
    # Explicit 80: historic direct mode unless Caddy was asked for.
    WEB_PORT=$(ask "Web port" "${WEB_PORT:-80}")
    PROXY_MODE=0
else
    # Nothing said at all: proxy mode on the internal port (IP-only HTTP
    # through Caddy on :80, HTTPS the moment a domain is configured).
    WEB_PORT=$(ask "Web port (internal, behind Caddy)" "${WEB_PORT:-3131}")
    PROXY_MODE=1
fi
case "$WEB_PORT" in *[!0-9]*) err "Web port must be a number from 1 to 65535."; exit 1 ;; esac
WEB_PORT=$((10#$WEB_PORT))
if [ "$WEB_PORT" -lt 1 ] || [ "$WEB_PORT" -gt 65535 ]; then err "Web port must be a number from 1 to 65535."; exit 1; fi
# ponytail: in proxy mode the app listens on the internal port only; a
# WEB_PORT of 80/443 would collide with Caddy. An explicit domain normally
# arrives with the requested (public) port, so keep the internal shape.
if [ "$PROXY_MODE" = 1 ] && { [ "$WEB_PORT" = 80 ] || [ "$WEB_PORT" = 443 ]; }; then
    warn "WEB_PORT=$WEB_PORT would collide with Caddy in proxy mode; using internal port 3131."
    WEB_PORT=3131
fi
check_port "$WEB_PORT" "web" && ok "Port $WEB_PORT is free"
if [ "$PROXY_MODE" = 1 ]; then
    check_port 80 "web (Caddy HTTP)" || warn "Port 80 is already in use. Caddy needs it for HTTP and certificate challenges; free it or set RAYOMAND_NO_CADDY=1."
    check_port 443 "web (Caddy HTTPS)" || warn "Port 443 is already in use. Caddy needs it for HTTPS; free it or set RAYOMAND_NO_CADDY=1."
fi
check_port 25 "SMTP inbound" || warn "Port 25 is already owned by another service. The site will still run; inbound mail stays with the existing server unless you intentionally move it."

echo
echo "${DIM}Checking outbound port 25 (needed to deliver mail to Gmail/Outlook)…${RESET}"
if command -v timeout >/dev/null 2>&1; then
    if timeout 8 bash -c "cat < /dev/null > /dev/tcp/gmail-smtp-in.l.google.com/25" 2>/dev/null; then
        ok "Outbound port 25 is open"
    else
        warn "Outbound port 25 looks blocked. Mail to external providers will fail until your host unblocks it."
        warn "Local mailboxes still receive internal mail. Ask your provider to enable port 25."
    fi
else
    warn "Cannot test port 25 automatically (timeout utility missing)."
fi

# ── 2. Environment ──────────────────────────────────────────────────────────
step "2/6  Creating configuration"

database_url="${DATABASE_URL:-}"
if [ -z "$database_url" ]; then
    database_url=$(env_get DATABASE_URL .env)
fi
case "$database_url" in *replace-with-a-long-random-password*) database_url="" ;; esac
if [ -z "$database_url" ]; then
    database_url=$(legacy_database_url .env)
fi
if [ -z "$database_url" ]; then
    database_url=$(ask "PostgreSQL DATABASE_URL" "")
fi
if [ -z "$database_url" ]; then
    err "DATABASE_URL is required."
    echo "  With sudo/root: ./scripts/provision-postgres.sh   (installs PostgreSQL and writes DATABASE_URL)"
    echo "  Or export DATABASE_URL=postgresql://user:password@host:5432/database"
    exit 1
fi

database_url_validate "$database_url" || exit 1
database_url="$CANONICAL_DATABASE_URL"

setup_token=$(env_get SETUP_TOKEN .env)
mail_secret=$(env_get MAIL_SESSION_SECRET .env)
two_factor_key=$(env_get TWO_FACTOR_KEY .env)
[ -n "$setup_token" ] || setup_token=$(node -e "console.log(require('crypto').randomBytes(32).toString('hex'))")
[ -n "$mail_secret" ] || mail_secret=$(node -e "console.log(require('crypto').randomBytes(32).toString('hex'))")
[ -n "$two_factor_key" ] || two_factor_key=$(node -e "console.log(require('crypto').randomBytes(32).toString('hex'))")

# PUBLIC_ORIGIN: https for a domain (never rewrite a preserved https origin
# back to http), http for IP-only installs. Compute the one to write:
# an already-preserved PUBLIC_ORIGIN wins verbatim; otherwise derive from
# the proxy domain, falling back to a loopback http origin for local runs.
public_origin=$(env_get PUBLIC_ORIGIN .env)
# A domain explicitly given this run upgrades a preserved http origin (e.g.
# an IP-only install being repaired with a domain) to https; otherwise a
# preserved origin wins verbatim.
if [ "$PROXY_MODE" = 1 ] && [ -n "$PROXY_DOMAIN" ]; then
    public_origin="https://$PROXY_DOMAIN"
fi
if [ -z "$public_origin" ]; then
    public_origin="http://127.0.0.1:$WEB_PORT"
fi
trusted_proxies=$(env_get RAYOMAND_TRUSTED_PROXIES .env)
[ -n "$trusted_proxies" ] || trusted_proxies="127.0.0.1/32"
env_entries=("DATABASE_URL=$database_url" "SETUP_TOKEN=$setup_token" "MAIL_SESSION_SECRET=$mail_secret" "TWO_FACTOR_KEY=$two_factor_key" "WEB_PORT=$WEB_PORT" "PUBLIC_ORIGIN=$public_origin" "RAYOMAND_TRUSTED_PROXIES=$trusted_proxies")
if [ -n "$PROXY_DOMAIN" ]; then
    env_entries+=("RAYOMAND_DOMAIN=$PROXY_DOMAIN")
fi
if ! env_write .env "${env_entries[@]}"; then
    err "Could not write .env"
    exit 1
fi
if [ "$(id -u)" -eq 0 ] && [ "$RUN_USER" != "root" ]; then
    chown "$RUN_USER:$RUN_GROUP" .env
fi
ok ".env ready: one DATABASE_URL, setup and webmail secrets, mode 600"
echo
echo "${BOLD}Your setup token (keep it private):${RESET}"
echo "  $setup_token"
echo "${DIM}It only creates the first owner; it is not a login token or a database password.${RESET}"

# ── 3. Dependencies + build ─────────────────────────────────────────────────
step "3/6  Installing dependencies"
if npm ci --no-audit --no-fund 2>/dev/null; then
    ok "Dependencies installed (npm ci)"
else
    npm install --no-audit --no-fund || { err "npm install failed"; exit 1; }
    ok "Dependencies installed (npm install)"
fi

step "4/6  Building the application"
if ! npm run build; then err "Build failed. Fix the error above and rerun ./install.sh"; exit 1; fi
ok "Build complete"

# ── 4b. MCP agent bridge ───────────────────────────────────────────────────
# Bundled by default so AI agents (Qoder, Claude, Codex, DeepSeek) can drive the
# CMS. Local agents run it over stdio; a Streamable HTTP service is optional.
MCP_SERVICE="rayomand-mcp"
if [ "$WITH_MCP" = 1 ]; then
    step "4b/6  Building the MCP agent bridge"
    if [ ! -f mcp/package.json ]; then
        warn "mcp/ package not found; skipping the MCP bridge."
    else
        (cd mcp && npm install --no-audit --no-fund >/dev/null 2>&1 || npm install --no-audit --no-fund) || warn "MCP dependency install had warnings"
        if (cd mcp && npm run build); then
            ok "MCP bridge built (rayomand-mcp)"
        else
            warn "MCP bridge build failed; agents can still use the CMS REST API."
        fi
        if [ "$YES" = 0 ] && [ "$(ask 'Install the MCP HTTP service on 127.0.0.1:8077?' "${MCP_HTTP:-no}")" != "no" ]; then
            MCP_HTTP_INSTALL=1
        else
            MCP_HTTP_INSTALL="${MCP_HTTP:-no}"
        fi
    fi
else
    ok "MCP bridge skipped (--no-mcp)"
fi

# ── 4. Database ─────────────────────────────────────────────────────────────
step "5/6  Preparing the database"
if node scripts/db-preflight.mjs; then
    ok "Database reachable; schema will migrate on first request"
else
    warn "The database is not reachable yet. Start PostgreSQL, then open the site to run migrations."
fi

# ── 5. Service ──────────────────────────────────────────────────────────────
step "6/6  Installing the service"
if ! command -v systemctl >/dev/null 2>&1; then
    warn "systemctl not found. Start the app with: npm start"
    echo
    web_display="http://localhost$([ "$WEB_PORT" = 80 ] || echo ":$WEB_PORT")"
    echo "${BOLD}Then open $web_display and paste your setup token."
    exit 0
fi

RUN_USER="${SUDO_USER:-$(id -un)}"
RUN_GROUP="$(id -gn "$RUN_USER" 2>/dev/null || id -gn)"
NODE_BIN="$(command -v node)"
if [ "$(id -u)" -eq 0 ] && [ "$RUN_USER" != "root" ]; then
    mkdir -p data/mail data/logs public/uploads public/downloads public/frontends .next/cache
    chown "$RUN_USER:$RUN_GROUP" .env
    chown -R "$RUN_USER:$RUN_GROUP" data public/uploads public/downloads public/frontends .next/cache
fi
# tsx is a JS CLI; invoke it through node so the unit does not depend on a
# shebang or a PATH that includes node_modules/.bin.
TSX_CLI="$APP_DIR/node_modules/tsx/dist/cli.mjs"
if [ ! -f "$TSX_CLI" ]; then
    warn "tsx CLI not found at $TSX_CLI; falling back to 'npm run serve'."
    EXEC_START="/usr/bin/env npm run serve"
else
    EXEC_START="$NODE_BIN $TSX_CLI scripts/serve.ts"
fi
"${SUDO[@]}" tee "/etc/systemd/system/$SERVICE_NAME.service" >/dev/null <<EOF
[Unit]
Description=Rayomand CMS (web + mail engine)
After=network.target postgresql.service
Wants=postgresql.service

[Service]
Type=simple
User=$RUN_USER
WorkingDirectory=$APP_DIR
Environment=NODE_ENV=production
Environment=PORT=$WEB_PORT
# Mail daemon binds privileged ports 25/143/110; grant just those capabilities.
AmbientCapabilities=CAP_NET_BIND_SERVICE
CapabilityBoundingSet=CAP_NET_BIND_SERVICE
ExecStart=$EXEC_START
Restart=on-failure
RestartSec=5
# Hardening: the mail daemon must not be able to do more than serve mail.
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=full
ProtectHome=read-only
ReadWritePaths=$APP_DIR

[Install]
WantedBy=multi-user.target
EOF

"${SUDO[@]}" systemctl daemon-reload
"${SUDO[@]}" systemctl enable "$SERVICE_NAME" >/dev/null 2>&1
"${SUDO[@]}" systemctl restart "$SERVICE_NAME"
sleep 2
if systemctl is-active --quiet "$SERVICE_NAME"; then
    ok "Service running"
else
    warn "Service did not start; check: sudo journalctl -u $SERVICE_NAME -n 50"
fi

# ── 5c. Blue-green update trigger ────────────────────────────────────────────
# Swapping releases needs root: rewriting the unit file and /etc/caddy and
# driving systemctl. rayomand.service stays non-root (NoNewPrivileges=true) and
# gets NO sudoers entry, so the app cannot escalate. Instead the app writes a
# request file into data/ and this root .path unit starts a root oneshot service
# that consumes it — a separate cgroup, so `systemctl stop rayomand` mid-swap
# cannot kill the updater.
"${SUDO[@]}" mkdir -p "$APP_DIR/data"
"${SUDO[@]}" tee "/etc/systemd/system/$UPDATE_SERVICE_UNIT" >/dev/null <<EOF
[Unit]
Description=Rayomand CMS blue-green update (root oneshot, request-file mode)
Documentation=file:$APP_DIR/scripts/blue-green-update.sh

[Service]
Type=oneshot
User=root
WorkingDirectory=$APP_DIR
Environment=RAYOMAND_UPDATE_APP_DIR=$APP_DIR
Environment=RAYOMAND_UPDATE_RUN_USER=$RUN_USER
Environment=RAYOMAND_UPDATE_RUN_GROUP=$RUN_GROUP
Environment=RAYOMAND_UPDATE_REQUEST_FILE=$APP_DIR/$UPDATE_REQUEST_REL
ExecStart=/bin/bash $APP_DIR/scripts/blue-green-update.sh --request-file $APP_DIR/$UPDATE_REQUEST_REL
# A half-finished swap must never be retried blindly.
Restart=no
TimeoutStartSec=3h

[Install]
WantedBy=multi-user.target
EOF

"${SUDO[@]}" tee "/etc/systemd/system/$UPDATE_PATH_UNIT" >/dev/null <<EOF
[Unit]
Description=Rayomand CMS blue-green update trigger (watches the request file)

[Path]
PathExists=$APP_DIR/$UPDATE_REQUEST_REL
Unit=$UPDATE_SERVICE_UNIT

[Install]
WantedBy=multi-user.target
EOF

"${SUDO[@]}" systemctl daemon-reload
# Enable and start the WATCHER only; the oneshot service stays idle until the
# app writes a request file.
if "${SUDO[@]}" systemctl enable --now "$UPDATE_PATH_UNIT" >/dev/null 2>&1; then
    ok "Blue-green update trigger active ($UPDATE_PATH_UNIT)"
else
    # Remove the watcher so the app falls back to direct spawn; a .path unit
    # left behind makes the updater queue request files nobody consumes.
    "${SUDO[@]}" rm -f "/etc/systemd/system/$UPDATE_PATH_UNIT" 2>/dev/null || true
    "${SUDO[@]}" systemctl daemon-reload >/dev/null 2>&1 || true
    warn "Could not enable $UPDATE_PATH_UNIT; in-app updates fall back to direct execution."
fi

# Optional Streamable HTTP bridge for remote agents, bound to localhost only.
if [ "${MCP_HTTP_INSTALL:-no}" = "1" ]; then
    MCP_NODE_BIN="$NODE_BIN"
    MCP_CLI="$APP_DIR/mcp/dist/index.js"
    "${SUDO[@]}" tee "/etc/systemd/system/$MCP_SERVICE.service" >/dev/null <<EOF
[Unit]
Description=Rayomand CMS MCP agent bridge (Streamable HTTP)
After=network.target $SERVICE_NAME.service

[Service]
Type=simple
User=$RUN_USER
WorkingDirectory=$APP_DIR/mcp
Environment=NODE_ENV=production
Environment=MCP_HOST=127.0.0.1
Environment=MCP_PORT=8077
Environment=RAYOMAND_URL=http://127.0.0.1:$WEB_PORT
ExecStart=$MCP_NODE_BIN $MCP_CLI --http --host 127.0.0.1 --port 8077
Restart=on-failure
RestartSec=5
NoNewPrivileges=true
PrivateTmp=true

[Install]
WantedBy=multi-user.target
EOF
    "${SUDO[@]}" systemctl daemon-reload
    "${SUDO[@]}" systemctl enable "$MCP_SERVICE" >/dev/null 2>&1
    "${SUDO[@]}" systemctl restart "$MCP_SERVICE"
    if systemctl is-active --quiet "$MCP_SERVICE"; then
        ok "MCP HTTP service running on http://127.0.0.1:8077/mcp"
    else
        warn "MCP HTTP service did not start; check: sudo journalctl -u $MCP_SERVICE -n 50"
    fi
fi

# ── 6b. Reverse proxy ───────────────────────────────────────────────────────
# With PROXY_MODE=1, Caddy owns public 80/443 and proxies to the app on
# loopback $WEB_PORT. RAYOMAND_NO_CADDY=1 (PROXY_MODE=0) keeps direct HTTP.
if [ "$PROXY_MODE" = 1 ]; then
    step "Installing the Caddy reverse proxy"
    if ! command -v caddy >/dev/null 2>&1; then
        if command -v apt-get >/dev/null 2>&1; then
            "${SUDO[@]}" env DEBIAN_FRONTEND=noninteractive apt-get update >/dev/null 2>&1 || true
            if ! "${SUDO[@]}" env DEBIAN_FRONTEND=noninteractive apt-get install -y caddy >/dev/null 2>&1; then
                warn "caddy is not in the distro repositories; using the official Caddy apt repo."
                "${SUDO[@]}" apt-get install -y debian-keyring debian-archive-keyring apt-transport-https curl >/dev/null 2>&1 || true
                curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' | "${SUDO[@]}" gpg --dearmor -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg || warn "Could not add the Caddy repo key."
                curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/deb.deb.txt' | "${SUDO[@]}" tee /etc/apt/sources.list.d/caddy-stable.list >/dev/null || warn "Could not add the Caddy repo."
                "${SUDO[@]}" env DEBIAN_FRONTEND=noninteractive apt-get update >/dev/null 2>&1 || true
                "${SUDO[@]}" env DEBIAN_FRONTEND=noninteractive apt-get install -y caddy >/dev/null 2>&1 || warn "Caddy install failed; the app still runs directly on port $WEB_PORT."
            fi
        elif command -v dnf >/dev/null 2>&1; then
            "${SUDO[@]}" dnf install -y caddy >/dev/null 2>&1 || warn "Caddy install failed; the app still runs directly on port $WEB_PORT."
        elif command -v yum >/dev/null 2>&1; then
            "${SUDO[@]}" yum install -y caddy >/dev/null 2>&1 || warn "Caddy install failed; the app still runs directly on port $WEB_PORT."
        elif command -v apk >/dev/null 2>&1; then
            "${SUDO[@]}" apk add --no-cache caddy >/dev/null 2>&1 || warn "Caddy install failed; the app still runs directly on port $WEB_PORT."
        else
            warn "No supported package manager found; install Caddy manually to enable the proxy."
        fi
    fi
    # Last resort: the official static binary. Blocked package mirrors are the
    # normal case on a sanctioned host, and GitHub releases still answer.
    if ! command -v caddy >/dev/null 2>&1 && caddy_static_install; then
        ok "Caddy installed from the official release binary"
    fi
    if command -v caddy >/dev/null 2>&1; then
        # A static binary ships no unit file, so provide the service the
        # distribution package would have installed — otherwise the enable and
        # reload below would have nothing to act on. This block must run
        # whenever caddy exists without a registered unit, not only inside the
        # install branch: the early Caddy probe above may already have placed
        # the binary on disk, which would otherwise skip the unit creation and
        # leave the app unreachable behind no proxy at all.
        if ! systemctl list-unit-files 2>/dev/null | grep -q '^caddy\.service'; then
            "${SUDO[@]}" sh -c 'printf "%s\n" "[Unit]" "Description=Caddy reverse proxy" "After=network-online.target" "" "[Service]" "Type=simple" "ExecStart=/usr/local/bin/caddy run --config /etc/caddy/Caddyfile --adapter caddyfile" "Restart=always" "RestartSec=5" "" "[Install]" "WantedBy=multi-user.target" > /etc/systemd/system/caddy.service'
            "${SUDO[@]}" systemctl daemon-reload
            ok "Caddy systemd unit installed"
        fi
        if [ -f scripts/configure-caddy.sh ]; then
            "${SUDO[@]}" bash scripts/configure-caddy.sh --domain "$PROXY_DOMAIN" --upstream "127.0.0.1:$WEB_PORT" --output /etc/caddy/Caddyfile --tls-dir /etc/rayomand/tls \
                && ok "Caddy configured for $public_origin" \
                || warn "Caddy configuration failed; the app still runs directly on port $WEB_PORT."
        else
            warn "scripts/configure-caddy.sh not found; skipping Caddy configuration."
        fi
        if command -v systemctl >/dev/null 2>&1; then
            "${SUDO[@]}" systemctl enable caddy >/dev/null 2>&1 || warn "Could not enable the caddy service."
            "${SUDO[@]}" systemctl reload-or-restart caddy >/dev/null 2>&1 || "${SUDO[@]}" systemctl restart caddy >/dev/null 2>&1 || warn "Caddy did not reload; check: sudo journalctl -u caddy -n 50"
            if systemctl is-active --quiet caddy; then
                ok "Caddy running"
            else
                warn "Caddy did not start; check: sudo journalctl -u caddy -n 50"
            fi
        fi
    else
        warn "Caddy is not installed; the app stays reachable directly on port $WEB_PORT."
    fi
fi

echo
echo "${BOLD}Done.${RESET}"
echo "  Site:        $public_origin"
echo "  Setup:       paste the setup token from .env"
echo "  Logs:        sudo journalctl -u $SERVICE_NAME -f"
if [ "$WITH_MCP" = 1 ] && [ -f mcp/dist/index.js ]; then
    echo "  MCP (stdio): node mcp/dist/index.js stdio   # add to your agent's config"
    echo "  MCP tokens:  open Studio -> Automation & MCP to create a scoped rma_ token"
fi
echo "  Stop:        sudo systemctl stop $SERVICE_NAME"
echo
echo "${DIM}Next: add your domain under Studio → Mail so the CMS can send email,${RESET}"
echo "${DIM}and point the MX/SPF/DKIM records as shown in that screen.${RESET}"
