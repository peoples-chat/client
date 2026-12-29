# Push is not in the app

There is no push server, so the app is built without push. The code, described in [its README](../plugins/push/README.md),
is behind the Cargo feature `push` of `src-tauri`, which is off by default. A build turns it on only when it is given a
server ([Builds with push](#builds-with-push)).
[push-plan.md](push-plan.md) is the plan for turning it on: the server, the cards, and what Brian must provide.

| | Without the feature | With it |
| --- | --- | --- |
| `tauri-plugin-push` (Swift, Kotlin, Firebase) | Not a dependency, so not linked | Linked and registered |
| At launch (`push::of_build`) | The core is given the system's question only, and nothing runs | The core is given the plugin as its push device; `push::launch` tells it the tokens |
| `pushStatus()` | `unavailable`: `notConfigured` on phones, `unsupported` on desktop systems | As the device is |
| The other commands about push | Fail with `pushUnavailable` | As in the README |
| `notificationSettings`, `setLocalNotificationsEnabled` | Read and write the choice. Turning it on asks the user first, on phones, through the notify plugin | As in the README |
| `pushStatus().permission` | The system's, read by the notify plugin | The push plugin's |
| A new account here, after its first invite is shared or its first message sent (`askToNotify`) | The user is asked; the account's local notifications follow the answer ([notifications.md](notifications.md#asking-to-notify)) | As in the README |
| Signing out, removing an account | Takes no push back: no build that could register was released | Takes push back first |

The iPhone's notification extension (#1092, [notifications.md](notifications.md#the-notification-extension-1092)) is only
in iOS builds with the feature: the default project has the app alone, so default and App Store builds sign one target
as before ([Builds with push](#builds-with-push), iOS).

Without the feature no screen offers push: the settings show push only when `pushStatus()` names neither `notConfigured`
nor `unsupported` ([The settings](#the-settings)). `npm run verify` checks that the default build does not have the plugin in its dependency tree
(`src/push-plugin.test.ts`). Rust tests link the plugin, so that the code behind the feature keeps compiling and its tests keep
running. What only the feature compiles (`push::launch` in `lib.rs`, and the commands over the real flow) is checked with

```sh
npm run cargo -- clippy --manifest-path src-tauri/Cargo.toml --all-targets --features push -- -D warnings
npm run cargo -- test --manifest-path src-tauri/Cargo.toml --features push
```

Phone builds take it as `npm run tauri -- ios build … --features push`, on iOS after generating the project with the
notification extension ([Builds with push](#builds-with-push)).

## Builds with push

Card 2 of [push-plan.md](push-plan.md#4-the-cards) (#1088). A build carries push when it is given the push server, and
not otherwise:

| Setting | What it is | Rules |
| --- | --- | --- |
| `PC_PUSH_SERVER_PUBKEY_HEX` | The server's Nostr public key, which Transponder prints when it makes its key | 64 hexadecimal characters |
| `PC_PUSH_RELAY_HINT` | The relay the server reads what senders leave for it | `wss://`, no user, no fragment, and one of `INBOX_RELAYS` in `core/crates/marmot/src/runtime/deployment.rs`. Ours: `wss://relay.peoples.chat` |

**Android**, `npm run build:android`: with neither setting, the APK is built as before, without the feature, and cargo
gets both settings empty, so nothing of the build machine's environment reaches the app. With both, it adds
`--features push` and passes them to cargo, which compiles them into the app (`src-tauri/src/push/mod.rs`). It refuses to
build when only one is set, when either breaks its rule, or when `src-tauri/gen/android/app/google-services.json` is
missing or has no Android client for `dk.alexandra.peoples.chat`. That file comes from the Firebase project (Brian's item 4 in
[push-plan.md](push-plan.md#5-what-brian-must-provide)), on the build machine or as a CI secret; git ignores it, and the
Gradle project applies Google's plugin only when it is there. These are the checks of
`whitenoise-android/app/build.gradle.kts` (`verifyProductionPushConfig`, `verifyProductionFirebaseConfig`), for every build
with push instead of for production packaging only.

```sh
PC_PUSH_SERVER_PUBKEY_HEX=<the server's key> PC_PUSH_RELAY_HINT=wss://relay.peoples.chat npm run build:android
```

**macOS**, `npm run build:macos`: never with push (White Noise's Mac app has none, and a desktop system has no push
service). It refuses to build when either setting is set, rather than leave it out unnoticed.

**iOS** has no build command here ([release/README.md](release/README.md)). A build with push first generates the Xcode
project with the notification extension (#1092), then builds with the feature and both settings in its environment:

```sh
npm run tauri -- ios init --ci --config src-tauri/tauri.ios-push.conf.json
PC_PUSH_SERVER_PUBKEY_HEX=<the server's key> PC_PUSH_RELAY_HINT=wss://relay.peoples.chat npm run tauri -- ios build … --features push
npm run tauri -- ios init --ci   # the default project again
```

The first command makes the project from `src-tauri/gen/apple/project.push.yml` (`project.yml` with the extension
embedded) and writes that template over `project.yml`; the last puts both back, as does `git checkout src-tauri/gen/apple`.
`npm run tauri` refuses an iOS build, run or dev whose project does not fit its features: `--features push` with the default
project, or the project with the extension without the feature (`scripts/ios-push.ts`). So the default and App Store builds
(CI runs `ios init --ci` first) sign the app alone. A signed build with push also needs the extension's app id and
profile (Brian's item 2 in [push-plan.md](push-plan.md#5-what-brian-must-provide)), and a second profile in the signing
step, which signs the app's target only. The app's own checks
(`config.rs`) then turn push off for a malformed key and take `wss://relay.peoples.chat` for a hint that is not one of ours,
as White Noise's `NativePushServerConfig` does. The entitlement `aps-environment` is in `project.yml` for every build, as in
`whitenoise-ios.entitlements`: `development` in a debug build (sandbox tokens, what Xcode installs) and `production` in a
release build (TestFlight and the App Store), from `APS_ENVIRONMENT` in `Config/Shared.xcconfig`. The push server must use
the same environment. A build for a phone is signed only for an app id with the push capability (Brian's item 2); the
simulator needs nothing.

The relay a build names when it is given none of ours is `wss://relay.peoples.chat` (`PUSH_RELAY_HINT` in
`deployment.rs`). White Noise takes the first of its seed relays, which for us is one of White Noise's.

With the feature and no key, the app starts as without it: `pushStatus()` says `notConfigured`, no token is asked for, and
no screen offers push. Run on the iOS simulator for #1088.

## The settings

Card 3 of [push-plan.md](push-plan.md#4-the-cards) (#1089), in Notifications (`src/features/push/`), only in a build with
push (`buildHasPush`):

| | What it offers | From White Noise |
| --- | --- | --- |
| iPhone | "Native Push", the profile's switch under "Notify me about messages". While it is on and the token, the server or the profile's registration is missing: "Native Push setup is incomplete." with "Try Again", which asks for a token, or registers the profile once there is one. With developer tools on, a "Developer" section: the token (received or not), the push server, the token's fingerprint, and Request, Refresh and Sync | `whitenoise-ios/Settings/NotificationSettingsView.swift`, `NotificationSettingsViewModel.swift` |
| Android | "Delivery", for every profile on the device: "Push notifications" (FCM) or "Local notifications" (the background connection, which replaces the "Keep connected" switch). Push is not offered without Google Play services or Firebase, and says why. Choosing Push registers every profile whose notifications are on before the connection stops; choosing Local starts the connection before any profile leaves push. A choice that fails leaves what was there | `whitenoise-android/ui/settings/NotificationsScreen.kt`, `state/NotificationDeliveryControllerModeSelection.kt`, `state/NativePushDelivery.kt` |

The browser build shows each state with the fake back end: `?phone&pushBuild` (also `pushBuild=no-token`,
`pushBuild=token-fails`, `pushBuild=no-play`, `pushBuild=no-firebase`; `src/backend/fake/fromUrl.ts`). Tests: `src/features/push/settings.test.tsx`, `delivery.test.ts`,
`tests/browser/push-settings.spec.ts`.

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
