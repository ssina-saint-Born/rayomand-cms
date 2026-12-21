#!/usr/bin/env bash
# Rayomand CMS — fully-automatic server install (used by the mobile app).
#
#   sudo ./scripts/auto-install.sh --host <public-ip-or-domain> [--port <web-port>]
#
# This is the non-interactive, one-shot installer the mobile app drives over
# SSH. It installs every prerequisite the CMS needs on a fresh Linux server:
#
#   1. Base tools: curl, git, sudo
#   2. Node.js 24 (if absent)
#   3. PostgreSQL 14+ (via provision-postgres.sh)  + writes DATABASE_URL
#   4. Redis (installed from the distro package)   + writes REDIS_URL
#   5. Builds the CMS and installs a systemd service
#   6. Prints the public login URL on success
#
# The operator never handles a database/Redis password: provision-postgres.sh
# and this script generate them on the server and write them to private .env.
# This script takes a --host so the login link is the owner's real address,
# not localhost.

set -euo pipefail
cd "$(dirname "$0")/.."

BOLD=$'\033[1m'; DIM=$'\033[2m'; RED=$'\033[31m'; GREEN=$'\033[32m'; YELLOW=$'\033[33m'; RESET=$'\033[0m'
ok()   { echo "${GREEN}✓${RESET} $*"; }
warn() { echo "${YELLOW}!${RESET} $*"; }
err()  { echo "${RED}✗${RESET} $*"; }
step() { echo; echo "${BOLD}$*${RESET}"; }

PUBLIC_HOST=""
WEB_PORT="3131"
for arg in "$@"; do
    case "$arg" in
        --host) shift; PUBLIC_HOST="${1:-}" ;;
        --host=*) PUBLIC_HOST="${arg#*=}" ;;
        --port) shift; WEB_PORT="${1:-3131}" ;;
        --port=*) WEB_PORT="${arg#*=}" ;;
    esac
done

if [ -z "$PUBLIC_HOST" ]; then
    err "--host is required (the server's public IP or domain)."
    exit 2
fi
case "$WEB_PORT" in *[!0-9]*) err "Web port must be a number."; exit 2 ;; esac

step "Rayomand auto-installer"
echo "  Public host: $PUBLIC_HOST"
echo "  Web port:    $WEB_PORT"

# ── root/sudo ────────────────────────────────────────────────────────────────
SUDO=()
if [ "$(id -u)" -ne 0 ]; then
    if ! command -v sudo >/dev/null 2>&1; then err "Run as root or install sudo."; exit 1; fi
    SUDO=(sudo)
fi

# ── 1. Base tools ─────────────────────────────────────────────────────────────
step "1/6  Base tools"
if command -v apt-get >/dev/null 2>&1; then
    "${SUDO[@]}" apt-get update -qq
    "${SUDO[@]}" env DEBIAN_FRONTEND=noninteractive apt-get install -y -qq curl git ca-certificates gnupg >/dev/null
elif command -v dnf >/dev/null 2>&1; then
    "${SUDO[@]}" dnf install -y -q curl git ca-certificates gnupg2 >/dev/null
elif command -v yum >/dev/null 2>&1; then
    "${SUDO[@]}" yum install -y -q curl git ca-certificates gnupg2 >/dev/null
elif command -v apk >/dev/null 2>&1; then
    "${SUDO[@]}" apk add --no-cache curl git ca-certificates gnupg >/dev/null
else
    err "No supported package manager (apt/dnf/yum/apk)."
    exit 1
fi
ok "Base tools installed"

# ── 2. Node.js 24 ─────────────────────────────────────────────────────────────
step "2/6  Node.js 24"
NODE_INSTALLED=0
if command -v node >/dev/null 2>&1; then
    MAJOR=$(node -p "process.versions.node.split('.')[0]")
    MINOR=$(node -p "process.versions.node.split('.')[1]")
    if [ "$MAJOR" -gt 24 ] || { [ "$MAJOR" -eq 24 ] && [ "$MINOR" -ge 15 ]; }; then
        NODE_INSTALLED=1
        ok "Node $(node -v) present"
    else
        warn "Node $(node -v) is too old; installing Node 24."
    fi
fi
if [ "$NODE_INSTALLED" -eq 0 ]; then
    if [ "$(id -u)" -eq 0 ]; then
        curl -fsSL https://deb.nodesource.com/setup_24.x | bash - >/dev/null 2>&1 \
            && "${SUDO[@]}" env DEBIAN_FRONTEND=noninteractive apt-get install -y -qq nodejs >/dev/null \
            || {
                # Fall back to the official prebuilt binaries if the repo route fails.
                NODE_TGZ="node-v24.15.0-linux-x64"
                curl -fsSL "https://nodejs.org/dist/v24.15.0/${NODE_TGZ}.tar.xz" -o /tmp/node.tar.xz
                tar -xJf /tmp/node.tar.xz -C /usr/local --strip-components=1
                rm -f /tmp/node.tar.xz
            }
    else
        # Non-root: NodeSource needs sudo; try it, else ask operator to install.
        curl -fsSL https://deb.nodesource.com/setup_24.x | "${SUDO[@]}" bash - >/dev/null 2>&1 \
            && "${SUDO[@]}" env DEBIAN_FRONTEND=noninteractive apt-get install -y -qq nodejs >/dev/null \
            || { err "Could not install Node 24 non-interactively. Install it, then rerun."; exit 1; }
    fi
    command -v node >/dev/null 2>&1 || { err "node binary missing after install."; exit 1; }
    ok "Node $(node -v) installed"
fi

# ── 3. PostgreSQL ─────────────────────────────────────────────────────────────
step "3/6  PostgreSQL"
"${SUDO[@]}" bash scripts/provision-postgres.sh || { err "PostgreSQL provisioning failed."; exit 1; }
ok "PostgreSQL ready (DATABASE_URL written)"

# ── 4. Redis ─────────────────────────────────────────────────────────────────
step "4/6  Redis"
REDIS_INSTALLED=0
if command -v redis-server >/dev/null 2>&1; then
    REDIS_INSTALLED=1
    ok "Redis server present"
else
    if command -v apt-get >/dev/null 2>&1; then
        "${SUDO[@]}" env DEBIAN_FRONTEND=noninteractive apt-get install -y -qq redis-server >/dev/null || true
    elif command -v dnf >/dev/null 2>&1; then
        "${SUDO[@]}" dnf install -y -q redis >/dev/null || true
    elif command -v yum >/dev/null 2>&1; then
        "${SUDO[@]}" yum install -y -q redis >/dev/null || true
    elif command -v apk >/dev/null 2>&1; then
        "${SUDO[@]}" apk add --no-cache redis >/dev/null || true
    else
        warn "No supported package manager for Redis; continuing without it."
    fi
    command -v redis-server >/dev/null 2>&1 && REDIS_INSTALLED=1 && ok "Redis installed"
fi
if [ "$REDIS_INSTALLED" -eq 1 ]; then
    # Start Redis: prefer the service manager, fall back to a daemonized process
    # on minimal hosts (containers) that have no systemd/init.
    "${SUDO[@]}" systemctl enable --now redis-server >/dev/null 2>&1 \
        || "${SUDO[@]}" systemctl enable --now redis >/dev/null 2>&1 \
        || "${SUDO[@]}" redis-server --daemonize yes >/dev/null 2>&1 \
        || true
    if redis-cli -h 127.0.0.1 ping 2>/dev/null | grep -q PONG; then
        echo "REDIS_URL=redis://127.0.0.1:6379" >> .env
        ok "REDIS_URL written"
    else
        warn "Redis installed but not answering on 127.0.0.1; REDIS_URL not written."
    fi
else
    warn "Redis unavailable; caching and distributed rate limiting are disabled."
fi

# ── 5. Build the CMS ─────────────────────────────────────────────────────────
step "5/6  Building the CMS"
if npm ci --no-audit --no-fund >/dev/null 2>&1; then
    ok "Dependencies installed (npm ci)"
else
    npm install --no-audit --no-fund >/dev/null || { err "npm install failed."; exit 1; }
    ok "Dependencies installed"
fi
npm run build >/dev/null || { err "Build failed."; exit 1; }
ok "Build complete"

# ── 5b. Public origin (for the login link and same-origin setup guard) ───────
PUBLIC_ORIGIN="http://${PUBLIC_HOST}:${WEB_PORT}"
env_write .env "PUBLIC_ORIGIN=$PUBLIC_ORIGIN" || true

# ── 6. systemd service ───────────────────────────────────────────────────────
step "6/6  Installing the service"
RUN_USER="${SUDO_USER:-$(id -un)}"
RUN_GROUP="$(id -gn "$RUN_USER" 2>/dev/null || id -gn)"
NODE_BIN="$(command -v node)"
TSX_CLI="$(pwd)/node_modules/tsx/dist/cli.mjs"
if [ "$(id -u)" -eq 0 ] && [ "$RUN_USER" != "root" ]; then
    mkdir -p data/mail data/logs public/uploads public/downloads public/frontends .next/cache
    chown "$RUN_USER:$RUN_GROUP" .env
    chown -R "$RUN_USER:$RUN_GROUP" data public/uploads public/downloads public/frontends .next/cache
fi

if ! command -v systemctl >/dev/null 2>&1; then
    err "systemctl not found; start the app with: (cd $(pwd) && npm run serve)"
    echo
    echo "${BOLD}Login URL: ${PUBLIC_ORIGIN}${RESET}"
    exit 0
fi

"${SUDO[@]}" tee /etc/systemd/system/rayomand.service >/dev/null <<EOF
[Unit]
Description=Rayomand CMS (web + mail engine)
After=network.target postgresql.service redis-server.service
Wants=postgresql.service redis-server.service

[Service]
Type=simple
User=$RUN_USER
WorkingDirectory=$(pwd)
Environment=NODE_ENV=production
Environment=PORT=$WEB_PORT
AmbientCapabilities=CAP_NET_BIND_SERVICE
CapabilityBoundingSet=CAP_NET_BIND_SERVICE
ExecStart=$NODE_BIN $TSX_CLI scripts/serve.ts
Restart=on-failure
RestartSec=5
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=full
ProtectHome=read-only
ReadWritePaths=$(pwd)

[Install]
WantedBy=multi-user.target
EOF
"${SUDO[@]}" systemctl daemon-reload
"${SUDO[@]}" systemctl enable rayomand >/dev/null 2>&1
"${SUDO[@]}" systemctl restart rayomand
sleep 3
if systemctl is-active --quiet rayomand; then
    ok "Service running"
else
    warn "Service did not start; check: sudo journalctl -u rayomand -n 50"
fi

# ── 6b. Blue-green update trigger ────────────────────────────────────────────
# Swapping releases needs root (rewriting /etc/systemd and /etc/caddy, driving
# systemctl) while rayomand.service stays non-root with NoNewPrivileges=true and
# no sudoers entry. The app writes data/system-update-request.json and this root
# .path unit starts a root oneshot service that consumes it — a separate cgroup,
# so `systemctl stop rayomand` mid-swap cannot kill the updater.
UPDATE_PATH_UNIT="rayomand-update.path"
UPDATE_SERVICE_UNIT="rayomand-update.service"
UPDATE_REQUEST_FILE="$(pwd)/data/system-update-request.json"
# Non-fatal: this runs after the site is already up, so a failure here must warn
# rather than abort an otherwise successful install.
mkdir -p "$(pwd)/data" || warn "Could not create $(pwd)/data"
"${SUDO[@]}" tee "/etc/systemd/system/$UPDATE_SERVICE_UNIT" >/dev/null <<EOF || warn "Could not write $UPDATE_SERVICE_UNIT"
[Unit]
Description=Rayomand CMS blue-green update (root oneshot, request-file mode)
Documentation=file:$(pwd)/scripts/blue-green-update.sh

[Service]
Type=oneshot
User=root
WorkingDirectory=$(pwd)
Environment=RAYOMAND_UPDATE_APP_DIR=$(pwd)
Environment=RAYOMAND_UPDATE_RUN_USER=$RUN_USER
Environment=RAYOMAND_UPDATE_RUN_GROUP=$RUN_GROUP
Environment=RAYOMAND_UPDATE_REQUEST_FILE=$UPDATE_REQUEST_FILE
ExecStart=/bin/bash $(pwd)/scripts/blue-green-update.sh --request-file $UPDATE_REQUEST_FILE
# A half-finished swap must never be retried blindly.
Restart=no
TimeoutStartSec=3h

[Install]
WantedBy=multi-user.target
EOF

"${SUDO[@]}" tee "/etc/systemd/system/$UPDATE_PATH_UNIT" >/dev/null <<EOF || warn "Could not write $UPDATE_PATH_UNIT"
[Unit]
Description=Rayomand CMS blue-green update trigger (watches the request file)

[Path]
PathExists=$UPDATE_REQUEST_FILE
Unit=$UPDATE_SERVICE_UNIT

[Install]
WantedBy=multi-user.target
EOF

"${SUDO[@]}" systemctl daemon-reload || warn "systemctl daemon-reload failed"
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

# ── Done ─────────────────────────────────────────────────────────────────────
echo
echo "${BOLD}✅ Install complete.${RESET}"
echo "  Site:   ${PUBLIC_ORIGIN}"
echo "  Login:  ${PUBLIC_ORIGIN}  → create your owner account with the SETUP_TOKEN from .env"
echo "  Setup token:  $(grep '^SETUP_TOKEN=' .env | cut -d= -f2-)"
echo "  Logs:   sudo journalctl -u rayomand -f"
echo
echo "Next: open the login URL, paste the setup token once to create the owner,"
echo "then add your mail domain under Studio → Mail if you want to send email."
