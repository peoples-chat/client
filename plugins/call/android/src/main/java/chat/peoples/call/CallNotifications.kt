// SPDX-License-Identifier: AGPL-3.0-only
// White Noise has no calls. The call's notifications as Android's "Build a calling app" has them: the incoming call with a
// full-screen intent and CallStyle, which rings; the ongoing call of the foreground service. See plugins/call/README.md.
package chat.peoples.call

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.media.AudioAttributes
import android.media.RingtoneManager
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.app.Person

internal object CallNotifications {
    const val INCOMING_CHANNEL = "peopleschat.calls.incoming.v1"
    const val ONGOING_CHANNEL = "peopleschat.calls.ongoing.v1"
    const val ONGOING_ID = 1100

    /** Extras of the intent that opens the app from Answer. */
    const val EXTRA_CALL_ID = "chat.peoples.call.CALL_ID"
    const val EXTRA_ACTION = "chat.peoples.call.ACTION"
    const val ACTION_ANSWER = "answer"

    /** One notification per call; the ongoing one is the service's. */
    private fun idOf(callId: String) = 1101 + (callId.hashCode() and 0xffff)

    private fun channels(context: Context) {
        val manager = context.getSystemService(NotificationManager::class.java) ?: return
        val ringing =
            AudioAttributes
                .Builder()
                .setUsage(AudioAttributes.USAGE_NOTIFICATION_RINGTONE)
                .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                .build()
        val incoming =
            NotificationChannel(
                INCOMING_CHANNEL,
                context.getString(R.string.call_channel_incoming),
                NotificationManager.IMPORTANCE_HIGH,
            ).apply {
                description = context.getString(R.string.call_channel_incoming_description)
                setSound(RingtoneManager.getDefaultUri(RingtoneManager.TYPE_RINGTONE), ringing)
                enableVibration(true)
                lockscreenVisibility = Notification.VISIBILITY_PUBLIC
            }
        val ongoing =
            NotificationChannel(
                ONGOING_CHANNEL,
                context.getString(R.string.call_channel_ongoing),
                NotificationManager.IMPORTANCE_DEFAULT,
            ).apply {
                description = context.getString(R.string.call_channel_ongoing_description)
                setSound(null, null)
                enableVibration(false)
            }
        manager.createNotificationChannels(listOf(incoming, ongoing))
    }

    /** The app's launch activity, brought forward. */
    private fun openApp(context: Context): Intent? =
        context.packageManager.getLaunchIntentForPackage(context.packageName)?.apply {
            flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
        }

    private fun activity(
        context: Context,
        callId: String,
        action: String?,
    ): PendingIntent? {
        val intent = openApp(context) ?: return null
        if (action != null) {
            intent.putExtra(EXTRA_ACTION, action)
            intent.putExtra(EXTRA_CALL_ID, callId)
        }
        val code = idOf(callId) * 4 + (if (action == null) 0 else 1)
        return PendingIntent.getActivity(context, code, intent, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
    }

    fun broadcast(
        context: Context,
        callId: String,
        action: String,
    ): PendingIntent {
        val intent =
            Intent(context, CallActionReceiver::class.java)
                .setAction(action)
                .putExtra(EXTRA_CALL_ID, callId)
        val code = idOf(callId) * 4 + 2
        return PendingIntent.getBroadcast(context, code, intent, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
    }

    /**
     * Rings: a full-screen intent over the lock screen (the app's own incoming call screen, board 1.7.2), a heads-up
     * notification otherwise, with Decline and Answer. Answer opens the app, as Android lets no notification start an
     * activity through a receiver.
     */
    fun showIncoming(
        context: Context,
        call: CallConnection,
        silent: Boolean = false,
    ) {
        channels(context)
        val person = Person.Builder().setName(call.name).setImportant(true).build()
        val answer = activity(context, call.callId, ACTION_ANSWER) ?: return
        val open = activity(context, call.callId, null) ?: return
        val decline = broadcast(context, call.callId, CallActionReceiver.ACTION_DECLINE)
        val text = context.getString(if (call.video) R.string.call_incoming_video else R.string.call_incoming_voice)
        val notification =
            NotificationCompat
                .Builder(context, INCOMING_CHANNEL)
                .setSmallIcon(R.drawable.ic_stat_call)
                .setContentTitle(call.name)
                .setContentText(text)
                .setStyle(NotificationCompat.CallStyle.forIncomingCall(person, decline, answer).setIsVideo(call.video))
                .setCategory(NotificationCompat.CATEGORY_CALL)
                .setPriority(NotificationCompat.PRIORITY_MAX)
                .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
                .setOngoing(true)
                .setAutoCancel(false)
                .setContentIntent(open)
                .setFullScreenIntent(open, true)
                .setSilent(silent)
                .build()
        // The ringtone goes on until the call is taken or over.
        if (!silent) notification.flags = notification.flags or Notification.FLAG_INSISTENT
        post(context, idOf(call.callId), notification)
    }

    /** The foreground service's notification while a call goes on: back to the app, and End call. */
    fun ongoing(
        context: Context,
        callId: String,
        name: String,
        video: Boolean,
    ): Notification {
        channels(context)
        val person = Person.Builder().setName(name).setImportant(true).build()
        val hangUp = broadcast(context, callId, CallActionReceiver.ACTION_HANG_UP)
        val builder =
            NotificationCompat
                .Builder(context, ONGOING_CHANNEL)
                .setSmallIcon(R.drawable.ic_stat_call)
                .setContentTitle(name)
                .setContentText(context.getString(R.string.call_encrypted))
                .setStyle(NotificationCompat.CallStyle.forOngoingCall(person, hangUp).setIsVideo(video))
                .setCategory(NotificationCompat.CATEGORY_CALL)
                .setOngoing(true)
                .setUsesChronometer(true)
                .setSilent(true)
        activity(context, callId, null)?.let { builder.setContentIntent(it) }
        return builder.build()
    }

    private fun post(
        context: Context,
        id: Int,
        notification: Notification,
    ) {
        val manager = NotificationManagerCompat.from(context)
        // Without the permission to notify, the app's own screen rings alone while it is open.
        if (!manager.areNotificationsEnabled()) return
        try {
            manager.notify(id, notification)
        } catch (refused: SecurityException) {
            android.util.Log.w("peoples.chat call", "the call notification was refused", refused)
        }
    }

    fun cancel(
        context: Context,
        callId: String,
    ) {
        NotificationManagerCompat.from(context).cancel(idOf(callId))
    }
}
