// SPDX-License-Identifier: AGPL-3.0-only
package chat.peoples.background

import android.content.Context

/**
 * The app's Rust library, reached without Tauri: a process the service or the boot receiver started has no activity, so
 * Tauri has not started. The functions are in src-tauri/src/plugins/background/android.rs.
 */
object BackgroundNative {
    init {
        System.loadLibrary("peoples_chat_lib")
    }

    /**
     * Starts the runtime in this process, without an activity, and gives Android's application context to the keystore
     * first. Blocks until it runs or the attempts are used up: call it off the main thread. Answers the attempts, negative
     * when all failed, zero when the connection was turned off meanwhile.
     */
    @JvmStatic
    external fun startRuntime(
        context: Context,
        dataDir: String,
    ): Int

    /** Whether the user still wants the connection. A start under way stops trying when this turns false. */
    @JvmStatic
    external fun setWanted(wanted: Boolean)

    /** Call it in the activity's onCreate, before Tauri's: Tauri gives the same context to the keystore again. */
    @JvmStatic
    external fun handOverContext()

    /** The networks there are now, right after both callbacks are registered. A handle of 0 is none. */
    @JvmStatic
    external fun networkSeed(
        defaultHandle: Long,
        defaultCapabilities: Int,
        validated: LongArray,
    )

    @JvmStatic
    external fun defaultAvailable(handle: Long)

    @JvmStatic
    external fun defaultCapabilities(
        handle: Long,
        capabilities: Int,
    )

    @JvmStatic
    external fun defaultLost(
        handle: Long,
        replacement: Long,
    )

    @JvmStatic
    external fun validatedChanged(
        handle: Long,
        validated: Boolean,
    )

    @JvmStatic
    external fun validatedLost(handle: Long)
}
