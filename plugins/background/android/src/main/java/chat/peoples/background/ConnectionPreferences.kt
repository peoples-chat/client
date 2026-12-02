// SPDX-License-Identifier: AGPL-3.0-only
// Translated from whitenoise-android/app/src/main/java/dev/ipf/whitenoise/android/notifications/BackgroundConnectionPreferences.kt
package chat.peoples.background

import android.content.Context

/** The user's choice. A device preference, on until turned off, as in White Noise. The service reads it without the app. */
internal object ConnectionPreferences {
    private const val PREFERENCES_NAME = "chat.peoples.background"
    private const val KEY_ENABLED = "background_connection_enabled"

    fun isEnabled(context: Context): Boolean = preferences(context).getBoolean(KEY_ENABLED, true)

    fun setEnabled(
        context: Context,
        enabled: Boolean,
    ) {
        preferences(context).edit().putBoolean(KEY_ENABLED, enabled).apply()
        BackgroundNative.setWanted(enabled)
    }

    private fun preferences(context: Context) = context.applicationContext.getSharedPreferences(PREFERENCES_NAME, Context.MODE_PRIVATE)
}
