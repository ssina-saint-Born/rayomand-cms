package com.rayomand.mobile.shared.ssh

import com.jcraft.jsch.ChannelExec
import com.jcraft.jsch.JSch
import com.jcraft.jsch.Session
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.io.BufferedReader
import java.io.InputStreamReader
import java.util.concurrent.CopyOnWriteArrayList
import kotlin.concurrent.thread

/**
 * Android SSH executor backed by JSch.
 *
 * The remote script is delivered on stdin from its own writer thread while two
 * reader threads pump stdout and stderr to EOF into a shared list. The exit
 * status is read only after the channel reports itself closed, then every
 * collected line is streamed to the caller.
 */
class AndroidSshExecutor : SshExecutor {

    override suspend fun run(
        host: String,
        user: String,
        password: String,
        port: Int,
        script: String,
        onLine: (String) -> Unit,
    ): Int = withContext(Dispatchers.IO) {
        val session: Session = JSch().getSession(user, host, port).apply {
            setPassword(password)
            setConfig(java.util.Hashtable<String, String>().apply {
                put("StrictHostKeyChecking", "no")
                put("UserKnownHostsFile", "/dev/null")
                put("PreferredAuthentications", "password,keyboard-interactive")
            })
            setTimeout(20_000)
            connect(25_000)
        }

        try {
            val channel = session.openChannel("exec") as ChannelExec
            try {
                channel.setCommand("bash -s")
                channel.connect(25_000)

                thread(name = "ssh-writer", isDaemon = true) {
                    try {
                        channel.getOutputStream().write(script.toByteArray(Charsets.UTF_8))
                        channel.getOutputStream().flush()
                        channel.getOutputStream().close()
                    } catch (_: Exception) { /* remote may close stdin early */ }
                }

                val collected = CopyOnWriteArrayList<String>()
                thread(name = "ssh-stdout", isDaemon = true) {
                    try {
                        val out = BufferedReader(InputStreamReader(channel.getInputStream(), Charsets.UTF_8))
                        while (true) {
                            val line = out.readLine() ?: break
                            val t = line.trimEnd('\r', '\n').trim()
                            if (t.isNotEmpty()) collected.add(t)
                        }
                    } catch (_: Exception) { /* stdout is best-effort */ }
                }
                thread(name = "ssh-stderr", isDaemon = true) {
                    try {
                        val err = BufferedReader(InputStreamReader(channel.getErrStream(), Charsets.UTF_8))
                        while (true) {
                            val line = err.readLine() ?: break
                            val t = line.trimEnd('\r', '\n').trim()
                            if (t.isNotEmpty()) collected.add(t)
                        }
                    } catch (_: Exception) { /* stderr is best-effort */ }
                }

                // Wait for the remote command to finish, then read the real exit
                // status. `exitStatus` is -1 until the channel is closed.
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

actual fun createSshExecutor(): SshExecutor = AndroidSshExecutor()
