// SPDX-License-Identifier: AGPL-3.0-only
// Translated from whitenoise-android/app/src/main/java/dev/ipf/whitenoise/android/notifications/
// LocalNotificationPresenter.kt (one presenter for the process, which posts with the application context alone, so the
// foreground service shows notifications without an activity: AppState.ensureNotificationRuntimeStarted) and
// whitenoise-ios/whitenoise-ios/Core/AppNotifications.swift (pending requests replaced and removed by their id)
package chat.peoples.notify

import android.Manifest
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.app.RemoteInput
import androidx.core.content.ContextCompat
import androidx.core.graphics.drawable.IconCompat

/** Android keys a notification by a tag and a number: the tag is the id, the number always this. */
internal const val NOTIFICATION_NUMBER = 0

/** Runs a post later, or no more. The main thread's handler on a phone, a list in the tests. */
internal interface Scheduler {
    fun later(delayMs: Long, work: Runnable)

    fun cancel(work: Runnable)
}

/**
 * The notifications that wait for their delay, by id. A newer one with the same id replaces the waiting one, and one
 * without a delay is posted at once and takes the waiting one away, as iOS replaces a pending request. One per process:
 * what the service scheduled, the page can take away. Only on the main thread.
 */
internal class PendingPosts(private val scheduler: Scheduler) {
    private val waiting = mutableMapOf<String, Runnable>()

    fun show(id: String, delayMs: Long, post: () -> Unit) {
        waiting.remove(id)?.let(scheduler::cancel)
        if (delayMs <= 0) {
            post()
            return
        }
        lateinit var later: Runnable
        later = Runnable {
            if (waiting[id] === later) waiting.remove(id)
            post()
        }
        waiting[id] = later
        scheduler.later(delayMs, later)
    }

    fun remove(ids: Collection<String>) {
        for (id in ids) waiting.remove(id)?.let(scheduler::cancel)
    }

    fun removeAll() {
        for (later in waiting.values) scheduler.cancel(later)
        waiting.clear()
    }

    fun waitingIds(): Set<String> = waiting.keys.toSet()
}

/**
 * Posting, for the whole process: the Tauri plugin while the page runs, and the Rust back end directly
 * ([ProcessNotifications]) in a process the background connection started without an activity. Both reach the same
 * waiting notifications and the same words of the actions.
 */
internal object Posting {
    private val main = Handler(Looper.getMainLooper())
    private val pending =
        PendingPosts(
            object : Scheduler {
                override fun later(delayMs: Long, work: Runnable) {
                    main.postDelayed(work, delayMs)
                }

                override fun cancel(work: Runnable) {
                    main.removeCallbacks(work)
                }
            },
        )

    /** The words of the actions; none until the page gives them, and then no actions are offered. */
    @Volatile var titles: ActionTitlesArgs? = null

    /**
     * Shows [args], now or after its delay. False only when Android refused it. Not allowed to notify is no failure:
     * nothing is posted and nothing is said, as White Noise's decideNotificationPost answers no post when it cannot post.
     */
    fun show(context: Context, args: ShowArgs, done: () -> Unit = {}): Boolean {
        val app = context.applicationContext
        if (!allowed(app)) {
            done()
            return true
        }
        val notification = runCatching { build(app, args) }.getOrNull() ?: return false
        main.post {
            pending.show(args.id, args.delayMs) { post(app, args.id, notification) }
            done()
        }
        return true
    }

    fun removePending(ids: List<String>, done: () -> Unit = {}) {
        main.post {
            pending.remove(ids)
            done()
        }
    }

    fun removeAll(context: Context, done: () -> Unit = {}) {
        val app = context.applicationContext
        main.post {
            pending.removeAll()
            NotificationManagerCompat.from(app).cancelAll()
            done()
        }
    }

    fun allowed(context: Context): Boolean {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
            ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) !=
            PackageManager.PERMISSION_GRANTED
        ) {
            return false
        }
        return NotificationManagerCompat.from(context).areNotificationsEnabled()
    }

    private fun post(context: Context, id: String, notification: android.app.Notification) {
        if (!allowed(context)) return
        try {
            NotificationManagerCompat.from(context).notify(id, NOTIFICATION_NUMBER, notification)
        } catch (_: SecurityException) {
            // The permission was taken back meanwhile.
        }
    }

    private fun build(context: Context, args: ShowArgs): android.app.Notification {
        ensureChannel(context, args.channelId, args.channelName)
        val extras = Bundle().apply {
            putString(Keys.ACCOUNT_REF, args.route.accountRef)
            putString(Keys.GROUP_ID_HEX, args.route.groupIdHex)
            putString(Keys.NOTIFICATION_KEY, args.route.notificationKey)
            args.route.messageIdHex?.let { putString(Keys.MESSAGE_ID_HEX, it) }
            putString(Keys.IS_MENTION, if (args.isMention) "1" else "0")
            putString(Keys.ACCOUNT_ID_HEX, args.accountIdHex)
            if (args.isMessage) putString(Keys.CATEGORY, Keys.MESSAGE_CATEGORY)
            if (args.isActionFailure) putString(Keys.DISPOSITION, Keys.ACTION_FAILURE)
        }
        // The lock screen shows the generic words, whatever the preview mode.
        val public = NotificationCompat.Builder(context, args.channelId)
            .setSmallIcon(icon(context))
            .setContentTitle(args.publicTitle)
            .setContentText(args.publicBody)
            .build()
        val builder = NotificationCompat.Builder(context, args.channelId)
            .setSmallIcon(icon(context))
            .setContentTitle(args.title)
            .setContentText(args.body)
            .setStyle(NotificationCompat.BigTextStyle().bigText(args.body))
            .setWhen(args.timestampMs)
            .setShowWhen(true)
            .setAutoCancel(true)
            .setGroup(args.threadId)
            .setCategory(NotificationCompat.CATEGORY_MESSAGE)
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
            .setPublicVersion(public)
            .setContentIntent(tapIntent(context, args))
            .addExtras(extras)
        addActions(context, builder, args)
        return builder.build()
    }

    /**
     * Reply, with a text field, and Mark as read: only on a message's notification with its message, as White Noise's
     * `targetFromUpdate`. Neither opens the app.
     */
    private fun addActions(context: Context, builder: NotificationCompat.Builder, args: ShowArgs) {
        val words = titles ?: return
        if (!args.isMessage || args.route.messageIdHex.isNullOrEmpty()) return
        val field = RemoteInput.Builder(NotificationActions.TEXT_REPLY).setLabel(words.placeholder).build()
        val reply = NotificationCompat.Action.Builder(
            null as IconCompat?,
            words.reply,
            NotificationActions.intent(context, NotificationActions.REPLY, args),
        )
            .addRemoteInput(field)
            .setAllowGeneratedReplies(false)
            .setSemanticAction(NotificationCompat.Action.SEMANTIC_ACTION_REPLY)
            .setShowsUserInterface(false)
            .build()
        val markRead = NotificationCompat.Action.Builder(
            null as IconCompat?,
            words.markRead,
            NotificationActions.intent(context, NotificationActions.MARK_READ, args),
        )
            .setSemanticAction(NotificationCompat.Action.SEMANTIC_ACTION_MARK_AS_READ)
            .setShowsUserInterface(false)
            .build()
        builder.addAction(reply).addAction(markRead)
    }

    /** Created on first use; a channel that exists keeps the user's choices, and only its name follows. */
    private fun ensureChannel(context: Context, id: String, name: String) {
        val manager = context.getSystemService(NotificationManager::class.java)
        val channel = NotificationChannel(id, name, NotificationManager.IMPORTANCE_HIGH)
        channel.lockscreenVisibility = android.app.Notification.VISIBILITY_PRIVATE
        manager.createNotificationChannel(channel)
    }

    private fun icon(context: Context): Int {
        val own = context.resources.getIdentifier("ic_notification", "drawable", context.packageName)
        return if (own != 0) own else context.applicationInfo.icon
    }

    /** Opens the app at the chat. The request code is the id's, so one notification's tap does not replace another's. */
    private fun tapIntent(context: Context, args: ShowArgs): PendingIntent {
        val open = (context.packageManager.getLaunchIntentForPackage(context.packageName) ?: Intent())
            .setAction(Keys.OPEN)
            .addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP)
            .putExtra(Keys.ACCOUNT_REF, args.route.accountRef)
            .putExtra(Keys.GROUP_ID_HEX, args.route.groupIdHex)
            .putExtra(Keys.NOTIFICATION_KEY, args.route.notificationKey)
        args.route.messageIdHex?.let { open.putExtra(Keys.MESSAGE_ID_HEX, it) }
        return PendingIntent.getActivity(
            context,
            args.id.hashCode(),
            open,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
    }
}

/**
 * What the Rust back end calls over JNI in a process without the page (src-tauri/src/plugins/notify/android.rs): the
 * background connection's service started the process, so neither Tauri nor [NotifyPlugin] runs. Rust finds the class
 * through the application's class loader, and the method by [SHOW_SIGNATURE].
 */
object ProcessNotifications {
    /** The JNI signature of [show]; Rust calls it by this. */
    const val SHOW_SIGNATURE =
        "(Landroid/content/Context;Ljava/lang/String;Ljava/lang/String;Ljava/lang/String;Ljava/lang/String;JJ" +
            "Ljava/lang/String;Ljava/lang/String;Ljava/lang/String;Ljava/lang/String;Ljava/lang/String;ZZZZ" +
            "Ljava/lang/String;Ljava/lang/String;Ljava/lang/String;Ljava/lang/String;)Z"

    /** The fields of `LocalNotification` (plugins/notify/src/lib.rs), in its order. False when Android refused it. */
    @JvmStatic
    fun show(
        context: Context,
        id: String,
        threadId: String,
        title: String,
        body: String,
        delayMs: Long,
        timestampMs: Long,
        accountRef: String,
        groupIdHex: String,
        notificationKey: String,
        messageIdHex: String?,
        accountIdHex: String,
        isMention: Boolean,
        isMessage: Boolean,
        isActionFailure: Boolean,
        isGroupConversation: Boolean,
        publicTitle: String,
        publicBody: String,
        channelId: String,
        channelName: String,
    ): Boolean {
        val args =
            args(
                id, threadId, title, body, delayMs, timestampMs, accountRef, groupIdHex, notificationKey, messageIdHex,
                accountIdHex, isMention, isMessage, isActionFailure, isGroupConversation, publicTitle, publicBody,
                channelId, channelName,
            )
        return runCatching { Posting.show(context, args) }.getOrDefault(false)
    }

    internal fun args(
        id: String,
        threadId: String,
        title: String,
        body: String,
        delayMs: Long,
        timestampMs: Long,
        accountRef: String,
        groupIdHex: String,
        notificationKey: String,
        messageIdHex: String?,
        accountIdHex: String,
        isMention: Boolean,
        isMessage: Boolean,
        isActionFailure: Boolean,
        isGroupConversation: Boolean,
        publicTitle: String,
        publicBody: String,
        channelId: String,
        channelName: String,
    ): ShowArgs =
        ShowArgs().also {
            it.id = id
            it.threadId = threadId
            it.title = title
            it.body = body
            it.delayMs = delayMs
            it.timestampMs = timestampMs
            it.route = RouteArgs().also { route ->
                route.accountRef = accountRef
                route.groupIdHex = groupIdHex
                route.notificationKey = notificationKey
                route.messageIdHex = messageIdHex
            }
            it.accountIdHex = accountIdHex
            it.isMention = isMention
            it.isMessage = isMessage
            it.isActionFailure = isActionFailure
            it.isGroupConversation = isGroupConversation
            it.publicTitle = publicTitle
            it.publicBody = publicBody
            it.channelId = channelId
            it.channelName = channelName
        }
}
