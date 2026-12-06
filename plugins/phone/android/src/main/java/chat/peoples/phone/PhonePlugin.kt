// SPDX-License-Identifier: AGPL-3.0-only
// Translated from whitenoise-android/app/src/main/java/dev/ipf/whitenoise/android/state/AppLockSettings.kt
// (APP_LOCK_ALLOWED_AUTHENTICATORS, isAppLockCredentialAvailable), MainActivity.kt (the prompt, and the window's secure
// flag while the app is in the background; syncSystemBarsAndHostReadiness, the bars' icons), ui/common/WindowSecureFlag.kt,
// ui/qr/QrScannerSheet.kt (camera permission) and ui/common/Clipboard.kt (copySensitiveToClipboard,
// clearSensitiveClipIfUnchanged)
package chat.peoples.phone

import android.Manifest
import android.app.Activity
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.PersistableBundle
import android.provider.Settings
import android.util.TypedValue
import android.view.View
import android.view.ViewGroup
import android.view.WindowManager
import androidx.appcompat.app.AppCompatActivity
import androidx.biometric.BiometricManager
import androidx.biometric.BiometricPrompt
import androidx.core.content.ContextCompat
import androidx.core.view.WindowCompat
import app.tauri.PermissionState
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.Permission
import app.tauri.annotation.PermissionCallback
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Channel
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin
import java.security.MessageDigest

@InvokeArg
internal class ListenArgs {
    lateinit var events: Channel
}

@InvokeArg
internal class AuthenticateArgs {
    var reason: String = ""
}

@InvokeArg
internal class PrivacyArgs {
    var hideContent: Boolean = false
    var lock: Boolean = false
    var locked: Boolean = false
}

@InvokeArg
internal class ReleaseArgs {
    var cover: Int = 0
}

@InvokeArg
internal class CopySecretArgs {
    var text: String = ""
    var seconds: Long = 120
}

@InvokeArg
internal class AppearanceArgs {
    var dark: Boolean = false
}

/** `ClipDescription.EXTRA_IS_SENSITIVE`, which Android 13 names; earlier versions read the same key. */
private const val EXTRA_IS_SENSITIVE = "android.content.extra.IS_SENSITIVE"

private fun digest(text: String): ByteArray = MessageDigest.getInstance("SHA-256").digest(text.toByteArray(Charsets.UTF_8))

private const val AUTHENTICATORS =
    BiometricManager.Authenticators.BIOMETRIC_STRONG or BiometricManager.Authenticators.DEVICE_CREDENTIAL

/** The alias of RECORD_AUDIO, which a call asks for (askMicrophone). */
private const val MICROPHONE = "microphone"

@TauriPlugin(permissions = [Permission(strings = [Manifest.permission.RECORD_AUDIO], alias = MICROPHONE)])
class PhonePlugin(private val activity: Activity) : Plugin(activity) {
    private var events: Channel? = null
    private var privacy = PrivacyArgs()
    private var active = true

    /** The lock is on and the page has not yet said that it shows what it may show. */
    private var held = false

    /** Counts the times the app stopped being in use. */
    private var number = 0
    private var cover: View? = null

    @Command
    fun listen(invoke: Invoke) {
        events = invoke.parseArgs(ListenArgs::class.java).events
        invoke.resolve()
    }

    @Command
    fun capability(invoke: Invoke) {
        val status = BiometricManager.from(activity).canAuthenticate(AUTHENTICATORS)
        val answer = JSObject()
        answer.put("available", status == BiometricManager.BIOMETRIC_SUCCESS)
        answer.put("biometry", "none")
        invoke.resolve(answer)
    }

    @Command
    fun authenticate(invoke: Invoke) {
        val args = invoke.parseArgs(AuthenticateArgs::class.java)
        activity.runOnUiThread {
            val prompt =
                BiometricPrompt(
                    activity as AppCompatActivity,
                    ContextCompat.getMainExecutor(activity),
                    object : BiometricPrompt.AuthenticationCallback() {
                        override fun onAuthenticationSucceeded(result: BiometricPrompt.AuthenticationResult) {
                            answer(invoke, "authenticated", true)
                        }

                        override fun onAuthenticationError(
                            errorCode: Int,
                            errString: CharSequence,
                        ) {
                            answer(invoke, "authenticated", false)
                        }
                    },
                )
            val info =
                BiometricPrompt.PromptInfo
                    .Builder()
                    .setTitle(args.reason)
                    .setAllowedAuthenticators(AUTHENTICATORS)
                    .build()
            runCatching { prompt.authenticate(info) }.onFailure { answer(invoke, "authenticated", false) }
        }
    }

    @Command
    fun setPrivacy(invoke: Invoke) {
        val args = invoke.parseArgs(PrivacyArgs::class.java)
        activity.runOnUiThread {
            privacy = args
            // The page that says this is the page that shows; one that was reloaded has nothing to release.
            if (active || !args.lock) held = false
            refresh()
            invoke.resolve()
        }
    }

    @Command
    fun releaseCover(invoke: Invoke) {
        val released = invoke.parseArgs(ReleaseArgs::class.java).cover
        activity.runOnUiThread {
            if (released == number && active) {
                held = false
                refresh()
            }
            invoke.resolve()
        }
    }

    /** The bars' icons follow the app's theme, not the system's: dark icons on a dark page would disappear. */
    @Command
    fun setAppearance(invoke: Invoke) {
        val dark = invoke.parseArgs(AppearanceArgs::class.java).dark
        activity.runOnUiThread {
            val controller = WindowCompat.getInsetsController(activity.window, activity.window.decorView)
            controller.isAppearanceLightStatusBars = !dark
            controller.isAppearanceLightNavigationBars = !dark
            invoke.resolve()
        }
    }

    /** Android says only whether it is granted. Whether it may still be asked for shows when it is. */
    @Command
    fun cameraAccess(invoke: Invoke) {
        val permission = ContextCompat.checkSelfPermission(activity, Manifest.permission.CAMERA)
        val answer = JSObject()
        answer.put("access", if (permission == PackageManager.PERMISSION_GRANTED) "granted" else "notDetermined")
        invoke.resolve(answer)
    }

    /**
     * A call is placed or taken: asks for the microphone with the system's dialog when it was not granted yet (#1050).
     * Android shows nothing after the user refused twice; it then answers false at once.
     */
    @Command
    fun askMicrophone(invoke: Invoke) {
        if (getPermissionState(MICROPHONE) == PermissionState.GRANTED) {
            answer(invoke, "granted", true)
        } else {
            requestPermissionForAlias(MICROPHONE, invoke, "microphoneAnswered")
        }
    }

    @PermissionCallback
    fun microphoneAnswered(invoke: Invoke) {
        answer(invoke, "granted", getPermissionState(MICROPHONE) == PermissionState.GRANTED)
    }

    @Command
    fun openSettings(invoke: Invoke) {
        val settings =
            Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.fromParts("package", activity.packageName, null))
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        answer(invoke, "opened", runCatching { activity.startActivity(settings) }.isSuccess)
    }

    /** The copy last made, as a digest only, and its pending clear: a later copy replaces it. */
    private val clipboardTimer = Handler(Looper.getMainLooper())
    private var copied: ByteArray? = null

    /**
     * Marked sensitive, so the keyboard and the system's preview do not show it, and cleared after `seconds` while it is
     * still the copy. A clip the app cannot read then is cleared anyway, as White Noise does: leaving a key is worse.
     */
    @Command
    fun copySecret(invoke: Invoke) {
        val args = invoke.parseArgs(CopySecretArgs::class.java)
        activity.runOnUiThread {
            val clipboard = activity.getSystemService(ClipboardManager::class.java)
            if (clipboard == null) {
                invoke.reject("No clipboard")
                return@runOnUiThread
            }
            val clip = ClipData.newPlainText("", args.text)
            clip.description.extras = PersistableBundle().apply { putBoolean(EXTRA_IS_SENSITIVE, true) }
            val put = runCatching { clipboard.setPrimaryClip(clip) }
            if (put.isFailure) {
                invoke.reject("The clipboard refused it")
                return@runOnUiThread
            }
            copied = digest(args.text)
            clipboardTimer.removeCallbacksAndMessages(null)
            clipboardTimer.postDelayed({ clearIfUnchanged(clipboard) }, args.seconds * 1000)
            invoke.resolve()
        }
    }

    private fun clearIfUnchanged(clipboard: ClipboardManager) {
        val expected = copied ?: return
        copied = null
        val current = runCatching { clipboard.primaryClip }.getOrNull()
        val text = current?.takeIf { it.itemCount > 0 }?.getItemAt(0)?.text?.toString()
        if (current != null && (text == null || !MessageDigest.isEqual(digest(text), expected))) return
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            clipboard.clearPrimaryClip()
        } else {
            clipboard.setPrimaryClip(ClipData.newPlainText("", ""))
        }
    }

    override fun onPause(activity: AppCompatActivity) {
        leave()
        changed("inactive")
    }

    override fun onStop(activity: AppCompatActivity) {
        leave()
        changed("background")
    }

    override fun onResume(activity: AppCompatActivity) {
        active = true
        refresh()
        changed("active")
    }

    private fun answer(
        invoke: Invoke,
        name: String,
        value: Boolean,
    ) {
        val answer = JSObject()
        answer.put(name, value)
        invoke.resolve(answer)
    }

    /** At once, before the system takes the picture for its list of apps. */
    private fun leave() {
        if (active) number += 1
        active = false
        held = privacy.lock
        refresh()
    }

    private fun changed(phase: String) {
        val change = JSObject()
        change.put("phase", phase)
        change.put("atMs", System.currentTimeMillis().toDouble())
        change.put("cover", number)
        events?.send(change)
    }

    private fun refresh() {
        val away = privacy.lock && (!active || held)
        if (privacy.hideContent || privacy.locked || away) {
            activity.window.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
        } else {
            activity.window.clearFlags(WindowManager.LayoutParams.FLAG_SECURE)
        }
        if (away == (cover != null)) return
        cover?.let { (it.parent as? ViewGroup)?.removeView(it) }
        cover = if (away) addCover() else null
    }

    private fun addCover(): View {
        val background = TypedValue()
        activity.theme.resolveAttribute(android.R.attr.windowBackground, background, true)
        val view = View(activity)
        view.setBackgroundResource(background.resourceId)
        view.isClickable = true
        val fill = ViewGroup.LayoutParams.MATCH_PARENT
        activity.addContentView(view, ViewGroup.LayoutParams(fill, fill))
        return view
    }
}
