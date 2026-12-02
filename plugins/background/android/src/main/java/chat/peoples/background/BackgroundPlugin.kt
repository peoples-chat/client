// SPDX-License-Identifier: AGPL-3.0-only
// Translated from whitenoise-android/app/src/main/java/dev/ipf/whitenoise/android/state/NotificationDeliveryController.kt
// (setBackgroundConnectionEnabled, startBackgroundConnectionService) and state/AppState.kt (setAppInForeground:
// shouldStartBackgroundConnectionForForeground)
package chat.peoples.background

import android.app.Activity
import android.webkit.WebView
import androidx.appcompat.app.AppCompatActivity
import androidx.core.app.NotificationManagerCompat
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Channel
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin

@InvokeArg
internal class ListenArgs {
    lateinit var events: Channel
}

@InvokeArg
internal class EnabledArgs {
    var enabled: Boolean = false
}

@TauriPlugin
class BackgroundPlugin(private val activity: Activity) : Plugin(activity) {
    override fun load(webView: WebView) {
        NetworkMonitor.start(activity.applicationContext)
        BackgroundNative.setWanted(ConnectionPreferences.isEnabled(activity))
    }

    @Command
    fun listen(invoke: Invoke) {
        BackgroundEvents.listen(invoke.parseArgs(ListenArgs::class.java).events)
        invoke.resolve()
    }

    @Command
    fun status(invoke: Invoke) {
        val answer = JSObject()
        answer.put("enabled", ConnectionPreferences.isEnabled(activity))
        answer.put("notificationsAllowed", notificationsAllowed())
        invoke.resolve(answer)
    }

    /** The back end has checked the rest: an account, the permission, its notifications. */
    @Command
    fun setEnabled(invoke: Invoke) {
        val enabled = invoke.parseArgs(EnabledArgs::class.java).enabled
        ConnectionPreferences.setEnabled(activity, enabled)
        val started =
            if (enabled) {
                ConnectionService.start(activity, StartTrigger.UserToggle)
            } else {
                ConnectionService.stop(activity)
                false
            }
        // Android did not even take the start: the choice is off again, as White Noise does.
        if (enabled && !started) ConnectionPreferences.setEnabled(activity, false)
        val answer = JSObject()
        answer.put("started", started)
        invoke.resolve(answer)
    }

    /** The app is in the foreground: the connection comes back if the user wants it and notifications may show. */
    override fun onResume(activity: AppCompatActivity) {
        if (ConnectionPreferences.isEnabled(activity) && notificationsAllowed()) {
            ConnectionService.start(activity, StartTrigger.UserToggle)
        }
    }

    private fun notificationsAllowed(): Boolean = NotificationManagerCompat.from(activity).areNotificationsEnabled()
}
