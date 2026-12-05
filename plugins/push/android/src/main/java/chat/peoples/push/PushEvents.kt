// SPDX-License-Identifier: AGPL-3.0-only
// Translated from whitenoise-android/app/src/main/java/dev/ipf/whitenoise/android/notifications/
// MarmotFirebaseMessagingService.kt (how a token and a wake reach the app)
package chat.peoples.push

/** What the back end is told. Firebase calls from its own threads, and may do so before the app has started. */
internal object PushEvents {
    internal interface Listener {
        fun onToken(token: String)

        fun onWake()
    }

    private var listener: Listener? = null
    private var waitingToken: String? = null
    private var waitingWake = false

    /** Sets the listener, and gives it the newest token and the wake that came before it. */
    @Synchronized
    fun listen(next: Listener) {
        listener = next
        waitingToken?.let(next::onToken)
        if (waitingWake) next.onWake()
        waitingToken = null
        waitingWake = false
    }

    /** Kept when nobody listens yet. If the process ends first, the next start reads the token from Firebase. */
    @Synchronized
    fun token(token: String) {
        if (token.isBlank()) return
        val current = listener
        if (current == null) waitingToken = token else current.onToken(token)
    }

    /** Wakes are not counted: one catch-up fetches everything. */
    @Synchronized
    fun wake() {
        val current = listener
        if (current == null) waitingWake = true else current.onWake()
    }

    /** For tests. */
    @Synchronized
    internal fun reset() {
        listener = null
        waitingToken = null
        waitingWake = false
    }
}
