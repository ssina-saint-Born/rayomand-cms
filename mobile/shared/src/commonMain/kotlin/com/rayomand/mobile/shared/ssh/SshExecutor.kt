package com.rayomand.mobile.shared.ssh

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

/**
 * Runs a remote shell script over SSH. The password is passed transiently for
 * the connection only and is never retained by the caller; the installer clears
 * it from the in-memory UI state once the run finishes.
 */
interface SshExecutor {
    /**
     * Execute `script` on `host` as `user`.
     * @param onLine receives each trimmed stdout line as it arrives (for a live
     *               progress display in the app).
     * @param context optional Android Context for TOFU known_hosts storage; ignored on other platforms.
     * @return the remote exit code.
     * @throws SshException on connection/auth/transport failure.
     */
    suspend fun run(
        host: String,
        user: String,
        password: String,
        port: Int,
        script: String,
        onLine: (String) -> Unit,
        context: Any? = null,
    ): Int
}

class SshException(message: String, cause: Throwable? = null) : Exception(message, cause)

// Platform-specific factory: Android receives Context for TOFU known_hosts.
// Other platforms (JVM, iOS) ignore the parameter.
expect fun createSshExecutor(context: Any? = null): SshExecutor
