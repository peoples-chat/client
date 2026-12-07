// SPDX-License-Identifier: AGPL-3.0-only
// Translated from whitenoise-android/app/src/main/java/dev/ipf/whitenoise/android/notifications/
// PushWakeRecoveryCoordinator.kt (pushWakeCoordinator), PushWakeRecoveryScheduler.kt (WorkManager's side),
// NotificationStreamForegroundService.kt (start with the push wake trigger) and state/PushWakeRecoveryController.kt
// (acceptPushWakeRecovery)
package chat.peoples.push

import android.app.ActivityManager
import android.content.Context
import android.content.Intent
import android.os.Build
import androidx.core.content.ContextCompat
import androidx.work.BackoffPolicy
import androidx.work.Constraints
import androidx.work.ExistingWorkPolicy
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequest
import androidx.work.OutOfQuotaPolicy
import androidx.work.WorkInfo
import androidx.work.WorkManager
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean

/**
 * What a push starts, carried out. The decisions are Rust's (`PushWakeNative`); the functions marked "Rust calls" are
 * called back from there, by their names and signatures (src-tauri/src/push/wake/android.rs).
 */
object PushWake {
    internal const val WORK_NAME = "push-wake-recovery"

    /** WorkManager's pause after a failed run: 30 s, doubling (the budget's `BACKOFF_MS`). */
    private const val BACKOFF_MS = 30_000L

    // The background connection's service, in the background plugin: started by its name, which needs no dependency.
    private const val SERVICE = "chat.peoples.background.ConnectionService"
    private const val ACTION_START = "chat.peoples.background.START_CONNECTION"
    private const val EXTRA_START_TRIGGER = "chat.peoples.background.EXTRA_START_TRIGGER"
    private const val TRIGGER_PUSH_WAKE = "push_wake"

    private val ownerRunning = AtomicBoolean(false)

    /** A push came (`deleted` for pushes Firebase dropped). Returns before the work is done. */
    internal fun receive(
        context: Context,
        priority: Int,
        deleted: Boolean,
    ) {
        val appContext = context.applicationContext
        PushWakeNative.receive(appContext, dataDir(appContext), priority, deleted, Build.VERSION.SDK_INT)
    }

    /** The service's try, called by its name from the background plugin's ConnectionService. False when it failed. */
    @JvmStatic
    fun serviceAttempt(context: Context): Boolean {
        val appContext = context.applicationContext
        return PushWakeNative.attempt(appContext, dataDir(appContext))
    }

    /** Hands what is still owed to a job: after the service's try, and when Android refused the service. */
    @JvmStatic
    fun schedule(context: Context): Boolean {
        val appContext = context.applicationContext
        return PushWakeNative.schedule(appContext, dataDir(appContext), false, Build.VERSION.SDK_INT)
    }

    internal fun work(
        context: Context,
        runAttemptCount: Int,
    ): Int {
        val appContext = context.applicationContext
        return PushWakeNative.work(appContext, dataDir(appContext), runAttemptCount, Build.VERSION.SDK_INT)
    }

    /**
     * Rust calls: the runtime of this process runs. It takes the wake if an activity is on screen or a foreground service
     * keeps the process; the try runs on its own thread, and what it leaves owed goes to a job.
     */
    @JvmStatic
    fun acceptOwner(context: Context): Boolean {
        if (!processOwned()) return false
        if (!ownerRunning.compareAndSet(false, true)) return true
        val appContext = context.applicationContext
        Thread {
            try {
                PushWakeNative.attempt(appContext, dataDir(appContext))
            } finally {
                ownerRunning.set(false)
                schedule(appContext)
            }
        }.start()
        return true
    }

    /** Rust calls: starts the background connection's service once for the push. True when Android took the start. */
    @JvmStatic
    fun startService(context: Context): Boolean =
        runCatching {
            val intent =
                Intent()
                    .setClassName(context.packageName, SERVICE)
                    .setAction(ACTION_START)
                    .putExtra(EXTRA_START_TRIGGER, TRIGGER_PUSH_WAKE)
            ContextCompat.startForegroundService(context, intent) != null
        }.getOrDefault(false)

    /** Rust calls: 1 when a job waits (a running one may not see the newest wake), 0 when none, -1 when unknown. */
    @JvmStatic
    fun queued(context: Context): Int =
        runCatching {
            val states =
                WorkManager
                    .getInstance(context)
                    .getWorkInfosForUniqueWork(WORK_NAME)
                    .get()
                    .map { it.state }
            if (states.any { it == WorkInfo.State.ENQUEUED || it == WorkInfo.State.BLOCKED }) 1 else 0
        }.getOrDefault(-1)

    /** Rust calls: queues one job after any that runs. True once WorkManager has it. */
    @JvmStatic
    fun enqueue(
        context: Context,
        expedited: Boolean,
        delayMs: Long,
    ): Boolean =
        runCatching {
            WorkManager
                .getInstance(context)
                .enqueueUniqueWork(WORK_NAME, ExistingWorkPolicy.APPEND_OR_REPLACE, request(expedited, delayMs))
                .result
                .get()
            true
        }.getOrDefault(false)

    /** One job with a network; a quota that is used up makes it ordinary work. */
    internal fun request(
        expedited: Boolean,
        delayMs: Long,
    ): OneTimeWorkRequest =
        // The builder class, not WorkManager's inline helper, which this plugin's JVM 1.8 target cannot inline.
        OneTimeWorkRequest
            .Builder(PushWakeWorker::class.java)
            .setConstraints(Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build())
            .setBackoffCriteria(BackoffPolicy.EXPONENTIAL, BACKOFF_MS, TimeUnit.MILLISECONDS)
            .apply {
                if (delayMs > 0L) {
                    setInitialDelay(delayMs, TimeUnit.MILLISECONDS)
                } else if (expedited) {
                    setExpedited(OutOfQuotaPolicy.RUN_AS_NON_EXPEDITED_WORK_REQUEST)
                }
            }.build()

    /** An activity on screen, or a foreground service, keeps this process: White Noise's Activity or service lease. */
    private fun processOwned(): Boolean {
        val state = ActivityManager.RunningAppProcessInfo()
        ActivityManager.getMyMemoryState(state)
        return state.importance <= ActivityManager.RunningAppProcessInfo.IMPORTANCE_FOREGROUND_SERVICE
    }

    private fun dataDir(context: Context): String = context.dataDir.absolutePath
}
