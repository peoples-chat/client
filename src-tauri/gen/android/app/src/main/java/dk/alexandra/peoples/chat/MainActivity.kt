package dk.alexandra.peoples.chat

import android.os.Bundle
import android.webkit.WebView
import androidx.activity.OnBackPressedCallback
import androidx.activity.enableEdgeToEdge
import chat.peoples.background.BackgroundNative
import chat.peoples.calls.CallEngine

class MainActivity : TauriActivity() {
  private var page: WebView? = null

  // The system's back goes back in the page's history, which has an entry for each screen and each layer over it
  // (src/shell/useHistoryDepth.ts). Tauri's AppPlugin does nearly the same, and back left the app all the same (#546):
  // - It keeps the first activity of the process and its web view. This process outlives its activity
  //   (plugins/background/README.md), and the next one had no back. So each activity has its own, for its own web view.
  // - It asks canGoBack() and calls goBack(), which skip entries the page added without a tap. The page does that when back
  //   leads to another step of the same layer. So this one counts the entries, and the page itself goes one back:
  //   goBackOrForward(-1) does nothing at such an entry.
  // Enabled only while there is something to go back to: at the first screen the system leaves the app, with its animation.
  private val pageBack = object : OnBackPressedCallback(false) {
    override fun handleOnBackPressed() {
      page?.evaluateJavascript("history.back()", null)
    }
  }

  private fun followHistory(webView: WebView) {
    val canStepBack = webView.copyBackForwardList().currentIndex > 0
    if (canStepBack && !pageBack.isEnabled) {
      // The callback added last is asked first: before AppPlugin's, whenever that was added.
      pageBack.remove()
      onBackPressedDispatcher.addCallback(this, pageBack)
    }
    pageBack.isEnabled = canStepBack
  }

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
    page = webView
    followHistory(webView)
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

  override fun onWebViewHistoryChanged(webView: WebView) {
    super.onWebViewHistoryChanged(webView)
    if (webView === page) followHistory(webView)
  }
}
