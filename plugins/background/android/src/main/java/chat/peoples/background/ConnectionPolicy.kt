// SPDX-License-Identifier: AGPL-3.0-only
// Translated from whitenoise-android/app/src/main/java/dev/ipf/whitenoise/android/notifications/BackgroundConnectionPolicy.kt
// and NotificationStreamForegroundService.kt (ForegroundStartTrigger, decideForegroundStart, foregroundServiceTypeForTrigger,
// shouldStopStickySystemWakeRestart, shouldReconcileBackgroundConnectionRejection, foregroundStartTrigger)
package chat.peoples.background

import android.content.Intent
import android.content.pm.ServiceInfo

internal const val ACTION_START = "chat.peoples.background.START_CONNECTION"
internal const val EXTRA_START_TRIGGER = "chat.peoples.background.EXTRA_START_TRIGGER"
private const val START_TRIGGER_USER_TOGGLE = "user_toggle"
private const val START_TRIGGER_SYSTEM_WAKE = "system_wake"

// The push plugin starts the service with this, by the service's name (plugins/push, PushWake.kt).
private const val START_TRIGGER_PUSH_WAKE = "push_wake"

/**
 * The push wake's wake lock: ten seconds for the notifications to come, five for the start, fifteen for the rest
 * (White Noise's `pushWakeLockTimeoutMs`).
 */
internal const val PUSH_WAKE_LOCK_MS = 10_000L + 5_000L + 15_000L

/** Who started the service. Only the user's own start may turn their choice off when Android refuses it. */
internal enum class StartTrigger(
    val extraValue: String,
) {
    UserToggle(START_TRIGGER_USER_TOGGLE),
    SystemWake(START_TRIGGER_SYSTEM_WAKE),

    /** A high-priority push, once: one try at what it owes, then the service ends unless the user keeps it connected. */
    PushWake(START_TRIGGER_PUSH_WAKE),
}

internal object ConnectionPolicy {
    const val ACTION_BOOT_COMPLETED = "android.intent.action.BOOT_COMPLETED"
    const val ACTION_MY_PACKAGE_REPLACED = "android.intent.action.MY_PACKAGE_REPLACED"
    private val systemWakeActions = setOf(ACTION_BOOT_COMPLETED, ACTION_MY_PACKAGE_REPLACED)

    /** After a restart of the phone, or an update of the app, the service comes back only if the user wants it. */
    fun shouldStartFromSystemWake(
        action: String?,
        enabled: Boolean,
    ): Boolean = enabled && action in systemWakeActions

    /**
     * Android 14 refuses remoteMessaging foreground services started from BOOT_COMPLETED or MY_PACKAGE_REPLACED. The
     * connection the user turned on still has to come back then, so only that start uses the manifest's specialUse.
     */
    fun serviceType(trigger: StartTrigger): Int =
        when (trigger) {
            StartTrigger.SystemWake -> ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE
            StartTrigger.UserToggle, StartTrigger.PushWake -> ServiceInfo.FOREGROUND_SERVICE_TYPE_REMOTE_MESSAGING
        }

    /** A start without a known trigger is the system's: a sticky restart has no intent at all. */
    fun trigger(intent: Intent?): StartTrigger = trigger(intent?.action, intent?.getStringExtra(EXTRA_START_TRIGGER))

    fun trigger(
        action: String?,
        extra: String?,
    ): StartTrigger =
        when (extra) {
            START_TRIGGER_USER_TOGGLE -> StartTrigger.UserToggle
            START_TRIGGER_SYSTEM_WAKE -> StartTrigger.SystemWake
            START_TRIGGER_PUSH_WAKE -> StartTrigger.PushWake
            null -> if (action == ACTION_START) StartTrigger.UserToggle else StartTrigger.SystemWake
            else -> StartTrigger.SystemWake
        }

    /** A restart Android made by itself, after the user turned the connection off, stops at once. */
    fun shouldStopStickyRestart(
        hasIntent: Boolean,
        trigger: StartTrigger,
        enabled: Boolean,
    ): Boolean = !hasIntent && trigger == StartTrigger.SystemWake && !enabled

    /** After a push's one try the service ends, unless the user keeps the connection or turned it on meanwhile. */
    fun stopsAfterPushWake(
        enabled: Boolean,
        userStartPending: Boolean,
    ): Boolean = !enabled && !userStartPending

    /** A refused start turns the choice off only when the user made it: a refused boot start must not. */
    fun reconcilesRejection(trigger: StartTrigger): Boolean = trigger == StartTrigger.UserToggle

    fun decideStart(
        startForegroundSucceeded: Boolean,
        bootstrapInFlight: Boolean,
    ): StartDecision =
        when {
            !startForegroundSucceeded -> StartDecision.RejectAndStop
            bootstrapInFlight -> StartDecision.KeepRunningExistingBootstrap
            else -> StartDecision.BootstrapAndKeep
        }
}

internal enum class StartDecision {
    /** Start the runtime, and stay. */
    BootstrapAndKeep,

    /** Android delivered the start again: one runtime start is under way already. */
    KeepRunningExistingBootstrap,

    /** Android refused the foreground service. */
    RejectAndStop,
}
