#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
source scripts/env-file.sh
env_file_reject_nul .env || exit 1

web_port=""
domain=""
while [ "$#" -gt 0 ]; do
    case "$1" in
        --web-port)
            [ "$#" -ge 2 ] || { echo "--web-port needs a value." >&2; exit 1; }
            web_port="$2"
            shift 2
            ;;
        --web-port=*) web_port="${1#*=}"; shift ;;
        --domain)
            [ "$#" -ge 2 ] || { echo "--domain needs a value." >&2; exit 1; }
            domain="$2"
            shift 2
            ;;
        --domain=*) domain="${1#*=}"; shift ;;
        *)
            echo "Unknown argument: $1" >&2
            exit 1
            ;;
    esac
done

# The Caddy generator normalizes (scheme/path/userinfo/case/trailing dot)
# and reduces anything that is not a DNS name to IP-only mode. Mirror that
# here so PUBLIC_ORIGIN, RAYOMAND_DOMAIN and the Caddyfile always agree.
domain=$(printf '%s' "$domain" | sed -E 's#^[a-zA-Z][a-zA-Z0-9+.-]*://##; s#/.*$##; s#^[^/@]*@##; s/\.$//' | tr '[:upper:]' '[:lower:]')
if ! printf '%s' "$domain" | grep -Eq '^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$' \
    || printf '%s' "$domain" | grep -Eq '^[0-9]+(\.[0-9]+){3}$'; then
    domain=""
fi
domain_explicit=0
[ -z "$domain" ] || domain_explicit=1

if [ -f .env ]; then
    database_url=$(env_get DATABASE_URL .env)
    if [ -z "$database_url" ]; then
        database_url=$(legacy_database_url .env postgres)
        if [ -z "$database_url" ]; then
            echo "DATABASE_URL is empty. Set it in .env before starting Docker." >&2
            exit 1
        fi
    fi
    case "$database_url" in
        *replace-with-a-long-random-password*)
            password=$(random_secret)
            database_url="postgresql://rayomand:$password@postgres:5432/rayomand"
            ;;
    esac
else
    password=$(random_secret)
    database_url="postgresql://rayomand:$password@postgres:5432/rayomand"
fi
database_url_validate "$database_url"
database_url="$CANONICAL_DATABASE_URL"

setup_token=$(env_get SETUP_TOKEN .env)
mail_secret=$(env_get MAIL_SESSION_SECRET .env)
two_factor_key=$(env_get TWO_FACTOR_KEY .env)
[ -n "$setup_token" ] || setup_token=$(random_secret)
[ -n "$mail_secret" ] || mail_secret=$(random_secret)
[ -n "$two_factor_key" ] || two_factor_key=$(random_secret)

# An explicit valid --domain updates PUBLIC_ORIGIN to match the new domain
# and regenerated Caddyfile (matching install.sh). Otherwise PUBLIC_ORIGIN is
# preserved exactly as the operator (or the mobile installer) wrote it — an
# https:// origin for a domain deployment must never be rewritten to http://.
# The scheme is only derived when the variable is absent: https for a domain,
# http for an IP-only install.
public_origin=$(env_get PUBLIC_ORIGIN .env)
if [ "$domain_explicit" = 1 ]; then
    public_origin="https://$domain"
elif [ -n "$public_origin" ] && [ -z "$domain" ]; then
    # Recover the domain from a preserved https origin so the Caddyfile
    # matches PUBLIC_ORIGIN (e.g. the mobile installer already wrote
    # https://<domain> and ./configure-docker.sh runs without flags).
    origin_host=$(printf '%s' "$public_origin" | sed -E 's#^[a-zA-Z][a-zA-Z0-9+.-]*://##; s#/.*$##; s#^[^/@]*@##; s/\.$//' | tr '[:upper:]' '[:lower:]')
    if printf '%s' "$origin_host" | grep -Eq '^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$' \
        && ! printf '%s' "$origin_host" | grep -Eq '^[0-9]+(\.[0-9]+){3}$'; then
        domain="$origin_host"
    fi
fi
if [ -z "$public_origin" ] && [ -n "$domain" ]; then
    public_origin="https://$domain"
fi
if [ -z "$domain" ]; then
    domain=$(env_get RAYOMAND_DOMAIN .env)
    if ! printf '%s' "$domain" | grep -Eq '^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$' \
        || printf '%s' "$domain" | grep -Eq '^[0-9]+(\.[0-9]+){3}$'; then
        domain=""
    fi
fi

# Defaults for the Caddy deployment. An operator-set proxy range (or a
# manually maintained PUBLIC_ORIGIN) always wins over these.
trusted_proxies=$(env_get RAYOMAND_TRUSTED_PROXIES .env)
[ -n "$trusted_proxies" ] || trusted_proxies="172.16.0.0/12"

legacy_web_port=$(env_get WEB_PORT .env)
[ -n "$web_port" ] || web_port="$legacy_web_port"
# WEB_PORT now records the *internal* app port (kept for tooling/debug);
# the public web ports are Caddy's fixed 80/443. Anything other than the
# canonical internal port is still validated as a port number.
internal_port="3131"
if [ -n "$web_port" ] && [ "$web_port" != "3131" ]; then
    case "$web_port" in *[!0-9]*) echo "Web port must be a number from 1 to 65535." >&2; exit 1 ;; esac
    web_port=$((10#$web_port))
    if [ "$web_port" -lt 1 ] || [ "$web_port" -gt 65535 ]; then
        echo "Web port must be a number from 1 to 65535." >&2
        exit 1
    fi
    internal_port="$web_port"
fi

entries=("DATABASE_URL=$database_url" "SETUP_TOKEN=$setup_token" "MAIL_SESSION_SECRET=$mail_secret" "TWO_FACTOR_KEY=$two_factor_key" "RAYOMAND_TRUSTED_PROXIES=$trusted_proxies")
[ -z "$public_origin" ] || entries+=("PUBLIC_ORIGIN=$public_origin")
[ -z "$domain" ] || entries+=("RAYOMAND_DOMAIN=$domain")
entries+=("WEB_PORT=$internal_port")
env_write .env "${entries[@]}"

# (Re)generate the Caddyfile for this deployment. With a domain, Caddy
# obtains/renews Let's Encrypt automatically (direct DNS, or a
# Cloudflare-proxied record with the zone on Full / Full (Strict)) —
# unless both custom files exist in /etc/rayomand/tls, which take
# precedence (e.g. Cloudflare Origin CA on restricted networks). Without
# a domain the site is plain HTTP on :80 for IP/LAN installs. A missing
# generator (partial checkout) never blocks the stack: the committed
# Caddyfile default is already the IP-only shape.
if [ -f scripts/configure-caddy.sh ]; then
    bash scripts/configure-caddy.sh --domain "$domain" --upstream "app:$internal_port" \
        --output Caddyfile --tls-dir /etc/rayomand/tls >/dev/null
fi

echo "Configuration ready. Database: one DATABASE_URL; legacy POSTGRES_* entries removed."
echo "Use this private SETUP_TOKEN on the first-run screen to create the owner:"
echo "  $setup_token"
