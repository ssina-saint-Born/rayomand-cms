package com.rayomand.mobile.shared

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

class ServerStateTest {
    @Test
    fun cleanServerMeansFreshInstall() {
        val probe = ServerProbe()
        assertEquals(ServerMode.FRESH, probe.decideMode())
    }

    @Test
    fun leftoversOfAnUnfinishedInstallMeanCleanInstall() {
        // Exactly the failure seen live: the repo was cloned, the package lock
        // jammed, nothing was ever verified to hold data.
        val probe = ServerProbe(hasRepo = true, aptLocked = true, hasDatabaseUrl = true, postgresRunning = false, userCount = null)
        assertEquals(ServerMode.CLEAN, probe.decideMode())
        assertTrue(probe.describe().contains("unfinished"), probe.describe())
    }

    @Test
    fun unfinishedPostgresInstallIsStillCleanWhenItIsEmpty() {
        val probe = ServerProbe(hasRepo = true, postgresRunning = true, hasSourceBuild = true, userCount = 0, postCount = 0)
        assertEquals(ServerMode.CLEAN, probe.decideMode())
    }

    @Test
    fun liveSiteWithUsersIsNeverWiped() {
        val probe = ServerProbe(hasRepo = true, postgresRunning = true, hasDatabaseUrl = true, userCount = 3, postCount = 12)
        assertEquals(ServerMode.REPAIR, probe.decideMode())
        assertTrue(probe.describe().contains("data is installed"), probe.describe())
    }

    @Test
    fun runningDatabaseWithUnreadableCountIsProtectedToo() {
        // psql missing or the query failed: cannot prove empty, so protect it.
        val probe = ServerProbe(hasRepo = true, postgresRunning = true, userCount = null, postCount = null)
        assertEquals(ServerMode.REPAIR, probe.decideMode())
    }

    @Test
    fun activeServiceAloneMeansRepair() {
        val probe = ServerProbe(serviceActive = true)
        assertEquals(ServerMode.REPAIR, probe.decideMode())
    }

    @Test
    fun probeOutputParsesIntoTheServerState() {
        val probe = parseProbe(
            listOf(
                "some unrelated log line",
                "RYOMAND_INSPECT:repo=no service=no postgres=yes db_url=yes users=2 posts=7 apt_locked=yes source_build=yes",
            ),
        )
        assertTrue(probe.hasRepo.not())
        assertTrue(probe.postgresRunning)
        assertEquals(2, probe.userCount)
        assertEquals(7, probe.postCount)
        assertTrue(probe.aptLocked)
        assertEquals(ServerMode.REPAIR, probe.decideMode())
    }

    @Test
    fun probeWithUnknownCountsParsesToNull() {
        val probe = parseProbe(
            listOf("RYOMAND_INSPECT:repo=yes service=no postgres=no db_url=no users=unknown posts=unknown apt_locked=no source_build=no"),
        )
        assertTrue(probe.hasRepo)
        assertEquals(null, probe.userCount)
        assertEquals(ServerMode.CLEAN, probe.decideMode())
        assertFalse(probe.describe().contains("Nothing"), probe.describe())
    }

    @Test
    fun runningDockerAppAloneMeansRepair() {
        val probe = ServerProbe(dockerActive = true)
        assertEquals(ServerMode.REPAIR, probe.decideMode())
    }

    @Test
    fun stoppedDockerStackWithDatabaseUrlMeansRepair() {
        val probe = ServerProbe(dockerStack = true, hasDatabaseUrl = true)
        assertEquals(ServerMode.REPAIR, probe.decideMode())
    }

    @Test
    fun dockerStackWithoutDatabaseUrlIsOnlyClean() {
        val probe = ServerProbe(dockerStack = true, hasDatabaseUrl = false)
        assertEquals(ServerMode.CLEAN, probe.decideMode())
    }

    @Test
    fun probeOutputParsesDockerFields() {
        val probe = parseProbe(
            listOf("RYOMAND_INSPECT:repo=yes service=no postgres=no db_url=yes users=unknown posts=unknown apt_locked=no source_build=no docker_active=yes docker_postgres=yes docker_stack=yes"),
        )
        assertTrue(probe.dockerActive)
        assertTrue(probe.dockerPostgresRunning)
        assertTrue(probe.dockerStack)
        assertEquals(ServerMode.REPAIR, probe.decideMode())
    }

    @Test
    fun legacyProbeLineDefaultsDockerFieldsToFalse() {
        val probe = parseProbe(
            listOf("RYOMAND_INSPECT:repo=no service=no postgres=no db_url=no users=unknown posts=unknown apt_locked=no source_build=no"),
        )
        assertFalse(probe.dockerActive)
        assertFalse(probe.dockerPostgresRunning)
        assertFalse(probe.dockerStack)
        assertEquals(ServerMode.FRESH, probe.decideMode())
    }
}