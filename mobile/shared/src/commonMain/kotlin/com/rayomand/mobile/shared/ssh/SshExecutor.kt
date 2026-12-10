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
    ): Int
}

class SshException(message: String, cause: Throwable? = null) : Exception(message, cause)

expect fun createSshExecutor(): SshExecutor
