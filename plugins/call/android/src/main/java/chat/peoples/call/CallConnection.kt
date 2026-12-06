// SPDX-License-Identifier: AGPL-3.0-only
// White Noise has no calls. One call as a self-managed Telecom Connection (android.telecom.Connection, "Build a calling
// app": self-managed ConnectionService); see plugins/call/README.md.
package chat.peoples.call

import android.content.Context
import android.net.Uri
import android.os.Build
import android.os.OutcomeReceiver
import android.telecom.CallAudioState
import android.telecom.CallEndpoint
import android.telecom.CallEndpointException
import android.telecom.Connection
import android.telecom.DisconnectCause
import android.telecom.TelecomManager
import android.telecom.VideoProfile
import android.util.Log
import androidx.annotation.RequiresApi

internal class CallConnection(
    private val context: Context,
    info: CallInfo,
) : Connection() {
    val callId = info.callId
    val name = info.name
    val video = info.video
    val incoming = info.incoming

    /** Taken or placed, and not over. */
    var live = false
        private set
    var route = Route.Earpiece
        private set
    private var muted = false
    private var supportedRoutes = 0
    private var endpoints: List<CallEndpoint> = emptyList()

    init {
        connectionProperties = PROPERTY_SELF_MANAGED
        connectionCapabilities = CAPABILITY_MUTE
        audioModeIsVoip = true
        setAddress(Uri.fromParts(CallRegistry.SCHEME, callId, null), TelecomManager.PRESENTATION_ALLOWED)
        setCallerDisplayName(name, TelecomManager.PRESENTATION_ALLOWED)
        if (video) videoState = VideoProfile.STATE_BIDIRECTIONAL
    }

    // What the back end says.

    /** Ringing here: Telecom asks for the app's incoming call screen (`onShowIncomingCallUi`). */
    fun ring() {
        setRinging()
    }

    /** This side rings the other: the call goes on in the background from now on. */
    fun place() {
        setDialing()
        goLive()
    }

    /** Taken here (in the app, on the notification, or with a headset's button). */
    fun answered() {
        if (live) return
        setActive()
        CallNotifications.cancel(context, callId)
        CallRegistry.showOverLockScreen(false)
        goLive()
    }

    /** The other side took this side's call. */
    fun connecting() {
        setActive()
    }

    fun ended(reason: String) {
        val cause =
            when (reason) {
                "unanswered" -> DisconnectCause(DisconnectCause.MISSED)
                "answeredElsewhere" -> DisconnectCause(DisconnectCause.ANSWERED_ELSEWHERE)
                "declinedElsewhere" -> DisconnectCause(DisconnectCause.REJECTED)
                "failed" -> DisconnectCause(DisconnectCause.ERROR)
                else -> DisconnectCause(DisconnectCause.REMOTE)
            }
        finish(cause)
    }

    /** The app's Mute: Telecom has no way for the app to set it, so it is only noted, not to be told back. */
    fun noteMuted(on: Boolean) {
        muted = on
    }

    /** Speaker on, or back to a Bluetooth headset, a wired one, or the earpiece. Telecom answers with the route. */
    fun speaker(on: Boolean) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
            val type = CallRoutes.endpointFor(on, endpoints.map { it.endpointType }) ?: return
            val endpoint = endpoints.first { it.endpointType == type }
            requestCallEndpointChange(endpoint, context.mainExecutor, Changed())
        } else {
            @Suppress("DEPRECATION")
            setAudioRoute(CallRoutes.audioStateFor(on, supportedRoutes))
        }
    }

    @RequiresApi(Build.VERSION_CODES.UPSIDE_DOWN_CAKE)
    private class Changed : OutcomeReceiver<Void, CallEndpointException> {
        override fun onResult(result: Void?) {}

        override fun onError(error: CallEndpointException) {
            Log.w("peoples.chat call", "the sound did not move", error)
        }
    }

    private fun goLive() {
        live = true
        CallForegroundService.start(context, callId, name, video)
        CallRegistry.updateProximity(context)
    }

    private fun finish(cause: DisconnectCause) {
        setDisconnected(cause)
        destroy()
        CallRegistry.forget(context, this)
    }

    private fun routeIs(next: Route) {
        if (next == route) return
        route = next
        CallRegistry.send("route", callId) { it.put("route", next.wire) }
        CallRegistry.updateProximity(context)
    }

    private fun mutedIs(on: Boolean) {
        if (on == muted) return
        muted = on
        CallRegistry.send("muted", callId) { it.put("muted", on) }
    }

    // What Telecom says: the system, a headset, a car.

    override fun onShowIncomingCallUi() {
        CallNotifications.showIncoming(context, this)
        CallRegistry.showOverLockScreen(true)
    }

    override fun onAnswer() {
        CallRegistry.send("answer", callId)
    }

    override fun onAnswer(videoState: Int) = onAnswer()

    override fun onReject() {
        CallRegistry.send("end", callId)
        finish(DisconnectCause(DisconnectCause.REJECTED))
    }

    override fun onDisconnect() {
        CallRegistry.send("end", callId)
        finish(DisconnectCause(DisconnectCause.LOCAL))
    }

    override fun onAbort() = onDisconnect()

    /** The volume key while it rings: the ringing stops, the call still rings on screen. */
    override fun onSilence() {
        CallNotifications.showIncoming(context, this, silent = true)
    }

    @Deprecated("Android 14 has onCallEndpointChanged and onMuteStateChanged")
    override fun onCallAudioStateChanged(state: CallAudioState) {
        supportedRoutes = state.supportedRouteMask
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
            routeIs(CallRoutes.ofAudioState(state.route))
            mutedIs(state.isMuted)
        }
    }

    override fun onCallEndpointChanged(callEndpoint: CallEndpoint) {
        routeIs(CallRoutes.ofEndpoint(callEndpoint.endpointType))
    }

    override fun onAvailableCallEndpointsChanged(availableEndpoints: List<CallEndpoint>) {
        endpoints = availableEndpoints
    }

    override fun onMuteStateChanged(isMuted: Boolean) {
        mutedIs(isMuted)
    }
}
