// SPDX-License-Identifier: AGPL-3.0-only
// Translated from whitenoise-android/app/src/main/java/dev/ipf/whitenoise/android/notifications/PushWakeRecoveryWorker.kt
package chat.peoples.push

import android.content.Context
import androidx.work.Worker
import androidx.work.WorkerParameters

/** The job a push leaves when the app does not run and no service could start: one try, with a network. WorkManager
 * holds a wake lock while it runs, and pauses 30 s, doubling, before a retry. */
class PushWakeWorker(
    context: Context,
    params: WorkerParameters,
) : Worker(context, params) {
    override fun doWork(): Result =
        when (PushWake.work(applicationContext, runAttemptCount)) {
            0 -> Result.success()
            else -> Result.retry()
        }
}
