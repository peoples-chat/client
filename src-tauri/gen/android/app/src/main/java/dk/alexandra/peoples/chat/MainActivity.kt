package dk.alexandra.peoples.chat

import android.os.Bundle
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
}
