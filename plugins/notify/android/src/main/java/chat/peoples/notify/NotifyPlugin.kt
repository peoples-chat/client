// SPDX-License-Identifier: AGPL-3.0-only
// Translated from whitenoise-android/app/src/main/java/dev/ipf/whitenoise/android/notifications/
// LocalNotificationPresenter.kt (posting under a tag, auto-cancel, private visibility with a generic public version),
// LocalNotificationPresenterCardStamps.kt (the public version), NotificationInteractionFactory.kt and MainActivity.kt
// (the tap's intent, read once on a cold start and on a new intent), NotificationPermission.kt,
// ui/settings/NotificationsScreen.kt (asking for POST_NOTIFICATIONS, the app's notification settings), and
// whitenoise-ios/whitenoise-ios/Core/AppNotifications.swift (pending requests, the routes that wait)
package chat.peoples.notify

import android.Manifest
import android.app.Activity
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
import android.provider.Settings
import androidx.core.content.ContextCompat
import app.tauri.PermissionState
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.Permission
import app.tauri.annotation.PermissionCallback
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Channel
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSArray
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin

@InvokeArg
internal class ListenArgs {
    lateinit var events: Channel
}

@InvokeArg
internal class RouteArgs {
    var accountRef: String = ""
    var groupIdHex: String = ""
    var notificationKey: String = ""
    var messageIdHex: String? = null
}

@InvokeArg
internal class ShowArgs {
    var id: String = ""
    var threadId: String = ""
    var title: String = ""
    var body: String = ""
    var delayMs: Long = 0
    var timestampMs: Long = 0
    var route: RouteArgs = RouteArgs()
    var accountIdHex: String = ""
    var isMention: Boolean = false
    var isMessage: Boolean = false
    var isGroupConversation: Boolean = false
    var publicTitle: String = ""
    var publicBody: String = ""
    var channelId: String = ""
    var channelName: String = ""
}

@InvokeArg
internal class IdsArgs {
    var ids: List<String> = emptyList()
}

/** White Noise's keys, as its iOS app has them in a notification's user info. */
internal object Keys {
    const val ACCOUNT_REF = "dm_account_ref"
    const val GROUP_ID_HEX = "dm_group_id_hex"
    const val NOTIFICATION_KEY = "dm_notification_key"
    const val MESSAGE_ID_HEX = "dm_message_id_hex"
    const val IS_MENTION = "dm_is_mention"
    const val ACCOUNT_ID_HEX = "dm_account_id_hex"
    const val CATEGORY = "dm_category"
    const val DISPOSITION = "dm_delivery_disposition"
    const val ACTION_FAILURE = "action_failure"
    const val MESSAGE_CATEGORY = "dm_message_actions"
    /** The intent's action of a tap. */
    const val OPEN = "chat.peoples.notify.OPEN_NOTIFICATION"
}

/** Android keys a notification by a tag and a number: the tag is the id, the number always this. */
private const val NOTIFICATION_NUMBER = 0
/** Taps that came before the back end listened; the newest 32. */
private const val MAX_PENDING_TAPS = 32

/** The alias of Android 13's runtime permission. */
private const val NOTIFICATIONS = "notifications"

/** [asked] is false as long as the system would show its question. */
internal fun permissionOf(notificationsEnabled: Boolean, runtimePermission: Boolean, asked: Boolean): String =
    when {
        notificationsEnabled -> "granted"
        runtimePermission && !asked -> "notDetermined"
        else -> "denied"
    }

@TauriPlugin(
    permissions = [Permission(strings = [Manifest.permission.POST_NOTIFICATIONS], alias = NOTIFICATIONS)],
)
class NotifyPlugin(private val activity: Activity) : Plugin(activity) {
    private val context: Context = activity.applicationContext
    private val main = Handler(Looper.getMainLooper())
    /** Notifications that wait for their delay, by id. */
    private val pending = mutableMapOf<String, Runnable>()
    private val pendingTaps = ArrayDeque<JSObject>()
    private var events: Channel? = null

    init {
        // A cold start by a tap.
        consume(activity.intent)
    }

    override fun onNewIntent(intent: Intent) {
        consume(intent)
    }

    @Command
    fun listen(invoke: Invoke) {
        val channel = invoke.parseArgs(ListenArgs::class.java).events
        main.post {
            events = channel
            while (pendingTaps.isNotEmpty()) channel.send(pendingTaps.removeFirst())
            invoke.resolve()
        }
    }

    @Command
    fun show(invoke: Invoke) {
        val args = invoke.parseArgs(ShowArgs::class.java)
        // Not allowed is not a failure: nothing is posted and nothing is said, as White Noise's decideNotificationPost
        // answers no post when it cannot post. Only a real failure to post rejects.
        if (!allowed()) {
            invoke.resolve()
            return
        }
        val notification = build(args)
        main.post {
            pending.remove(args.id)?.let(main::removeCallbacks)
            if (args.delayMs <= 0) {
                post(args.id, notification)
            } else {
                val later = Runnable {
                    pending.remove(args.id)
                    post(args.id, notification)
                }
                pending[args.id] = later
                main.postDelayed(later, args.delayMs)
            }
            invoke.resolve()
        }
    }

    @Command
    fun removePending(invoke: Invoke) {
        val ids = invoke.parseArgs(IdsArgs::class.java).ids
        main.post {
            for (id in ids) pending.remove(id)?.let(main::removeCallbacks)
            invoke.resolve()
        }
    }

    @Command
    fun removeDelivered(invoke: Invoke) {
        val ids = invoke.parseArgs(IdsArgs::class.java).ids
        main.post {
            val manager = NotificationManagerCompat.from(context)
            for (id in ids) manager.cancel(id, NOTIFICATION_NUMBER)
            invoke.resolve()
        }
    }

    @Command
    fun removeAll(invoke: Invoke) {
        main.post {
            for (later in pending.values) main.removeCallbacks(later)
            pending.clear()
            NotificationManagerCompat.from(context).cancelAll()
            invoke.resolve()
        }
    }

    @Command
    fun delivered(invoke: Invoke) {
        val manager = context.getSystemService(NotificationManager::class.java)
        val list = JSArray()
        for (shown in manager.activeNotifications) {
            val tag = shown.tag ?: continue
            val extras = shown.notification.extras
            val item = JSObject()
            item.put("id", tag)
            item.put("route", route(extras))
            item.put("isMessage", extras.getString(Keys.CATEGORY) == Keys.MESSAGE_CATEGORY)
            item.put("isActionFailure", extras.getString(Keys.DISPOSITION) == Keys.ACTION_FAILURE)
            list.put(item)
        }
        val answer = JSObject()
        answer.put("notifications", list)
        invoke.resolve(answer)
    }

    @Command
    fun permission(invoke: Invoke) {
        invoke.resolve(JSObject().apply { put("permission", permissionState()) })
    }

    /** Android 12 and earlier have no question: notifications are allowed unless turned off in the settings. */
    @Command
    fun requestPermission(invoke: Invoke) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU || allowed()) {
            permission(invoke)
        } else {
            requestPermissionForAlias(NOTIFICATIONS, invoke, "permissionAnswered")
        }
    }

    @PermissionCallback
    fun permissionAnswered(invoke: Invoke) {
        permission(invoke)
    }

    /** The app's notification settings in the system's settings. */
    @Command
    fun openSettings(invoke: Invoke) {
        val open = Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS)
            .putExtra(Settings.EXTRA_APP_PACKAGE, context.packageName)
        val opened = try {
            activity.startActivity(open)
            true
        } catch (_: android.content.ActivityNotFoundException) {
            false
        }
        invoke.resolve(JSObject().apply { put("opened", opened) })
    }

    private fun permissionState(): String {
        val runtimePermission = Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU
        val state = if (runtimePermission) getPermissionState(NOTIFICATIONS) else null
        return permissionOf(
            notificationsEnabled = allowed(),
            runtimePermission = runtimePermission,
            asked = state != PermissionState.PROMPT && state != PermissionState.PROMPT_WITH_RATIONALE,
        )
    }

    private fun allowed(): Boolean {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
            ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) !=
            PackageManager.PERMISSION_GRANTED
        ) return false
        return NotificationManagerCompat.from(context).areNotificationsEnabled()
    }

    private fun post(id: String, notification: android.app.Notification) {
        if (!allowed()) return
        try {
            NotificationManagerCompat.from(context).notify(id, NOTIFICATION_NUMBER, notification)
        } catch (_: SecurityException) {
            // The permission was taken back meanwhile.
        }
    }

    private fun build(args: ShowArgs): android.app.Notification {
        ensureChannel(args.channelId, args.channelName)
        val extras = Bundle().apply {
            putString(Keys.ACCOUNT_REF, args.route.accountRef)
            putString(Keys.GROUP_ID_HEX, args.route.groupIdHex)
            putString(Keys.NOTIFICATION_KEY, args.route.notificationKey)
            args.route.messageIdHex?.let { putString(Keys.MESSAGE_ID_HEX, it) }
            putString(Keys.IS_MENTION, if (args.isMention) "1" else "0")
            putString(Keys.ACCOUNT_ID_HEX, args.accountIdHex)
            if (args.isMessage) putString(Keys.CATEGORY, Keys.MESSAGE_CATEGORY)
        }
        // The lock screen shows the generic words, whatever the preview mode.
        val public = NotificationCompat.Builder(context, args.channelId)
            .setSmallIcon(icon())
            .setContentTitle(args.publicTitle)
            .setContentText(args.publicBody)
            .build()
        return NotificationCompat.Builder(context, args.channelId)
            .setSmallIcon(icon())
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
            .setContentIntent(tapIntent(args))
            .addExtras(extras)
            .build()
    }

    /** Created on first use; a channel that exists keeps the user's choices, and only its name follows. */
    private fun ensureChannel(id: String, name: String) {
        val manager = context.getSystemService(NotificationManager::class.java)
        val channel = NotificationChannel(id, name, NotificationManager.IMPORTANCE_HIGH)
        channel.lockscreenVisibility = android.app.Notification.VISIBILITY_PRIVATE
        manager.createNotificationChannel(channel)
    }

    private fun icon(): Int {
        val own = context.resources.getIdentifier("ic_notification", "drawable", context.packageName)
        return if (own != 0) own else context.applicationInfo.icon
    }

    /** Opens the app at the chat. The request code is the id's, so one notification's tap does not replace another's. */
    private fun tapIntent(args: ShowArgs): PendingIntent {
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

    /** A tap's intent, once: it is not read again when the activity is made again. */
    private fun consume(intent: Intent?) {
        if (intent?.action != Keys.OPEN) return
        val route = route(intent.extras) ?: return
        intent.action = null
        val tap = JSObject()
        tap.put("type", "tapped")
        tap.put("route", route)
        main.post {
            val channel = events
            if (channel != null) {
                channel.send(tap)
            } else {
                pendingTaps.addLast(tap)
                while (pendingTaps.size > MAX_PENDING_TAPS) pendingTaps.removeFirst()
            }
        }
    }

    /** None unless the account, the chat and the key are there and not empty. */
    private fun route(extras: Bundle?): JSObject? {
        val accountRef = extras?.getString(Keys.ACCOUNT_REF)?.takeIf { it.isNotEmpty() } ?: return null
        val groupIdHex = extras.getString(Keys.GROUP_ID_HEX)?.takeIf { it.isNotEmpty() } ?: return null
        val key = extras.getString(Keys.NOTIFICATION_KEY)?.takeIf { it.isNotEmpty() } ?: return null
        val route = JSObject()
        route.put("accountRef", accountRef)
        route.put("groupIdHex", groupIdHex)
        route.put("notificationKey", key)
        extras.getString(Keys.MESSAGE_ID_HEX)?.let { route.put("messageIdHex", it) }
        return route
    }
}
