package com.rayomand.mobile.shared.ssh

/**
 * iOS SSH executor. iOS needs a native SSH client (e.g. NMSSH / libssh2); the
 * Android and JVM targets use JSch. This target is only compiled on macOS, so
 * a clean stub is provided here; wire it to a native client before shipping an
 * iOS build that performs installs.
 */
class IosSshExecutor : SshExecutor {
    override suspend fun run(
        host: String,
        user: String,
        password: String,
        port: Int,
        script: String,
        onLine: (String) -> Unit,
        context: Any? = null,
    ): Int {
        throw NotImplementedError("iOS SSH install helper requires a native SSH client; build the Android APK for installs.")
    }
}

actual fun createSshExecutor(context: Any? = null): SshExecutor = IosSshExecutor()
