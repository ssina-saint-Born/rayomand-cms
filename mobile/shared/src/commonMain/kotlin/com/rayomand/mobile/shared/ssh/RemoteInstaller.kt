package com.rayomand.mobile.shared.ssh

import com.rayomand.mobile.shared.ServerProbe
import com.rayomand.mobile.shared.parseProbe
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow

/**
 * Drives the fully-automatic install on the owner's server. It builds the one-
 * shot remote script (clone the official repo + run the auto-installer) and
 * executes it over SSH, streaming output lines for a live progress view.
 *
 * The password is used only to open the session; the caller clears it from the
 * UI state as soon as [run] returns, and no reference to it survives here.
 */
class RemoteInstaller(
    private val androidContext: Any? = null,
) {
    private val executor: SshExecutor by lazy { createSshExecutor(androidContext) }
    data class InstallResult(
        val exitCode: Int,
        val loginUrl: String,
        val lastLines: List<String>,
        val succeeded: Boolean,
        /** One-shot setup token for creating the first admin account. */
        val setupToken: String = "",
    )

    private val _status = MutableStateFlow<String?>(null)
    val status: StateFlow<String?> = _status.asStateFlow()

    private val _lastLines = MutableStateFlow<List<String>>(emptyList())
    val lastLines: StateFlow<List<String>> = _lastLines.asStateFlow()

    fun reset() {
        _status.value = null
        _lastLines.value = emptyList()
    }

    /**
     * Run the install. `onProgress` is called with each trimmed output line for
     * a live loading screen; the password is consumed here and must be cleared
     * by the caller afterwards.
     */
    suspend fun run(
        host: String,
        password: String,
        port: Int = 22,
        webPort: String = "80",
        domain: String = "",
        mode: String = "fresh",
        onProgress: (String) -> Unit = {},
    ): InstallResult {
        val script = com.rayomand.mobile.shared.ProjectInfo.installScript(host, webPort, domain, mode)
        val lines = mutableListOf<String>()
        // The installer prints the setup token early, long before the build
        // finishes, while the kept window is only the last 200 lines — so the
        // token is captured as it streams past, never reconstructed from the
        // tail.
        var tokenLabelSeen = false
        var streamedSetupToken = ""
        val exit = executor.run(
            host = host,
            user = "root",
            password = password,
            port = port,
            script = script,
            onLine = { line ->
                lines.add(line)
                if (lines.size > 200) lines.removeAt(0)
                if (streamedSetupToken.isEmpty()) {
                    if (line.contains("setup token", ignoreCase = true)) {
                        tokenLabelSeen = true
                        val inline = com.rayomand.mobile.shared.ProjectInfo.setupTokenFromLine(line)
                        if (inline.isNotEmpty()) streamedSetupToken = inline
                    } else if (tokenLabelSeen) {
                        tokenLabelSeen = false
                        streamedSetupToken = com.rayomand.mobile.shared.ProjectInfo.setupTokenFromLine(line)
                    }
                }
                _lastLines.value = lines.toList()
                onProgress(line)
            },
            context = androidContext,
        )
        val loginUrl = com.rayomand.mobile.shared.ProjectInfo.extractLoginUrl(lines)
        val setupToken = streamedSetupToken.ifEmpty {
            com.rayomand.mobile.shared.ProjectInfo.extractSetupToken(lines)
        }
        return InstallResult(
            exitCode = exit,
            loginUrl = loginUrl,
            lastLines = lines.toList(),
            // Exit 0 alone is not proof: a script that never ran can still exit
            // 0, so the final login URL the script prints must be there too.
            succeeded = exit == 0 && loginUrl.isNotEmpty(),
            setupToken = setupToken,
        )
    }

    /**
     * Read-only probe: what is already on this server? Nothing is changed;
     * the result tells the app whether a fresh, clean or repair install is
     * the safe choice.
     */
    suspend fun inspect(host: String, password: String, port: Int = 22): ServerProbe {
        val lines = mutableListOf<String>()
        executor.run(
            host = host,
            user = "root",
            password = password,
            port = port,
            script = com.rayomand.mobile.shared.ProjectInfo.inspectScript(),
            onLine = { line -> lines.add(line) },
            context = androidContext,
        )
        return parseProbe(lines)
    }
}
