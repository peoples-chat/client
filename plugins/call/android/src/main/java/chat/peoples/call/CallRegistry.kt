// SPDX-License-Identifier: AGPL-3.0-only
// White Noise has no calls. The calls Telecom holds for the app, and what reaches the back end; see
// plugins/call/README.md.
package chat.peoples.call

import android.annotation.SuppressLint
import android.app.Activity
import android.content.ComponentName
import android.content.Context
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.PowerManager
import android.telecom.PhoneAccount
import android.telecom.PhoneAccountHandle
import android.telecom.TelecomManager
import android.util.Log
import app.tauri.plugin.Channel
import app.tauri.plugin.JSObject
import java.lang.ref.WeakReference

/** What the back end said of a call before Telecom made its connection. */
internal data class CallInfo(
    val callId: String,
    val name: String,
    val video: Boolean,
    val incoming: Boolean,
)

/**
 * The app's calls as Telecom holds them, on the main thread. The connection service, the notifications' actions and the
 * plugin all reach the calls here; the process keeps it while the runtime lives (#932).
 */
internal object CallRegistry {
    private const val TAG = "peoples.chat call"
    const val SCHEME = "peopleschat"
    private const val ACCOUNT_ID = "peopleschat.calls"

    val main = Handler(Looper.getMainLooper())
    private var channel: Channel? = null
    private var activity: WeakReference<Activity>? = null
    private var proximity: PowerManager.WakeLock? = null

    /** Said by the back end, waiting for Telecom's connection. */
    val waiting = HashMap<String, CallInfo>()
    val connections = HashMap<String, CallConnection>()

    @Synchronized
    fun listen(next: Channel) {
        channel = next
    }

    /** `answer`, `end`, `muted` or `route`, for a call. */
    @Synchronized
    fun send(
        type: String,
        callId: String,
        extra: (JSObject) -> Unit = {},
    ) {
        val event = JSObject()
        event.put("type", type)
        event.put("callId", callId)
        extra(event)
        channel?.send(event)
    }

    fun attach(next: Activity) {
        activity = WeakReference(next)
    }

    fun handle(context: Context): PhoneAccountHandle =
        PhoneAccountHandle(ComponentName(context, CallConnectionService::class.java), ACCOUNT_ID)

    /** The app's self-managed phone account: its calls are its own, and the user's dialer does not list them. */
    fun register(context: Context) {
        val telecom = context.getSystemService(TelecomManager::class.java) ?: return
        val account =
            PhoneAccount
                .builder(handle(context), context.getString(R.string.call_account_label))
                .setCapabilities(PhoneAccount.CAPABILITY_SELF_MANAGED or PhoneAccount.CAPABILITY_VIDEO_CALLING)
                .setSupportedUriSchemes(listOf(SCHEME))
                .build()
        try {
            telecom.registerPhoneAccount(account)
        } catch (refused: SecurityException) {
            Log.w(TAG, "the phone account was not registered", refused)
        }
    }

    /** The incoming call's screen over the lock screen, while it rings; the phone's own lock again afterwards. */
    fun showOverLockScreen(on: Boolean) {
        val shown = activity?.get() ?: return
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O_MR1) return
        shown.runOnUiThread {
            shown.setShowWhenLocked(on)
            shown.setTurnScreenOn(on)
        }
    }

    /** The screen goes dark at the ear while a voice call on the earpiece is live. */
    @SuppressLint("WakelockTimeout")
    fun updateProximity(context: Context) {
        val wanted = connections.values.any { CallRoutes.proximityLock(it.live, it.route, it.video) }
        val held = proximity?.isHeld == true
        if (wanted == held) return
        if (wanted) {
            val power = context.getSystemService(PowerManager::class.java) ?: return
            if (!power.isWakeLockLevelSupported(PowerManager.PROXIMITY_SCREEN_OFF_WAKE_LOCK)) return
            proximity = power.newWakeLock(PowerManager.PROXIMITY_SCREEN_OFF_WAKE_LOCK, "peopleschat:call").apply { acquire() }
        } else {
            proximity?.release(PowerManager.RELEASE_FLAG_WAIT_FOR_NO_PROXIMITY)
            proximity = null
        }
    }

    /** A call left Telecom: its notifications, the service and the locks go with the last one. */
    fun forget(
        context: Context,
        connection: CallConnection,
    ) {
        connections.remove(connection.callId)
        waiting.remove(connection.callId)
        CallNotifications.cancel(context, connection.callId)
        if (connections.values.none { it.incoming && !it.live }) showOverLockScreen(false)
        if (connections.values.none { it.live }) CallForegroundService.stop(context)
        updateProximity(context)
    }

    /** Answer on the notification, which opens the app: the back end takes the call. */
    fun answerFromSystem(callId: String) {
        if (connections[callId]?.live == false) send("answer", callId)
    }
}
