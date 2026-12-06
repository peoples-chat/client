// SPDX-License-Identifier: AGPL-3.0-only
package chat.peoples.call

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class CallRoutesTest {
    @Test
    fun theSystemsRoutesHaveTheBackEndsNames() {
        assertEquals(Route.Speaker, CallRoutes.ofAudioState(CallRoutes.ROUTE_SPEAKER))
        assertEquals(Route.Bluetooth, CallRoutes.ofAudioState(CallRoutes.ROUTE_BLUETOOTH))
        assertEquals(Route.Wired, CallRoutes.ofAudioState(CallRoutes.ROUTE_WIRED_HEADSET))
        assertEquals(Route.Earpiece, CallRoutes.ofAudioState(CallRoutes.ROUTE_EARPIECE))
        assertEquals(Route.Earpiece, CallRoutes.ofAudioState(CallRoutes.ROUTE_STREAMING))
        assertEquals(Route.Speaker, CallRoutes.ofEndpoint(CallRoutes.TYPE_SPEAKER))
        assertEquals(Route.Bluetooth, CallRoutes.ofEndpoint(CallRoutes.TYPE_BLUETOOTH))
        assertEquals(Route.Wired, CallRoutes.ofEndpoint(CallRoutes.TYPE_WIRED_HEADSET))
        assertEquals(Route.Earpiece, CallRoutes.ofEndpoint(CallRoutes.TYPE_EARPIECE))
        assertEquals("bluetooth", Route.Bluetooth.wire)
    }

    @Test
    fun speakerOffGoesBackToABluetoothHeadsetFirst() {
        val all = CallRoutes.ROUTE_EARPIECE or CallRoutes.ROUTE_BLUETOOTH or CallRoutes.ROUTE_SPEAKER
        assertEquals(CallRoutes.ROUTE_SPEAKER, CallRoutes.audioStateFor(true, all))
        assertEquals(CallRoutes.ROUTE_BLUETOOTH, CallRoutes.audioStateFor(false, all))
        val noHeadset = CallRoutes.ROUTE_EARPIECE or CallRoutes.ROUTE_SPEAKER
        assertEquals(
            CallRoutes.ROUTE_EARPIECE or CallRoutes.ROUTE_WIRED_HEADSET,
            CallRoutes.audioStateFor(false, noHeadset),
        )
    }

    @Test
    fun onAndroid14TheEndpointIsChosenAmongThoseAvailable() {
        val all =
            listOf(CallRoutes.TYPE_EARPIECE, CallRoutes.TYPE_SPEAKER, CallRoutes.TYPE_BLUETOOTH, CallRoutes.TYPE_WIRED_HEADSET)
        assertEquals(CallRoutes.TYPE_SPEAKER, CallRoutes.endpointFor(true, all))
        assertEquals(CallRoutes.TYPE_BLUETOOTH, CallRoutes.endpointFor(false, all))
        assertEquals(
            CallRoutes.TYPE_WIRED_HEADSET,
            CallRoutes.endpointFor(false, listOf(CallRoutes.TYPE_EARPIECE, CallRoutes.TYPE_WIRED_HEADSET)),
        )
        assertEquals(CallRoutes.TYPE_EARPIECE, CallRoutes.endpointFor(false, listOf(CallRoutes.TYPE_EARPIECE)))
        assertNull(CallRoutes.endpointFor(true, listOf(CallRoutes.TYPE_EARPIECE)))
    }

    @Test
    fun theScreenGoesDarkAtTheEarOnlyInALiveVoiceCallOnTheEarpiece() {
        assertTrue(CallRoutes.proximityLock(live = true, route = Route.Earpiece, video = false))
        assertFalse(CallRoutes.proximityLock(live = true, route = Route.Speaker, video = false))
        assertFalse(CallRoutes.proximityLock(live = true, route = Route.Bluetooth, video = false))
        assertFalse(CallRoutes.proximityLock(live = true, route = Route.Wired, video = false))
        assertFalse(CallRoutes.proximityLock(live = true, route = Route.Earpiece, video = true))
        assertFalse(CallRoutes.proximityLock(live = false, route = Route.Earpiece, video = false))
    }
}
