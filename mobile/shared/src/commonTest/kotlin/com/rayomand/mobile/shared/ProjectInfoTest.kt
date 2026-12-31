package com.rayomand.mobile.shared

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertFailsWith
import kotlin.test.assertTrue

class ProjectInfoTest {
    private val host = "203.0.113.10"

    @Test
    fun repoUrlIsTheOfficialRepository() {
        assertEquals("https://github.com/ssina-saint-Born/rayomand-cms", ProjectInfo.REPO_WEB)
        assertEquals("https://github.com/ssina-saint-Born/rayomand-cms.git", ProjectInfo.REPO_HTTPS)
    }

    @Test
    fun dockerCommandIsOneStrictRemotePayload() {
        val cmd = ProjectInfo.dockerCommand("/opt/rayomand", "3131", "root", host)
        assertTrue(cmd.startsWith("ssh -- 'root@$host' 'bash -s' <<'REMOTE'\n"), cmd)
        assertEquals(1, Regex("(?m)^ssh ").findAll(cmd).count(), cmd)
        assertEquals(1, Regex("(?m)^REMOTE$").findAll(cmd).count(), cmd)
        assertTrue(cmd.contains("<<'REMOTE'\n"), cmd)
        assertTrue(cmd.contains("set -euo pipefail\n"), cmd)
        assertTrue(cmd.trimEnd().endsWith("REMOTE"), cmd)
        assertTrue(cmd.contains("git clone --"), cmd)
        assertTrue(cmd.contains("configure-docker.sh --web-port '3131'"), cmd)
        assertTrue(cmd.contains("docker compose up -d --build"), cmd)
        assertFalse(cmd.contains("POSTGRES_PASSWORD"), cmd)
        assertFalse(cmd.contains("sed -i"), cmd)
    }

    @Test
    fun dockerCommandChecksEngineAndComposeBeforeChangingTheCheckout() {
        val cmd = ProjectInfo.dockerCommand("/opt/rayomand", "3131", "root", host)
        val engine = cmd.indexOf("docker info")
        val compose = cmd.indexOf("docker compose version")
        val clone = cmd.indexOf("git clone --")
        assertTrue(engine >= 0 && compose > engine && clone > compose, cmd)
        assertTrue(cmd.contains("Docker Engine is not running"), cmd)
        assertTrue(cmd.contains("Docker Compose plugin is required"), cmd)
    }

    @Test
    fun bareMetalCommandIsOneStrictPayloadWithHealthAwareProvisioning() {
        val cmd = ProjectInfo.bareMetalCommand("/opt/rayomand", "3131", "root", host)
        assertTrue(cmd.startsWith("ssh -- 'root@$host' 'bash -s' <<'REMOTE'\n"), cmd)
        assertEquals(1, Regex("(?m)^ssh ").findAll(cmd).count(), cmd)
        assertEquals(1, Regex("(?m)^REMOTE$").findAll(cmd).count(), cmd)
        assertTrue(cmd.contains("set -euo pipefail\n"), cmd)
        val provision = cmd.indexOf("sudo bash scripts/provision-postgres.sh")
        val install = cmd.indexOf("install.sh --yes")
        assertTrue(provision >= 0 && install > provision, cmd)
        assertTrue(cmd.contains("WEB_PORT='3131'"), cmd)
        assertFalse(cmd.contains("POSTGRES_PASSWORD"), cmd)
        assertFalse(cmd.contains("apt-get"), "package installation decisions belong to the probing provision script")
        assertFalse(cmd.contains("dnf install"), "package installation decisions belong to the probing provision script")
    }

    @Test
    fun copiedCommandsNeverEmbedGeneratedSecrets() {
        for (cmd in listOf(
            ProjectInfo.dockerCommand("/opt/rayomand", "3131", "root", host),
            ProjectInfo.bareMetalCommand("/opt/rayomand", "3131", "root", host),
        )) {
            assertFalse(Regex("[0-9a-f]{64}").containsMatchIn(cmd), cmd)
            assertFalse(cmd.contains("DATABASE_URL=postgresql://"), cmd)
            assertFalse(cmd.contains("SETUP_TOKEN="), cmd)
            assertFalse(cmd.contains("MAIL_SESSION_SECRET="), cmd)
        }
    }

    @Test
    fun repeatedRunsPullInsteadOfCloningIntoAnExistingDirectory() {
        val cmd = ProjectInfo.dockerCommand("/opt/rayomand", "", "", "")
        assertTrue(cmd.contains("\"\$install_dir/.git\""), cmd)
        assertTrue(cmd.contains("pull --ff-only"), cmd)
        assertTrue(cmd.contains("'root@<your-server-ip>'"), cmd)
        assertTrue(cmd.contains("/opt/rayomand"), cmd)
        assertTrue(cmd.contains("80"), cmd)
    }

    @Test
    fun invalidPortFallsBackAndIsRejectedByValidation() {
        val cmd = ProjectInfo.dockerCommand("/opt/rayomand", "99999", "deploy", host)
        assertTrue(cmd.contains("--web-port '80'"), cmd)
        assertFalse(ProjectInfo.isValidPort("0"), "zero must be rejected")
        assertFalse(ProjectInfo.isValidPort("65536"), "65536 must be rejected")
        assertFalse(ProjectInfo.isValidPort("abc"), "text must be rejected")
        assertTrue(ProjectInfo.isValidPort("8080"), "8080 must be accepted")
    }

    @Test
    fun userControlledDirectoryIsShellQuotedInsideThePayload() {
        val hostileDir = "/opt/rayomand'; touch /tmp/pwned; echo '"
        val cmd = ProjectInfo.dockerCommand(hostileDir, "8080", "deploy", host)
        assertTrue(cmd.contains("install_dir='/opt/rayomand'\"'\"'; touch /tmp/pwned; echo '\"'\"'"), cmd)
        assertTrue(cmd.contains("--web-port '8080'"), cmd)
        assertFalse(cmd.contains("sed -i"), cmd)
    }

    @Test
    fun setupTokenCommandQuotesBenignAndHostileDirectories() {
        assertEquals("sudo grep SETUP_TOKEN '/opt/rayomand/.env'", ProjectInfo.setupTokenCommand(""))
        assertEquals("sudo grep SETUP_TOKEN '/opt/my app/.env'", ProjectInfo.setupTokenCommand("/opt/my app"))
        val hostileDir = "/opt/rayomand'; touch /tmp/pwned; echo '"
        val quotedPath = hostileDir.replace("'", "'\"'\"'") + "/.env"
        assertEquals("sudo grep SETUP_TOKEN '$quotedPath'", ProjectInfo.setupTokenCommand(hostileDir))
    }

    @Test
    fun sshOptionInjectionAndInvalidInputsAreRejected() {
        assertFailsWith<IllegalArgumentException> {
            ProjectInfo.dockerCommand("/opt/rayomand", "3131", "root", "-oProxyCommand=touch /tmp/pwned")
        }
        assertFailsWith<IllegalArgumentException> {
            ProjectInfo.dockerCommand("/opt/rayomand", "3131", "-oProxyCommand=id", host)
        }
        assertFailsWith<IllegalArgumentException> {
            ProjectInfo.dockerCommand("relative/path", "3131", "root", host)
        }
        assertFailsWith<IllegalArgumentException> {
            ProjectInfo.dockerCommand("/opt/rayomand\nreboot", "3131", "root", host)
        }
        assertFalse(ProjectInfo.isValidHost("host; touch /tmp/pwned"))
        assertFalse(ProjectInfo.isValidSshUser("root -oProxyCommand=id"))
        assertTrue(ProjectInfo.isValidHost("[2001:db8::1]"))
    }

    @Test
    fun installScriptClonesOfficialRepoAndRunsSelfContainedInstaller() {
        val script = ProjectInfo.installScript("203.0.113.10", "3131")
        assertTrue(script.contains("git clone --"), script)
        assertTrue(script.contains("provision-postgres.sh"), script)
        assertTrue(script.contains("install.sh --yes"), script)
        assertTrue(script.contains("redis-server"), "must install Redis")
        assertTrue(script.contains("REDIS_URL=redis://127.0.0.1:6379"), script)
        assertTrue(script.contains("web_suffix"), "the port is omitted when it is the default 80")
        assertTrue(script.contains("echo \"PUBLIC_ORIGIN=http://\$public_host\$web_suffix\" >> .env"), script)
        assertTrue(script.contains("sudo env WEB_PORT='3131' bash ./install.sh --yes"), script)
        assertTrue(script.contains("apt-get install -y git"), script)
        assertTrue(script.contains("download.docker.com/linux/static/stable"), script)
        assertTrue(script.contains("docker-compose-linux-"), script)
        assertTrue(script.contains("docker compose up -d --build"), script)
        assertTrue(script.contains("configure-docker.sh --web-port"), script)
        assertTrue(script.contains("rayomand-installer: started on"), script)
        assertTrue(script.contains("Login URL:http://203.0.113.10:3131/auth/sign-in"), script)
        assertTrue(script.contains("set -euo pipefail"), script)
        assertFalse(script.contains("DATABASE_URL=postgresql://"), "secrets must be generated on the server")
        assertFalse(script.contains("SETUP_TOKEN="), script)
        assertFalse(script.contains("MAIL_SESSION_SECRET="), script)
        assertFalse(script.contains("\\\"\\$"), "no stray backslash escaping of shell vars")
    }

    @Test
    fun extractLoginUrlPrefersTheLoginUrlLineOverTheServersOwnSite() {
        // The server prints its own localhost address; the owner's domain wins.
        assertEquals(
            "http://cms.example.com:3131/auth/sign-in",
            ProjectInfo.extractLoginUrl(listOf("  Site:   http://localhost:3131", "Login URL:http://cms.example.com:3131/auth/sign-in")),
        )
        assertEquals(
            "http://203.0.113.10:3131/auth/sign-in",
            ProjectInfo.extractLoginUrl(listOf("Login URL:http://203.0.113.10:3131/auth/sign-in")),
        )
    }

    @Test
    fun installScriptUsesTheDomainsLoginLink() {
        val script = ProjectInfo.installScript("203.0.113.10", "3131", "cms.example.com")
        assertTrue(script.contains("public_host='cms.example.com'"), script)
        // A domain is served over HTTPS by Caddy on 80/443, so the link uses
        // the domain scheme and never the internal port.
        assertTrue(script.contains("Login URL:https://cms.example.com/auth/sign-in"), script)
        assertFalse(script.contains("Login URL:http://203.0.113.10"), script)
    }

    @Test
    fun extractLoginUrlParsesThePublicSiteLine() {
        assertEquals(
            "http://203.0.113.10:3131",
            ProjectInfo.extractLoginUrl(listOf("Install URL:http://203.0.113.10:3131")),
        )
        assertEquals(
            "http://203.0.113.10:3131",
            ProjectInfo.extractLoginUrl(listOf("  Site:   http://203.0.113.10:3131", "Login: create owner")),
        )
        assertEquals("", ProjectInfo.extractLoginUrl(listOf("no url here")))
    }

    @Test
    fun loginLinkCarriesNoPortOnTheDefaultHttpPort() {
        // The default web port is 80: a normal address has no port at all.
        val script = ProjectInfo.installScript("203.0.113.10", "80", "cms.example.com")
        assertTrue(script.contains("Login URL:https://cms.example.com/auth/sign-in"), script)
        assertFalse(script.contains("Login URL:https://cms.example.com:80"), script)
        assertFalse(script.contains("Login URL:http://"), script)
        // With a domain the app stays internal on 3131 behind Caddy, so even a
        // custom requested port leaves the public link port-less.
        val custom = ProjectInfo.installScript("203.0.113.10", "8080", "cms.example.com")
        assertTrue(custom.contains("Login URL:https://cms.example.com/auth/sign-in"), custom)
        assertFalse(custom.contains("Login URL:https://cms.example.com:8080"), custom)
    }

    @Test
    fun probeScriptIsReadOnlyAndReportsServerState() {
        val script = ProjectInfo.inspectScript()
        assertTrue(script.contains("RYOMAND_INSPECT:"), script)
        assertTrue(script.contains("repo="), script)
        assertTrue(script.contains("users="), script)
        assertTrue(script.contains("apt_locked="), script)
        assertFalse(script.contains("apt-get install"), "the probe must not change anything")
        assertFalse(script.contains("rm -rf"), "the probe must not delete anything")
    }

    @Test
    fun installScriptCarriesTheChosenModeAndItsCleanup() {
        val clean = ProjectInfo.installScript("203.0.113.10", "80", "cms.example.com", "clean")
        assertTrue(clean.contains("INSTALL_MODE=clean"), clean)
        assertTrue(clean.contains("removing leftovers from an unfinished install"), clean)
        assertTrue(clean.contains("rm -rf /opt/rayomand"), "leftovers are removed before a fresh install")
        assertTrue(clean.contains("free_apt_locks"), "a stuck package lock is freed in every mode")

        val repair = ProjectInfo.installScript("203.0.113.10", "80", "cms.example.com", "repair")
        assertTrue(repair.contains("repairing the existing installation"), repair)
        assertTrue(repair.contains("your data stays"), repair)
        // The wipe lives only inside the clean branch: the repair branch exits
        // before it, so a live site is never wiped.
        val cleanGuard = repair.indexOf("if [ \"\$INSTALL_MODE\" = clean ]")
        val wipe = repair.indexOf("rm -rf /opt/rayomand")
        val repairExit = repair.indexOf("exit 0", repair.indexOf("repairing the existing installation"))
        assertTrue(cleanGuard in 0 until wipe, "the wipe sits inside the clean branch only")
        assertTrue(repairExit in 0 until cleanGuard, "a repair exits before the clean branch can run")
    }

    @Test
    fun functionsAreDefinedBeforeTheModeDispatchThatCallsThem() {
        // A piped bash reads its script sequentially: a function defined below
        // the dispatch does not exist yet when the repair branch calls it, so
        // every definition must precede every call site in the generated text.
        for (mode in listOf("fresh", "clean", "repair")) {
            val script = ProjectInfo.installScript("203.0.113.10", "80", "cms.example.com", mode)
            val pullDef = script.indexOf("pull_repo() {")
            val pullCall = script.indexOf("pull_repo || {")
            assertTrue(pullDef >= 0 && pullCall > pullDef, "$mode: pull_repo must be defined before it is called")
            val cloneDef = script.indexOf("clone_repo() {")
            val cloneCall = script.indexOf("clone_repo || {")
            assertTrue(cloneDef >= 0 && cloneCall > cloneDef, "$mode: clone_repo must be defined before it is called")
            val aptDef = script.indexOf("free_apt_locks() {")
            val aptCall = script.indexOf("\nfree_apt_locks\n")
            assertTrue(aptDef >= 0 && aptCall > aptDef, "$mode: free_apt_locks must be defined before it is called")
            val dnsDef = script.indexOf("ensure_github_dns() {")
            val dnsCall = script.indexOf("ensure_github_dns ||")
            assertTrue(dnsDef >= 0 && dnsCall > dnsDef, "$mode: ensure_github_dns must be defined before it is called")
        }
    }

    @Test
    fun repairRunsTheInstallerFromInsideTheCheckout() {
        // The repair branch exits before the shared `cd` further down would
        // ever run, so it must enter the checkout itself before calling
        // ./install.sh.
        val repair = ProjectInfo.installScript("203.0.113.10", "80", "cms.example.com", "repair")
        val pullCall = repair.indexOf("pull_repo || {")
        assertTrue(pullCall >= 0, repair)
        val cd = repair.indexOf("cd -- \"\$install_dir\"", pullCall)
        val installCall = repair.indexOf("bash ./install.sh --yes", pullCall)
        assertTrue(cd >= 0, "the repair branch must enter the checkout")
        assertTrue(installCall > cd, "install.sh must run from inside the checkout")
    }

    @Test
    fun failedRunsSurfaceTheRealReasonNotOnlyTheLastLine() {
        val lines = listOf(
            "rayomand-installer: started on root@host for port 80",
            "fatal: unable to access 'https://github.com/x': Could not resolve host: github.com",
            "Could not update the existing installation.",
        )
        val message = ProjectInfo.installErrorMessage(lines)
        assertTrue(message.contains("Could not resolve host"), message)
        // The polite last line stays, but never on its own.
        assertTrue(message.contains("Could not update the existing installation."), message)
        // Output with no recognizable error still reports something.
        assertTrue(ProjectInfo.installErrorMessage(listOf("a", "b", "c")).isNotEmpty())
        assertEquals("", ProjectInfo.installErrorMessage(emptyList()))
    }

    @Test
    fun extractSetupTokenReadsTheIndentedLineAfterTheLabel() {
        // Exactly what install.sh prints.
        val lines = listOf(
            "rayomand-installer: started on root@host for port 80",
            "Your setup token (keep it private):",
            "  f4075c634844a406ca4306728d81c7bd6516779f6eb13b7d559ae0b3766ed326",
            "It only creates the first owner; it is not a login token or a database password.",
            "Login URL:https://cms.example.com/auth/sign-in",
        )
        assertEquals(
            "f4075c634844a406ca4306728d81c7bd6516779f6eb13b7d559ae0b3766ed326",
            ProjectInfo.extractSetupToken(lines),
        )
    }

    @Test
    fun extractSetupTokenReadsATokenOnTheLabelLineItself() {
        val lines = listOf("Setup token: abc123def456", "Login URL:http://host/auth/sign-in")
        assertEquals("abc123def456", ProjectInfo.extractSetupToken(lines))
    }

    @Test
    fun extractSetupTokenNeverMistakesProseForAToken() {
        assertEquals("", ProjectInfo.extractSetupToken(listOf("no token here at all", "Install failed")))
        assertEquals("", ProjectInfo.extractSetupToken(listOf("Setup token:")))
        assertEquals("", ProjectInfo.extractSetupToken(listOf("Your setup token (keep it private):", "It only creates the first owner.")))
        assertEquals("", ProjectInfo.extractSetupToken(emptyList()))
        // A URL on the label line must not be mistaken for a token.
        assertEquals("", ProjectInfo.extractSetupToken(listOf("setup token: https://example.com/x")))
    }
    @Test
    fun setupTokenFromLineHandlesTheStreamedShapes() {
        val token = "f4075c634844a406ca4306728d81c7bd6516779f6eb13b7d559ae0b3766ed326"
        // A bare token line, indented as the installer prints it.
        assertEquals(token, ProjectInfo.setupTokenFromLine("  $token"))
        // A label with the token after the colon.
        assertEquals("abc123def456", ProjectInfo.setupTokenFromLine("Setup token: abc123def456"))
        // A label alone carries no token, ANSI reset included.
        assertEquals("", ProjectInfo.setupTokenFromLine("Your setup token (keep it private):"))
        assertEquals("", ProjectInfo.setupTokenFromLine("[1mYour setup token (keep it private):[0m"))
        // Prose is never a token.
        assertEquals("", ProjectInfo.setupTokenFromLine("It only creates the first owner; it is not a login token."))
        assertEquals("", ProjectInfo.setupTokenFromLine("Login URL:https://cms.example.com/auth/sign-in"))
        assertEquals("", ProjectInfo.setupTokenFromLine(""))
    }

    private fun shellFunction(script: String, name: String): String {
        val start = script.indexOf("$name() {")
        assertTrue(start >= 0, "missing $name")
        val end = script.indexOf("\n}", start)
        assertTrue(end > start, "unterminated $name")
        return script.substring(start, end + 2)
    }

    @Test
    fun inspectScriptDetectsDockerStackUsingComposeLabels() {
        val script = ProjectInfo.inspectScript()
        assertTrue(script.contains("docker_active=no"), script)
        assertTrue(script.contains("docker_postgres=no"), script)
        assertTrue(script.contains("docker_stack=no"), script)
        assertTrue(script.contains("com.docker.compose.project.working_dir=/opt/rayomand"), script)
        assertTrue(script.contains("com.docker.compose.service=app"), script)
        assertTrue(script.contains("com.docker.compose.service=caddy"), script)
        assertTrue(script.contains("com.docker.compose.service=postgres"), script)
        assertTrue(script.contains("com.docker.compose.volume=pgdata"), script)
        assertTrue(script.contains("com.docker.compose.project=\$docker_project"), script)
        assertTrue(script.contains("docker_active=\$docker_active docker_postgres=\$docker_postgres docker_stack=\$docker_stack"), script)
        assertFalse(script.contains("docker compose ps"), "probe must not depend on compose interpolation")
        assertFalse(script.contains("rm -rf"), "the probe must stay read-only")
    }

    @Test
    fun dockerRepairHelpersAreDefinedBeforeTheRepairDispatch() {
        for (mode in listOf("fresh", "clean", "repair")) {
            val script = ProjectInfo.installScript("203.0.113.10", "80", "cms.example.com", mode)
            val dispatch = script.indexOf("if [ \"\$INSTALL_MODE\" = repair ]")
            assertTrue(dispatch >= 0, script)
            for (helper in listOf("rayomand_project_name", "is_docker_deployment", "emit_docker_login_url", "repair_docker_deployment")) {
                val def = script.indexOf("$helper() {")
                assertTrue(def >= 0 && def < dispatch, "$mode: $helper must be defined before the repair dispatch")
            }
        }
    }

    @Test
    fun dockerRepairConfiguresAndRecomposesWithoutBareMetalFallback() {
        val noDomain = ProjectInfo.installScript("203.0.113.10", "3131", "", "repair")
        val noDomainRepair = shellFunction(noDomain, "repair_docker_deployment")
        assertTrue(noDomainRepair.contains("sudo bash scripts/configure-docker.sh\n"), noDomainRepair)
        assertFalse(noDomainRepair.contains("configure-docker.sh --web-port"), noDomainRepair)
        assertFalse(noDomainRepair.contains("configure-docker.sh --domain"), noDomainRepair)
        assertTrue(noDomainRepair.contains("sudo docker compose up -d --build"), noDomainRepair)
        assertTrue(noDomainRepair.contains("emit_docker_login_url"), noDomainRepair)

        val withDomain = ProjectInfo.installScript("203.0.113.10", "3131", "cms.example.com", "repair")
        val withDomainRepair = shellFunction(withDomain, "repair_docker_deployment")
        assertTrue(withDomainRepair.contains("bash scripts/configure-docker.sh --domain 'cms.example.com'"), withDomainRepair)
        assertTrue(withDomainRepair.contains("sudo docker compose up -d --build"), withDomainRepair)
        val repairDispatch = withDomain.substring(withDomain.indexOf("if [ \"\$INSTALL_MODE\" = repair ]"))
        assertTrue(repairDispatch.contains("if systemctl is-active --quiet rayomand 2>/dev/null; then"), repairDispatch)
        assertTrue(repairDispatch.contains("elif is_docker_deployment; then"), repairDispatch)
        assertTrue(repairDispatch.contains("repair_docker_deployment"), repairDispatch)
    }

    @Test
    fun freshFallthroughGuardsAnExistingDockerDeploymentFromBareMetalInstall() {
        val script = ProjectInfo.installScript("203.0.113.10", "80", "cms.example.com", "fresh")
        val guard = script.indexOf("if ! systemctl is-active --quiet rayomand 2>/dev/null && is_docker_deployment; then")
        val bareMetal = script.lastIndexOf("sudo bash scripts/provision-postgres.sh")
        assertTrue(guard >= 0, script)
        assertTrue(guard < bareMetal, "Docker guard must run before the bare-metal continuation")
        val guardBlock = script.substring(guard, script.indexOf("\nfi", guard))
        assertTrue(guardBlock.contains("repair_docker_deployment"), guardBlock)
        assertTrue(guardBlock.contains("exit 0"), guardBlock)
    }

    @Test
    fun cleanRemovesOnlyThisProjectsDockerContainersAndVolumes() {
        val script = ProjectInfo.installScript("203.0.113.10", "80", "cms.example.com", "clean")
        val cleanStart = script.indexOf("if [ \"\$INSTALL_MODE\" = clean ]")
        val cleanEnd = script.indexOf("if [ -d \"\$install_dir/.git\" ]", cleanStart)
        assertTrue(cleanStart >= 0 && cleanEnd > cleanStart, script)
        val cleanBlock = script.substring(cleanStart, cleanEnd)
        assertTrue(cleanBlock.contains("rayomand_project_name"), cleanBlock)
        assertTrue(cleanBlock.contains("sudo docker rm -f"), cleanBlock)
        assertTrue(cleanBlock.contains("label=com.docker.compose.project.working_dir=\$install_dir"), cleanBlock)
        assertTrue(cleanBlock.contains("sudo docker volume rm"), cleanBlock)
        assertTrue(cleanBlock.contains("label=com.docker.compose.project=\$clean_project"), cleanBlock)
        assertTrue(cleanBlock.contains("label=com.docker.compose.volume"), cleanBlock)
        assertFalse(script.contains("docker system prune"), "clean must never prune unrelated Docker resources")
        val rmIdx = cleanBlock.indexOf("rm -rf /opt/rayomand")
        val dockerRmIdx = cleanBlock.indexOf("sudo docker rm -f")
        assertTrue(dockerRmIdx in 0 until rmIdx, "Docker cleanup must capture and remove containers before deleting the checkout")
    }

    @Test
    fun publicOriginLineIsAppendedOnlyWhenMissing() {
        val fresh = ProjectInfo.installScript("203.0.113.10", "3131")
        assertTrue(
            fresh.contains("grep -q '^PUBLIC_ORIGIN=.' .env 2>/dev/null || echo \"PUBLIC_ORIGIN=http://\$public_host\$web_suffix\" >> .env"),
            fresh,
        )
        val withDomain = ProjectInfo.installScript("203.0.113.10", "3131", "cms.example.com")
        assertTrue(
            withDomain.contains("grep -q '^PUBLIC_ORIGIN=.' .env 2>/dev/null || echo \"PUBLIC_ORIGIN=https://\$public_host\" >> .env"),
            withDomain,
        )
        assertFalse(Regex("(?m)^echo \"PUBLIC_ORIGIN=").containsMatchIn(fresh), "no unconditional PUBLIC_ORIGIN append")
    }
}
