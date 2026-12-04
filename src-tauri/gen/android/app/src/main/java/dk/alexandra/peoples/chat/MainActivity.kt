package dk.alexandra.peoples.chat

import android.os.Bundle
import androidx.activity.enableEdgeToEdge
import chat.peoples.background.BackgroundNative

class MainActivity : TauriActivity() {
  override fun onCreate(savedInstanceState: Bundle?) {
    // The background connection may have given the keystore Android's context already, in a process it started without
    // an activity. Tao gives it again in super.onCreate, which may happen once only: see plugins/background/README.md.
    BackgroundNative.handOverContext()
    enableEdgeToEdge()
    super.onCreate(savedInstanceState)
  }
}
