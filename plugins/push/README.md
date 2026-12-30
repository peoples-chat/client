# Push

The device's push token (APNs on iOS, FCM on Android), and registering it for the accounts that want push. A push is
empty: it only tells the app to fetch from its relays. MDK encrypts the token and shares it with an account's groups.

| Where | What it holds |
| --- | --- |
| `plugins/push/src/lib.rs` | `Push`: what the back end calls. On a desktop system everything answers `Unsupported` |
| `plugins/push/ios`, `plugins/push/android` | Permission, token, rotation; on Android also the wake |
| `core/crates/domain/src/notify/push/wake/` | Android: what a push starts, and its tries ([below](#a-push-on-android)) |
| `src-tauri/src/push/wake/android.rs` | The functions Kotlin calls those decisions through, and the Kotlin they call back |
| `src-tauri/src/push/mod.rs`, `device.rs` | What the app gives the core: the plugin as its push device, the build's push server, and the tokens the system brings |
| `core/crates/domain/src/ports/push.rs` | The core's port for the device's push service, and for the system's question |
| `core/crates/domain/src/notify/push/flow.rs` | The rules: when to register, turn on, turn off, take back |
| `core/crates/domain/src/notify/push/calls.rs` | The calls to the runtime |
| `core/crates/domain/src/notify/push/off.rs` | What a build without push has instead |
| `core/crates/domain/src/notify/push/config.rs` | The push server of the build |
| `core/crates/domain/src/notify/push/restore.rs` | Push that an interrupted sign-out has to give back |
| `core/crates/domain/src/api/notifications.rs` | The commands |
| `src/features/push/push.ts` | Error texts, and the toast about a failed registration |

The page cannot call the plugin, and never sees a token.

## Turning it on

There is no push server, so the app is built without all this. [docs/push.md](../../docs/push.md) says what that build has
instead, and **what must be fixed first**. With the feature but without a server push is off: nothing is asked, no token is made,
and `setNativePushEnabled(…, true)` fails with `pushNotConfigured`. To build with one (`npm run build:android` does the
first four when both settings are in its environment, and refuses a build that has only one; see
[docs/push.md](../../docs/push.md#builds-with-push)):

| What | Where |
| --- | --- |
| `--features push` | The Rust build |
| `PC_PUSH_SERVER_PUBKEY_HEX` | Environment of the Rust build: the server's public key, 64 hex characters. Anything else is as good as none |
| `PC_PUSH_RELAY_HINT` | The same: the relay the server reads. One of `INBOX_RELAYS`, or else `wss://relay.peoples.chat` is used |
| `google-services.json` | Android: in `src-tauri/gen/android/app/`. Not committed |
| `aps-environment` | iOS: an entitlement in `project.yml`, `development` in debug builds and `production` in release builds. In every build, as in White Noise; a phone build is signed only for an app id with the push capability |

## Rules

- Registered are the signed-in accounts whose `nativePushEnabled` is set. It happens when the runtime runs, when the system
  brings a token, and when the accounts change. A newer sync replaces an older one, after the write it is in.
- A token is asked for only when an account wants push and the user allows notifications.
- An account that fails does not stop the others. `pushRegistrationFailed` is sent once until a sync works again.
- Turning push on is taken back when registering fails. A missing APNs token is no failure: it is registered when it comes.
  FCM's has to come within ten seconds.
- Turning push off is taken back when clearing fails.
- Before an account is signed out or removed its registration is cleared and push turned off: MDK keeps both otherwise. If it
  stays after all it gets push back, also after a restart, unless the user turned its push on or off meanwhile.
- An account that is new on this device gets notifications and push by default, if the user allows them, when the page asks
  (`askToNotify`): after its first invite is shared or its first message sent (docs/notifications.md, #397). One that was signed
  out and signs in again keeps its choices about local notifications, and its push stays off. A change in the account list asks
  nothing.
- FCM makes and renews tokens by itself only while an account uses push.
- A wake on Android: see below.

## A push on Android

Translated from White Noise's `PushWakeRecoveryCoordinator`, `PushWakeRecoveryScheduler`, `PushWakeRecoveryWorker`,
`PushWakeAttemptBudget` and the push wake parts of `PushTokenStore`, `PushWakeRecoveryController` and
`NotificationStreamForegroundService`. The decisions are Rust's (`core/crates/domain/src/notify/push/wake/`, tested there); Kotlin carries
them out (`PushWake.kt`, `PushWakeWorker.kt`, and the background plugin's `ConnectionService`).

- A push is written down first, "a wake is owed" (`push-wake.json` in the app's data folder), then handed on, in this order:
  1. the runtime of this process runs and an activity is on screen or a foreground service keeps the process: it tries
     at once, on its own thread;
  2. else, for a push Firebase delivered with high priority, the background connection's service starts once (type
     `remoteMessaging`, a wake lock of 30 s): one try, then it ends unless the user keeps the connection;
  3. else, or when Android refuses that start, a WorkManager job, with a network, expedited from Android 12 on for a
     high-priority push. One job waits at a time; it retries after 30 s, doubling.
  Pushes Firebase dropped (`onDeletedMessages`) ask for a job only.
- A try starts the runtime once, catches every account up (`catch_up_accounts`), and waits up to 10 s for the
  notifications that brings; they are shown as always, from the process's own state ([background](../background/README.md)).
- Four tries for the app, the service and the job together, 30, 60, 120 and 240 s apart. Then nothing more until a push
  comes after the last pause. Pushes that come meanwhile are one catch-up: a try clears the wake it saw, and a newer one
  gets a new job.
- Nothing of a push is read but the priority it was delivered with.

## Commands

All fail with a `PushError`: push's own codes, a `RuntimeError` or a `CommandError`. `accountRef` is a label, a hex id or an
`npub`.

| Command | What it does |
| --- | --- |
| `notificationSettings(accountRef)` | The account's choices. Local notifications are on and push is off at first |
| `setLocalNotificationsEnabled(accountRef, enabled)` | Asks the user first when turning them on, on phones |
| `pushStatus()` | `{ platform, unavailable, permission, tokenReceived, tokenFailed }` of the device |
| `setNativePushEnabled(accountRef, enabled)` | Asks the user first when turning it on |
| `pushRegistration(accountRef)` | The account's registration here, or none |
| `syncPushRegistration(accountRef)` | Registers it now |
| `requestPushToken()` | Asks the user, then the system for a token |
| `refreshPushToken()` | Forgets the token and waits for a new one, ten seconds at most |

Events: `pushStatusChanged` (read the status again) and `pushRegistrationFailed`.

`pushErrorMessage(error, status.platform)` is the text. On `permissionDenied` a screen also offers the system's settings.
