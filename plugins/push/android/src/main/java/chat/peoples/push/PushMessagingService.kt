// SPDX-License-Identifier: AGPL-3.0-only
// Translated from whitenoise-android/app/src/main/java/dev/ipf/whitenoise/android/notifications/
// MarmotFirebaseMessagingService.kt
package chat.peoples.push

import com.google.firebase.messaging.FirebaseMessagingService
import com.google.firebase.messaging.RemoteMessage

/**
 * Receives silent wake pushes and token rotations. A push is empty: it only tells the app to fetch from its relays.
 * Nothing here reads what a push carries, also not a text that a server puts in: the app writes its own notifications.
 * Only the priority Firebase delivered it with counts: a high one may start the service.
 */
class PushMessagingService : FirebaseMessagingService() {
    override fun onNewToken(token: String) {
        PushEvents.token(token)
    }

    override fun onMessageReceived(message: RemoteMessage) {
        dispatchWake(message.priority, deleted = false)
    }

    /** Firebase dropped pushes. That asks for a fetch like a push does, it is no list of missing messages. */
    override fun onDeletedMessages() {
        dispatchWake(RemoteMessage.PRIORITY_UNKNOWN, deleted = true)
    }

    /** Written down and handed on before Firebase's callback returns. A failure must not end the process. */
    private fun dispatchWake(
        priority: Int,
        deleted: Boolean,
    ) {
        runCatching { PushWake.receive(applicationContext, priority, deleted) }
    }
}
