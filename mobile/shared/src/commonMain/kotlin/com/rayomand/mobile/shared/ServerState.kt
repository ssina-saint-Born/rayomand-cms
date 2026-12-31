package com.rayomand.mobile.shared

// Server inspection: what a failed or previous install left behind, and what
// the installer may do about it. The app runs a read-only probe over SSH,
// classifies the result here, and sends the matching install mode.
//
// The classification is deliberately biased toward protecting data: anything
// that cannot be proven empty is treated as a live site.

enum class ServerMode { FRESH, CLEAN, REPAIR }

data class ServerProbe(
    /** /opt/rayomand (or any install directory) exists. */
    val hasRepo: Boolean = false,
    /** A `rayomand` systemd service exists and is active. */
    val serviceActive: Boolean = false,
    /** A PostgreSQL server is listening on 127.0.0.1:5432. */
    val postgresRunning: Boolean = false,
    /** An .env with a DATABASE_URL exists. */
    val hasDatabaseUrl: Boolean = false,
    /** Rows in the users table, or null when it could not be read. */
    val userCount: Int? = null,
    /** Rows in the posts table, or null when it could not be read. */
    val postCount: Int? = null,
    /** A stuck apt/dpkg lock from an interrupted install. */
    val aptLocked: Boolean = false,
    /** Half-built leftovers: a source-built PostgreSQL tree or download. */
    val hasSourceBuild: Boolean = false,
    /** A Rayomand Compose app or caddy container is running for /opt/rayomand. */
    val dockerActive: Boolean = false,
    /** A Rayomand Compose postgres container is running for /opt/rayomand. */
    val dockerPostgresRunning: Boolean = false,
    /** Any Rayomand Compose container, pgdata volume, or .env DATABASE_URL host postgres. */
    val dockerStack: Boolean = false,
) {
    /** Human-readable summary for the install screen, in plain words. */
    fun describe(): String = when (decideMode()) {
        ServerMode.REPAIR -> "A working CMS with data is installed"
        ServerMode.CLEAN -> "Leftovers from an unfinished install"
        ServerMode.FRESH -> "Nothing is installed yet"
    }
}

fun ServerProbe.decideMode(): ServerMode {
    // A running database with rows is someone's live site — never wipe it.
    // An unreadable count on a running database is treated the same way,
    // because the alternative destroys data we could not check.
    if (serviceActive || dockerActive) return ServerMode.REPAIR
    if ((postgresRunning || dockerPostgresRunning) && (userCount == null || userCount > 0)) return ServerMode.REPAIR
    if (postCount != null && postCount > 0) return ServerMode.REPAIR
    if (dockerStack && hasDatabaseUrl) return ServerMode.REPAIR
    val leftovers = hasRepo || postgresRunning || dockerPostgresRunning || dockerStack || hasDatabaseUrl || aptLocked || hasSourceBuild
    return if (leftovers) ServerMode.CLEAN else ServerMode.FRESH
}

/** Parse the probe output (RYOMAND_INSPECT key=value lines) into a probe. */
fun parseProbe(output: List<String>): ServerProbe {
    val values = mutableMapOf<String, String>()
    for (line in output) {
        val clean = line.trim().removePrefix("RYOMAND_INSPECT:")
        // The probe prints every key on one line: repo=no service=no ...
        for (token in clean.split(Regex("\\s+"))) {
            val separator = token.indexOf('=')
            if (separator <= 0) continue
            values[token.substring(0, separator).trim()] = token.substring(separator + 1).trim()
        }
    }
    fun boolean(key: String) = values[key] == "yes"
    fun count(key: String) = values[key]?.toIntOrNull()
    return ServerProbe(
        hasRepo = boolean("repo"),
        serviceActive = boolean("service"),
        postgresRunning = boolean("postgres"),
        hasDatabaseUrl = boolean("db_url"),
        userCount = count("users"),
        postCount = count("posts"),
        aptLocked = boolean("apt_locked"),
        hasSourceBuild = boolean("source_build"),
        dockerActive = boolean("docker_active"),
        dockerPostgresRunning = boolean("docker_postgres"),
        dockerStack = boolean("docker_stack"),
    )
}