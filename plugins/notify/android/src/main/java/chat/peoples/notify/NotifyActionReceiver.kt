// SPDX-License-Identifier: AGPL-3.0-only
// Translated from whitenoise-android/app/src/main/java/dev/ipf/whitenoise/android/notifications/
// NotificationActionReceiver.kt (reading the reply's text, goAsync within its budget, the failure toast and the card put
// back without its progress) and NotificationAction.kt (the action's intent, its URI and request code)
package chat.peoples.notify

import android.app.Notification
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.widget.Toast
import androidx.core.app.RemoteInput

/** The words of the actions, kept for an action that comes while no page runs. */
internal object ActionWords {
    private const val FILE = "chat.peoples.notify.actions"
    private const val TRY_AGAIN = "openChatToTryAgain"

    fun save(context: Context, openChatToTryAgain: String) {
        context.getSharedPreferences(FILE, Context.MODE_PRIVATE).edit()
            .putString(TRY_AGAIN, openChatToTryAgain)
            .apply()
    }

    fun openChatToTryAgain(context: Context): String? =
        context.getSharedPreferences(FILE, Context.MODE_PRIVATE).getString(TRY_AGAIN, null)
}

internal object NotificationActions {
    const val REPLY = "chat.peoples.notify.REPLY_NOTIFICATION"
    const val MARK_READ = "chat.peoples.notify.MARK_NOTIFICATION_READ"
    const val TEXT_REPLY = "chat.peoples.notify.extra.TEXT_REPLY"
    const val TAG = "chat.peoples.notify.extra.NOTIFICATION_TAG"

    fun kindOf(action: String?): String? = when (action) {
        REPLY -> "reply"
        MARK_READ -> "markRead"
        else -> null
    }

    /** One per notification and action: the URI keeps them apart, the request code too. */
    fun intent(context: Context, action: String, args: ShowArgs): PendingIntent {
        val kind = kindOf(action) ?: "unknown"
        val intent = Intent(context, NotifyActionReceiver::class.java)
            .setAction(action)
            .setData(Uri.parse("peopleschat-notify://action/$kind/${Uri.encode(args.id)}"))
            .putExtra(TAG, args.id)
            .putExtra(Keys.ACCOUNT_REF, args.route.accountRef)
            .putExtra(Keys.GROUP_ID_HEX, args.route.groupIdHex)
            .putExtra(Keys.NOTIFICATION_KEY, args.route.notificationKey)
        args.route.messageIdHex?.let { intent.putExtra(Keys.MESSAGE_ID_HEX, it) }
        // The system writes the reply's text into the reply's intent, which must be mutable for that.
        val mutability = if (action == REPLY && Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            PendingIntent.FLAG_MUTABLE
        } else if (action == REPLY) {
            0
        } else {
            PendingIntent.FLAG_IMMUTABLE
        }
        return PendingIntent.getBroadcast(
            context,
            31 * args.id.hashCode() + kind.hashCode(),
            intent,
            PendingIntent.FLAG_UPDATE_CURRENT or mutability,
        )
    }

    /**
     * Shows the notification again as it was, without the reply's progress and without a sound. The system keeps a
     * replied notification spinning until the app changes it.
     */
    fun restore(context: Context, tag: String) {
        val manager = context.getSystemService(NotificationManager::class.java) ?: return
        val shown = manager.activeNotifications.firstOrNull { it.tag == tag } ?: return
        val notification = shown.notification
        notification.flags = notification.flags or Notification.FLAG_ONLY_ALERT_ONCE
        try {
            manager.notify(tag, shown.id, notification)
        } catch (_: SecurityException) {
            // The permission was taken back meanwhile.
        }
    }
}

/** Receives Reply and Mark as read, and hands them to the running app's back end. */
class NotifyActionReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val kind = NotificationActions.kindOf(intent.action) ?: return
        val tag = intent.getStringExtra(NotificationActions.TAG)?.takeIf { it.isNotEmpty() } ?: return
        val route = routeOf(intent.extras) ?: return
        val text = if (kind == "reply") {
            RemoteInput.getResultsFromIntent(intent)?.getCharSequence(NotificationActions.TEXT_REPLY)?.toString()
        } else {
            null
        }
        val plugin = NotifyPlugin.live()
        if (plugin == null) {
            // No back end runs in this process: nothing can be sent or read now. White Noise Android would queue it.
            NotificationActions.restore(context, tag)
            ActionWords.openChatToTryAgain(context)?.let {
                Toast.makeText(context.applicationContext, it, Toast.LENGTH_LONG).show()
            }
            return
        }
        plugin.action(kind, route, text, tag, goAsync())
    }
}
