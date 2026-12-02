// SPDX-License-Identifier: AGPL-3.0-only
package chat.peoples.background

import app.tauri.plugin.Channel
import app.tauri.plugin.JSObject

/** What the service tells the back end. Without the app nobody listens, and the choice in the preferences says it. */
internal object BackgroundEvents {
    private var channel: Channel? = null

    @Synchronized
    fun listen(next: Channel) {
        channel = next
    }

    /** `startRejected` or `exhausted`. */
    @Synchronized
    fun send(type: String) {
        val event = JSObject()
        event.put("type", type)
        channel?.send(event)
    }
}
