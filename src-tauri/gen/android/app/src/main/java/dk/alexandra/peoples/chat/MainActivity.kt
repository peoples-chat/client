package dk.alexandra.peoples.chat

import android.os.Bundle
import android.webkit.WebView
import androidx.activity.enableEdgeToEdge
import chat.peoples.background.BackgroundNative
import chat.peoples.calls.CallEngine

class MainActivity : TauriActivity() {
  override fun onCreate(savedInstanceState: Bundle?) {
    // The background connection may have given the keystore Android's context already, in a process it started without
    // an activity. Tao gives it again in super.onCreate, which may happen once only: see plugins/background/README.md.
    BackgroundNative.handOverContext()
    enableEdgeToEdge()
    super.onCreate(savedInstanceState)
    // The call engine needs the JVM and the app's context before its first call, and this thread's class loader to find
    // libwebrtc.jar's classes: docs/calls.md, "Android". Once per process; a later activity does nothing.
    CallEngine.start(this)
  }

  override fun onWebViewCreate(webView: WebView) {
    super.onWebViewCreate(webView)
    CameraCapture.clear(this)
    // Tauri gives the web view its chrome client after this call, in the same task of the main thread: the next task
    // wraps it, so that a file field's `capture` opens the camera (CameraCapture.kt).
    webView.post {
      val tauri = webView.webChromeClient
      if (tauri != null && tauri !is CameraChromeClient) {
        webView.webChromeClient = CameraChromeClient(this, tauri)
      }
    }
  }
}
