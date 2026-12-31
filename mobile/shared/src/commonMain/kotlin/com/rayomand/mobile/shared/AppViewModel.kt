package com.rayomand.mobile.shared

import com.rayomand.mobile.shared.ssh.RemoteInstaller
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch

// Screen state and actions, kept platform-agnostic so both Android and iOS
// reuse it. The Compose UI observes `state`; the owner supplies a scope.

data class UiState(
    val loading: Boolean = false,
    val signedIn: Boolean = false,
    val user: User? = null,
    val site: Site = Site(),
    val capabilities: Capabilities = Capabilities(),
    val notifications: List<Notification> = emptyList(),
    val unread: Int = 0,
    val content: List<ContentItem> = emptyList(),
    val comments: List<Comment> = emptyList(),
    val error: String? = null,
    val baseUrl: String = "",
    // Install flow state — the password is never stored here.
    val installRunning: Boolean = false,
    val installProgress: List<String> = emptyList(),
    val installDone: Boolean = false,
    val installLoginUrl: String = "",
    val installError: String? = null,
    /** One-shot setup token for the first admin account, shown once. */
    val installSetupToken: String = "",
    // What the read-only probe found on the server, and the install mode it
    // implies; the probe is null until it has run.
    val serverProbe: ServerProbe? = null,
    val serverMode: String = "fresh",
    val probeRunning: Boolean = false,
    val probeError: String? = null,
)

class AppViewModel(
    private val store: SessionStore,
    private val scope: CoroutineScope,
    private val platform: String,
    private val androidContext: Any? = null,
) {
    private val _state = MutableStateFlow(UiState(baseUrl = store.baseUrl))
    val state: StateFlow<UiState> = _state.asStateFlow()

    private val api = ApiClient(store.baseUrl)
    private val installer = RemoteInstaller(androidContext = androidContext)

    init {
        api.setToken(store.token)
        if (store.token != null) refresh()
    }

    fun setBaseUrl(url: String) {
        store.baseUrl = url
        _state.value = _state.value.copy(baseUrl = store.baseUrl)
    }

    fun signIn(username: String, password: String, appVersion: String) {
        scope.launch {
            _state.value = _state.value.copy(loading = true, error = null)
            try {
                val client = ApiClient(store.baseUrl)
                val auth = client.login(username, password, store.deviceId, platform, appVersion)
                store.token = auth.token
                client.setToken(auth.token)
                _state.value = _state.value.copy(signedIn = true, loading = false, user = auth.user)
                refresh()
            }
            catch (e: Exception) {
                _state.value = _state.value.copy(loading = false, error = e.message ?: "Sign-in failed")
            }
        }
    }

    fun refresh() {
        scope.launch {
            _state.value = _state.value.copy(loading = true, error = null)
            try {
                val client = ApiClient(store.baseUrl).also { it.setToken(store.token) }
                val boot = client.bootstrap()
                val feed = client.notifications(deviceId = store.deviceId)
                val content = runCatching { client.content() }.getOrNull()
                val comments = runCatching { client.moderation() }.getOrNull()
                _state.value = _state.value.copy(
                    loading = false,
                    signedIn = true,
                    user = boot.user,
                    site = boot.site,
                    capabilities = boot.capabilities,
                    unread = feed.unread,
                    notifications = feed.notifications,
                    content = content?.items ?: emptyList(),
                    comments = comments?.items ?: emptyList(),
                )
            }
            catch (e: ApiException) {
                if (e.status == 401) signOut()
                else _state.value = _state.value.copy(loading = false, error = e.message)
            }
            catch (e: Exception) {
                _state.value = _state.value.copy(loading = false, error = e.message ?: "Could not reach the server")
            }
        }
    }

    fun markRead(id: Int) {
        scope.launch {
            try {
                val client = ApiClient(store.baseUrl).also { it.setToken(store.token) }
                val result = client.markRead(listOf(id))
                _state.value = _state.value.copy(
                    unread = result.unread,
                    notifications = _state.value.notifications.map { if (it.id == id) it.copy(readAt = "now") else it },
                )
            }
            catch (_: Exception) { /* the next refresh will reconcile */ }
        }
    }

    fun moderate(id: Int, action: String) {
        scope.launch {
            try {
                val client = ApiClient(store.baseUrl).also { it.setToken(store.token) }
                client.moderate(id, action)
                _state.value = _state.value.copy(comments = _state.value.comments.filterNot { it.id == id })
            }
            catch (e: Exception) {
                _state.value = _state.value.copy(error = e.message)
            }
        }
    }

    fun signOut() {
        store.clear()
        _state.value = UiState(baseUrl = store.baseUrl)
    }

    // ── One-click install ─────────────────────────────────────────────────────
    fun resetInstall() {
        installer.reset()
        _state.value = _state.value.copy(
            installRunning = false,
            installProgress = emptyList(),
            installDone = false,
            installLoginUrl = "",
            installError = null,
            installSetupToken = "",
        )
    }

    /**
     * Read-only probe of the server before installing: is it clean, does it
     * hold the leftovers of an unfinished attempt, or is it a live site?
     * Nothing is changed; the answer picks the install mode.
     */
    fun checkServer(host: String, password: String) {
        _state.value = _state.value.copy(probeRunning = true, probeError = null, serverProbe = null, serverMode = "fresh")
        scope.launch {
            try {
                val probe = installer.inspect(host, password)
                val mode = probe.decideMode()
                _state.value = _state.value.copy(
                    probeRunning = false,
                    serverProbe = probe,
                    serverMode = when (mode) {
                        ServerMode.FRESH -> "fresh"
                        ServerMode.CLEAN -> "clean"
                        ServerMode.REPAIR -> "repair"
                    },
                )
            }
            catch (e: Exception) {
                _state.value = _state.value.copy(
                    probeRunning = false,
                    probeError = e.message ?: "Could not check the server. Check the IP and password.",
                )
            }
        }
    }

    /**
     * Install the CMS on the owner's server. Takes only the host IP and the SSH
     * password. The password lives in this call's frame only; after the run it
     * is cleared from the UI state and never stored.
     */
    fun installOnServer(host: String, password: String, webPort: String = "80", domain: String = "", mode: String = "fresh") {
        resetInstall()
        _state.value = _state.value.copy(installRunning = true, serverMode = mode)
        scope.launch {
            try {
                val result = installer.run(
                    host = host,
                    password = password,
                    webPort = webPort,
                    domain = domain,
                    mode = mode,
                    onProgress = { line ->
                        _state.value = _state.value.copy(
                            installProgress = _state.value.installProgress + line,
                        )
                    },
                )
                _state.value = _state.value.copy(
                    installRunning = false,
                    installDone = result.succeeded,
                    installLoginUrl = result.loginUrl,
                    installSetupToken = result.setupToken,
                    installError = if (result.succeeded) null
                        else com.rayomand.mobile.shared.ProjectInfo.installErrorMessage(result.lastLines)
                            .ifEmpty { "Install failed with exit ${result.exitCode}" },
                )
                // The app now talks to the freshly installed site through the owner's
                // domain, so sign-in needs only username and password. Only the
                // origin belongs in the stored base URL; the page path
                // (/auth/sign-in) would break every later /api call.
                if (result.succeeded) {
                    val stored = result.loginUrl.takeIf { it.startsWith("http") }?.let { link ->
                        val schemeEnd = link.indexOf("://") + 3
                        val pathStart = link.indexOf('/', schemeEnd)
                        if (pathStart < 0) link else link.substring(0, pathStart)
                    } ?: store.baseUrl
                    setBaseUrl(stored)
                }
            }
            catch (e: Exception) {
                _state.value = _state.value.copy(
                    installRunning = false,
                    installDone = false,
                    installError = e.message ?: "Could not reach the server over SSH",
                )
            }
            finally {
                // The password is a local parameter; never store it in state.
            }
        }
    }
}
