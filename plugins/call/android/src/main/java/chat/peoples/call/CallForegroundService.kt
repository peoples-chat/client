// SPDX-License-Identifier: AGPL-3.0-only
// White Noise has no calls. The foreground service of type phoneCall (and microphone) that keeps a call going while the
// app is left, as Android's "Foreground service types: phoneCall" asks of a self-managed calling app. See
// plugins/call/README.md.
package chat.peoples.call

import android.Manifest
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import android.util.Log
import androidx.core.app.ServiceCompat
import androidx.core.content.ContextCompat

class CallForegroundService : Service() {
    companion object {
        private const val EXTRA_NAME = "chat.peoples.call.NAME"
        private const val EXTRA_VIDEO = "chat.peoples.call.VIDEO"

        /** While a call is taken or placed. A refusal leaves the call running while the app is open. */
        fun start(
            context: Context,
            callId: String,
            name: String,
            video: Boolean,
        ) {
            val intent =
                Intent(context, CallForegroundService::class.java)
                    .putExtra(CallNotifications.EXTRA_CALL_ID, callId)
                    .putExtra(EXTRA_NAME, name)
                    .putExtra(EXTRA_VIDEO, video)
            try {
                ContextCompat.startForegroundService(context, intent)
            } catch (refused: RuntimeException) {
                // Android 12+ refuses a start from the background without an exemption.
                Log.w("peoples.chat call", "the call's foreground service was refused", refused)
            }
        }

        fun stop(context: Context) {
            context.stopService(Intent(context, CallForegroundService::class.java))
        }
    }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(
        intent: Intent?,
        flags: Int,
        startId: Int,
    ): Int {
        val callId = intent?.getStringExtra(CallNotifications.EXTRA_CALL_ID)
        if (callId == null) {
            stopSelf()
            return START_NOT_STICKY
        }
        val notification =
            CallNotifications.ongoing(
                this,
                callId,
                intent.getStringExtra(EXTRA_NAME) ?: "",
                intent.getBooleanExtra(EXTRA_VIDEO, false),
            )
        try {
            ServiceCompat.startForeground(this, CallNotifications.ONGOING_ID, notification, types())
        } catch (refused: RuntimeException) {
            Log.w("peoples.chat call", "the call's foreground service could not start", refused)
            stopSelf()
        }
        return START_NOT_STICKY
    }

    /** phoneCall, and microphone once the app may record: Android 14 asks for the type of what the service uses. */
    private fun types(): Int {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) return 0
        var types = ServiceInfo.FOREGROUND_SERVICE_TYPE_PHONE_CALL
        val microphone = ContextCompat.checkSelfPermission(this, Manifest.permission.RECORD_AUDIO)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R && microphone == PackageManager.PERMISSION_GRANTED) {
            types = types or ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE
        }
        return types
    }

    /** Swiped away, the app's call goes on: the process and its runtime stay (#932). */
    override fun onTaskRemoved(rootIntent: Intent?) {}
}
