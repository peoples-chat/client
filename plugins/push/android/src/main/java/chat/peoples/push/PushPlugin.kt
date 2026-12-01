// SPDX-License-Identifier: AGPL-3.0-only
// Translated from whitenoise-android/app/src/main/java/dev/ipf/whitenoise/android/state/
// NotificationDeliveryControllerNativePushSync.kt (reading the token) and NativePushDelivery.kt (capability)
package chat.peoples.push

import android.Manifest
import android.app.Activity
import android.os.Build
import androidx.core.app.NotificationManagerCompat
import app.tauri.PermissionState
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.Permission
import app.tauri.annotation.PermissionCallback
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Channel
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin
import com.google.android.gms.common.ConnectionResult
import com.google.android.gms.common.GoogleApiAvailability
import com.google.firebase.FirebaseApp
import com.google.firebase.messaging.FirebaseMessaging

@InvokeArg
internal class ListenArgs {
    lateinit var events: Channel
}

@InvokeArg
internal class SetAutoInitArgs {
    var enabled: Boolean = false
}

private const val NOTIFICATIONS = "notifications"

@TauriPlugin(
    permissions = [Permission(strings = [Manifest.permission.POST_NOTIFICATIONS], alias = NOTIFICATIONS)],
)
class PushPlugin(private val activity: Activity) : Plugin(activity) {
    @Command
    fun listen(invoke: Invoke) {
        val events = invoke.parseArgs(ListenArgs::class.java).events
        PushEvents.listen(
            object : PushEvents.Listener {
                override fun onToken(token: String) = events.send(event("token").apply { put("token", token) })

                override fun onWake() = events.send(event("wake"))
            },
        )
        tokenFailed = { events.send(event("tokenFailed")) }
        invoke.resolve()
    }

    @Command
    fun status(invoke: Invoke) {
        val status = JSObject()
        status.put("permission", notificationPermission())
        missing()?.let { status.put("unavailable", it) }
        invoke.resolve(status)
    }

    @Command
    fun requestPermission(invoke: Invoke) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU || notificationsEnabled()) {
            answerPermission(invoke)
        } else {
            requestPermissionForAlias(NOTIFICATIONS, invoke, "permissionAnswered")
        }
    }

    @PermissionCallback
    fun permissionAnswered(invoke: Invoke) {
        answerPermission(invoke)
    }

    /** Reads the token from Firebase, which makes one if there is none. */
    @Command
    fun register(invoke: Invoke) {
        if (missing() != null) {
            tokenFailed()
        } else {
            FirebaseMessaging.getInstance().token.addOnCompleteListener { task ->
                val token = if (task.isSuccessful) task.result else null
                if (token.isNullOrBlank()) tokenFailed() else PushEvents.token(token)
            }
        }
        invoke.resolve()
    }

    @Command
    fun setAutoInit(invoke: Invoke) {
        val enabled = invoke.parseArgs(SetAutoInitArgs::class.java).enabled
        if (missing() == null) FirebaseMessaging.getInstance().isAutoInitEnabled = enabled
        invoke.resolve()
    }

    private var tokenFailed: () -> Unit = {}

    private fun event(type: String) = JSObject().apply { put("type", type) }

    private fun answerPermission(invoke: Invoke) {
        invoke.resolve(JSObject().apply { put("granted", notificationsEnabled()) })
    }

    private fun notificationsEnabled() = NotificationManagerCompat.from(activity).areNotificationsEnabled()

    private fun notificationPermission(): String {
        val runtimePermission = Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU
        val state = if (runtimePermission) getPermissionState(NOTIFICATIONS) else null
        return permission(
            notificationsEnabled = notificationsEnabled(),
            runtimePermission = runtimePermission,
            asked = state != PermissionState.PROMPT && state != PermissionState.PROMPT_WITH_RATIONALE,
        )
    }

    private fun missing(): String? =
        unavailable(
            googlePlayServicesAvailable =
                GoogleApiAvailability.getInstance().isGooglePlayServicesAvailable(activity) == ConnectionResult.SUCCESS,
            firebaseInitialized = { FirebaseApp.getApps(activity).isNotEmpty() },
        )
}
