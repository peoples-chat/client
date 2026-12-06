// SPDX-License-Identifier: AGPL-3.0-only
// White Noise has no calls. Decline and End call on the call notifications; see plugins/call/README.md.
package chat.peoples.call

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent

class CallActionReceiver : BroadcastReceiver() {
    companion object {
        const val ACTION_DECLINE = "chat.peoples.call.DECLINE"
        const val ACTION_HANG_UP = "chat.peoples.call.HANG_UP"
    }

    override fun onReceive(
        context: Context,
        intent: Intent,
    ) {
        val callId = intent.getStringExtra(CallNotifications.EXTRA_CALL_ID) ?: return
        if (intent.action != ACTION_DECLINE && intent.action != ACTION_HANG_UP) return
        CallRegistry.main.post {
            val connection = CallRegistry.connections[callId]
            if (connection == null) {
                // The notification outlived its call.
                CallNotifications.cancel(context, callId)
                return@post
            }
            // As the system's own Decline and End: the back end declines or hangs up, Telecom lets go of the call.
            if (intent.action == ACTION_DECLINE) connection.onReject() else connection.onDisconnect()
        }
    }
}
