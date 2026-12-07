// SPDX-License-Identifier: AGPL-3.0-only
// Translated from whitenoise-android/app/src/main/java/dev/ipf/whitenoise/android/notifications/
// NotificationStreamForegroundService.kt (onStartCommand, runSupervisedBootstrap, start, stop) and
// ConversationForegroundRecord.kt (promoteConnection, releaseConnection)
package chat.peoples.background

import android.app.Service
import android.content.Context
import android.content.Intent
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.PowerManager
import androidx.core.app.ServiceCompat
import androidx.core.content.ContextCompat

/**
 * Keeps the process, and with it the runtime and its relays, alive while the app is not on the screen. The runtime is
 * the app's own: started here when there is no activity, and the same one the app uses when it opens.
 */
class ConnectionService : Service() {
    private val main = Handler(Looper.getMainLooper())
    private var bootstrap: Thread? = null
    private var latestStartId = 0
    private var pendingUserOwnedStart = false
    private var pendingPushWake = false
    private var promoted = false

    override fun onCreate() {
        super.onCreate()
        NetworkMonitor.start(applicationContext)
    }

    override fun onStartCommand(
        intent: Intent?,
        flags: Int,
        startId: Int,
    ): Int {
        val trigger = ConnectionPolicy.trigger(intent)
        latestStartId = startId
        if (trigger == StartTrigger.UserToggle) pendingUserOwnedStart = true
        // A start under way takes it up once the runtime runs.
        if (trigger == StartTrigger.PushWake) pendingPushWake = true
        // Android 14 refuses a foreground start from a context it does not allow, and a missing grant throws: either is
        // fatal if it leaves onStartCommand. The next allowed start (the app coming back) tries again.
        val startedForeground = runCatching { promote(trigger) }.isSuccess
        when (ConnectionPolicy.decideStart(startedForeground, bootstrap?.isAlive == true)) {
            StartDecision.RejectAndStop -> {
                if (ConnectionPolicy.reconcilesRejection(trigger) && ConnectionPreferences.isEnabled(applicationContext)) {
                    ConnectionPreferences.setEnabled(applicationContext, false)
                    BackgroundEvents.send("startRejected")
                }
                // The push stays owed: a job takes it over (White Noise's recordPendingPushWakeCatchUpAfterStop).
                if (trigger == StartTrigger.PushWake) {
                    pendingPushWake = false
                    val appContext = applicationContext
                    Thread { PushWakeHandOff.call(appContext, "schedule") }.start()
                }
                release(startId)
                return START_NOT_STICKY
            }
            StartDecision.KeepRunningExistingBootstrap -> Unit
            StartDecision.BootstrapAndKeep -> {
                val hasIntent = intent != null
                bootstrap = Thread { runBootstrap(trigger, hasIntent, startId) }.apply { start() }
            }
        }
        return START_STICKY
    }

    private fun runBootstrap(
        initialTrigger: StartTrigger,
        hasIntent: Boolean,
        bootstrapStartId: Int,
    ) {
        val enabled = ConnectionPreferences.isEnabled(applicationContext)
        BackgroundNative.setWanted(enabled)
        if (initialTrigger == StartTrigger.PushWake) {
            runPushWake()
            val stop = main.ask { ConnectionPolicy.stopsAfterPushWake(enabled, pendingUserOwnedStart) }
            if (stop) {
                main.post { release(latestStartId) }
                return
            }
        }
        val stickyRestartShouldStop = ConnectionPolicy.shouldStopStickyRestart(hasIntent, initialTrigger, enabled)
        val cancelledUserToggle = initialTrigger == StartTrigger.UserToggle && !enabled
        if (stickyRestartShouldStop || cancelledUserToggle) {
            main.post { if (latestStartId == bootstrapStartId) release(bootstrapStartId) }
            return
        }
        while (true) {
            val attemptStartId = main.ask { latestStartId }
            val outcome = BackgroundNative.startRuntime(applicationContext, applicationContext.dataDir.absolutePath)
            val action =
                main.ask {
                    val queuedMeanwhile = latestStartId > attemptStartId
                    when {
                        outcome > 0 -> {
                            pendingUserOwnedStart = false
                            Next.Finish
                        }
                        outcome == 0 -> Next.Stop
                        // All attempts failed. A start that came meanwhile gets its own round.
                        queuedMeanwhile -> Next.Continue
                        else -> {
                            if (pendingUserOwnedStart && ConnectionPreferences.isEnabled(applicationContext)) {
                                ConnectionPreferences.setEnabled(applicationContext, false)
                                BackgroundEvents.send("exhausted")
                            }
                            pendingUserOwnedStart = false
                            Next.Stop
                        }
                    }
                }
            when (action) {
                Next.Continue -> continue
                Next.Finish -> {
                    // A push that came while the runtime started.
                    if (main.ask { pendingPushWake }) runPushWake()
                    return
                }
                Next.Stop -> {
                    main.post { release(latestStartId) }
                    return
                }
            }
        }
    }

    private enum class Next { Continue, Finish, Stop }

    /**
     * One try at what a push owes, under a wake lock of 30 s; what is still owed afterwards goes to a job. The try is the
     * push plugin's: it starts the runtime once and catches every account up.
     */
    private fun runPushWake() {
        main.ask { pendingPushWake = false }
        val wakeLock =
            runCatching {
                getSystemService(PowerManager::class.java)
                    ?.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "$packageName:push-wake")
                    ?.apply {
                        setReferenceCounted(false)
                        acquire(PUSH_WAKE_LOCK_MS)
                    }
            }.getOrNull()
        try {
            PushWakeHandOff.call(applicationContext, "serviceAttempt")
        } finally {
            runCatching { if (wakeLock?.isHeld == true) wakeLock.release() }
        }
        PushWakeHandOff.call(applicationContext, "schedule")
    }

    private fun promote(trigger: StartTrigger) {
        ServiceCompat.startForeground(
            this,
            ConnectionNotification.NOTIFICATION_ID,
            ConnectionNotification.build(this),
            ConnectionPolicy.serviceType(trigger),
        )
        promoted = true
    }

    /** Ends the service, unless a newer start came since `expectedStartId`. */
    private fun release(expectedStartId: Int) {
        if (expectedStartId != latestStartId) return
        if (promoted) {
            ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE)
            promoted = false
        }
        stopSelf(expectedStartId)
    }

    override fun onDestroy() {
        promoted = false
        super.onDestroy()
    }

    override fun onBind(intent: Intent?): IBinder? = null

    companion object {
        /** Queues a start. True when Android took it; it may still refuse the foreground service in onStartCommand. */
        internal fun start(
            context: Context,
            trigger: StartTrigger,
        ): Boolean =
            runCatching {
                val appContext = context.applicationContext
                val intent =
                    Intent(appContext, ConnectionService::class.java)
                        .setAction(ACTION_START)
                        .putExtra(EXTRA_START_TRIGGER, trigger.extraValue)
                ContextCompat.startForegroundService(appContext, intent)
            }.isSuccess

        internal fun stop(context: Context): Boolean =
            runCatching {
                val appContext = context.applicationContext
                appContext.stopService(Intent(appContext, ConnectionService::class.java))
            }.isSuccess
    }
}

/**
 * The push plugin's side of a push wake, found by its name: a build without push has no such class, and starts the
 * service with no push wake either. Its functions take the context and answer a Boolean.
 */
internal object PushWakeHandOff {
    private const val CLASS = "chat.peoples.push.PushWake"

    fun call(
        context: Context,
        function: String,
    ): Boolean =
        runCatching {
            Class.forName(CLASS).getMethod(function, Context::class.java).invoke(null, context) as Boolean
        }.getOrDefault(false)
}

/** Runs `work` on the main thread and waits for its answer. */
private fun <T> Handler.ask(work: () -> T): T {
    if (Looper.myLooper() == looper) return work()
    val answer = java.util.concurrent.CompletableFuture<T>()
    post { answer.complete(work()) }
    return answer.get()
}
