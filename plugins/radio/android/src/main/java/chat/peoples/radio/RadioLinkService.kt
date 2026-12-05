// SPDX-License-Identifier: AGPL-3.0-only
// New for this app (#1043), after plugins/background's ConnectionService and ConnectionNotification (translated from
// White Noise Android's NotificationStreamForegroundService). White Noise has no radio.
package chat.peoples.radio

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat
import androidx.core.content.ContextCompat

/**
 * Keeps the process, and with it the radio's Bluetooth link and the Rust that reads it, running while the phone is locked:
 * a foreground service of type `connectedDevice`, with its quiet notification. Rust starts it with the first link to a
 * radio paired over Bluetooth, keeps it while the app opens that radio again after a drop, and stops it when the radio is
 * forgotten (`keepLinks`).
 */
class RadioLinkService : Service() {
    override fun onStartCommand(
        intent: Intent?,
        flags: Int,
        startId: Int,
    ): Int {
        // Android 14 refuses a foreground start from a context it does not allow, and a missing grant throws: either is
        // fatal if it leaves onStartCommand.
        val promoted =
            runCatching {
                ServiceCompat.startForeground(this, NOTIFICATION_ID, notification(this), serviceType())
            }.isSuccess
        if (!promoted) stopSelf(startId)
        return START_NOT_STICKY
    }

    override fun onDestroy() {
        ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE)
        super.onDestroy()
    }

    override fun onBind(intent: Intent?): IBinder? = null

    companion object {
        const val NOTIFICATION_ID = 1043
        const val CHANNEL_ID = "peopleschat.radio_link.v1"

        /** True when Android took the start; it may still refuse the foreground service in onStartCommand. */
        internal fun start(context: Context): Boolean =
            runCatching {
                val app = context.applicationContext
                ContextCompat.startForegroundService(app, Intent(app, RadioLinkService::class.java))
            }.isSuccess

        internal fun stop(context: Context): Boolean =
            runCatching {
                val app = context.applicationContext
                app.stopService(Intent(app, RadioLinkService::class.java))
            }.isSuccess

        private fun serviceType(): Int =
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) ServiceInfo.FOREGROUND_SERVICE_TYPE_CONNECTED_DEVICE else 0

        private fun notification(context: Context): Notification {
            val manager = context.getSystemService(NotificationManager::class.java)
            manager.createNotificationChannel(
                NotificationChannel(
                    CHANNEL_ID,
                    context.getString(R.string.notification_channel_radio_link),
                    NotificationManager.IMPORTANCE_LOW,
                ).apply {
                    description = context.getString(R.string.notification_channel_radio_link_description)
                    setShowBadge(false)
                },
            )
            val open =
                context.packageManager.getLaunchIntentForPackage(context.packageName)?.apply {
                    flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
                }
            val builder =
                NotificationCompat
                    .Builder(context, CHANNEL_ID)
                    .setSmallIcon(R.drawable.ic_stat_radio)
                    .setContentTitle(context.getString(R.string.radio_link_notification_title))
                    .setContentText(context.getString(R.string.radio_link_notification_text))
                    .setCategory(NotificationCompat.CATEGORY_SERVICE)
                    .setOngoing(true)
                    .setShowWhen(false)
                    .setPriority(NotificationCompat.PRIORITY_LOW)
            if (open != null) {
                builder.setContentIntent(
                    PendingIntent.getActivity(
                        context,
                        NOTIFICATION_ID,
                        open,
                        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
                    ),
                )
            }
            return builder.build()
        }
    }
}
