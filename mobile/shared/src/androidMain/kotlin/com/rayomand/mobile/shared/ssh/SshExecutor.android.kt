package com.rayomand.mobile.shared.ssh

import com.jcraft.jsch.ChannelExec
import com.jcraft.jsch.JSch
import com.jcraft.jsch.Session
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.io.BufferedReader
import java.io.InputStreamReader
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.atomic.AtomicReference
import kotlin.concurrent.thread

/**
 * Android SSH executor backed by JSch.
 *
 * The remote script is sent on the channel's stdin, and both stdout and stderr
 * are streamed to the caller as they arrive. A script that never reaches the
 * server (an interrupted stdin write) is a failure, not a silent success: a
 * `bash -s` with an empty stdin exits 0, which is how an earlier version could
 * report "All done!" without installing anything. The remote exit status is
 * only accepted after the channel actually closes.
 */
class AndroidSshExecutor(
    private val timeoutMs: Long = 45 * 60 * 1000L,
    private val connectTimeoutMs: Int = 25_000,
) : SshExecutor {

    override suspend fun run(
        host: String,
        user: String,
        password: String,
        port: Int,
        script: String,
        onLine: (String) -> Unit,
    ): Int = withContext(Dispatchers.IO) {
        val session: Session = try {
            JSch().getSession(user, host, port).apply {
                setPassword(password)
                setConfig(java.util.Hashtable<String, String>().apply {
                    put("StrictHostKeyChecking", "no")
                    put("UserKnownHostsFile", "/dev/null")
                    put("PreferredAuthentications", "password,keyboard-interactive")
                })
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
}

actual fun createSshExecutor(): SshExecutor = AndroidSshExecutor()