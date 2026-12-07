// SPDX-License-Identifier: AGPL-3.0-only
// After whitenoise-android/app/src/main/java/dev/ipf/whitenoise/android/ui/conversation/media/ConversationCameraCapture.kt
// (a private output per capture, removed when the camera closes without a readable capture) and its file_paths.xml
// ("camera/" in the cache). White Noise opens its own camera; we open the system's, as a file field with `capture` asks.
package dk.alexandra.peoples.chat

import android.Manifest
import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.ClipData
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.net.Uri
import android.os.Message
import android.provider.MediaStore
import android.view.View
import android.webkit.ConsoleMessage
import android.webkit.GeolocationPermissions
import android.webkit.JsPromptResult
import android.webkit.JsResult
import android.webkit.PermissionRequest
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebView
import androidx.core.content.ContextCompat
import androidx.core.content.FileProvider
import java.io.File
import java.io.IOException

/** What a file field's `capture` asks the camera for. */
enum class CaptureKind(val action: String, val suffix: String) {
  Photo(MediaStore.ACTION_IMAGE_CAPTURE, ".jpg"),
  Video(MediaStore.ACTION_VIDEO_CAPTURE, ".mp4"),
}

object CameraCapture {
  /** The folder of `file_paths.xml`'s "camera" cache path. */
  const val FOLDER = "camera"

  /**
   * What the camera should take for a file field, or null when the field wants the picker. A field without `capture`
   * gets the picker. One with it gets a photo, unless every type it accepts is a video: a field for photos and videos,
   * as the chat's camera, takes a photo, as the system camera does on iPhone. Which camera, front or back, is the
   * camera app's choice.
   */
  @JvmStatic
  fun kind(acceptTypes: Array<String>, captureEnabled: Boolean): CaptureKind? {
    if (!captureEnabled) return null
    val types = acceptTypes.flatMap { it.split(',') }.map { it.trim().lowercase() }.filter { it.isNotEmpty() }
    return if (types.isNotEmpty() && types.all { it.startsWith("video/") }) CaptureKind.Video else CaptureKind.Photo
  }

  /** True when the capture in [file] can be handed to the page: the camera wrote bytes into it. */
  @JvmStatic
  fun readable(file: File): Boolean = file.isFile && file.canRead() && file.length() > 0L

  /** Removes the captures of an earlier page: a new web view has no file field that still holds one. */
  fun clear(context: Context) {
    File(context.cacheDir, FOLDER).listFiles()?.forEach { it.delete() }
  }

  /** A new, empty, private output for [kind], or null when the cache cannot hold one. */
  fun reserve(context: Context, kind: CaptureKind): File? =
    try {
      val folder = File(context.cacheDir, FOLDER).apply { mkdirs() }
      File.createTempFile("capture_", kind.suffix, folder)
    } catch (_: IOException) {
      null
    }

  fun uri(context: Context, file: File): Uri =
    FileProvider.getUriForFile(context, "${context.packageName}.fileprovider", file)
}

/**
 * Tauri's chrome client (RustWebChromeClient, which cannot be extended) with a file field's `capture` honoured: the
 * system camera takes a photo or a video into a private file, which goes back to the page, or nothing when the user
 * cancels. Everything else, the picker included, is Tauri's.
 */
class CameraChromeClient(private val activity: WryActivity, private val tauri: WebChromeClient) : WebChromeClient() {
  override fun onShowFileChooser(
    webView: WebView,
    filePathCallback: ValueCallback<Array<Uri?>?>,
    fileChooserParams: FileChooserParams,
  ): Boolean {
    val kind = CameraCapture.kind(fileChooserParams.acceptTypes, fileChooserParams.isCaptureEnabled)
      ?: return tauri.onShowFileChooser(webView, filePathCallback, fileChooserParams)
    // Asked for only when the manifest declares CAMERA: the camera app then needs it from us as well.
    if (declaresCamera() && !cameraGranted()) {
      activity.requestPermissions(arrayOf(Manifest.permission.CAMERA)) { granted ->
        if (granted == true) {
          capture(kind, webView, filePathCallback, fileChooserParams)
        } else {
          filePathCallback.onReceiveValue(null)
        }
      }
    } else {
      capture(kind, webView, filePathCallback, fileChooserParams)
    }
    return true
  }

  private fun capture(
    kind: CaptureKind,
    webView: WebView,
    filePathCallback: ValueCallback<Array<Uri?>?>,
    fileChooserParams: FileChooserParams,
  ) {
    val file = CameraCapture.reserve(activity, kind)
    if (file == null) {
      filePathCallback.onReceiveValue(null)
      return
    }
    val output = CameraCapture.uri(activity, file)
    val intent = Intent(kind.action)
      .putExtra(MediaStore.EXTRA_OUTPUT, output)
      .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION)
    intent.clipData = ClipData.newRawUri("", output)
    try {
      activity.launchActivityForResult(intent) { result ->
        val taken = result?.resultCode == Activity.RESULT_OK && CameraCapture.readable(file)
        if (taken) {
          filePathCallback.onReceiveValue(arrayOf<Uri?>(output))
        } else {
          file.delete()
          filePathCallback.onReceiveValue(null)
        }
      }
    } catch (_: ActivityNotFoundException) {
      // No camera app: the picker, as Tauri does then.
      file.delete()
      tauri.onShowFileChooser(webView, filePathCallback, fileChooserParams)
    }
  }

  private fun declaresCamera(): Boolean =
    try {
      @Suppress("DEPRECATION")
      activity.packageManager
        .getPackageInfo(activity.packageName, PackageManager.GET_PERMISSIONS)
        .requestedPermissions
        ?.contains(Manifest.permission.CAMERA) == true
    } catch (_: PackageManager.NameNotFoundException) {
      false
    }

  private fun cameraGranted(): Boolean =
    ContextCompat.checkSelfPermission(activity, Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED

  // The rest is Tauri's.

  override fun onShowCustomView(view: View, callback: CustomViewCallback) = tauri.onShowCustomView(view, callback)

  override fun onHideCustomView() = tauri.onHideCustomView()

  override fun onPermissionRequest(request: PermissionRequest) = tauri.onPermissionRequest(request)

  override fun onPermissionRequestCanceled(request: PermissionRequest) = tauri.onPermissionRequestCanceled(request)

  override fun getDefaultVideoPoster(): Bitmap? = tauri.defaultVideoPoster

  override fun getVideoLoadingProgressView(): View? = tauri.videoLoadingProgressView

  override fun getVisitedHistory(callback: ValueCallback<Array<String>>) = tauri.getVisitedHistory(callback)

  override fun onJsAlert(view: WebView, url: String, message: String, result: JsResult): Boolean =
    tauri.onJsAlert(view, url, message, result)

  override fun onJsConfirm(view: WebView, url: String, message: String, result: JsResult): Boolean =
    tauri.onJsConfirm(view, url, message, result)

  override fun onJsPrompt(view: WebView, url: String, message: String, defaultValue: String?, result: JsPromptResult): Boolean =
    tauri.onJsPrompt(view, url, message, defaultValue, result)

  override fun onJsBeforeUnload(view: WebView, url: String, message: String, result: JsResult): Boolean =
    tauri.onJsBeforeUnload(view, url, message, result)

  override fun onGeolocationPermissionsShowPrompt(origin: String, callback: GeolocationPermissions.Callback) =
    tauri.onGeolocationPermissionsShowPrompt(origin, callback)

  override fun onGeolocationPermissionsHidePrompt() = tauri.onGeolocationPermissionsHidePrompt()

  override fun onConsoleMessage(consoleMessage: ConsoleMessage): Boolean = tauri.onConsoleMessage(consoleMessage)

  override fun onProgressChanged(view: WebView, newProgress: Int) = tauri.onProgressChanged(view, newProgress)

  override fun onReceivedTitle(view: WebView, title: String?) = tauri.onReceivedTitle(view, title)

  override fun onReceivedIcon(view: WebView, icon: Bitmap?) = tauri.onReceivedIcon(view, icon)

  override fun onReceivedTouchIconUrl(view: WebView, url: String?, precomposed: Boolean) =
    tauri.onReceivedTouchIconUrl(view, url, precomposed)

  override fun onRequestFocus(view: WebView) = tauri.onRequestFocus(view)

  override fun onCreateWindow(view: WebView, isDialog: Boolean, isUserGesture: Boolean, resultMsg: Message?): Boolean =
    tauri.onCreateWindow(view, isDialog, isUserGesture, resultMsg)

  override fun onCloseWindow(window: WebView) = tauri.onCloseWindow(window)
}
