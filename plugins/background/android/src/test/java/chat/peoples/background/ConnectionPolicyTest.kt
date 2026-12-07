// SPDX-License-Identifier: AGPL-3.0-only
// Translated from whitenoise-android/app/src/test/java/dev/ipf/whitenoise/android/notifications/BackgroundConnectionPolicyTest.kt
package chat.peoples.background

import android.content.pm.ServiceInfo
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class ConnectionPolicyTest {
    @Test
    fun startsAfterBootAndUpdateOnlyWhenEnabled() {
        assertTrue(ConnectionPolicy.shouldStartFromSystemWake(ConnectionPolicy.ACTION_BOOT_COMPLETED, true))
        assertTrue(ConnectionPolicy.shouldStartFromSystemWake(ConnectionPolicy.ACTION_MY_PACKAGE_REPLACED, true))
        assertFalse(ConnectionPolicy.shouldStartFromSystemWake(ConnectionPolicy.ACTION_BOOT_COMPLETED, false))
        assertFalse(ConnectionPolicy.shouldStartFromSystemWake("android.intent.action.TIME_SET", true))
        assertFalse(ConnectionPolicy.shouldStartFromSystemWake(null, true))
    }

    @Test
    fun onlyTheStartAfterARestartIsSpecialUse() {
        assertEquals(ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE, ConnectionPolicy.serviceType(StartTrigger.SystemWake))
        assertEquals(ServiceInfo.FOREGROUND_SERVICE_TYPE_REMOTE_MESSAGING, ConnectionPolicy.serviceType(StartTrigger.UserToggle))
        assertEquals(ServiceInfo.FOREGROUND_SERVICE_TYPE_REMOTE_MESSAGING, ConnectionPolicy.serviceType(StartTrigger.PushWake))
    }

    @Test
    fun anUnknownStartIsTheSystems() {
        assertEquals(StartTrigger.UserToggle, ConnectionPolicy.trigger(ACTION_START, "user_toggle"))
        assertEquals(StartTrigger.SystemWake, ConnectionPolicy.trigger(ACTION_START, "system_wake"))
        assertEquals(StartTrigger.UserToggle, ConnectionPolicy.trigger(ACTION_START, null))
        assertEquals(StartTrigger.SystemWake, ConnectionPolicy.trigger(null, null))
        assertEquals(StartTrigger.SystemWake, ConnectionPolicy.trigger(ACTION_START, "something else"))
        assertEquals(StartTrigger.PushWake, ConnectionPolicy.trigger(ACTION_START, "push_wake"))
    }

    @Test
    fun aRefusedStartTurnsTheChoiceOffOnlyWhenTheUserMadeIt() {
        assertTrue(ConnectionPolicy.reconcilesRejection(StartTrigger.UserToggle))
        assertFalse(ConnectionPolicy.reconcilesRejection(StartTrigger.SystemWake))
        assertFalse(ConnectionPolicy.reconcilesRejection(StartTrigger.PushWake))
    }

    @Test
    fun aPushWakeEndsTheServiceUnlessTheUserKeepsItConnected() {
        assertTrue(ConnectionPolicy.stopsAfterPushWake(enabled = false, userStartPending = false))
        assertFalse(ConnectionPolicy.stopsAfterPushWake(enabled = true, userStartPending = false))
        assertFalse(ConnectionPolicy.stopsAfterPushWake(enabled = false, userStartPending = true))
        assertEquals(30_000L, PUSH_WAKE_LOCK_MS)
    }

    @Test
    fun aStickyRestartAfterTurningItOffStops() {
        assertTrue(ConnectionPolicy.shouldStopStickyRestart(hasIntent = false, trigger = StartTrigger.SystemWake, enabled = false))
        assertFalse(ConnectionPolicy.shouldStopStickyRestart(hasIntent = false, trigger = StartTrigger.SystemWake, enabled = true))
        assertFalse(ConnectionPolicy.shouldStopStickyRestart(hasIntent = true, trigger = StartTrigger.SystemWake, enabled = false))
    }

    @Test
    fun oneBootstrapAtATime() {
        assertEquals(StartDecision.RejectAndStop, ConnectionPolicy.decideStart(false, false))
        assertEquals(StartDecision.RejectAndStop, ConnectionPolicy.decideStart(false, true))
        assertEquals(StartDecision.KeepRunningExistingBootstrap, ConnectionPolicy.decideStart(true, true))
        assertEquals(StartDecision.BootstrapAndKeep, ConnectionPolicy.decideStart(true, false))
    }
}
