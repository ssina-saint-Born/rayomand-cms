package com.rayomand.mobile.shared.ssh

import com.jcraft.jsch.JSch
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.io.BufferedReader
import java.io.InputStreamReader
import java.util.concurrent.CopyOnWriteArrayList
import kotlin.concurrent.thread

/**
 * JVM SSH executor (used by the shared JVM tests). Mirrors the Android path so
 * the installer logic is testable on the desktop.
 */
class JvmSshExecutor : SshExecutor {
    override suspend fun run(
        host: String,
        user: String,
        password: String,
        port: Int,
        script: String,
        onLine: (String) -> Unit,
    ): Int = withContext(Dispatchers.IO) {
        val session = JSch().getSession(user, host, port).apply {
            setPassword(password)
            setConfig(java.util.Hashtable<String, String>().apply {
                put("StrictHostKeyChecking", "no")
                put("UserKnownHostsFile", "/dev/null")
                put("PreferredAuthentications", "password,keyboard-interactive")
            })
            connect(25_000)
        }
        try {
            val channel = session.openChannel("exec") as com.jcraft.jsch.ChannelExec
            try {
                channel.setCommand("bash -s")
                channel.connect(25_000)

                thread(name = "ssh-writer", isDaemon = true) {
                    try {
                        channel.getOutputStream().write(script.toByteArray(Charsets.UTF_8))
                        channel.getOutputStream().flush()
                        channel.getOutputStream().close()
                    } catch (_: Exception) { }
                }

                // Readers run to EOF naturally (readLine returns null at close);
                // each line is collected into a shared thread-safe list.
                val collected = CopyOnWriteArrayList<String>()
                thread(name = "ssh-stdout", isDaemon = true) {
                    try {
                        val out = BufferedReader(InputStreamReader(channel.getInputStream(), Charsets.UTF_8))
                        while (true) {
                            val line = out.readLine() ?: break
                            val t = line.trimEnd('\r', '\n').trim()
                            if (t.isNotEmpty()) collected.add(t)
                        }
                    } catch (_: Exception) { }
                }
                thread(name = "ssh-stderr", isDaemon = true) {
                    try {
                        val err = BufferedReader(InputStreamReader(channel.getErrStream(), Charsets.UTF_8))
                        while (true) {
                            val line = err.readLine() ?: break
                            val t = line.trimEnd('\r', '\n').trim()
                            if (t.isNotEmpty()) collected.add(t)
                        }
                    } catch (_: Exception) { }
                }

                var attempts = 0
                while (!channel.isClosed() && attempts < 600) {
                    Thread.sleep(100)
                    attempts++
                }
                Thread.sleep(300)
                val exit = channel.exitStatus
                collected.forEach { onLine(it) }
                channel.disconnect()
                exit
            } finally {
                runCatching { channel.disconnect() }
            }
        } finally {
            runCatching { session.disconnect() }
        }
    }
}

actual fun createSshExecutor(): SshExecutor = JvmSshExecutor()
