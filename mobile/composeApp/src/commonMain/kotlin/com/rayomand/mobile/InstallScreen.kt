@file:OptIn(ExperimentalMaterial3Api::class)

package com.rayomand.mobile

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.rayomand.mobile.shared.ProjectInfo
import com.rayomand.mobile.shared.ServerMode
import com.rayomand.mobile.shared.UiState
import com.rayomand.mobile.shared.decideMode

// One-click server install. The owner only supplies the server IP and the SSH
// password. The app runs the whole install over SSH (with a live progress
// screen), then shows "Done" with the public login URL. The password is never
// kept in state — it lives only for the SSH session and is dropped afterwards.

@Composable
fun InstallScreen(
    onBack: () -> Unit,
    state: UiState,
    onInstall: (host: String, password: String, domain: String, mode: String) -> Unit,
    onCheck: (host: String, password: String) -> Unit,
) {
    val uriHandler = LocalUriHandler.current
    var host by remember { mutableStateOf("") }
    var password by remember { mutableStateOf("") }
    var domain by remember { mutableStateOf("") }

    // Reset the transient password field when the install finishes or fails.
    if (!state.installRunning && (state.installDone || state.installError != null) && password.isNotEmpty()) {
        password = ""
    }

    Scaffold(
        topBar = {
            TopAppBar(
                title = { Text("Install on your server", fontSize = 16.sp) },
                navigationIcon = {
                    IconButton(onClick = onBack) {
                        Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = "Back")
                    }
                },
            )
        },
    ) { pad ->
        Column(
            Modifier.padding(pad).fillMaxSize().padding(20.dp).verticalScroll(rememberScrollState()),
        ) {
            Text("Deploy Rayomand CMS", fontSize = 22.sp, fontWeight = androidx.compose.ui.text.font.FontWeight.Bold)
            Spacer(Modifier.height(6.dp))
            Text(
                "Enter the server IP, its password, and the domain you already pointed at this server. The app installs the CMS and its database for you.",
                fontSize = 13.sp, color = Color.Gray,
            )

            when {
                // ── Running: show a live progress list ─────────────────────
                state.installRunning -> {
                    Spacer(Modifier.height(24.dp))
                    LinearProgressIndicator(Modifier.fillMaxWidth())
                    Spacer(Modifier.height(16.dp))
                    Text("Installing on your server…", fontWeight = androidx.compose.ui.text.font.FontWeight.SemiBold)
                    Spacer(Modifier.height(8.dp))
                    if (state.installProgress.isEmpty()) {
                        Text("Connecting…", fontSize = 13.sp, color = Color.Gray)
                    } else {
                        Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
                            val tail = state.installProgress.takeLast(12)
                            tail.forEach { line ->
                                val clean = line.removePrefix("\u001B").replace(Regex("\\[[0-9;]*m"), "").trim()
                                if (clean.isNotEmpty()) {
                                    Text(clean, fontSize = 12.sp, color = Color(0xFF9CA3AF), maxLines = 1)
                                }
                            }
                        }
                    }
                }

                // ── Done: show the public login URL ────────────────────────
                state.installDone -> {
                    Spacer(Modifier.height(24.dp))
                    Icon(Icons.Filled.CheckCircle, contentDescription = null, tint = Color(0xFF16A34A), modifier = Modifier.size(44.dp))
                    Spacer(Modifier.height(12.dp))
                    Text("All done!", fontSize = 20.sp, fontWeight = androidx.compose.ui.text.font.FontWeight.Bold)
                    Spacer(Modifier.height(6.dp))
                    Text("Your site is ready. Open the link below in any browser and create your owner account.", fontSize = 13.sp, color = Color.Gray)
                    Spacer(Modifier.height(16.dp))
                    val url = state.installLoginUrl.ifEmpty { if (domain.isNotBlank()) "http://${domain.trim()}:3131/auth/sign-in" else "http://${host}:3131/auth/sign-in" }
                    Card(Modifier.fillMaxWidth(), colors = CardDefaults.cardColors(containerColor = Color(0xFFEEF2FF))) {
                        Column(Modifier.padding(16.dp)) {
                            Text("Your CMS login link", fontSize = 12.sp, color = Color.Gray)
                            Spacer(Modifier.height(4.dp))
                            Text(url, fontSize = 15.sp, fontWeight = androidx.compose.ui.text.font.FontWeight.SemiBold)
                            Spacer(Modifier.height(10.dp))
                            Button(onClick = { uriHandler.openUri(url) }, modifier = Modifier.fillMaxWidth()) {
                                Icon(Icons.Filled.OpenInNew, contentDescription = null, modifier = Modifier.size(16.dp))
                                Spacer(Modifier.width(6.dp))
                                Text("Open your CMS")
                            }
                        }
                    }
                    Spacer(Modifier.height(8.dp))
                    // The one-shot setup token, shown exactly once so the owner
                    // can paste it when creating the first admin account.
                    val setupToken = state.installSetupToken
                    if (setupToken.isNotBlank()) {
                        val clipboard = androidx.compose.ui.platform.LocalClipboardManager.current
                        var copied by remember { mutableStateOf(false) }
                        Card(Modifier.fillMaxWidth(), colors = CardDefaults.cardColors(containerColor = Color(0xFFFEF3C7))) {
                            Column(Modifier.padding(16.dp)) {
                                Text("Setup token (shown once)", fontSize = 12.sp, color = Color.Gray)
                                Spacer(Modifier.height(4.dp))
                                Text(setupToken, fontSize = 13.sp, fontWeight = androidx.compose.ui.text.font.FontWeight.SemiBold)
                                Spacer(Modifier.height(10.dp))
                                OutlinedButton(
                                    onClick = {
                                        clipboard.setText(androidx.compose.ui.text.AnnotatedString(setupToken))
                                        copied = true
                                    },
                                    modifier = Modifier.fillMaxWidth(),
                                ) {
                                    Icon(Icons.Filled.ContentCopy, contentDescription = null, modifier = Modifier.size(16.dp))
                                    Spacer(Modifier.width(6.dp))
                                    Text(if (copied) "Copied" else "Copy token")
                                }
                                Spacer(Modifier.height(6.dp))
                                Text(
                                    "Paste it on the registration page to create your admin account. It is shown only here — if you lose it, read SETUP_TOKEN from the .env file on your server.",
                                    fontSize = 11.sp,
                                    color = Color.Gray,
                                )
                            }
                        }
                        Spacer(Modifier.height(8.dp))
                    }
                    Text("The app already speaks to this site — go back and sign in with your username and password only.", fontSize = 11.sp, color = Color.Gray)
                }

                // ── Error ──────────────────────────────────────────────────
                state.installError != null -> {
                    Spacer(Modifier.height(24.dp))
                    Icon(Icons.Filled.ErrorOutline, contentDescription = null, tint = MaterialTheme.colorScheme.error, modifier = Modifier.size(44.dp))
                    Spacer(Modifier.height(12.dp))
                    Text("Install failed", fontSize = 20.sp, fontWeight = androidx.compose.ui.text.font.FontWeight.Bold)
                    Spacer(Modifier.height(6.dp))
                    Text(state.installError ?: "", fontSize = 13.sp, color = MaterialTheme.colorScheme.error)
                    Spacer(Modifier.height(16.dp))
                    Button(onClick = { onInstall(host, password, domain.trim(), state.serverMode) }, modifier = Modifier.fillMaxWidth()) {
                        Text("Try again")
                    }
                }

                // ── Idle: collect host + password ───────────────────────────
                else -> {
                    Spacer(Modifier.height(20.dp))
                    OutlinedTextField(
                        value = host, onValueChange = { host = it },
                        label = { Text("Server IP or domain") },
                        placeholder = { Text("e.g. 203.0.113.10") },
                        singleLine = true,
                        isError = host.isNotEmpty() && !ProjectInfo.isValidHost(host),
                        supportingText = { if (host.isNotEmpty() && !ProjectInfo.isValidHost(host)) Text("Use an IP address or DNS hostname.") },
                        modifier = Modifier.fillMaxWidth(),
                        keyboardOptions = androidx.compose.foundation.text.KeyboardOptions(imeAction = androidx.compose.ui.text.input.ImeAction.Next),
                    )
                    Spacer(Modifier.height(12.dp))
                    OutlinedTextField(
                        value = password, onValueChange = { password = it },
                        label = { Text("Server password") },
                        singleLine = true,
                        visualTransformation = PasswordVisualTransformation(),
                        keyboardOptions = androidx.compose.foundation.text.KeyboardOptions(keyboardType = KeyboardType.Password, imeAction = androidx.compose.ui.text.input.ImeAction.Done),
                        modifier = Modifier.fillMaxWidth(),
                    )
                    Spacer(Modifier.height(12.dp))
                    OutlinedTextField(
                        value = domain, onValueChange = { domain = it },
                        label = { Text("Site address (domain)") },
                        placeholder = { Text("e.g. cms.example.com") },
                        singleLine = true,
                        isError = domain.isNotEmpty() && !ProjectInfo.isValidHost(domain),
                        supportingText = {
                            if (domain.isNotEmpty() && !ProjectInfo.isValidHost(domain)) Text("Use a domain name that already points to this server.")
                        },
                        modifier = Modifier.fillMaxWidth(),
                        keyboardOptions = androidx.compose.foundation.text.KeyboardOptions(imeAction = androidx.compose.ui.text.input.ImeAction.Done),
                    )
                    Spacer(Modifier.height(4.dp))
                    Text(
                        "The domain you already pointed to this server. The app installs over SSH with the IP and password, and at the end shows your login link on the domain — no IP anywhere.",
                        fontSize = 11.sp, color = Color.Gray,
                    )
                    Spacer(Modifier.height(16.dp))
                    // What the server already has: the probe decides whether
                    // this is a fresh install, a cleanup of leftovers, or a
                    // repair of a live site.
                    if (state.probeRunning) {
                        LinearProgressIndicator(Modifier.fillMaxWidth())
                        Spacer(Modifier.height(8.dp))
                        Text("Checking the server…", fontSize = 12.sp, color = Color.Gray)
                    }
                    state.probeError?.let { message ->
                        Text(message, fontSize = 12.sp, color = MaterialTheme.colorScheme.error)
                        Spacer(Modifier.height(8.dp))
                    }
                    state.serverProbe?.let { probe ->
                        val mode = probe.decideMode()
                        val summary = when (mode) {
                            ServerMode.FRESH -> "Server is clean — a fresh install can start."
                            ServerMode.CLEAN -> "An unfinished install was found (leftover files). They will be removed first, then the install starts clean."
                            ServerMode.REPAIR -> "A working CMS with data is installed. It will be repaired (updated and restarted) — your data is kept."
                        }
                        Card(
                            Modifier.fillMaxWidth(),
                            colors = CardDefaults.cardColors(containerColor = Color(0xFFEEF2FF)),
                        ) {
                            Column(Modifier.padding(12.dp)) {
                                Text("Server check", fontSize = 11.sp, color = Color.Gray)
                                Text(summary, fontSize = 13.sp)
                            }
                        }
                        Spacer(Modifier.height(8.dp))
                    }
                    OutlinedButton(
                        onClick = { onCheck(host, password) },
                        enabled = !state.probeRunning && host.isNotBlank() && password.isNotBlank() && ProjectInfo.isValidHost(host),
                        modifier = Modifier.fillMaxWidth(),
                    ) {
                        Text(if (state.serverProbe == null) "Check the server first" else "Check again")
                    }
                    Spacer(Modifier.height(12.dp))
                    Button(
                        onClick = { onInstall(host, password, domain.trim(), state.serverMode) },
                        enabled = host.isNotBlank() && password.isNotBlank() && ProjectInfo.isValidHost(host) && (domain.isBlank() || ProjectInfo.isValidHost(domain.trim())),
                        modifier = Modifier.fillMaxWidth(),
                    ) {
                        Icon(Icons.Filled.Dns, contentDescription = null, modifier = Modifier.size(18.dp))
                        Spacer(Modifier.width(8.dp))
                        Text(
                            when (state.serverMode) {
                                "clean" -> "Clean and install"
                                "repair" -> "Repair installation"
                                else -> "Install now"
                            },
                        )
                    }
                    Spacer(Modifier.height(8.dp))
                    Text(
                        "The password is used only to open the SSH session and is cleared when the install finishes.",
                        fontSize = 11.sp, color = Color.Gray,
                    )
                }
            }
        }
    }
}
