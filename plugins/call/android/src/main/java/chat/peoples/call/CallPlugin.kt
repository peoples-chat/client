// SPDX-License-Identifier: AGPL-3.0-only
// White Noise has no calls, and Pika's Android app carries its calls in its own screens. The back end's reports reach a
// self-managed Telecom phone account here (TelecomManager.addNewIncomingCall, placeCall); see plugins/call/README.md.
package chat.peoples.call

import android.app.Activity
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.telecom.TelecomManager
import android.telecom.VideoProfile
import android.util.Log
import android.webkit.WebView
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Channel
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin

@InvokeArg
internal class ListenArgs {
    lateinit var events: Channel
}

@InvokeArg
internal class IncomingArgs {
    lateinit var callId: String
    var caller: String = ""
    var video: Boolean = false
}

@InvokeArg
internal class OutgoingArgs {
    lateinit var callId: String
    var callee: String = ""
    var video: Boolean = false
}

@InvokeArg
internal class CallArgs {
    lateinit var callId: String
}

@InvokeArg
internal class EndedArgs {
    lateinit var callId: String
    var reason: String = ""
}

@InvokeArg
internal class MutedArgs {
    lateinit var callId: String
    var muted: Boolean = false
}

@InvokeArg
internal class SpeakerArgs {
    lateinit var callId: String
    var speaker: Boolean = false
}

@TauriPlugin
class CallPlugin(
    private val activity: Activity,
) : Plugin(activity) {
    private val telecom get() = activity.getSystemService(TelecomManager::class.java)

    override fun load(webView: WebView) {
        CallRegistry.attach(activity)
        CallRegistry.register(activity.applicationContext)
        opened(activity.intent)
    }

    /** Answer on the incoming call's notification opens the app with the call's id. */
    override fun onNewIntent(intent: Intent) = opened(intent)

    private fun opened(intent: Intent?) {
        if (intent?.getStringExtra(CallNotifications.EXTRA_ACTION) != CallNotifications.ACTION_ANSWER) return
        val callId = intent.getStringExtra(CallNotifications.EXTRA_CALL_ID) ?: return
        // Once: the activity keeps its intent.
        intent.removeExtra(CallNotifications.EXTRA_ACTION)
        CallRegistry.main.post { CallRegistry.answerFromSystem(callId) }
    }

    @Command
    fun listen(invoke: Invoke) {
        CallRegistry.listen(invoke.parseArgs(ListenArgs::class.java).events)
        invoke.resolve()
    }

    private fun taken(
        invoke: Invoke,
        taken: Boolean,
    ) {
        val answer = JSObject()
        answer.put("taken", taken)
        invoke.resolve(answer)
    }

    private fun address(callId: String) = Uri.fromParts(CallRegistry.SCHEME, callId, null)

    @Command
    fun reportIncoming(invoke: Invoke) {
        val args = invoke.parseArgs(IncomingArgs::class.java)
        CallRegistry.main.post {
            val context = activity.applicationContext
            val handle = CallRegistry.handle(context)
            val telecom = telecom
            // Another app's call holds the phone: the app's own screen rings alone.
            if (telecom == null || !telecom.isIncomingCallPermitted(handle)) return@post taken(invoke, false)
            CallRegistry.waiting[args.callId] = CallInfo(args.callId, args.caller, args.video, incoming = true)
            val extras =
                Bundle().apply {
                    putParcelable(TelecomManager.EXTRA_INCOMING_CALL_ADDRESS, address(args.callId))
                    if (args.video) putInt(TelecomManager.EXTRA_INCOMING_VIDEO_STATE, VideoProfile.STATE_BIDIRECTIONAL)
                }
            try {
                telecom.addNewIncomingCall(handle, extras)
                taken(invoke, true)
            } catch (refused: SecurityException) {
                Log.w("peoples.chat call", "Telecom refused an incoming call", refused)
                CallRegistry.waiting.remove(args.callId)
                taken(invoke, false)
            }
        }
    }

    @Command
    fun reportOutgoing(invoke: Invoke) {
        val args = invoke.parseArgs(OutgoingArgs::class.java)
        CallRegistry.main.post {
            val context = activity.applicationContext
            val handle = CallRegistry.handle(context)
            val telecom = telecom
            if (telecom == null || !telecom.isOutgoingCallPermitted(handle)) return@post taken(invoke, false)
            CallRegistry.waiting[args.callId] = CallInfo(args.callId, args.callee, args.video, incoming = false)
            val extras =
                Bundle().apply {
                    putParcelable(TelecomManager.EXTRA_PHONE_ACCOUNT_HANDLE, handle)
                    if (args.video) putInt(TelecomManager.EXTRA_START_CALL_WITH_VIDEO_STATE, VideoProfile.STATE_BIDIRECTIONAL)
                }
            try {
                telecom.placeCall(address(args.callId), extras)
                taken(invoke, true)
            } catch (refused: SecurityException) {
                Log.w("peoples.chat call", "Telecom refused an outgoing call", refused)
                CallRegistry.waiting.remove(args.callId)
                taken(invoke, false)
            }
        }
    }

    /** Runs `work` on the main thread with the call's connection, when Telecom holds it. */
    private fun withCall(
        invoke: Invoke,
        callId: String,
        work: (CallConnection) -> Unit,
    ) {
        CallRegistry.main.post {
            CallRegistry.connections[callId]?.let(work)
            invoke.resolve()
        }
    }

    @Command
    fun reportAnswered(invoke: Invoke) {
        val callId = invoke.parseArgs(CallArgs::class.java).callId
        withCall(invoke, callId) { it.answered() }
    }

    @Command
    fun reportConnecting(invoke: Invoke) {
        val callId = invoke.parseArgs(CallArgs::class.java).callId
        withCall(invoke, callId) { it.connecting() }
    }

    /** Nothing to tell Telecom: the call has been active since it was taken. */
    @Command
    fun reportConnected(invoke: Invoke) {
        invoke.resolve()
    }

    @Command
    fun reportEnded(invoke: Invoke) {
        val args = invoke.parseArgs(EndedArgs::class.java)
        CallRegistry.main.post {
            // Ended before Telecom asked for its connection: it is not made then (CallConnectionService.unknown).
            CallRegistry.waiting.remove(args.callId)
            CallRegistry.connections[args.callId]?.ended(args.reason)
            invoke.resolve()
        }
    }

    @Command
    fun setMuted(invoke: Invoke) {
        val args = invoke.parseArgs(MutedArgs::class.java)
        withCall(invoke, args.callId) { it.noteMuted(args.muted) }
    }

    @Command
    fun setSpeaker(invoke: Invoke) {
        val args = invoke.parseArgs(SpeakerArgs::class.java)
        withCall(invoke, args.callId) { it.speaker(args.speaker) }
    }
}
