# Push is not in the app

There is no push server, so the app is built without push. The code, described in [its README](../plugins/push/README.md),
is behind the Cargo feature `push` of `src-tauri`, which is off by default and which no build turns on.
[push-plan.md](push-plan.md) is the plan for turning it on: the server, the cards, and what Brian must provide.

| | Without the feature | With it |
| --- | --- | --- |
| `tauri-plugin-push` (Swift, Kotlin, Firebase) | Not a dependency, so not linked | Linked and registered |
| At launch | `push::leave_out`: the commands' state, and nothing that runs | `push::launch` |
| `pushStatus()` | `unavailable`: `notConfigured` on phones, `unsupported` on desktop systems | As the device is |
| The other commands about push | Fail with `pushUnavailable` | As in the README |
| `notificationSettings`, `setLocalNotificationsEnabled` | Read and write the choice. Turning it on asks the user first, on phones, through the notify plugin | As in the README |
| `pushStatus().permission` | The system's, read by the notify plugin | The push plugin's |
| A new account here | The user is asked; the account's local notifications follow the answer ([notifications.md](notifications.md#asking-to-notify)) | As in the README |
| Signing out, removing an account | Takes no push back: no build that could register was released | Takes push back first |

No screen offers push. `npm run verify` checks that the default build does not have the plugin in its dependency tree
(`src/push-plugin.test.ts`). Rust tests link the plugin, so that the code behind the feature keeps compiling and its tests keep
running. What only the feature compiles (`push::launch` in `lib.rs`, and the commands over the real flow) is checked with

```sh
npm run cargo -- clippy --manifest-path src-tauri/Cargo.toml --all-targets --features push -- -D warnings
npm run cargo -- test --manifest-path src-tauri/Cargo.toml --features push
```

Phone builds take it as `npm run tauri -- ios build … --features push`.

## Before the feature is switched on

The app crashed on iOS 27.2, 7 seconds after its launch, while an account was being created: SIGSEGV at 0x20 on the main
thread, `objc_retain_x8` <- `-[UIApplication nextResponder]` <- `_enumerateKeyboardShortcutsInChainWithOptions` <-
`_immediatelyUpdateSerializableKeyCommands`. On an iOS 27.2 simulator, focusing the name field ended the app in ten of ten
tries with the plugin, with SIGSEGV or with an unknown selector sent to whatever lay at the freed address, mostly in that same
function, and in none of ten without it. That the plugin is the cause is thereby measured. How, is from reading the code:
`RemoteNotificationCallbacks.swift` sets `UIApplication.shared.delegate` to nil and back, so that UIKit asks again what the
delegate answers to. UIKit owned that delegate (tao gives its class by name) and lets go of it. `delegate` is not a strong
reference, so after `install` returns nothing holds the object, and UIKit's next use of it reads freed memory.

Since #1086 the plugin never sets the delegate. Tao declares its delegate class, `AppDelegate`, in `EventLoop::new`, and
Tauri sets plugins up in `Builder::build`, which creates the Swift plugin at once because there is no webview yet: both come
before tao calls `UIApplicationMain`, and so before UIKit makes the delegate and asks what it answers to. `initPlugin` adds
the two callbacks to that class then (`RemoteNotificationCallbacks.add`), and `listen` only says where they go; a callback
that comes before `listen` is kept for it. `src/push-plugin.test.ts` checks that the Swift sets no delegate, that the
callbacks are added in `initPlugin`, and that tao still names its class `AppDelegate` and declares it before
`UIApplicationMain`.

What was to be done, in one task:

1. ~~The plugin does not set the app delegate, or keeps a strong reference to it for as long as the process lives. Not setting
   it is better: the two callbacks have to be there before UIKit first asks, or reach the plugin some other way.~~ Done in
   #1086, as above.
2. ~~That task includes a run in a simulator with the newest iOS, with the feature on: create an account, type in its name
   field, in the chat search and in settings, send the app to the background and come back, ten times, without a crash. Once
   more on the oldest supported iOS.~~ Done in #1086: ten of ten on iOS 27.2 and one on iOS 18.0, the oldest the app supports.
3. There is a push server, and the rest of what "Turning it on" in the README names is in place.
