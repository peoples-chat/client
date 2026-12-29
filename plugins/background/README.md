# Background connection

Android only. While the app is not on the screen a foreground service keeps the process alive, and with it the runtime
and its relays, so messages keep coming in. It comes back after a restart of the phone and an update of the app. Translated
from White Noise Android's `NotificationStreamForegroundService`, `BackgroundConnection*` and the network callbacks of its
`AppState`. iOS and the desktop have no such connection: there the switch is not shown and the commands answer
`backgroundUnavailable`.

| Where | What it holds |
| --- | --- |
| `plugins/background/src/lib.rs` | `Background`: what the back end calls. Elsewhere than on Android it answers `Unsupported` |
| `plugins/background/android/…/ConnectionService.kt` | The foreground service: its start, the runtime's start in it, its end |
| `…/ConnectionPolicy.kt` | The pure rules: which start is whose, which service type, whether a refusal turns the choice off |
| `…/ConnectionPreferences.kt` | The user's choice, a device preference. On until turned off, as in White Noise |
| `…/BootReceiver.kt` | The start after `BOOT_COMPLETED` and `MY_PACKAGE_REPLACED`, if the choice is on |
| `…/NetworkMonitor.kt` | Android's two network callbacks, passed on to Rust |
| `…/BackgroundNative.kt` | The app's Rust library, reached without Tauri |
| `…/BackgroundPlugin.kt` | The commands, and the start when the app comes to the foreground |
| `core/crates/domain/src/notify/background/` | Rust, the core's: the rules of the switch (`delivery.rs`), the network (`network.rs`), whose returns start the recovery of `core/crates/domain/src/network/connectivity/`, the runtime's start in the service (`supervisor.rs`) |
| `core/crates/domain/src/ports/background.rs` | The core's port for the service |
| `src-tauri/src/plugins/background/` | Rust, the app's: the plugin as the core's service (`mod.rs`), what belongs to the process (`process.rs`), the JNI functions (`android.rs`) |
| `core/crates/domain/src/api/background.rs` | The commands |
| `src/features/background/` | The switch `KeepConnectedRow` and what the user is told |

## Rules

- The choice is the device's and is on at first. The service runs while it is on and the app may notify: it starts when
  the app comes to the foreground, after a restart of the phone and after an update.
- Turning it on needs the active account, and the permission to notify, which it does not ask for. If the account's local
  notifications are off it turns them on. Turning local notifications off turns the connection off too.
- When Android does not take the start the user turned on, the choice is off again and the user is told: "Couldn't keep
  connected. Android blocked the foreground service start." A refused start after a restart leaves the choice alone.
- The service starts the runtime with four attempts, one, two and four seconds apart (the owner retries what is transient
  within each). When all fail after the user's own start, the choice is off again, and nothing is said.
- The service type is `remoteMessaging`, and `specialUse` only for the start after a restart, which Android 14 refuses
  `remoteMessaging`. It stays when the app is swiped away, and so does the process with the runtime (see below).
- The network: a default network and a validated physical one (no VPN) make usable internet. Only a change from offline to
  online is a return: not the start, not a handover from Wi-Fi to mobile, not a repeated callback. A return wakes the
  messages waiting to be sent (`notify_connectivity_restored`, in the first attempt only) and catches the accounts up
  (`catch_up_accounts`), four attempts at most, 0.5, 1 and 2 seconds apart; a newer return starts afresh.
- Automatic downloads follow the kind of network Android names: Wi-Fi, mobile, metered. A network that is none of them,
  such as a cable, allows none, as in White Noise. Once Android has said, the web view's online flag no longer counts.

## One runtime per process

A process the service or the boot receiver started has no activity, so Tauri has not started. The service then starts the
runtime itself through `BackgroundNative.startRuntime`, with the app's data directory; the app, when it opens in the same
process, takes that runtime (`process::owner`) rather than opening a second one, which would find the storage locked.

The runtime belongs to the process, not to the activity (`runtime::launch::RuntimeKeeper`), as White Noise's app state
belongs to its `WhiteNoiseApplication`:

- When the activity is destroyed (swiped away, finished, or reclaimed by the system), Tauri would end its event loop and
  tao the process. The app prevents that (`RunEvent::ExitRequested` with no exit code), so the runtime, and the service
  with it, keep running, and no chat counts as on screen any more (White Noise's `onTaskRemoved`). Android ends the
  process when it wants to, as for any app.
- The next activity in that process gets the app's window again (`RunEvent::ActivityRequested`) over the same runtime,
  which is still running: nothing is opened twice.
- The runtime is closed only when the process does end through Tauri, which on Android is only when the app itself asks
  to.

## Notifications without the page

A process the service started alone, after a restart of the phone or an update, shows notifications as White Noise's
service does with `ensureNotificationRuntimeStarted`: from the process's own state. `startRuntime` gives the process's
notifications (`plugins::notify::LocalNotifications::process`) a poster, Kotlin's `ProcessNotifications` found through
the application's class loader, and starts following MDK's notifications once for the process. The rules are the same
as with the page ([notify](../notify/README.md)); the chat on screen is none, so every chat whose rules allow it shows.
When an activity opens in that process, Tauri manages the same notifications, finds them followed, and from then on
shows them through the plugin; both post through one `Posting` in Kotlin, so the waiting ones the service scheduled are
the page's to take away. What a process without the page cannot do: tell the user of a failure (nobody to tell), and
carry out Reply and Mark as read, which still need the page (see [notify](../notify/README.md#reply-and-mark-as-read)).

The keystore reads Android's context from `ndk_context`. Tao gives it when the first activity is created, and `ndk_context`
ends the process if it is given twice. So the service gives it only where nobody has, and `MainActivity.onCreate` calls
`BackgroundNative.handOverContext()` before Tauri's `onCreate`: what the service gave is taken back, and tao gives the same
application context again a moment later. `ndk_context` keeps it in a plain static, so nothing may read it in between:
the service opens the keystore's vault while it holds the lock `handOverContext` takes, and the keystore keeps the context
it read then for the life of the process.

## What is not here

- The one-shot start for a push registration (White Noise's `syncNativePushRegistration`). A push wake does start the
  service once, with the trigger `push_wake`, in a build with push: see [push](../push/README.md#a-push-on-android). The
  try itself is the push plugin's, found by its name, so this plugin needs nothing of push.
- Dictation, voice notes and read-aloud sharing the service: the app has none of them.
- The diagnostics and traces White Noise records for its recoveries.
