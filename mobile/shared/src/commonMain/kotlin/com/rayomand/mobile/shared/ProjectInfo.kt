package com.rayomand.mobile.shared

/**
 * ProjectInfo: the single source of truth for where the CMS source lives, and
 * the generator for the one-shot remote install script the app drives over SSH.
 *
 * The repo URL is hard-coded here so the mobile app always installs the official
 * Rayomand CMS repository regardless of which build or fork the phone shipped.
 */
object ProjectInfo {
    const val REPO_WEB = "https://github.com/ssina-saint-Born/rayomand-cms"
    const val REPO_HTTPS = "https://github.com/ssina-saint-Born/rayomand-cms.git"
    const val APP_VERSION = "1.3.0"

    private val sshUserPattern = Regex("[A-Za-z0-9_][A-Za-z0-9._-]*")
    private val hostPattern = Regex("[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?\\.?")
    private val ipv6Pattern = Regex("\\[[0-9A-Fa-f:.]+\\]")
    private const val PLACEHOLDER_HOST = "<your-server-ip>"

    private fun shellQuote(value: String): String = "'" + value.replace("'", "'\"'\"'") + "'"

    fun isValidPort(value: String): Boolean = value.toIntOrNull() in 1..65535
    fun isValidSshUser(value: String): Boolean = sshUserPattern.matches(value)
    fun isValidHost(value: String): Boolean = hostPattern.matches(value) || ipv6Pattern.matches(value)
    fun isValidInstallDir(value: String): Boolean =
        value.length > 1 && value.startsWith("/") && value.none { it < ' ' || it == '\u007f' }

    /**
     * The remote script the app sends over SSH. It clones the official repo and
     * runs the fully-automatic installer, passing the owner's public host so the
     * final login link uses their real address. All secrets (database, Redis,
     * setup token, mail) are generated on the server; none is embedded here.
     */
    /**
 * The remote script the app sends over SSH. `domain` is the owner's own domain
 * for this server (for example cms.example.com); when it is set the site
 * address — and the final login link shown to the owner — uses the domain
 * instead of the server IP.
 */
/**
     * Read-only probe the app runs first: what does the server already have?
     * It prints RYOMAND_INSPECT key=value lines, never changes anything, and
     * lets the app choose between a fresh install, a clean one (wiping the
     * leftovers of an unfinished attempt), and a repair of a live site.
     */
    fun inspectScript(): String = buildString {
        appendLine("set -uo pipefail")
        appendLine("emit() { echo \"RYOMAND_INSPECT:\$1\"; }")
        appendLine("repo=no; [ -d /opt/rayomand/.git ] && repo=yes")
        appendLine("service=no; systemctl is-active --quiet rayomand 2>/dev/null && service=yes")
        appendLine("postgres=no; if command -v pg_isready >/dev/null 2>&1 && pg_isready -q 2>/dev/null; then postgres=yes; elif timeout 3 bash -c 'exec 3<>/dev/tcp/127.0.0.1/5432' 2>/dev/null; then postgres=yes; fi")
        appendLine("db_url=no; [ -f /opt/rayomand/.env ] && grep -q '^DATABASE_URL=' /opt/rayomand/.env 2>/dev/null && db_url=yes")
        appendLine("apt_locked=no")
        appendLine("ps -eo comm= | grep -qE '^(apt-get|dpkg)\$' && apt_locked=yes")
        appendLine("command -v fuser >/dev/null 2>&1 && fuser /var/lib/dpkg/lock-frontend >/dev/null 2>&1 && apt_locked=yes")
        appendLine("source_build=no; ls -d /usr/local/pgsql-* /var/lib/pgsql-* /tmp/postgresql-* >/dev/null 2>&1 && source_build=yes")
        appendLine("docker_active=no; docker_postgres=no; docker_stack=no")
        appendLine("docker_project=\$(printf '%s' /opt/rayomand | sed 's#^.*/##' | tr '[:upper:]' '[:lower:]' | tr -cd 'a-z0-9_-')")
        appendLine("[ -n \"\$docker_project\" ] || docker_project=rayomand")
        appendLine("if command -v docker >/dev/null 2>&1; then")
        appendLine("  stack_ids=\$(docker ps -a --filter 'label=com.docker.compose.project.working_dir=/opt/rayomand' --format '{{.ID}}' 2>/dev/null || true)")
        appendLine("  if [ -n \"\$stack_ids\" ]; then")
        appendLine("    docker_stack=yes")
        appendLine("    docker_project=\$(docker inspect --format '{{ index .Config.Labels \"com.docker.compose.project\" }}' \$stack_ids 2>/dev/null | head -1 | tr -cd 'a-zA-Z0-9_-' || true)")
        appendLine("    [ -n \"\$docker_project\" ] || docker_project=rayomand")
        appendLine("  fi")
        appendLine("  if [ -n \"\$(docker ps --filter 'label=com.docker.compose.project.working_dir=/opt/rayomand' --filter 'label=com.docker.compose.service=app' --format '{{.ID}}' 2>/dev/null || true)\" ] || [ -n \"\$(docker ps --filter 'label=com.docker.compose.project.working_dir=/opt/rayomand' --filter 'label=com.docker.compose.service=caddy' --format '{{.ID}}' 2>/dev/null || true)\" ]; then")
        appendLine("    docker_active=yes")
        appendLine("  fi")
        appendLine("  if [ -n \"\$(docker ps --filter 'label=com.docker.compose.project.working_dir=/opt/rayomand' --filter 'label=com.docker.compose.service=postgres' --format '{{.ID}}' 2>/dev/null || true)\" ]; then")
        appendLine("    docker_postgres=yes")
        appendLine("  fi")
        appendLine("  if [ -n \"\$(docker volume ls --filter 'label=com.docker.compose.volume=pgdata' --filter \"label=com.docker.compose.project=\$docker_project\" --format '{{.Name}}' 2>/dev/null || true)\" ]; then")
        appendLine("    docker_stack=yes")
        appendLine("  fi")
        appendLine("fi")
        appendLine("if [ -f /opt/rayomand/.env ]; then")
        appendLine("  db_line=\$(grep '^DATABASE_URL=' /opt/rayomand/.env 2>/dev/null | head -1 || true)")
        appendLine("  case \"\$db_line\" in")
        appendLine("    *@postgres:*|*@postgres/*|*@postgres\\?*|*@postgres\\\"*|*@postgres\\'*|*@postgres) docker_stack=yes ;;")
        appendLine("  esac")
        appendLine("fi")
        appendLine("users=unknown; posts=unknown")
        appendLine("if [ \"\$db_url\" = yes ] && command -v psql >/dev/null 2>&1; then")
        appendLine("  url=\$(grep '^DATABASE_URL=' /opt/rayomand/.env | head -1 | cut -d= -f2- | tr -d '\"')")
        appendLine("  if [ -n \"\$url\" ]; then")
        appendLine("    users=\$(psql \"\$url\" -X -w -tAc 'SELECT COUNT(*) FROM users' 2>/dev/null || echo unknown)")
        appendLine("    posts=\$(psql \"\$url\" -X -w -tAc 'SELECT COUNT(*) FROM posts' 2>/dev/null || echo unknown)")
        appendLine("  fi")
        appendLine("fi")
        appendLine("emit \"repo=\$repo service=\$service postgres=\$postgres db_url=\$db_url users=\$users posts=\$posts apt_locked=\$apt_locked source_build=\$source_build docker_active=\$docker_active docker_postgres=\$docker_postgres docker_stack=\$docker_stack\"")
    }

    fun installScript(host: String, webPort: String, domain: String = "", mode: String = "fresh"): String {
        val dir = shellQuote("/opt/rayomand")
        val repo = shellQuote(REPO_HTTPS)
        val cleanDomain = domain.trim().removePrefix("http://").removePrefix("https://").trimEnd('/').substringBefore('/').trim()
        // What the world should call this site: the owner's domain when given,
        // otherwise the server address.
        val publicHost = shellQuote(if (cleanDomain.isNotBlank()) cleanDomain else host.ifBlank { PLACEHOLDER_HOST })
        val portValue = normalizedPort(webPort)
        val port = shellQuote(portValue)
        // The web port only appears in addresses when it is not the default
        // HTTP port; a normal address has none.
        val portSuffix = if (portValue == "80") "" else ":$portValue"
        val hasDomain = cleanDomain.isNotBlank()
        // The final link the owner opens: the domain's sign-in page, no IP.
        // A domain is served over HTTPS by Caddy on 80/443 regardless of the
        // requested webPort (3131/80 stay internal behind the proxy), so the
        // link carries no port.
        val loginHost = if (hasDomain) cleanDomain else host.ifBlank { PLACEHOLDER_HOST }
        val loginLink = if (hasDomain) "https://$cleanDomain/auth/sign-in" else "http://$loginHost$portSuffix/auth/sign-in"
        // Server-side values. With a domain, install.sh activates
        // PROXY_MODE=1 (Caddy on 80/443, app internal on 3131) via
        // RAYOMAND_DOMAIN, so do not force the public-looking WEB_PORT="80".
        val internalPort = if (hasDomain) "3131" else portValue
        val domainEnv = if (hasDomain) " RAYOMAND_DOMAIN=${shellQuote(cleanDomain)}" else ""
        val installEnv = "WEB_PORT=${shellQuote(internalPort)}$domainEnv"
        val publicOriginLine = if (hasDomain) {
            "grep -q '^PUBLIC_ORIGIN=.' .env 2>/dev/null || echo \"PUBLIC_ORIGIN=https://\$public_host\" >> .env"
        } else {
            "grep -q '^PUBLIC_ORIGIN=.' .env 2>/dev/null || echo \"PUBLIC_ORIGIN=http://\$public_host\$web_suffix\" >> .env"
        }
        // Docker fallback: with a domain Caddy owns 80/443 and the app stays
        // internal on 3131, so --web-port 80 must not be passed.
        val dockerConfigureLine = if (hasDomain) {
            "sudo env WEB_PORT=${shellQuote(internalPort)}$domainEnv bash scripts/configure-docker.sh --domain ${shellQuote(cleanDomain)}"
        } else {
            "sudo env WEB_PORT=\"\$web_port\" bash scripts/configure-docker.sh --web-port \"\$web_port\""
        }
        return buildString {
            appendLine("set -euo pipefail")
            appendLine("INSTALL_MODE=${mode}")
            appendLine("install_dir=$dir")
            appendLine("repo_url=$repo")
            appendLine("public_host=$publicHost")
            appendLine("web_port=$port")
            // A normal HTTP address carries no port; only a non-default port does.
            appendLine("web_suffix=\"\"")
            appendLine("[ \"\$web_port\" = 80 ] || web_suffix=\":\$web_port\"")
            // Pre-flight: a previous failed attempt can leave the package
            // system locked — a hung apt-get on a debconf prompt holds the
            // dpkg lock and every later install then fails. Freeing it is
            // safe and idempotent, so it runs in every mode.
            appendLine("free_apt_locks() {")
            appendLine("  ps -eo pid=,comm= | awk '\$2==\"apt-get\" || \$2==\"dpkg\" {print \$1}' | while read -r pid; do kill -9 \"\$pid\" 2>/dev/null || true; done")
            appendLine("  pkill -9 -f 'debconf/frontend' 2>/dev/null || true")
            appendLine("  DEBIAN_FRONTEND=noninteractive dpkg --configure -a >/dev/null 2>&1 || true")
            appendLine("}")
            appendLine("free_apt_locks")
            appendLine("# Sanctioned hosts often have a poisoned local resolver that cannot see GitHub at all")
            appendLine("# while public resolvers can. Adding one public nameserver is the smallest fix; everything")
            appendLine("# else keeps working.")
            appendLine("ensure_github_dns() {")
            appendLine("  getent hosts github.com >/dev/null 2>&1 && return 0")
            appendLine("  for dns in 1.1.1.1 8.8.8.8 178.22.122.100 185.51.200.2; do")
            appendLine("    if command -v nslookup >/dev/null 2>&1 && nslookup github.com \"\$dns\" >/dev/null 2>&1; then")
            appendLine("      grep -q \"\$dns\" /etc/resolv.conf 2>/dev/null || printf 'nameserver %s\\n' \"\$dns\" | sudo tee -a /etc/resolv.conf >/dev/null")
            appendLine("      getent hosts github.com >/dev/null 2>&1 && { echo \"rayomand-installer: DNS via \$dns\"; return 0; }")
            appendLine("    fi")
            appendLine("  done")
            appendLine("  return 1")
            appendLine("}")
            // Official repositories first; the Iranian Liara mirrors only when the")
            // official host answers nothing for this server.")
            appendLine("use_ubuntu_mirror_if_blocked() {")
            appendLine("  command -v apt-get >/dev/null 2>&1 || return 0")
            appendLine("  local codename=\"\"")
            appendLine("  codename=\$(. /etc/os-release 2>/dev/null && printf '%s' \"\${VERSION_CODENAME:-\${UBUNTU_CODENAME:-}}\")")
            appendLine("  [ -n \"\$codename\" ] || codename=\$(lsb_release -cs 2>/dev/null || true)")
            appendLine("  [ -n \"\$codename\" ] || return 0")
            appendLine("  if curl -fsSL --max-time 15 -o /dev/null \"http://archive.ubuntu.com/ubuntu/dists/\$codename/Release\" 2>/dev/null; then return 0; fi")
            appendLine("  echo \"rayomand-installer: the official Ubuntu repository is unreachable; using the Liara mirror\"")
            appendLine("  sudo mkdir -p /etc/apt/sources.list.d")
            appendLine("  sudo sh -c \"printf 'deb http://linux-mirror.liara.ir/repository/ubuntu %s main universe multiverse\\ndeb http://linux-mirror.liara.ir/repository/ubuntu-security %s-security main universe multiverse\\n' \$codename \$codename > /etc/apt/sources.list.d/liara-mirror.list\"")
            appendLine("  sudo sh -c 'for f in /etc/apt/sources.list /etc/apt/sources.list.d/*.list /etc/apt/sources.list.d/*.sources; do [ -f \"\$f\" ] && mv \"\$f\" \"\$f.disabled-by-rayomand\" 2>/dev/null; done; true'")
            appendLine("}")
            appendLine("use_npm_mirror_if_blocked() {")
            appendLine("  curl -fsSL --max-time 15 -o /dev/null https://registry.npmjs.org/ 2>/dev/null && return 0")
            appendLine("  echo \"rayomand-installer: the npm registry is unreachable; using the Liara mirror\"")
            appendLine("  sudo npm config set registry https://package-mirror.liara.ir/repository/npm/ --global")
            appendLine("}")
            appendLine("use_docker_registry_mirror_if_blocked() {")
            appendLine("  if curl -fsSL --max-time 15 -o /dev/null https://registry-1.docker.io/v2/ 2>/dev/null; then return 0; fi")
            appendLine("  echo \"rayomand-installer: Docker Hub is unreachable; using the Liara registry mirror\"")
            appendLine("  sudo mkdir -p /etc/docker")
            appendLine("  sudo sh -c \"printf '{\\n  \\\"registry-mirrors\\\": [\\n    \\\"https://docker-mirror.liara.ir\\\"\\n  ]\\n}\\n' > /etc/docker/daemon.json\"")
            appendLine("}")
            // Docker deployment helpers. Piped bash reads sequentially, so every
            // helper is defined before the mode dispatch that calls it.
            appendLine("rayomand_project_name() {")
            appendLine("  local name=\"\" ids=\"\" id=\"\"")
            appendLine("  if command -v docker >/dev/null 2>&1; then")
            appendLine("    ids=\$(sudo docker ps -a --filter \"label=com.docker.compose.project.working_dir=\$install_dir\" --format '{{.ID}}' 2>/dev/null || true)")
            appendLine("    for id in \$ids; do")
            appendLine("      name=\$(sudo docker inspect --format '{{ index .Config.Labels \"com.docker.compose.project\" }}' \"\$id\" 2>/dev/null | tr -cd 'a-zA-Z0-9_-' || true)")
            appendLine("      [ -n \"\$name\" ] && break")
            appendLine("    done")
            appendLine("  fi")
            appendLine("  if [ -z \"\$name\" ]; then")
            appendLine("    name=\$(printf '%s' \"\$install_dir\" | sed 's#^.*/##' | tr '[:upper:]' '[:lower:]' | tr -cd 'a-z0-9_-' || true)")
            appendLine("  fi")
            appendLine("  [ -n \"\$name\" ] || name=rayomand")
            appendLine("  printf '%s\\n' \"\$name\"")
            appendLine("}")
            appendLine("is_docker_deployment() {")
            appendLine("  if command -v docker >/dev/null 2>&1; then")
            appendLine("    if [ -n \"\$(sudo docker ps -a --filter \"label=com.docker.compose.project.working_dir=\$install_dir\" --format '{{.ID}}' 2>/dev/null || true)\" ]; then")
            appendLine("      return 0")
            appendLine("    fi")
            appendLine("    local project=\"\"")
            appendLine("    project=\$(rayomand_project_name 2>/dev/null || true)")
            appendLine("    if [ -n \"\$(sudo docker volume ls --filter 'label=com.docker.compose.volume=pgdata' --filter \"label=com.docker.compose.project=\$project\" --format '{{.Name}}' 2>/dev/null || true)\" ]; then")
            appendLine("      return 0")
            appendLine("    fi")
            appendLine("  fi")
            appendLine("  if [ -f \"\$install_dir/.env\" ]; then")
            appendLine("    local db_line=\"\"")
            appendLine("    db_line=\$(grep '^DATABASE_URL=' \"\$install_dir/.env\" 2>/dev/null | head -1 || true)")
            appendLine("    case \"\$db_line\" in")
            appendLine("      *@postgres:*|*@postgres/*|*@postgres\\?*|*@postgres\\\"*|*@postgres\\'*|*@postgres) return 0 ;;")
            appendLine("    esac")
            appendLine("  fi")
            appendLine("  return 1")
            appendLine("}")
            appendLine("emit_docker_login_url() {")
            appendLine("  local origin=\"\"")
            appendLine("  if [ -f \"\$install_dir/.env\" ]; then")
            appendLine("    origin=\$(grep '^PUBLIC_ORIGIN=' \"\$install_dir/.env\" 2>/dev/null | head -1 | cut -d= -f2- || true)")
            appendLine("    origin=\$(printf '%s' \"\$origin\" | tr -d \"\\\"'\" | tr -d '\\r' | sed -e 's/^[[:space:]]*//' -e 's/[[:space:]]*\$//' -e 's#/*\$##')")
            appendLine("  fi")
            appendLine("  case \"\$origin\" in")
            appendLine("    http://*|https://*)")
            appendLine("      if ! printf '%s' \"\$origin\" | grep -q '[[:space:]]'; then")
            appendLine("        echo \"Login URL:\$origin/auth/sign-in\"")
            appendLine("        return 0")
            appendLine("      fi")
            appendLine("      ;;")
            appendLine("  esac")
            appendLine("  echo \"Login URL:$loginLink\"")
            appendLine("}")
            appendLine("repair_docker_deployment() {")
            appendLine("  if ! command -v docker >/dev/null 2>&1 || ! docker compose version >/dev/null 2>&1; then")
            appendLine("    echo \"A Docker deployment was detected, but Docker Engine/Compose is unavailable; install Docker and retry.\" >&2")
            appendLine("    emit_docker_login_url")
            appendLine("    exit 1")
            appendLine("  fi")
            appendLine("  if ! sudo docker info >/dev/null 2>&1; then")
            appendLine("    echo \"A Docker deployment was detected, but the Docker daemon is not running or sudo cannot access it; start Docker and retry.\" >&2")
            appendLine("    emit_docker_login_url")
            appendLine("    exit 1")
            appendLine("  fi")
            appendLine("  use_docker_registry_mirror_if_blocked")
            appendLine("  use_npm_mirror_if_blocked")
            if (hasDomain) {
                appendLine("  $dockerConfigureLine")
            } else {
                appendLine("  sudo bash scripts/configure-docker.sh")
            }
            appendLine("  sudo docker compose up -d --build || { emit_docker_login_url; exit 1; }")
            appendLine("  emit_docker_login_url")
            appendLine("}")
            // First output line: the progress screen shows the script reached
            // the server, and an empty run is treated as a failure, never a
            // silent success. It must come after the assignments above,
            // because `set -u` rejects the unbound variable.
            appendLine("echo \"rayomand-installer: started on \$(id -un)@\$(hostname) for port \$web_port\"")
            appendLine("ensure_github_dns || echo \"rayomand-installer: GitHub does not resolve; retrying anyway\"")
            appendLine("if ! command -v git >/dev/null 2>&1; then")
            appendLine("  if command -v apt-get >/dev/null 2>&1; then")
            appendLine("    use_ubuntu_mirror_if_blocked")
            appendLine("    sudo env DEBIAN_FRONTEND=noninteractive apt-get install -y git >/dev/null 2>&1 || true")
            appendLine("  fi")
            appendLine("  if command -v dnf >/dev/null 2>&1; then sudo dnf install -y git >/dev/null 2>&1 || true; fi")
            appendLine("  if command -v yum >/dev/null 2>&1; then sudo yum install -y git >/dev/null 2>&1 || true; fi")
            appendLine("  if command -v apk >/dev/null 2>&1; then sudo apk add --no-cache git >/dev/null 2>&1 || true; fi")
            appendLine("fi")
            // Clone/pull with retries: the resolver for GitHub flaps on a
            // sanctioned host, and a single attempt is not proof of failure.
            appendLine("clone_repo() {")
            appendLine("  local attempt=0")
            appendLine("  while [ \"\$attempt\" -lt 3 ]; do")
            appendLine("    attempt=\$((attempt+1))")
            appendLine("    ensure_github_dns || true")
            appendLine("    if sudo git clone -- \"\$repo_url\" \"\$install_dir\" 2>/dev/null; then return 0; fi")
            appendLine("    [ -e \"\$install_dir\" ] && sudo rm -rf \"\$install_dir\"")
            appendLine("    sleep 3")
            appendLine("  done")
            appendLine("  return 1")
            appendLine("}")
            appendLine("pull_repo() {")
            appendLine("  local attempt=0")
            appendLine("  while [ \"\$attempt\" -lt 3 ]; do")
            appendLine("    attempt=\$((attempt+1))")
            appendLine("    ensure_github_dns || true")
            appendLine("    sudo git config --global --add safe.directory \"\$install_dir\" 2>/dev/null || true")
            appendLine("    if sudo git -C \"\$install_dir\" fetch --depth 1 origin main && sudo git -C \"\$install_dir\" reset --hard FETCH_HEAD; then return 0; fi")
            appendLine("    sleep 3")
            appendLine("  done")
            appendLine("  return 1")
            appendLine("}")
            // The two mode branches run only after every function above has been
            // defined: a piped bash reads its script sequentially, so a function
            // defined below the dispatch does not exist yet when the repair
            // branch calls it — that is what made every repair fail with
            // "pull_repo: command not found" and a useless last-line error.
            // Repair: an existing installation with data is updated, never wiped.
            appendLine("if [ \"\$INSTALL_MODE\" = repair ]; then")
            appendLine("  if [ -d \"\$install_dir/.git\" ]; then")
            appendLine("    pull_repo || { echo \"Could not update the existing installation.\" >&2; exit 1; }")
            // install.sh is invoked as ./install.sh, so the checkout must be
            // the working directory first; the repair branch exits before the
            // shared cd further down would ever run.
            appendLine("    cd -- \"\$install_dir\"")
            appendLine("    echo \"rayomand-installer: repairing the existing installation (your data stays)\"")
            appendLine("    if systemctl is-active --quiet rayomand 2>/dev/null; then")
            appendLine("      sudo env $installEnv bash ./install.sh --yes || { echo \"Login URL:$loginLink\"; exit 1; }")
            appendLine("      echo \"Login URL:$loginLink\"")
            appendLine("      exit 0")
            appendLine("    elif is_docker_deployment; then")
            appendLine("      repair_docker_deployment")
            appendLine("      exit 0")
            appendLine("    else")
            appendLine("      sudo env $installEnv bash ./install.sh --yes || { echo \"Login URL:$loginLink\"; exit 1; }")
            appendLine("      echo \"Login URL:$loginLink\"")
            appendLine("      exit 0")
            appendLine("    fi")
            appendLine("  fi")
            appendLine("  echo \"rayomand-installer: nothing to repair; installing fresh\"")
            appendLine("fi")
            // Clean: remove exactly what an unfinished install leaves behind.
            appendLine("if [ \"\$INSTALL_MODE\" = clean ]; then")
            appendLine("  echo \"rayomand-installer: removing leftovers from an unfinished install\"")
            appendLine("  if command -v docker >/dev/null 2>&1; then")
            appendLine("    clean_project=\$(rayomand_project_name 2>/dev/null || true)")
            appendLine("    for cid in \$(sudo docker ps -a --filter \"label=com.docker.compose.project.working_dir=\$install_dir\" --format '{{.ID}}' 2>/dev/null || true); do")
            appendLine("      sudo docker rm -f \"\$cid\" >/dev/null 2>&1 || true")
            appendLine("    done")
            appendLine("    if [ -n \"\$clean_project\" ]; then")
            appendLine("      for vol in \$(sudo docker volume ls --filter \"label=com.docker.compose.project=\$clean_project\" --filter 'label=com.docker.compose.volume' --format '{{.Name}}' 2>/dev/null || true); do")
            appendLine("        sudo docker volume rm \"\$vol\" >/dev/null 2>&1 || true")
            appendLine("      done")
            appendLine("    fi")
            appendLine("  fi")
            appendLine("  systemctl stop rayomand >/dev/null 2>&1 || true")
            appendLine("  systemctl disable rayomand >/dev/null 2>&1 || true")
            appendLine("  rm -f /etc/systemd/system/rayomand.service")
            appendLine("  systemctl daemon-reload >/dev/null 2>&1 || true")
            appendLine("  for ctl in /usr/local/pgsql-*/bin/pg_ctl /usr/lib/postgresql/*/bin/pg_ctl; do")
            appendLine("    [ -x \"\$ctl\" ] || continue")
            appendLine("    for data in /var/lib/pgsql-*/data /var/lib/postgresql/*/main; do")
            appendLine("      [ -d \"\$data\" ] || continue")
            appendLine("      runuser -u postgres -- \"\$ctl\" -D \"\$data\" stop -m fast >/dev/null 2>&1 || true")
            appendLine("    done")
            appendLine("  done")
            appendLine("  rm -rf /opt/rayomand /usr/local/pgsql-* /var/lib/pgsql-* /var/lib/postgresql /etc/postgresql /usr/local/bin/psql /tmp/postgresql-* /tmp/pgsql-*.log")
            appendLine("  echo \"rayomand-installer: leftovers removed; installing fresh\"")
            appendLine("fi")
            appendLine("if [ -d \"\$install_dir/.git\" ]; then")
            appendLine("  pull_repo || { echo \"Could not update the repository from GitHub.\" >&2; exit 1; }")
            appendLine("  echo \"rayomand-installer: repository updated\"")
            appendLine("else")
            appendLine("  if [ -e \"\$install_dir\" ]; then")
            appendLine("    printf '%s\\n' \"Refusing to overwrite non-git directory: \$install_dir\" >&2")
            appendLine("    exit 1")
            appendLine("  fi")
            appendLine("  clone_repo || { echo \"Could not clone the repository from GitHub.\" >&2; exit 1; }")
            appendLine("  echo \"rayomand-installer: repository cloned\"")
            appendLine("fi")
            appendLine("cd -- \"\$install_dir\"")
            appendLine("if [ ! -f .env ] || [ -z \"\$(cat .env 2>/dev/null | grep '^DATABASE_URL=')\" ]; then")
            appendLine("  # Bare metal first: provision-postgres.sh brings PostgreSQL 14+ one way")
            appendLine("  # or another (packages, PGDG, or a source build), then install.sh runs")
            appendLine("  # the CMS directly. When that cannot work, the bundled Docker stack —")
            appendLine("  # which carries its own PostgreSQL 16 and Redis — is the fallback.")
            appendLine("  if sudo bash scripts/provision-postgres.sh; then")
            appendLine("    echo \"rayomand-installer: PostgreSQL ready, installing Redis and the CMS\"")
            appendLine("    use_ubuntu_mirror_if_blocked")
            appendLine("    use_npm_mirror_if_blocked")
            appendLine("    if ! command -v redis-server >/dev/null 2>&1; then")
            appendLine("      if command -v apt-get >/dev/null 2>&1; then sudo env DEBIAN_FRONTEND=noninteractive apt-get install -y redis-server >/dev/null 2>&1 || true; fi")
            appendLine("      if command -v dnf >/dev/null 2>&1; then sudo dnf install -y redis >/dev/null 2>&1 || true; fi")
            appendLine("      if command -v yum >/dev/null 2>&1; then sudo yum install -y redis >/dev/null 2>&1 || true; fi")
            appendLine("      if command -v apk >/dev/null 2>&1; then sudo apk add --no-cache redis >/dev/null 2>&1 || true; fi")
            appendLine("    fi")
            appendLine("    sudo systemctl enable --now redis-server >/dev/null 2>&1 || sudo systemctl enable --now redis >/dev/null 2>&1 || sudo redis-server --daemonize yes >/dev/null 2>&1 || true")
            appendLine("    if redis-cli -h 127.0.0.1 ping 2>/dev/null | grep -q PONG && ! grep -q '^REDIS_URL=' .env 2>/dev/null; then")
            appendLine("      echo 'REDIS_URL=redis://127.0.0.1:6379' >> .env")
            appendLine("    fi")
            appendLine("    # Double quotes: these must expand on the server, not land literally")
            appendLine("    # in .env.")
            appendLine("    $publicOriginLine")
            appendLine("    echo \"rayomand-installer: installing the CMS (this takes several minutes)\"")
            appendLine("    sudo env $installEnv bash ./install.sh --yes || { echo \"Login URL:$loginLink\"; exit 1; }")
            appendLine("    echo \"Login URL:$loginLink\"")
            appendLine("    exit 0")
            appendLine("  fi")
            appendLine("  echo \"rayomand-installer: bare-metal provisioning failed, trying the bundled Docker stack\"")
            appendLine("  # Static binaries: Docker's apt repository stopped serving older")
            appendLine("  # distros (Ubuntu 20.04's focal answers 403 on InRelease), while the")
            appendLine("  # static bundle from download.docker.com keeps working everywhere.")
            appendLine("  install_docker() {")
            appendLine("    local arch tgz")
            appendLine("    case \"\$(uname -m)\" in")
            appendLine("      x86_64) arch=x86_64 ;;")
            appendLine("      aarch64|arm64) arch=aarch64 ;;")
            appendLine("      *) echo \"Docker has no static build for \$(uname -m).\" >&2; return 1 ;;")
            appendLine("    esac")
            appendLine("    tgz=\$(curl -fsSL \"https://download.docker.com/linux/static/stable/\$arch/\" 2>/dev/null | grep -oE 'docker-[0-9]+\\.[0-9]+\\.[0-9]+\\.tgz' | sort -V | tail -1 || true)")
            appendLine("    [ -n \"\$tgz\" ] || { echo \"Could not find the Docker static release for \$arch.\" >&2; return 1; }")
            appendLine("    sudo rm -rf /tmp/docker-static && sudo mkdir -p /tmp/docker-static")
            appendLine("    curl -fsSL \"https://download.docker.com/linux/static/stable/\$arch/\$tgz\" | sudo tar -xzf - -C /tmp/docker-static || { echo \"Downloading Docker failed.\" >&2; return 1; }")
            appendLine("    sudo cp /tmp/docker-static/docker/* /usr/local/bin/")
            appendLine("    sudo mkdir -p /usr/local/lib/docker/cli-plugins")
            appendLine("    curl -fsSL \"https://github.com/docker/compose/releases/latest/download/docker-compose-linux-\$arch\" -o /tmp/docker-compose-plugin || { echo \"Downloading the Compose plugin failed.\" >&2; return 1; }")
            appendLine("    sudo cp /tmp/docker-compose-plugin /usr/local/lib/docker/cli-plugins/docker-compose")
            appendLine("    sudo chmod +x /usr/local/lib/docker/cli-plugins/docker-compose")
            appendLine("    hash -r")
            appendLine("    return 0")
            appendLine("  }")
            // distro-package fallback: Docker's own CDN does not serve some
            // sanctioned hosts at all, while the distro repository does.
            appendLine("  install_docker_from_distro() {")
            appendLine("    local arch")
            appendLine("    case \"\$(uname -m)\" in")
            appendLine("      x86_64) arch=x86_64 ;;")
            appendLine("      aarch64|arm64) arch=aarch64 ;;")
            appendLine("      *) return 1 ;;")
            appendLine("    esac")
            appendLine("    if command -v apt-get >/dev/null 2>&1; then")
            appendLine("      use_ubuntu_mirror_if_blocked")
            appendLine("      sudo env DEBIAN_FRONTEND=noninteractive apt-get install -y docker.io >/dev/null 2>&1 || return 1")
            appendLine("    elif command -v dnf >/dev/null 2>&1; then sudo dnf install -y docker >/dev/null 2>&1 || return 1")
            appendLine("    elif command -v yum >/dev/null 2>&1; then sudo yum install -y docker >/dev/null 2>&1 || return 1")
            appendLine("    elif command -v apk >/dev/null 2>&1; then sudo apk add --no-cache docker >/dev/null 2>&1 || return 1")
            appendLine("    else return 1; fi")
            appendLine("    sudo mkdir -p /usr/local/lib/docker/cli-plugins /usr/lib/docker/cli-plugins")
            appendLine("    curl -fsSL \"https://github.com/docker/compose/releases/latest/download/docker-compose-linux-\$arch\" -o /tmp/docker-compose-plugin || return 1")
            appendLine("    sudo cp /tmp/docker-compose-plugin /usr/local/lib/docker/cli-plugins/docker-compose")
            appendLine("    sudo cp /tmp/docker-compose-plugin /usr/lib/docker/cli-plugins/docker-compose")
            appendLine("    sudo chmod +x /usr/local/lib/docker/cli-plugins/docker-compose /usr/lib/docker/cli-plugins/docker-compose")
            appendLine("    hash -r")
            appendLine("    return 0")
            appendLine("  }")
            appendLine("  if ! command -v docker >/dev/null 2>&1 || ! docker compose version >/dev/null 2>&1; then")
            appendLine("    echo \"rayomand-installer: installing Docker\"")
            appendLine("    if ! install_docker; then")
            appendLine("      echo \"rayomand-installer: Docker's CDN is unreachable from this server; using the distro packages\"")
            appendLine("      install_docker_from_distro || { echo \"Could not install Docker on this server.\" >&2; exit 1; }")
            appendLine("    fi")
            appendLine("  fi")
            appendLine("  if command -v systemctl >/dev/null 2>&1; then")
            appendLine("    sudo sh -c 'printf \"%s\\n\" \"[Unit]\" \"Description=Docker Application Container Engine\" \"After=network-online.target\" \"\" \"[Service]\" \"Type=simple\" \"ExecStart=/usr/local/bin/dockerd\" \"Restart=always\" \"RestartSec=5\" \"\" \"[Install]\" \"WantedBy=multi-user.target\" > /etc/systemd/system/docker.service'")
            appendLine("    sudo systemctl daemon-reload")
            appendLine("    sudo systemctl enable --now docker >/dev/null 2>&1 || true")
            appendLine("  else")
            appendLine("    sudo nohup /usr/local/bin/dockerd >/var/log/dockerd.log 2>&1 &")
            appendLine("  fi")
            appendLine("  for attempt in \$(seq 1 30); do")
            appendLine("    sudo docker info >/dev/null 2>&1 && break")
            appendLine("    [ \"\$attempt\" -lt 30 ] || { echo \"The Docker daemon did not start.\" >&2; exit 1; }")
            appendLine("    sleep 2")
            appendLine("  done")
            appendLine("  sudo docker compose version >/dev/null 2>&1 || { echo \"The Docker Compose plugin is required.\" >&2; exit 1; }")
            appendLine("  use_docker_registry_mirror_if_blocked")
            appendLine("  use_npm_mirror_if_blocked")
            appendLine("  $publicOriginLine")
            appendLine("  $dockerConfigureLine")
            appendLine("  echo \"rayomand-installer: building and starting the Docker stack (this takes several minutes)\"")
            appendLine("  sudo docker compose up -d --build || { echo \"Login URL:$loginLink\"; exit 1; }")
            appendLine("  echo \"Login URL:$loginLink\"")
            appendLine("  exit 0")
            appendLine("fi")
            appendLine("if ! systemctl is-active --quiet rayomand 2>/dev/null && is_docker_deployment; then")
            appendLine("  repair_docker_deployment")
            appendLine("  exit 0")
            appendLine("fi")
            appendLine("if [ ! -f .env ] || [ -z \"\$(cat .env 2>/dev/null | grep '^DATABASE_URL=')\" ]; then")
            appendLine("  sudo bash scripts/provision-postgres.sh")
            appendLine("fi")
            appendLine("echo \"rayomand-installer: PostgreSQL ready\"")
            appendLine("if ! command -v redis-server >/dev/null 2>&1; then")
            appendLine("  if command -v apt-get >/dev/null 2>&1; then sudo env DEBIAN_FRONTEND=noninteractive apt-get install -y redis-server >/dev/null 2>&1 || true; fi")
            appendLine("  if command -v dnf >/dev/null 2>&1; then sudo dnf install -y redis >/dev/null 2>&1 || true; fi")
            appendLine("  if command -v yum >/dev/null 2>&1; then sudo yum install -y redis >/dev/null 2>&1 || true; fi")
            appendLine("  if command -v apk >/dev/null 2>&1; then sudo apk add --no-cache redis >/dev/null 2>&1 || true; fi")
            appendLine("fi")
            appendLine("sudo systemctl enable --now redis-server >/dev/null 2>&1 || sudo systemctl enable --now redis >/dev/null 2>&1 || sudo redis-server --daemonize yes >/dev/null 2>&1 || true")
            appendLine("if redis-cli -h 127.0.0.1 ping 2>/dev/null | grep -q PONG && ! grep -q '^REDIS_URL=' .env 2>/dev/null; then")
            appendLine("  echo 'REDIS_URL=redis://127.0.0.1:6379' >> .env")
            appendLine("fi")
            // Double quotes: these must expand on the server, not land literally
            // in .env.
            appendLine(publicOriginLine)
            appendLine("echo \"rayomand-installer: installing the CMS (this takes several minutes)\"")
            appendLine("sudo env $installEnv bash ./install.sh --yes || { echo \"Login URL:$loginLink\"; exit 1; }")
            appendLine("echo \"Login URL:$loginLink\"")
        }
    }

    /**
     * Parse the public login URL out of the installer's stdout. The installer
     * prints it on a line like `  Site:   http://203.0.113.10:3131`. The app
     * shows this to the owner at the end so they can open their own CMS.
     */
    fun extractLoginUrl(outputLines: List<String>): String {
        // The installer's own "Login URL:" line carries the owner's domain and
        // is preferred; the server's own "Site:" line reports what it sees
        // locally (http://localhost:…), which is useless on a phone.
        val markers = listOf("Login URL:", "Install URL:", "Site:")
        for (marker in markers) {
            for (line in outputLines) {
                val t = line.trim()
                val idx = t.indexOf(marker)
                if (idx < 0) continue
                val rest = t.substring(idx + marker.length).trim()
                val url = when (marker) {
                    "Login URL:", "Install URL:" -> rest.takeWhile { !it.isWhitespace() }
                    else -> rest.split(Regex("\\s+")).firstOrNull { it.startsWith("http://") || it.startsWith("https://") }
                } ?: continue
                val clean = url.trimEnd('/')
                if (clean.isNotEmpty()) return clean
            }
        }
        return ""
    }

    /**
     * Parse the one-shot setup token out of the installer's stdout. The
     * installer prints it on its own line, indented, right after the label:
     *
     *   Your setup token (keep it private):
     *     <token>
     *
     * The token creates the first admin account and is shown to the owner once
     * so they can paste it during registration.
     */
    fun extractSetupToken(outputLines: List<String>): String {
        for ((index, line) in outputLines.withIndex()) {
            if (!line.contains("setup token", ignoreCase = true)) continue
            // The token may sit after the colon on the same line...
            val afterColon = line.substringAfter(":", "").trim()
            if (isPlausibleToken(afterColon)) return afterColon
            // ...or on the following line, indented under the label.
            for (next in outputLines.drop(index + 1)) {
                val candidate = next.trim()
                if (candidate.isEmpty()) continue
                // Stop at the explanatory sentence that follows the token.
                if (candidate.startsWith("It only") || candidate.contains("database password")) break
                if (isPlausibleToken(candidate)) return candidate
                break
            }
        }
        return ""
    }

    /**
     * The token carried by a single streamed line, or "" when the line only
     * carries a label or prose. Used while the install runs, because the token
     * is printed early and the retained line window is small.
     */
    fun setupTokenFromLine(line: String): String {
        val trimmed = line.trim()
        if (trimmed.isEmpty()) return ""
        // A label line ends with a colon (or ANSI reset); never a token itself.
        val afterColon = trimmed.substringAfter(":", "").trim()
        if (afterColon.isNotEmpty() && isPlausibleToken(afterColon)) return afterColon
        val bare = trimmed
        return if (isPlausibleToken(bare)) bare else ""
    }

    private fun isPlausibleToken(value: String): Boolean {
        val clean = value.trim().trimEnd('.', ',', ';')
        // A token is one opaque run of 8..128 hex or alphanumeric characters;
        // sentences, URLs and labels never match this shape.
        if (clean.length !in 8..128) return false
        return clean.all { it.isLetterOrDigit() || it == '_' || it == '-' }
    }

    /**
     * Summarize a failed run for the error card. The piped script prints the
     * real reason ("fatal: ...", "command not found", "Could not resolve
     * host: github.com") on earlier lines and a polite one-line summary last,
     * so showing only the final line hides the cause. Keep the last few lines
     * that actually carry an error signal.
     */
    fun installErrorMessage(lines: List<String>): String {
        val cleaned = lines.map { it.trim() }.filter { it.isNotEmpty() }
        if (cleaned.isEmpty()) return ""
        val hints = listOf(
            "error", "fatal", "could not", "cannot", "can't", "failed", "refused",
            "denied", "not found", "no such", "timed out", "timeout",
            "unreachable", "locked", "unable",
        )
        val signal = cleaned.filter { line ->
            !line.startsWith("Login URL:") && hints.any { line.contains(it, ignoreCase = true) }
        }
        val chosen = (if (signal.isNotEmpty()) signal else cleaned).takeLast(4)
        return chosen.joinToString("\n").take(700)
    }

    private fun normalizedPort(value: String): String =
        value.toIntOrNull()?.takeIf { it in 1..65535 }?.toString() ?: "80"

    // ── Legacy command builders (kept for the shared unit tests) ─────────────
    private fun sshTarget(sshUser: String, host: String): String {
        val user = sshUser.ifBlank { "root" }
        val targetHost = host.ifBlank { PLACEHOLDER_HOST }
        require(isValidSshUser(user)) { "SSH user must contain only letters, digits, dots, underscores, or hyphens." }
        // A blank host means "placeholder not filled in yet" — valid for previews.
        if (host.isNotBlank()) require(isValidHost(host)) { "Server host must be an IP address or DNS hostname." }
        return "$user@$targetHost"
    }

    private fun installPath(installDir: String): String {
        val dir = installDir.ifBlank { "/opt/rayomand" }
        require(isValidInstallDir(dir)) { "Install directory must be an absolute path without control characters." }
        return dir
    }

    fun setupTokenCommand(installDir: String): String {
        val dir = installDir.ifBlank { "/opt/rayomand" }
        return "sudo grep SETUP_TOKEN ${shellQuote("$dir/.env")}"
    }

    private fun cloneOrUpdate(): String = buildString {
        appendLine("if [ -d \"\$install_dir/.git\" ]; then")
        appendLine("  sudo git -C \"\$install_dir\" pull --ff-only")
        appendLine("elif [ -e \"\$install_dir\" ]; then")
        appendLine("  printf '%s\\n' \"Refusing to overwrite a non-git directory: \$install_dir\" >&2")
        appendLine("  exit 1")
        appendLine("else")
        appendLine("  sudo git clone -- \"\$repo_url\" \"\$install_dir\"")
        appendLine("fi")
        appendLine("cd -- \"\$install_dir\"")
    }

    private fun remotePayload(target: String, dir: String, prepare: StringBuilder.() -> Unit = {}, install: StringBuilder.() -> Unit): String = buildString {
        appendLine("ssh -- ${shellQuote(target)} ${shellQuote("bash -s")} <<'REMOTE'")
        appendLine("set -euo pipefail")
        appendLine("install_dir=${shellQuote(dir)}")
        appendLine("repo_url=${shellQuote(REPO_HTTPS)}")
        prepare()
        append(cloneOrUpdate())
        install()
        appendLine("REMOTE")
    }

    fun bareMetalCommand(installDir: String, webPort: String, sshUser: String, host: String): String {
        val dir = installPath(installDir)
        val port = normalizedPort(webPort)
        return remotePayload(sshTarget(sshUser, host), dir) {
            appendLine("sudo bash scripts/provision-postgres.sh")
            appendLine("sudo env WEB_PORT=${shellQuote(port)} bash ./install.sh --yes")
        }
    }

    fun dockerCommand(installDir: String, webPort: String, sshUser: String, host: String): String {
        val dir = installPath(installDir)
        val port = normalizedPort(webPort)
        return remotePayload(sshTarget(sshUser, host), dir, prepare = {
            appendLine("if ! command -v docker >/dev/null 2>&1; then")
            appendLine("  echo 'Docker Engine/CLI is required; install Docker before retrying.' >&2")
            appendLine("  exit 1")
            appendLine("fi")
            appendLine("sudo docker info >/dev/null 2>&1 || { echo 'Docker Engine is not running or sudo cannot access it.' >&2; exit 1; }")
            appendLine("sudo docker compose version >/dev/null 2>&1 || { echo 'The Docker Compose plugin is required.' >&2; exit 1; }")
        }) {
            appendLine("sudo bash scripts/configure-docker.sh --web-port ${shellQuote(port)}")
            appendLine("sudo docker compose up -d --build")
        }
    }
}
