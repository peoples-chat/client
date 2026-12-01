// SPDX-License-Identifier: AGPL-3.0-only
// Translated from whitenoise-android/app/src/test/java/dev/ipf/whitenoise/android/notifications/NativePushCapabilityTest.kt
// and PushTokenRotationDispatchTest.kt
package chat.peoples.push

import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class PushTest {
    private val seen = mutableListOf<String>()
    private val listener =
        object : PushEvents.Listener {
            override fun onToken(token: String) {
                seen += token
            }

            override fun onWake() {
                seen += "wake"
            }
        }

    @After
    fun reset() = PushEvents.reset()

    @Test
    fun theFirstMissingPrerequisiteIsNamedAndLaterOnesAreNotAsked() {
        assertEquals("googlePlayServices", unavailable(false) { error("asked Firebase") })
        assertEquals("firebase", unavailable(true) { false })
        assertNull(unavailable(true) { true })
    }

    @Test
    fun aPermissionIsUndeterminedOnlyWhileTheSystemWouldAsk() {
        assertEquals("granted", permission(notificationsEnabled = true, runtimePermission = true, asked = false))
        assertEquals("notDetermined", permission(notificationsEnabled = false, runtimePermission = true, asked = false))
        assertEquals("denied", permission(notificationsEnabled = false, runtimePermission = true, asked = true))
        assertEquals("denied", permission(notificationsEnabled = false, runtimePermission = false, asked = false))
    }

    @Test
    fun whatComesBeforeTheAppListensIsKeptOnce() {
        PushEvents.token("old")
        PushEvents.token("new")
        PushEvents.wake()
        PushEvents.wake()
        PushEvents.listen(listener)
        assertEquals(listOf("new", "wake"), seen)
        PushEvents.listen(listener)
        assertEquals(listOf("new", "wake"), seen)
    }

    @Test
    fun laterTokensAndWakesGoStraightThrough() {
        PushEvents.listen(listener)
        PushEvents.token(" ")
        PushEvents.token("rotated")
        PushEvents.wake()
        assertEquals(listOf("rotated", "wake"), seen)
    }
}
