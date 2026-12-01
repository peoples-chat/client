// SPDX-License-Identifier: AGPL-3.0-only
// Translated from whitenoise-android/app/src/main/java/dev/ipf/whitenoise/android/notifications/NativePushCapability.kt
// and state/NativePushDelivery.kt (nativePushCapabilityForContext)
package chat.peoples.push

/** The first prerequisite that is missing, or null. The back end checks the push server's configuration before. */
internal fun unavailable(
    googlePlayServicesAvailable: Boolean,
    firebaseInitialized: () -> Boolean,
): String? =
    when {
        !googlePlayServicesAvailable -> "googlePlayServices"
        !firebaseInitialized() -> "firebase"
        else -> null
    }

/** [asked] is false as long as the system would show its question. */
internal fun permission(
    notificationsEnabled: Boolean,
    runtimePermission: Boolean,
    asked: Boolean,
): String =
    when {
        notificationsEnabled -> "granted"
        runtimePermission && !asked -> "notDetermined"
        else -> "denied"
    }
