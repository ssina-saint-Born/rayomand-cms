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
    fun installScript(host: String, webPort: String): String {
        val dir = shellQuote("/opt/rayomand")
        val repo = shellQuote(REPO_HTTPS)
        val publicHost = shellQuote(host.ifBlank { PLACEHOLDER_HOST })
        val port = normalizedPort(webPort)
        return buildString {
            appendLine("set -euo pipefail")
            appendLine("install_dir=$dir")
            appendLine("repo_url=$repo")
            appendLine("public_host=$publicHost")
            appendLine("web_port=$port")
            // First output line: the progress screen shows the script reached
            // the server, and an empty run is treated as a failure, never a
            // silent success. It must come after the assignments above,
            // because `set -u` rejects the unbound variable.
            appendLine("echo \"rayomand-installer: started on \$(id -un)@\$(hostname) for port \$web_port\"")
            appendLine("if ! command -v git >/dev/null 2>&1; then")
            appendLine("  if command -v apt-get >/dev/null 2>&1; then sudo env DEBIAN_FRONTEND=noninteractive apt-get install -y git >/dev/null 2>&1 || true; fi")
            appendLine("  if command -v dnf >/dev/null 2>&1; then sudo dnf install -y git >/dev/null 2>&1 || true; fi")
            appendLine("  if command -v yum >/dev/null 2>&1; then sudo yum install -y git >/dev/null 2>&1 || true; fi")
            appendLine("  if command -v apk >/dev/null 2>&1; then sudo apk add --no-cache git >/dev/null 2>&1 || true; fi")
            appendLine("fi")
            appendLine("if [ -d \"\$install_dir/.git\" ]; then")
            appendLine("  sudo git -C \"\$install_dir\" pull --ff-only")
            appendLine("  echo \"rayomand-installer: repository updated\"")
            appendLine("else")
            appendLine("  if [ -e \"\$install_dir\" ]; then")
            appendLine("    printf '%s\\n' \"Refusing to overwrite non-git directory: \$install_dir\" >&2")
            appendLine("    exit 1")
            appendLine("  fi")
            appendLine("  sudo git clone -- \"\$repo_url\" \"\$install_dir\"")
            appendLine("  echo \"rayomand-installer: repository cloned\"")
            appendLine("fi")
            appendLine("cd -- \"\$install_dir\"")
            appendLine("if [ ! -f .env ] || [ -z \"\$(cat .env 2>/dev/null | grep '^DATABASE_URL=')\" ]; then")
            appendLine("  # The CMS needs PostgreSQL 14+. A distro that cannot serve that")
            appendLine("  # natively (Ubuntu 20.04 ships 12 and PGDG no longer publishes for")
            appendLine("  # it) gets the bundled Docker stack instead: it carries its own")
            appendLine("  # PostgreSQL 16 and Redis, so nothing about the host is assumed.")
            appendLine("  pg_server_ok() {")
            appendLine("    local version major candidate")
            appendLine("    version=\$(psql -X -w -tAc 'SHOW server_version' 2>/dev/null || true)")
            appendLine("    major=\$(printf '%s' \"\$version\" | grep -oE '^[0-9]+' | head -1)")
            appendLine("    if [ -n \"\$major\" ] && [ \"\$major\" -ge 14 ]; then return 0; fi")
            appendLine("    if command -v apt-get >/dev/null 2>&1; then")
            appendLine("      candidate=\$(apt-cache policy postgresql 2>/dev/null | sed -n 's/^[[:space:]]*Candidate:[[:space:]]*//p' | head -1)")
            appendLine("      major=\${candidate%%+*}")
            appendLine("      case \"\$major\" in ''|*[!0-9]*) return 1 ;; esac")
            appendLine("      [ \"\$major\" -ge 14 ] && return 0")
            appendLine("    fi")
            appendLine("    return 1")
            appendLine("  }")
            appendLine("  if pg_server_ok; then")
            appendLine("    echo \"rayomand-installer: provisioning PostgreSQL and Redis on this server\"")
            appendLine("    sudo bash scripts/provision-postgres.sh")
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
            appendLine("    echo \"PUBLIC_ORIGIN=http://\$public_host:\$web_port\" >> .env")
            appendLine("    echo \"rayomand-installer: installing the CMS (this takes several minutes)\"")
            appendLine("    sudo env WEB_PORT=\"\$web_port\" bash ./install.sh --yes || { echo \"Install URL:http://\$public_host:\$web_port\"; exit 1; }")
            appendLine("    echo \"Install URL:http://\$public_host:\$web_port\"")
            appendLine("    exit 0")
            appendLine("  fi")
            appendLine("  echo \"rayomand-installer: this system has no PostgreSQL 14+, using the bundled Docker stack\"")
            appendLine("  if ! command -v docker >/dev/null 2>&1; then")
            appendLine("    if command -v apt-get >/dev/null 2>&1 || command -v dnf >/dev/null 2>&1 || command -v yum >/dev/null 2>&1; then")
            appendLine("      curl -fsSL https://get.docker.com | sudo sh || { echo \"Could not install Docker on this server.\" >&2; exit 1; }")
            appendLine("    else")
            appendLine("      echo \"Install Docker manually on this system, then rerun.\" >&2")
            appendLine("      exit 1")
            appendLine("    fi")
            appendLine("  fi")
            appendLine("  sudo systemctl enable --now docker >/dev/null 2>&1 || sudo service docker start >/dev/null 2>&1 || true")
            appendLine("  sudo docker compose version >/dev/null 2>&1 || { echo \"The Docker Compose plugin is required.\" >&2; exit 1; }")
            appendLine("  echo \"PUBLIC_ORIGIN=http://\$public_host:\$web_port\" >> .env")
            appendLine("  sudo env WEB_PORT=\"\$web_port\" bash scripts/configure-docker.sh --web-port \"\$web_port\"")
            appendLine("  echo \"rayomand-installer: building and starting the Docker stack (this takes several minutes)\"")
            appendLine("  sudo docker compose up -d --build || { echo \"Install URL:http://\$public_host:\$web_port\"; exit 1; }")
            appendLine("  echo \"Install URL:http://\$public_host:\$web_port\"")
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
            appendLine("echo \"PUBLIC_ORIGIN=http://\$public_host:\$web_port\" >> .env")
            appendLine("echo \"rayomand-installer: installing the CMS (this takes several minutes)\"")
            appendLine("sudo env WEB_PORT=\"\$web_port\" bash ./install.sh --yes || { echo \"Install URL:http://\$public_host:\$web_port\"; exit 1; }")
            appendLine("echo \"Install URL:http://\$public_host:\$web_port\"")
        }
    }

    /**
     * Parse the public login URL out of the installer's stdout. The installer
     * prints it on a line like `  Site:   http://203.0.113.10:3131`. The app
     * shows this to the owner at the end so they can open their own CMS.
     */
    fun extractLoginUrl(outputLines: List<String>): String {
        for (line in outputLines) {
            val t = line.trim()
            val idx = t.indexOf("Install URL:")
            if (idx >= 0) {
                val rest = t.substring(idx + "Install URL:".length).trim()
                return rest.trimEnd('/')
            }
            val site = t.indexOf("Site:")
            if (site >= 0) {
                val rest = t.substring(site + "Site:".length).trim()
                rest.split(Regex("\\s+")).firstOrNull { it.startsWith("http://") || it.startsWith("https://") }?.let { return it.trimEnd('/') }
            }
        }
        return ""
    }

    private fun normalizedPort(value: String): String =
        value.toIntOrNull()?.takeIf { it in 1..65535 }?.toString() ?: "3131"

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
