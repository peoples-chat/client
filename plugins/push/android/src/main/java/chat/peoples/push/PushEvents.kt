// SPDX-License-Identifier: AGPL-3.0-only
// Translated from whitenoise-android/app/src/main/java/dev/ipf/whitenoise/android/notifications/
// MarmotFirebaseMessagingService.kt (how a token reaches the app)
package chat.peoples.push

/**
 * What the back end is told. Firebase calls from its own threads, and may do so before the app has started. A wake goes
 * another way, which needs no page: `PushWake`.
 */
internal object PushEvents {
    internal interface Listener {
        fun onToken(token: String)
    }

    private var listener: Listener? = null
    private var waitingToken: String? = null

    /** Sets the listener, and gives it the newest token that came before it. */
    @Synchronized
    fun listen(next: Listener) {
        listener = next
        waitingToken?.let(next::onToken)
        waitingToken = null
    }

    /** Kept when nobody listens yet. If the process ends first, the next start reads the token from Firebase. */
    @Synchronized
    fun token(token: String) {
        if (token.isBlank()) return
        val current = listener
        if (current == null) waitingToken = token else current.onToken(token)
    }

    /** For tests. */
    @Synchronized
    internal fun reset() {
        listener = null
        waitingToken = null
    }
}
