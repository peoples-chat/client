// SPDX-License-Identifier: AGPL-3.0-only
// Translated from whitenoise-android/app/src/main/java/dev/ipf/whitenoise/android/notifications/BackgroundConnectionBootReceiver.kt
package chat.peoples.background

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent

/** Brings the connection back after a restart of the phone or an update of the app, if the user wants it. */
class BootReceiver : BroadcastReceiver() {
    override fun onReceive(
        context: Context,
        intent: Intent,
    ) {
        val action = intent.action
        val appContext = context.applicationContext
        // Off the main thread: the first read of the preferences loads them from disk, during the boot broadcast.
        val pending = goAsync()
        Thread {
            try {
                val enabled = ConnectionPreferences.isEnabled(appContext)
                if (ConnectionPolicy.shouldStartFromSystemWake(action, enabled)) {
                    ConnectionService.start(appContext, StartTrigger.SystemWake)
                }
            } catch (_: Throwable) {
                // An exception here would end the process during the boot window. The next start of the app tries again.
            } finally {
                pending.finish()
            }
        }.start()
    }
}
