// SPDX-License-Identifier: AGPL-3.0-only
// White Noise has no calls. Where a call's sound goes, in Telecom's terms (CallAudioState routes, CallEndpoint types);
// see plugins/call/README.md.
package chat.peoples.call

/** Where the call's sound goes, as the back end names it (`AudioRoute`). */
internal enum class Route(val wire: String) {
    Earpiece("earpiece"),
    Speaker("speaker"),
    Bluetooth("bluetooth"),
    Wired("wired"),
}

/** The pure rules of the call's sound: no Android classes, so that they are tested on the JVM. */
internal object CallRoutes {
    // CallAudioState's route bits (android.telecom.CallAudioState.ROUTE_*).
    const val ROUTE_EARPIECE = 0x01
    const val ROUTE_BLUETOOTH = 0x02
    const val ROUTE_WIRED_HEADSET = 0x04
    const val ROUTE_SPEAKER = 0x08
    const val ROUTE_STREAMING = 0x10

    // CallEndpoint's types (android.telecom.CallEndpoint.TYPE_*, Android 14).
    const val TYPE_EARPIECE = 1
    const val TYPE_BLUETOOTH = 2
    const val TYPE_WIRED_HEADSET = 3
    const val TYPE_SPEAKER = 4
    const val TYPE_STREAMING = 5

    fun ofAudioState(route: Int): Route =
        when (route) {
            ROUTE_SPEAKER -> Route.Speaker
            ROUTE_BLUETOOTH -> Route.Bluetooth
            ROUTE_WIRED_HEADSET -> Route.Wired
            else -> Route.Earpiece
        }

    fun ofEndpoint(type: Int): Route =
        when (type) {
            TYPE_SPEAKER -> Route.Speaker
            TYPE_BLUETOOTH -> Route.Bluetooth
            TYPE_WIRED_HEADSET -> Route.Wired
            else -> Route.Earpiece
        }

    /**
     * The route Speaker asks for, of those `supported` (CallAudioState's mask). Off: a Bluetooth headset first, as a phone
     * call does, then the wired headset or the earpiece, which Telecom chooses between itself.
     */
    fun audioStateFor(speaker: Boolean, supported: Int): Int =
        when {
            speaker -> ROUTE_SPEAKER
            supported and ROUTE_BLUETOOTH != 0 -> ROUTE_BLUETOOTH
            else -> ROUTE_EARPIECE or ROUTE_WIRED_HEADSET
        }

    /** The same on Android 14 and later: the endpoint type to ask for, of the `available` ones; null when none fits. */
    fun endpointFor(speaker: Boolean, available: List<Int>): Int? {
        val order =
            if (speaker) {
                listOf(TYPE_SPEAKER)
            } else {
                listOf(TYPE_BLUETOOTH, TYPE_WIRED_HEADSET, TYPE_EARPIECE)
            }
        return order.firstOrNull { it in available }
    }

    /**
     * Whether the screen goes dark when something is near it: a voice call at the ear. Not on the loudspeaker or a headset,
     * and not in a video call, which is watched.
     */
    fun proximityLock(live: Boolean, route: Route, video: Boolean): Boolean = live && !video && route == Route.Earpiece
}
