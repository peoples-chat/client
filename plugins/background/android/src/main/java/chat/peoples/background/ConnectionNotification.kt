// SPDX-License-Identifier: AGPL-3.0-only
// Translated from whitenoise-android/app/src/main/java/dev/ipf/whitenoise/android/notifications/
// NotificationStreamForegroundService.kt (BackgroundConnectionNotification)
package chat.peoples.background

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import androidx.core.app.NotificationCompat

/** The quiet notification Android requires while the service runs. */
internal object ConnectionNotification {
    const val NOTIFICATION_ID = 1001
    const val CHANNEL_ID = "peopleschat.background_connection.v1"

    @Volatile
    private var channelEnsured = false

    fun build(context: Context): Notification {
        ensureChannel(context)
        val open =
            context.packageManager.getLaunchIntentForPackage(context.packageName)?.apply {
                flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
            }
        val text = context.getString(R.string.background_connection_notification_text)
        val hint = context.getString(R.string.background_connection_notification_hint)
        val builder =
            NotificationCompat
                .Builder(context, CHANNEL_ID)
                .setSmallIcon(R.drawable.ic_stat_connection)
                .setContentTitle(context.getString(R.string.background_connection_notification_title))
                .setContentText(text)
                // Expanded, it tells that a long press hides it without ending the connection: the channel is low.
                .setStyle(NotificationCompat.BigTextStyle().bigText("$text\n$hint"))
                .setCategory(NotificationCompat.CATEGORY_SERVICE)
                .setOngoing(true)
                .setShowWhen(false)
                .setPriority(NotificationCompat.PRIORITY_LOW)
        if (open != null) {
            builder.setContentIntent(
                PendingIntent.getActivity(context, 0, open, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE),
            )
        }
        return builder.build()
    }

    private fun ensureChannel(context: Context) {
        if (channelEnsured) return
        synchronized(this) {
            if (channelEnsured) return
            val manager = context.getSystemService(NotificationManager::class.java)
            val channel =
                NotificationChannel(
                    CHANNEL_ID,
                    context.getString(R.string.notification_channel_background_connection),
                    NotificationManager.IMPORTANCE_LOW,
                ).apply {
                    description = context.getString(R.string.notification_channel_background_connection_description)
                    setShowBadge(false)
                }
            manager.createNotificationChannel(channel)
            channelEnsured = true
        }
    }
}
