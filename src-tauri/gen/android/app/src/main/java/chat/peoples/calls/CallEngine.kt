// SPDX-License-Identifier: AGPL-3.0-only
// This app's own (no source app this one follows has calls). The audio mode and focus of a voice call are Android's rules for VoIP
// (AudioManager.MODE_IN_COMMUNICATION, AudioFocusRequest with USAGE_VOICE_COMMUNICATION); docs/calls.md, "Android".
package chat.peoples.calls

import android.Manifest
import android.content.Context
import android.content.pm.PackageManager
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioManager
import androidx.core.content.ContextCompat

/**
 * The call engine (Google's libwebrtc in the Rust library) and the system's audio of a call. src-tauri/src/calls/android.rs
 * has the other side.
 */
object CallEngine {
    init {
        System.loadLibrary("peoples_chat_lib")
    }

    @Volatile
    private var context: Context? = null
    private var calls = 0
    private var modeBefore = AudioManager.MODE_NORMAL
    private var focus: AudioFocusRequest? = null

    /**
     * Starts the engine with the JVM and the application context, once for the process; later calls do nothing. Call it
     * on the activity's thread: the engine finds its Java classes with that thread's class loader.
     */
    @JvmStatic
    fun start(context: Context): Boolean {
        this.context = context.applicationContext
        return startEngine(context)
    }

    @JvmStatic
    private external fun startEngine(context: Context): Boolean

    /**
     * Before a call opens the microphone and the loudspeaker (from Rust, any thread): false when the microphone was not
     * granted. The first call sets the communication mode, for the phone's echo canceller and the earpiece, and takes the
     * audio focus, so music and other apps pause.
     */
    @JvmStatic
    @Synchronized
    fun beginCall(): Boolean {
        val context = context ?: return false
        if (ContextCompat.checkSelfPermission(context, Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
            return false
        }
        if (calls++ == 0) {
            val audio = context.getSystemService(AudioManager::class.java)
            val request =
                AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT)
                    .setAudioAttributes(
                        AudioAttributes.Builder()
                            .setUsage(AudioAttributes.USAGE_VOICE_COMMUNICATION)
                            .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                            .build(),
                    ).build()
            audio.requestAudioFocus(request)
            focus = request
            modeBefore = audio.mode
            audio.mode = AudioManager.MODE_IN_COMMUNICATION
        }
        return true
    }

    /** After a call let go of them: the last one gives the mode and the focus back. */
    @JvmStatic
    @Synchronized
    fun endCall() {
        val context = context ?: return
        if (calls == 0 || --calls > 0) return
        val audio = context.getSystemService(AudioManager::class.java)
        audio.mode = modeBefore
        focus?.let { audio.abandonAudioFocusRequest(it) }
        focus = null
    }
}
