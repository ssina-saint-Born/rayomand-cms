#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
source scripts/env-file.sh
env_file_reject_nul .env || exit 1

database_url_probe() {
    local url="$1"
    if command -v psql >/dev/null 2>&1; then
        psql "$url" -X -w -v ON_ERROR_STOP=1 -tAc "SELECT 1" >/dev/null 2>&1
    elif command -v node >/dev/null 2>&1 && node -e "require.resolve('pg')" >/dev/null 2>&1; then
        DATABASE_URL="$url" node scripts/db-preflight.mjs >/dev/null 2>&1
    else
        echo "Install psql (or npm dependencies for db-preflight) to verify DATABASE_URL credentials." >&2
        return 1
    fi
}

if [ -n "${DATABASE_URL:-}" ]; then
    database_url_validate "$DATABASE_URL"
    configured_url="$CANONICAL_DATABASE_URL"
    if ! database_url_probe "$configured_url"; then
        echo "The supplied DATABASE_URL failed its PostgreSQL authentication/SELECT 1 check; leaving it unchanged." >&2
        exit 1
    fi
    echo "DATABASE_URL authenticated successfully; leaving PostgreSQL unchanged."
    exit 0
fi
configured_url=$(env_get DATABASE_URL .env)
case "$configured_url" in *replace-with-a-long-random-password*) configured_url="" ;; esac
if [ -n "$configured_url" ]; then
    database_url_validate "$configured_url"
    configured_url="$CANONICAL_DATABASE_URL"
    if ! database_url_probe "$configured_url"; then
        echo "Existing DATABASE_URL failed its PostgreSQL authentication/SELECT 1 check; leaving the database and .env unchanged." >&2
        exit 1
    fi
    echo "DATABASE_URL authenticated successfully; leaving the database unchanged."
    exit 0
fi

SUDO=()
if [ "$(id -u)" -ne 0 ]; then
    if ! command -v sudo >/dev/null 2>&1; then
        echo "Run as root or install sudo to provision PostgreSQL." >&2
        exit 1
    fi
    SUDO=(sudo)
fi

postgres_psql() {
    run_as_postgres psql "$@"
}

# Start PostgreSQL: prefer the service manager; fall back to starting the
# cluster directly on hosts without systemd (containers, minimal images).
start_postgres() {
    if command -v systemctl >/dev/null 2>&1; then
        "${SUDO[@]}" systemctl enable --now postgresql >/dev/null 2>&1 && return 0
    fi
    if command -v pg_ctlcluster >/dev/null 2>&1; then
        for v in $(ls /etc/postgresql 2>/dev/null); do
            for c in $(ls /etc/postgresql/"$v" 2>/dev/null); do
                "${SUDO[@]}" pg_ctlcluster "$v" "$c" start >/dev/null 2>&1 || true
            done
        done
    fi
    if command -v pg_ctl >/dev/null 2>&1 && [ -d /var/lib/postgresql/data ]; then
        "${SUDO[@]}" install -d -o postgres -g postgres /var/run/postgresql >/dev/null 2>&1 || true
        "${SUDO[@]}" su -s /bin/sh postgres -c "pg_ctl -D /var/lib/postgresql/data -l /tmp/pg.log start" >/dev/null 2>&1 || true
    fi
    if command -v rc-service >/dev/null 2>&1; then
        "${SUDO[@]}" rc-service postgresql start >/dev/null 2>&1 || true
    fi
    return 0
}

run_as_postgres() {
    if [ "$(id -u)" -eq 0 ]; then
        if command -v runuser >/dev/null 2>&1; then
            runuser -u postgres -- "$@"
        elif command -v su-exec >/dev/null 2>&1; then
            su-exec postgres "$@"
        else
            su -s /bin/sh postgres -c '"$@"' sh "$@"
        fi
    else
        sudo -u postgres "$@"
    fi
}

# Probe an existing local server before installing packages. A listening server
# with broken administrative credentials is an error, not permission to replace
# or reconfigure it.
local_server_present=0
local_admin_ready=0
local_server_major=""
if command -v pg_isready >/dev/null 2>&1 && pg_isready -q; then
    local_server_present=1
fi
if command -v psql >/dev/null 2>&1 && postgres_psql -X -w -v ON_ERROR_STOP=1 -tAc "SELECT 1" >/dev/null 2>&1; then
    local_server_present=1
    local_admin_ready=1
    local_server_major=$(postgres_psql -X -w -v ON_ERROR_STOP=1 -tAc "SHOW server_version" 2>/dev/null | grep -oE '^[0-9]+' | head -1)
fi
if [ "$local_server_present" -eq 1 ] && [ "$local_admin_ready" -eq 0 ]; then
    echo "A local PostgreSQL server is present, but its health/administrative credential check failed." >&2
    echo "Repair access or set a working DATABASE_URL; no packages or database settings were changed." >&2
    exit 1
fi
# A running server the CMS can use (14+) is left untouched — it may hold the
# operator's data. A running server that is too old (an earlier partial
# install left PostgreSQL 12 on 5432) is not usable and is replaced instead.
if [ "$local_admin_ready" -eq 1 ] && [ "${local_server_major:-0}" -lt 14 ]; then
    echo "A local PostgreSQL $local_server_major is running but the CMS needs 14+; replacing it." >&2
    local_admin_ready=0
fi

# Install a PostgreSQL the CMS can use (14+) from the distro repository, or
# from the PGDG repository when the distro is older than that (Ubuntu 20.04
# ships 12, Debian 11 ships 13). The PGDG build is the standard way to get a
# supported major on those releases; a fallback to the distro packages keeps
# the old, clearer "upgrade PostgreSQL" error when the network is unavailable.
install_postgresql_apt() {
    "${SUDO[@]}" apt-get update
    local candidate major codename=""
    candidate=$(apt-cache policy postgresql 2>/dev/null | sed -n 's/^[[:space:]]*Candidate:[[:space:]]*//p' | head -1)
    major="${candidate%%+*}"
    if [[ "$major" =~ ^[0-9]+$ ]] && [ "$major" -ge 14 ]; then
        "${SUDO[@]}" env DEBIAN_FRONTEND=noninteractive apt-get install -y postgresql postgresql-contrib
        return 0
    fi
    codename=$(. /etc/os-release 2>/dev/null && printf '%s' "${VERSION_CODENAME:-}")
    [ -n "$codename" ] || codename=$(lsb_release -cs 2>/dev/null || true)
    command -v curl >/dev/null 2>&1 || "${SUDO[@]}" env DEBIAN_FRONTEND=noninteractive apt-get install -y curl ca-certificates
    if [ -n "$codename" ] && command -v curl >/dev/null 2>&1 \
        && "${SUDO[@]}" sh -c "echo 'deb http://apt.postgresql.org/pub/repos/apt ${codename}-pgdg main' > /etc/apt/sources.list.d/pgdg.list" \
        && curl -fsSL https://www.postgresql.org/media/keys/ACCC4CF8.asc | "${SUDO[@]}" tee /etc/apt/trusted.gpg.d/pgdg.asc >/dev/null; then
        # PGDG drops end-of-life distros (Ubuntu 20.04's focal is gone), so the
        # repository we just added may have no Release file at all. A broken
        # source poisons every later apt-get update on the host, so it is
        # removed and the distro packages are used instead.
        if ! "${SUDO[@]}" apt-get update 2>/dev/null; then
            "${SUDO[@]}" rm -f /etc/apt/sources.list.d/pgdg.list /etc/apt/trusted.gpg.d/pgdg.asc
            "${SUDO[@]}" apt-get update
            "${SUDO[@]}" env DEBIAN_FRONTEND=noninteractive apt-get install -y postgresql postgresql-contrib
            return 0
        fi
        "${SUDO[@]}" env DEBIAN_FRONTEND=noninteractive apt-get install -y postgresql-16 postgresql-contrib-16 || {
            "${SUDO[@]}" rm -f /etc/apt/sources.list.d/pgdg.list /etc/apt/trusted.gpg.d/pgdg.asc
            "${SUDO[@]}" env DEBIAN_FRONTEND=noninteractive apt-get install -y postgresql postgresql-contrib
            return 0
        }
        # Older clusters keep their configured port even when stopped, so the
        # modern cluster would land on 5433 and the health probe below would
        # still find the old server. Stop and disable anything older and hand
        # port 5432 to the modern major.
        local v c
        for v in $(ls /etc/postgresql 2>/dev/null); do
            [ "$v" = "16" ] && continue
            for c in $(ls /etc/postgresql/"$v" 2>/dev/null); do
                "${SUDO[@]}" pg_ctlcluster "$v" "$c" stop >/dev/null 2>&1 || true
                "${SUDO[@]}" systemctl disable postgresql@"$v"-"$c" >/dev/null 2>&1 || true
            done
        done
        "${SUDO[@]}" pg_conftool 16 main set port 5432 >/dev/null 2>&1 || true
        return 0
    fi
    "${SUDO[@]}" env DEBIAN_FRONTEND=noninteractive apt-get install -y postgresql postgresql-contrib
}

# Build PostgreSQL from the official source tarball. This is the last resort
# for hosts no package repository can serve: Ubuntu 20.04 ships PostgreSQL 12,
# PGDG no longer publishes for the end-of-life focal release, and some hosts
# cannot reach Docker's image registry at all. ftp.postgresql.org serves the
# official source, and the CMS only needs a local server on 127.0.0.1.
build_postgres_from_source() {
    local version url tarball data_dir needs_build=1
    version=$(curl -fsSL https://ftp.postgresql.org/pub/source/ 2>/dev/null | grep -oE 'v16\.[0-9]+' | sort -V | tail -1)
    [ -n "$version" ] || version="v16.8"
    version="${version#v}"
    # A previous run may already have built this major: the binaries are
    # reusable, only the cluster start below still has to happen.
    if [ -x "/usr/local/pgsql-$version/bin/postgres" ]; then
        needs_build=0
    elif ! command -v apt-get >/dev/null 2>&1; then
        echo "Cannot build PostgreSQL from source on this system (no apt-get for the build dependencies)." >&2
        return 1
    fi
    if [ "$needs_build" -eq 1 ]; then
    echo "Building PostgreSQL $version from source; this takes a few minutes." >&2
    "${SUDO[@]}" apt-get install -y build-essential bison flex libreadline-dev zlib1g-dev >/dev/null 2>&1 || {
        echo "Could not install the compiler toolchain for the PostgreSQL source build." >&2
        return 1
    }
    url="https://ftp.postgresql.org/pub/source/v$version/postgresql-$version.tar.gz"
    tarball="/tmp/postgresql-$version.tar.gz"
    curl -fsSL "$url" -o "$tarball" || { echo "Downloading PostgreSQL $version failed." >&2; return 1; }
    "${SUDO[@]}" rm -rf "/tmp/postgresql-$version-src"
    "${SUDO[@]}" mkdir -p "/tmp/postgresql-$version-src"
    "${SUDO[@]}" tar -xzf "$tarball" -C "/tmp/postgresql-$version-src"
    ( cd "/tmp/postgresql-$version-src/postgresql-$version" \
        && ./configure --prefix="/usr/local/pgsql-$version" --without-icu --without-openssl >/dev/null \
        && make -j"$(nproc)" >/dev/null \
        && "${SUDO[@]}" make install >/dev/null ) || {
        echo "The PostgreSQL source build failed." >&2
        return 1
    }
    fi
    if ! id postgres >/dev/null 2>&1; then
        "${SUDO[@]}" useradd -r -m -d "/usr/local/pgsql-$version" postgres
    fi
    data_dir="/var/lib/pgsql-$version/data"
    "${SUDO[@]}" mkdir -p "$data_dir"
    "${SUDO[@]}" chown -R postgres:postgres "$data_dir" "/usr/local/pgsql-$version"
    if [ ! -f "$data_dir/PG_VERSION" ]; then
        run_as_postgres "/usr/local/pgsql-$version/bin/initdb" -D "$data_dir" -U postgres -A trust >/dev/null || return 1
    fi
    # Retire older distro clusters BEFORE starting: an apt install starts its
    # own cluster on 5432, and the freshly built server cannot bind the port
    # while it runs.
    local v c
    for v in $(ls /etc/postgresql 2>/dev/null); do
        for c in $(ls /etc/postgresql/"$v" 2>/dev/null); do
            "${SUDO[@]}" pg_ctlcluster "$v" "$c" stop >/dev/null 2>&1 || true
            "${SUDO[@]}" systemctl disable postgresql@"$v"-"$c" >/dev/null 2>&1 || true
        done
    done
    run_as_postgres "/usr/local/pgsql-$version/bin/pg_ctl" -D "$data_dir" -l "/tmp/pgsql-$version.log" -w start >/dev/null || {
        cat "/tmp/pgsql-$version.log" >&2 2>/dev/null || true
        return 1
    }
    "${SUDO[@]}" ln -sf "/usr/local/pgsql-$version/bin/psql" "/usr/local/bin/psql" 2>/dev/null || true
    return 0
}

if [ "$local_admin_ready" -eq 0 ]; then
    if command -v apt-get >/dev/null 2>&1; then
        install_postgresql_apt
        # The apt path runs even on distros whose packages are too old (12);
        # the version guard below decides whether the source build is needed.
        if ! postgres_psql -X -w -v ON_ERROR_STOP=1 -tAc "SELECT 1" >/dev/null 2>&1 \
            || [ "$(postgres_psql -X -w -v ON_ERROR_STOP=1 -tAc "SHOW server_version" 2>/dev/null | grep -oE '^[0-9]+' | head -1)" -lt 14 ]; then
            build_postgres_from_source || true
        fi
        start_postgres
    elif command -v dnf >/dev/null 2>&1; then
        "${SUDO[@]}" dnf install -y postgresql-server postgresql-contrib
        if [ ! -f /var/lib/pgsql/data/PG_VERSION ]; then "${SUDO[@]}" postgresql-setup --initdb; fi
        start_postgres
    elif command -v yum >/dev/null 2>&1; then
        "${SUDO[@]}" yum install -y postgresql-server postgresql-contrib
        if [ ! -f /var/lib/pgsql/data/PG_VERSION ]; then "${SUDO[@]}" postgresql-setup --initdb; fi
        start_postgres
    elif command -v apk >/dev/null 2>&1; then
        "${SUDO[@]}" apk add --no-cache postgresql postgresql-contrib su-exec
        if [ ! -f /var/lib/postgresql/data/PG_VERSION ]; then run_as_postgres initdb -D /var/lib/postgresql/data; fi
        "${SUDO[@]}" rc-update add postgresql default
        "${SUDO[@]}" rc-service postgresql start
    else
        echo "Supported package managers: apt, dnf, yum, apk. Install PostgreSQL 14+ manually and set DATABASE_URL." >&2
        exit 1
    fi
fi

for attempt in $(seq 1 30); do
    if postgres_psql -X -w -v ON_ERROR_STOP=1 -tAc "SELECT 1" >/dev/null 2>&1; then break; fi
    [ "$attempt" -lt 30 ] || { echo "PostgreSQL did not become healthy or administrative authentication failed." >&2; exit 1; }
    sleep 1
done

database_port=$(postgres_psql -X -w -v ON_ERROR_STOP=1 -tAc "SHOW port")
database_version=$(postgres_psql -X -w -v ON_ERROR_STOP=1 -tAc "SHOW server_version")
if ! [[ "$database_port" =~ ^[0-9]+$ ]] || [ "$database_port" -lt 1 ] || [ "$database_port" -gt 65535 ]; then
    echo "PostgreSQL returned an invalid server port; refusing to write DATABASE_URL." >&2
    exit 1
fi
if ! [[ "$database_version" =~ ^[0-9]+ ]]; then
    echo "Could not determine the PostgreSQL server version; refusing to continue." >&2
    exit 1
fi
database_major="${database_version%%.*}"
if [ "$database_major" -lt 14 ]; then
    echo "PostgreSQL 14 or newer is required; installed server is $database_version." >&2
    echo "Upgrade PostgreSQL, then rerun this script." >&2
    exit 1
fi
password=$(random_secret)
postgres_psql -X -v ON_ERROR_STOP=1 <<SQL
\set db_user 'rayomand'
\set db_password '$password'
SELECT format('CREATE ROLE %I LOGIN PASSWORD %L', :'db_user', :'db_password')
WHERE NOT EXISTS (SELECT FROM pg_roles WHERE rolname = :'db_user')
\gexec
SELECT format('ALTER ROLE %I WITH LOGIN PASSWORD %L', :'db_user', :'db_password')
\gexec
SELECT format('CREATE DATABASE %I OWNER %I', 'rayomand', :'db_user')
WHERE NOT EXISTS (SELECT FROM pg_database WHERE datname = 'rayomand')
\gexec
SQL

candidate_url="postgresql://rayomand:$password@127.0.0.1:$database_port/rayomand"
database_url_validate "$candidate_url"
candidate_url="$CANONICAL_DATABASE_URL"
if ! database_url_probe "$candidate_url"; then
    echo "The new rayomand role/database failed its authentication/SELECT 1 check; .env was not changed." >&2
    exit 1
fi

setup_token=$(env_get SETUP_TOKEN .env)
mail_secret=$(env_get MAIL_SESSION_SECRET .env)
two_factor_key=$(env_get TWO_FACTOR_KEY .env)
[ -n "$setup_token" ] || setup_token=$(random_secret)
[ -n "$mail_secret" ] || mail_secret=$(random_secret)
[ -n "$two_factor_key" ] || two_factor_key=$(random_secret)
env_write .env \
    "DATABASE_URL=$candidate_url" \
    "SETUP_TOKEN=$setup_token" \
    "MAIL_SESSION_SECRET=$mail_secret" \
    "TWO_FACTOR_KEY=$two_factor_key"
echo "PostgreSQL $database_version is ready and authenticated. DATABASE_URL was written to private .env."
