#!/usr/bin/env bash

DECODED_ENV_VALUE=""

env_decode_double() {
    local input="$1" output="" char next i
    for ((i = 0; i < ${#input}; i++)); do
        char="${input:i:1}"
        if [ "$char" = "\\" ] && [ "$((i + 1))" -lt "${#input}" ]; then
            next="${input:i+1:1}"
            case "$next" in
                n) output+=$'\n' ;;
                r) output+=$'\r' ;;
                t) output+=$'\t' ;;
                *) output+="$next" ;;
            esac
            ((i += 1))
        elif [ "$char" = '$' ] && [ "${input:i+1:1}" = '$' ]; then
            output+='$'
            ((i += 1))
        else
            output+="$char"
        fi
    done
    DECODED_ENV_VALUE="$output"
}

env_decode_single() {
    DECODED_ENV_VALUE="${1//\\\'/\'}"
    DECODED_ENV_VALUE="${DECODED_ENV_VALUE//\\\\/\\}"
}

env_get() {
    local key="$1" file="${2:-.env}" line value
    [ -f "$file" ] || return 0
    while IFS= read -r line || [ -n "$line" ]; do
        line="${line%$'\r'}"
        case "$line" in
            "$key="*)
                value="${line#*=}"
                if [ "${#value}" -ge 2 ] && [[ "${value:0:1}" == "\"" || "${value:0:1}" == "'" ]] && [[ "${value: -1}" == "${value:0:1}" ]]; then
                    value="${value:1:${#value}-2}"
                    if [[ "${line#*=}" == \"* ]]; then
                        env_decode_double "$value"
                    else
                        env_decode_single "$value"
                    fi
                    value="$DECODED_ENV_VALUE"
                fi
                printf '%s' "$value"
                return 0
                ;;
        esac
    done < "$file"
}

random_secret() {
    if command -v openssl >/dev/null 2>&1; then
        openssl rand -hex 32
    else
        od -An -N32 -tx1 /dev/urandom | tr -d ' \n'
    fi
}

urlencode() {
    local LC_ALL=C text="$1" output="" char hex i
    for ((i = 0; i < ${#text}; i++)); do
        char="${text:i:1}"
        case "$char" in
            [a-zA-Z0-9.~_-]) output+="$char" ;;
            *) printf -v hex '%02X' "'$char"; output+="%$hex" ;;
        esac
    done
    printf '%s' "$output"
}

env_validate_single_line() {
    local label="$1" value="$2"
    case "$value" in
        *$'\r'*|*$'\n'*) echo "$label must not contain CR or LF characters." >&2; return 1 ;;
    esac
}

env_file_reject_nul() {
    local file="$1" ignored
    [ -f "$file" ] || return 0
    # Bash variables cannot retain NUL; read -d '' lets us detect the byte before
    # a normal line read can silently discard it.
    if IFS= read -r -d '' ignored < "$file"; then
        echo "Environment file $file must not contain NUL bytes." >&2
        return 1
    fi
}

env_serialize() {
    local value="$1" escaped dollar='$$'
    env_validate_single_line "Environment value" "$value" || return 1
    escaped="${value//\\/\\\\}"
    escaped="${escaped//\"/\\\"}"
    escaped="${escaped//\$/$dollar}"
    printf '"%s"' "$escaped"
}

env_write() {
    local file="$1" entry key line managed tmp serialized
    shift
    env_file_reject_nul "$file" || return 1
    local -a entries=("$@") rendered=()
    for entry in "${entries[@]}"; do
        key="${entry%%=*}"
        if ! [[ "$key" =~ ^[A-Za-z_][A-Za-z0-9_]*$ ]]; then
            echo "Invalid environment key: $key" >&2
            return 1
        fi
        serialized=$(env_serialize "${entry#*=}") || return 1
        rendered+=("$key=$serialized")
    done
    tmp=$(mktemp "${file}.tmp.XXXXXX") || return 1
    if [ -f "$file" ]; then
        while IFS= read -r line || [ -n "$line" ]; do
            key="${line%%=*}"
            managed=0
            for entry in "${rendered[@]}"; do
                if [ "$key" = "${entry%%=*}" ]; then managed=1; break; fi
            done
            case "$key" in POSTGRES_DB|POSTGRES_USER|POSTGRES_PASSWORD|POSTGRES_PORT) managed=1 ;; esac
            if [ "$managed" = 0 ]; then printf '%s\n' "$line" >> "$tmp"; fi
        done < "$file"
    fi
    for entry in "${rendered[@]}"; do printf '%s\n' "$entry" >> "$tmp"; done
    chmod 600 "$tmp" || { rm -f "$tmp"; return 1; }
    mv -f "$tmp" "$file"
}

DECODED_URL_VALUE=""

percent_decode() {
    local input="$1" output="" char hex code byte i
    for ((i = 0; i < ${#input}; i++)); do
        char="${input:i:1}"
        if [ "$char" = "%" ]; then
            if [ "$((i + 2))" -ge "${#input}" ]; then return 1; fi
            hex="${input:i+1:2}"
            case "$hex" in *[!0-9A-Fa-f]*) return 1 ;; esac
            code=$((16#$hex))
            [ "$code" -ne 0 ] || return 1
            printf -v byte '%b' "\\x$hex"
            output+="$byte"
            ((i += 2))
        else
            output+="$char"
        fi
    done
    case "$output" in *$'\r'*|*$'\n'*) return 1 ;; esac
    DECODED_URL_VALUE="$output"
}

CANONICAL_DATABASE_URL=""

database_url_validate() {
    local value="$1" lower rest authority userinfo hostport path_part query=""
    local user password database host port="" port_text query_prefix="" char encoded
    case "$value" in *$'\r'*|*$'\n'*) echo "DATABASE_URL must not contain CR or LF characters." >&2; return 1 ;; esac
    case "$value" in *'#'*) echo "DATABASE_URL must not contain a URL fragment." >&2; return 1 ;; esac
    lower="${value,,}"
    case "$lower" in
        postgresql://*) rest="${value:13}" ;;
        postgres://*) rest="${value:11}" ;;
        *) echo "DATABASE_URL must use postgresql:// or postgres://." >&2; return 1 ;;
    esac
    case "$rest" in *\?*) path_part="${rest%%\?*}"; query="${rest#*\?}" ;; *) path_part="$rest" ;; esac
    case "$path_part" in */*) ;; *) echo "DATABASE_URL must include a database name." >&2; return 1 ;; esac
    authority="${path_part%%/*}"
    database="${path_part#*/}"
    case "$database" in */*) echo "DATABASE_URL must name exactly one database." >&2; return 1 ;; esac
    case "$authority" in *@*) userinfo="${authority%@*}"; hostport="${authority##*@}" ;; *) echo "DATABASE_URL must include username and password credentials." >&2; return 1 ;; esac
    case "$userinfo" in *:*) user="${userinfo%%:*}"; password="${userinfo#*:}" ;; *) echo "DATABASE_URL must include username and password credentials." >&2; return 1 ;; esac
    [ -n "$user" ] && [ -n "$password" ] && [ -n "$database" ] || { echo "DATABASE_URL credentials and database name must be non-empty." >&2; return 1; }
    percent_decode "$user" || { echo "DATABASE_URL has invalid percent-encoding or line breaks in username." >&2; return 1; }
    user="$DECODED_URL_VALUE"
    percent_decode "$password" || { echo "DATABASE_URL has invalid percent-encoding or line breaks in password." >&2; return 1; }
    password="$DECODED_URL_VALUE"
    percent_decode "$database" || { echo "DATABASE_URL has invalid percent-encoding or line breaks in database name." >&2; return 1; }
    database="$DECODED_URL_VALUE"
    case "$database" in */*) echo "DATABASE_URL must name exactly one database." >&2; return 1 ;; esac

    if [[ "$hostport" == \[* ]]; then
        if ! [[ "$hostport" =~ ^(\[[0-9A-Fa-f:.%_-]+\])(:([0-9]+))?$ ]]; then
            echo "DATABASE_URL has an invalid host or port." >&2; return 1
        fi
        host="${BASH_REMATCH[1]}"
        port="${BASH_REMATCH[3]:-}"
    else
        if ! [[ "$hostport" =~ ^([A-Za-z0-9_.-]+)(:([0-9]+))?$ ]]; then
            echo "DATABASE_URL has an invalid host or port." >&2; return 1
        fi
        host="${BASH_REMATCH[1],,}"
        port="${BASH_REMATCH[3]:-}"
    fi
    if [ -n "$port" ]; then
        while [[ "$port" == 0* ]]; do port="${port#0}"; done
        port="${port:-0}"
        if [ "${#port}" -gt 5 ] || [ "$port" -lt 1 ] || [ "$port" -gt 65535 ]; then
            echo "DATABASE_URL has an invalid port." >&2; return 1
        fi
        port_text=":$port"
    fi
    if [ -n "$query" ]; then
        for char in '\' '"' "'" '$'; do
            case "$char" in \\) encoded="%5C" ;; \") encoded="%22" ;; \') encoded="%27" ;; \$) encoded="%24" ;; esac
            query="${query//"$char"/$encoded}"
        done
        query_prefix="?$query"
    fi
    CANONICAL_DATABASE_URL="postgresql://$(urlencode "$user"):$(urlencode "$password")@${host}${port_text}/$(urlencode "$database")${query_prefix}"
}

legacy_database_url() {
    local file="${1:-.env}" host="${2:-127.0.0.1}" user password database port
    user=$(env_get POSTGRES_USER "$file")
    password=$(env_get POSTGRES_PASSWORD "$file")
    database=$(env_get POSTGRES_DB "$file")
    port=$(env_get POSTGRES_PORT "$file")
    port="${port:-5432}"
    [ -n "$password" ] || return 0
    case "$port" in *[!0-9]*) port="5432" ;; esac
    printf 'postgresql://%s:%s@%s:%s/%s' "$(urlencode "${user:-rayomand}")" "$(urlencode "$password")" "$host" "$port" "$(urlencode "${database:-rayomand}")"
}
