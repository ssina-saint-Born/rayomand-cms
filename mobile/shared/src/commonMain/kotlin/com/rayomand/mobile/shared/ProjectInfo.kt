package com.rayomand.mobile.shared

// Single source of truth for where the CMS source lives. The in-app installer
// builds commands from these values so the app always pulls the official repo.

object ProjectInfo {
    const val REPO_WEB = "https://github.com/ssina-saint-Born/rayomand-cms"
    const val REPO_HTTPS = "https://github.com/ssina-saint-Born/rayomand-cms.git"
    const val APP_VERSION = "1.2.0"

    private const val PLACEHOLDER_HOST = "<your-server-ip>"
    private val sshUserPattern = Regex("[A-Za-z0-9_][A-Za-z0-9._-]*")
    private val hostPattern = Regex("[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?\\.?")
    private val ipv6Pattern = Regex("\\[[0-9A-Fa-f:.]+\\]")

    private fun shellQuote(value: String): String = "'" + value.replace("'", "'\"'\"'") + "'"

    private fun normalizedPort(value: String): String =
        value.toIntOrNull()?.takeIf { it in 1..65535 }?.toString() ?: "3131"

    fun isValidPort(value: String): Boolean = value.toIntOrNull() in 1..65535

    fun isValidSshUser(value: String): Boolean = sshUserPattern.matches(value)

    fun isValidHost(value: String): Boolean =
        value == PLACEHOLDER_HOST || hostPattern.matches(value) || ipv6Pattern.matches(value)

    fun isValidInstallDir(value: String): Boolean =
        value.length > 1 && value.startsWith("/") && value.none { it < ' ' || it == '\u007f' }

    private fun sshTarget(sshUser: String, host: String): String {
        val user = sshUser.ifBlank { "root" }
        val targetHost = host.ifBlank { PLACEHOLDER_HOST }
        require(isValidSshUser(user)) { "SSH user must contain only letters, digits, dots, underscores, or hyphens." }
        require(isValidHost(targetHost)) { "Server host must be an IP address or DNS hostname." }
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
        // The quoted heredoc is one local command. SSH receives a fixed remote
        // command, and every operator-controlled value is quoted on its own side.
        appendLine("ssh -- ${shellQuote(target)} ${shellQuote("bash -s")} <<'REMOTE'")
        appendLine("set -euo pipefail")
        appendLine("install_dir=${shellQuote(dir)}")
        appendLine("repo_url=${shellQuote(REPO_HTTPS)}")
        prepare()
        append(cloneOrUpdate())
        install()
        appendLine("REMOTE")
    }

    // Bare metal: clone/update, probe any existing PostgreSQL health and
    // credentials, provision only when absent, write one DATABASE_URL, build,
    // and install the systemd service. All secrets are generated remotely.
    fun bareMetalCommand(installDir: String, webPort: String, sshUser: String, host: String): String {
        val dir = installPath(installDir)
        val port = normalizedPort(webPort)
        return remotePayload(sshTarget(sshUser, host), dir) {
            appendLine("sudo bash scripts/provision-postgres.sh")
            appendLine("sudo env WEB_PORT=${shellQuote(port)} bash ./install.sh --yes")
        }
    }

    // Docker: verify the Engine daemon and Compose plugin before changing the
    // checkout, then let configure-docker.sh generate DATABASE_URL and secrets
    // on the server. No secret is ever part of the copied command.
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
            appendLine("printf 'Site: http://<server>:%s\\n' ${shellQuote(port)}")
        }
    }
}
