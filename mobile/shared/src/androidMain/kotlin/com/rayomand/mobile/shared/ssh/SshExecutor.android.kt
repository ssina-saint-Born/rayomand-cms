package com.rayomand.mobile.shared.ssh

import android.content.Context
import com.jcraft.jsch.ChannelExec
import com.jcraft.jsch.HostKey
import com.jcraft.jsch.JSch
import com.jcraft.jsch.Session
import com.jcraft.jsch.UserInfo
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.io.BufferedReader
import java.io.File
import java.io.FileOutputStream
import java.io.InputStreamReader
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.atomic.AtomicReference
import kotlin.concurrent.thread

/**
 * Android SSH executor backed by JSch with TOFU (Trust-On-First-Use) host key verification.
 *
 * A persistent known_hosts file is stored in the app's private data directory.
 * - On first connection to a host, the host key is accepted and saved automatically.
 * - On subsequent connections, the host key MUST match the saved key.
 * - If the host key has changed (potential MITM), the connection is aborted with a clear security warning.
 */
class AndroidSshExecutor(
    private val timeoutMs: Long = 45 * 60 * 1000L,
    private val connectTimeoutMs: Int = 25_000,
    private val context: Context,
) : SshExecutor {

    private val knownHostsFile: File by lazy { File(context.filesDir, "known_hosts") }

    override suspend fun run(
        host: String,
        user: String,
        password: String,
        port: Int,
        script: String,
        onLine: (String) -> Unit,
        context: Any?,
    ): Int = withContext(Dispatchers.IO) {
        val jsch = JSch()
        // Load known hosts (TOFU persistence)
        try {
            jsch.setKnownHosts(knownHostsFile.absolutePath)
        } catch (_: Exception) {
            // File may not exist yet; that's fine for first connection.
        }

        val session: Session = try {
            jsch.getSession(user, host, port).apply {
                setPassword(password)
                setConfig(java.util.Hashtable<String, String>().apply {
                    // "ask" enables host key checking with our UserInfo callback.
                    put("StrictHostKeyChecking", "ask")
                    put("UserKnownHostsFile", knownHostsFile.absolutePath)
                    put("PreferredAuthentications", "password,keyboard-interactive")
                })
                // TOFU UserInfo: auto-accept on first connect, verify on subsequent.
                userInfo = TofuUserInfo(host, knownHostsFile)
                setTimeout(20_000)
                connect(connectTimeoutMs)
            }
        } catch (e: Exception) {
            throw SshException("Could not connect to $host:$port (${e.message ?: "connection failed"})", e)
        }

        try {
            val channel: ChannelExec = try {
                session.openChannel("exec") as ChannelExec
            } catch (e: Exception) {
                throw SshException("Could not open the SSH channel (${e.message ?: "channel failed"})", e)
            }

            try {
                channel.setCommand("bash -s")
                channel.connect(connectTimeoutMs)

                val collected = CopyOnWriteArrayList<String>()
                val writerError = AtomicReference<Throwable?>(null)

                val writer = thread(name = "ssh-writer", isDaemon = true) {
                    try {
                        val out = channel.outputStream
                        out.write(script.toByteArray(Charsets.UTF_8))
                        out.flush()
                        out.close()
                    } catch (e: Throwable) {
                        writerError.set(e)
                    }
                }

                val stdoutReader = thread(name = "ssh-stdout", isDaemon = true) {
                    try {
                        BufferedReader(InputStreamReader(channel.inputStream, Charsets.UTF_8)).use { reader ->
                            while (true) {
                                val line = reader.readLine() ?: break
                                val trimmed = line.trimEnd('\r', '\n').trim()
                                if (trimmed.isNotEmpty()) {
                                    collected.add(trimmed)
                                    onLine(trimmed)
                                }
                            }
                        }
                    } catch (_: Throwable) { /* best-effort; the channel close ends the wait */ }
                }

                val stderrReader = thread(name = "ssh-stderr", isDaemon = true) {
                    try {
                        BufferedReader(InputStreamReader(channel.errStream, Charsets.UTF_8)).use { reader ->
                            while (true) {
                                val line = reader.readLine() ?: break
                                val trimmed = line.trimEnd('\r', '\n').trim()
                                if (trimmed.isNotEmpty()) {
                                    collected.add(trimmed)
                                    onLine(trimmed)
                                }
                            }
                        }
                    } catch (_: Throwable) { /* best-effort; the channel close ends the wait */ }
                }

                val deadline = System.currentTimeMillis() + timeoutMs
                while (!channel.isClosed && System.currentTimeMillis() < deadline) {
                    Thread.sleep(100)
                }
                writer.join(2_000)
                stdoutReader.join(2_000)
                stderrReader.join(2_000)

                val writeFailure = writerError.get()
                if (writeFailure != null && collected.isEmpty()) {
                    throw SshException(
                        "The install script could not be sent to the server (${writeFailure.message ?: "stdin write failed"}).",
                        writeFailure,
                    )
                }
                if (!channel.isClosed) {
                    throw SshException("The remote install did not finish within ${timeoutMs / 60000} minutes.")
                }
                val exit = channel.exitStatus
                if (exit < 0) {
                    throw SshException("The server closed the session without reporting an exit status.")
                }
                if (collected.isEmpty()) {
                    throw SshException("The install script produced no output — it never ran on the server.")
                }
                exit
            } finally {
                runCatching { channel.disconnect() }
            }
        } finally {
            runCatching { session.disconnect() }
        }
    }

    /** TOFU UserInfo: on first connection (host not in known_hosts), accept and save.
     *  On subsequent connections, verify the key matches; if not, abort. */
    private class TofuUserInfo(
        private val host: String,
        private val knownHostsFile: File,
    ) : UserInfo {

        override fun getPassword(): String? = null
        override fun getPassphrase(): String? = null
        override fun promptPassphrase(message: String): Boolean = false
        override fun promptPassword(message: String): Boolean = false
        override fun showMessage(message: String) {}

        override fun promptYesNo(message: String): Boolean {
            // JSch calls this when the host key is not in known_hosts (first time)
            // or when the host key has CHANGED (potential MITM).
            // The message contains "The authenticity of host ... can't be established"
            // for first time, or "WARNING: REMOTE HOST IDENTIFICATION HAS CHANGED!" for key change.
            val isFirstTime = !message.contains("HAS CHANGED")
            if (isFirstTime) {
                // First time: accept and persist the host key.
                // JSch will automatically add it to known_hosts after we return true.
                return true
            } else {
                // Host key changed! This is a potential MITM attack. Abort loudly.
                throw SshException(
                    "SSH host key for $host has changed! This indicates a potential man-in-the-middle attack. " +
                    "Connection aborted for security. If this server was legitimately reinstalled, " +
                    "delete the known_hosts entry for this host and try again."
                )
            }
        }
    }
}

/** Creates the Android executor with the application context. */
actual fun createSshExecutor(context: Any?): SshExecutor = AndroidSshExecutor(context = context as Context)