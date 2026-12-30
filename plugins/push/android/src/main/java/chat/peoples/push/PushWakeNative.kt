// SPDX-License-Identifier: AGPL-3.0-only
package chat.peoples.push

import android.content.Context

/**
 * The app's Rust library, reached without Tauri: a push can come to a process without an activity. The decisions are
 * there (core/crates/domain/src/notify/push/wake/), and so is the try; `PushWake` carries out what they ask for.
 */
internal object PushWakeNative {
    init {
        System.loadLibrary("peoples_chat_lib")
    }

    /** A push came. Writes it down, then hands it on; answers who took it (`Dispatch::code`). */
    @JvmStatic
    external fun receive(
        context: Context,
        dataDir: String,
        priority: Int,
        deleted: Boolean,
        sdk: Int,
    ): Int

    /** One try at what is owed, in this process. Blocks: call it off the main thread. False when it failed. */
    @JvmStatic
    external fun attempt(
        context: Context,
        dataDir: String,
    ): Boolean

    /** Makes sure a job is queued for what is owed. False when none could be. */
    @JvmStatic
    external fun schedule(
        context: Context,
        dataDir: String,
        expedited: Boolean,
        sdk: Int,
    ): Boolean

    /** One run of the job: 0 done, 1 again after WorkManager's pause. */
    @JvmStatic
    external fun work(
        context: Context,
        dataDir: String,
        runAttemptCount: Int,
        sdk: Int,
    ): Int
}
