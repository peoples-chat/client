# Push as White Noise does it: study and plan (#1087)

How White Noise wakes a closed app, what we already have, what running the push server ourselves takes, the cards to
build it, and what Brian must provide. Nothing here is built, deployed or keyed: this is the plan only.

**In short**

- White Noise's push is Marmot's adopted `marmot-push-v1`: the phone's push token, encrypted to a push server's key, is
  shared inside each chat; whoever sends a message also sends the server a sealed list of the members' encrypted tokens;
  the server (Transponder) decrypts them and sends each phone an **empty** push. The phone then fetches and decrypts by
  itself. The server never sees who wrote to whom, or what.
- We already have most of the app side: token registration and its rules, the wake collector for the iPhone extension,
  the texts and rules of notifications, CallKit and Android's call screen. Missing: a server, the iPhone notification
  extension (#255), Android's start from a push when the process is dead, a fix for a crash in our iOS push plugin, and
  the switches in settings.
- **White Noise has no calls**, and neither MDK nor Transponder knows a push for a call. Waking a phone for a call is
  ours to design on top of the same empty push; it needs one change in MDK and, on iPhone, an entitlement Apple grants
  on request. See [Calls](#calls-white-noise-has-none).
- There is no way to wake a closed iPhone app without Apple's push service, and none on Android as good as Google's.
  Running Transponder ourselves keeps everything else in our hands. Whether Apple's and Google's push services are
  acceptable under "no outside services" is **Brian's decision 1** in [part 5](#5-what-brian-must-provide).

## Sources

Read from the factory's reference checkouts (`~/factory/repos/marmot-protocol/`), at these commits. The task asks for the
newest over HTTPS; this run has no access to GitHub, so these are the nightly checkouts. A source below is written
`repo: path:line` and is at `https://github.com/marmot-protocol/<repo>/blob/<commit>/<path>`.

| Short name | Repository | Commit | Committed |
| --- | --- | --- | --- |
| `ios` | `whitenoise-ios` | `1b9c8b8c971692c01eed16d4200e011f632714b3` | 2026-11-26 |
| `android` | `whitenoise-android` | `431af93cb39610d0f299cbf2be68cfd63f1a0844` | 2026-11-28 |
| `transponder` | `transponder` (v0.2.1, MIT) | `7be9649a9913c8f554ac52f9e6a3dc73ba5b643c` | 2026-10-13 |
| `mdk` | `mdk` (0.20.0-dev; we linked `v0.19.0` then, `v0.22.0` since #402) | `00c87b8224a98ecb2e309444dc9c5574873a8a0c` | 2026-11-30 |
| `marmot` | `marmot` (the spec) | `03f0cff211d8941fec9fb1c800d9703a3034c81d` | 2026-11-30 |
| `ours` | this repository | `bbe1b6f6f029c23880ff4506d8511d2e8649935d` | 2026-12-07 |

`android: J/…` stands for `app/src/main/java/dev/ipf/whitenoise/android/…`. Where a statement is a conclusion and not
something a file says, it is marked *(inferred)*; where it is from memory of Apple's or Google's documentation, which this
run could not open, it is marked *(to check)*.

## 1. How White Noise does it

### The protocol (both platforms)

The spec is `marmot: features/push-notifications.md` ("Status: adopted", `:3`). White Noise's code still calls it MIP-05.

1. **The token is encrypted to the server.** A device pads its platform token to 1024 bytes and encrypts it to the push
   server's Nostr public key (secp256k1 ECDH, HKDF-SHA256, ChaCha20-Poly1305): 1084 bytes (`:50-87`). The platform is one
   byte, `0x01` APNs or `0x02` FCM, "No other value is valid" (`:59`). "iOS clients use APNs directly and MUST NOT use FCM
   as an iOS proxy" (`:89`).
2. **The encrypted token is shared inside each chat**, as ordinary encrypted group messages of kinds 447 (my token, and
   "this is what I hold"), 448 (list of tokens) and 449 (removal), each entry signed by its owner (`:93-97`, `:160-165`).
   Each entry names the server's key and a relay hint (`:119-120`). New members get a snapshot; gaps are repaired
   (`:530-698`).
3. **The sender wakes the others.** With a message, the sender's app publishes a kind 446 rumor, gift-wrapped to the
   server's key from a throw-away key, holding up to 31 members' encrypted tokens and at least one chunk of random padding
   (`:700-709`, `:749-757`). It goes to the tokens' relay hints, or else to the server account's inbox relays
   (`marmot: transports/nostr.md:583-585`).
4. **The server sends empty pushes.** It unwraps, tries to decrypt each chunk, and sends a native push for each token that
   decrypts. "A server holds no group state and learns nothing about group membership or message content from a trigger"
   (`:745-747`); it must forget tokens after sending and keeps only a hash for a few minutes against replays (`:716-747`).
5. **The phone does the rest**: woken, it fetches from its relays and decrypts as always. A push that is lost, late or
   doubled changes nothing in the chat (`:26-30`).

Limits the spec states: a removed member who kept an encrypted token can still wake that phone until the token changes
(`:517-528`); each app has its own server, because only the holder of the app's Apple and Google credentials can wake it
(`:41-44`). So we cannot use White Noise's server, and they cannot use ours.

MDK does steps 1 to 3 by itself once the app registers a token (`mdk: crates/marmot-uniffi/src/commands/push.rs:13-67`):
`upsert_push_registration(account_ref, platform, raw_token, server_pubkey_hex, relay_hint)`, `clear_push_registration`,
`push_registration`, `group_push_debug_info`. Platforms are `Apns` and `Fcm` only
(`mdk: crates/marmot-app/src/notifications.rs:107-151`). It shares only while the account's `native_push_enabled` is set
(`mdk: crates/marmot-app/src/client/push.rs:240`). It sends a wake **only for a chat message, a poll and a thread
message** (`event_wakes_members`, `client/push.rs:1239-1262`): "Nothing else does."

### iPhone

| Step | What White Noise does | Source (`ios:`) |
| --- | --- | --- |
| Permission and token | `requestAuthorization([.alert, .badge, .sound])`, then `registerForRemoteNotifications()`; the token comes to the app delegate, is kept in memory as lowercase hex | `whitenoise-ios/Core/AppNotifications.swift:140-183`, `:263-267`, `:743-748` |
| Registration | `upsertPushRegistration(accountRef, platform: .apns, rawToken, serverPubkeyHex, relayHint)` for every account whose Native Push is on | `whitenoise-ios/Core/NotificationCoordinator.swift:572-623` |
| Server key, relay | Build settings per flavour, read from the Info.plist; a key that is not 64 hex characters means "no push". The hint must be one of the app's seed relays, else the first of them | `Config/Production.xcconfig:18`, `Config/Shared.xcconfig:14`, `Shared/AppContainerConfig.swift:121-146`, `NotificationCoordinator.swift:56-69` |
| Sandbox or production | The entitlement `aps-environment` follows the build configuration; staging and production are two bundle ids with two server keys | `whitenoise-ios/whitenoise-ios.entitlements:5-6`, `AGENTS.md:419` |
| When | On a token, on coming to the front, on switching account, after an account left; never while a sign-out runs. A new identity gets local notifications and Native Push on by default, if the user allows notifications | `NotificationCoordinator.swift:142-154`, `:533-558`; `AGENTS.md:420-422` |
| Taking it back | Sign-out and wipe clear the registration and turn Native Push off first, and remember to restore it if the exit fails. Turning the switch off flips the choice, then clears, and flips back if clearing fails | `whitenoise-ios/Core/AppState.swift:1078-1081`, `Core/NativePushRestoreIntents.swift`, `AGENTS.md:421` |
| What the server sends | A visible, content-free alert that an extension may replace: "APNS payloads must stay generic", no ids, names or text; it targets the app's bundle id. The repository holds no payload file; that it is Transponder's `mutable_alert` follows from the extension rewriting it *(inferred)* | `AGENTS.md:410-415` |
| The extension | Target `NotificationServiceExtension`, 25 lines that forward to `Shared/NotificationServiceWakeCoordinator.swift`. Entitlements: the App Group and the keychain group, nothing else | `NotificationServiceExtension/NotificationService.swift`, `NotificationServiceExtension/NotificationServiceExtension.entitlements` |
| What it does | Opens its own MDK runtime on the App Group's folder with a frozen cursor; `collectNotificationsAfterWake` (MDK fetches and decrypts); reads each account's switch, archived chats, mutes and the preview mode; sets the badge; replaces the alert; closes the runtime | `Shared/NotificationServiceWakeCoordinator.swift:30-40`, `:669-771` |
| Its time | 8 s to collect at most, 250 ms at least, done by itself after 18 s, the badge only with 6 s left | `Shared/NotificationServiceProjection.swift:45-53`, `:166` |
| What is shown | The newest as the alert with sound; more as quiet extra notifications; "N more"; everything muted: generic words without sound. It "cannot suppress an alert that already woke it" | `AGENTS.md:413-417`, `Shared/NotificationContentDecorator.swift:51-78` |
| App and extension | The app closes its runtime in the background and opens it in front. If the app holds the store the extension gets `RuntimeBusy` and delivers the generic words | `AGENTS.md:427`, `Shared/MarmotRuntimeOwnership.swift:19-34`, `NotificationServiceWakeCoordinator.swift:777-780` |
| Silent pushes | None: no `didReceiveRemoteNotification`, no background modes | `whitenoise-ios/Core/AppNotifications.swift:733-756`, `whitenoise-ios/Info.plist` |
| Settings | "Native Push": "Helps notifications arrive when White Noise is closed."; "Native Push setup is incomplete." with "Try Again"; developer rows for the token | `whitenoise-ios/Settings/NotificationSettingsView.swift` |
| Their tests | By hand, on signed builds; a known fault: local notifications off with Native Push on still shows an audible generic banner (waits for mdk#888) | `docs/manual-tests.md:1699-1764` |

### Android

| Step | What White Noise does | Source (`android:`) |
| --- | --- | --- |
| Two ways | "Push notifications" (FCM) or "Local notifications" (a foreground service keeps the relays connected). Push when it can be used, else Local. Without Google Play services the Push choice is not shown, and an account on Push is moved to Local first | `J/state/NativePushDelivery.kt:50-54`, `:109-181`; `J/ui/settings/NotificationsScreen.kt:303-338`; `app/src/main/res/values/strings.xml:1398-1400` |
| Token | Firebase's auto-init is off in the manifest and turned on only while an account uses push; the token is asked for only then | `app/src/main/AndroidManifest.xml:88-92`; `J/state/NotificationDeliveryControllerNativePushSync.kt:107`, `:329-336` |
| Registration | `upsertPushRegistration(account, PushPlatformFfi.FCM, token, serverPubkeyHex, relayHint)` for every signed-in account with push on; skipped when nothing changed | `J/state/NotificationDeliveryControllerNativePushSync.kt:206-224` |
| Server key, relay | `BuildConfig` values from the build's environment; production packaging fails without them; `google-services.json` is not in the repository and the Gradle plugin is applied only when the file is there | `J/notifications/PushServerConfig.kt:30-41`; `app/build.gradle.kts:30-33`, `:1037-1061`; `README.md:377-403` |
| A new token | `onNewToken` stores it and registers again, also when the app's state is not up | `J/notifications/MarmotFirebaseMessagingService.kt:24-53` |
| What the server sends | A data-only FCM message of high priority. The app reads nothing of it: "Push payloads are intentionally empty" | `MarmotFirebaseMessagingService.kt:10-17`, `:55-70` |
| What a push does | Writes down "a wake is owed"; then, in this order: a running app catches up itself; else, for a high-priority push, the foreground service starts once (type `remoteMessaging`, a wake lock of 30 s, one try); else, or if Android refuses the start, a WorkManager job (network needed, expedited from Android 12) | `J/notifications/PushWakeRecoveryCoordinator.kt:24-51`; `J/notifications/NotificationStreamForegroundService.kt:407-416`, `:674-678`; `J/notifications/PushWakeRecoveryScheduler.kt:80-94` |
| Tries | Four, 30 s apart and doubling to 240 s; several pushes become one catch-up | `J/notifications/PushTokenStore.kt:25-27`, `:162-166` |
| Dead process | The service or the job builds the app's state, which starts MDK, catches up (`catchUpAccounts`), and waits up to 10 s for the notifications to be handled. They are shown by the same local presenter as always | `J/state/AppState.kt:3894-3953`, `:7887`; `J/state/PushWakeRecoveryController.kt:314`; `J/notifications/LocalNotificationPresenter.kt:349` |
| Battery | Only reads the phone's policy and opens its settings; asks for no exemption. Their own device matrix: a force-stopped app gets no FCM until opened; Doze delays normal-priority work | `J/notifications/NotificationBatteryPolicy.kt:19-54`; `docs/battery-device-matrix.md:28-41` |
| Manifest | `POST_NOTIFICATIONS`, `FOREGROUND_SERVICE` with `REMOTE_MESSAGING` and `SPECIAL_USE`, `RECEIVE_BOOT_COMPLETED`, `WAKE_LOCK`; Firebase BOM 35.2.0, google-services 4.6.0, play-services-base 18.11.1, WorkManager 2.12.0; no build without Firebase | `app/src/main/AndroidManifest.xml:9-20`; `gradle/libs.versions.toml:34-40` |

### The server: Transponder

A Rust program without a database. It subscribes, live only, to kind 1059 events addressed to its key on the relays in
its configuration, unwraps, decrypts tokens with that same key, and calls Apple and Google
(`transponder: README.md`, `docs/deployment.md:7`).

| | What it sends | Source (`transponder:`) |
| --- | --- | --- |
| APNs | `POST /3/device/<token>` over HTTP/2 with a JWT made from the `.p8` key; topic is the bundle id. `payload_mode`: `silent` (`background`, priority 5, `content-available`), `generic_alert`, or `mutable_alert` (`alert`, priority 10, title and body from the configuration, `mutable-content`) | `src/config.rs:424-459`, `src/push/apns.rs:37-119`, `config/default.toml:139-170` |
| FCM | HTTP v1, `data: {"content_available": "true"}`, `android.priority: "high"`, no `notification` part | `src/push/fcm.rs:600-613` |
| Limits | Replays dropped for 5 minutes by content hash; 240 a minute and 5,000 an hour per token; 600 a minute over all | `config/default.toml:33-102` |
| VoIP | None: the push type is `background` or `alert`, the topic is the bare bundle id | `src/config.rs:439-446` |

### Calls: White Noise has none

Neither app has calls: no CallKit, PushKit, Telecom or WebRTC anywhere in their manifests, entitlements, plists or file
names (`ios: whitenoise-ios/whitenoise-ios.entitlements`, `ios: docs/app-store-permissions.md:18`;
`android: app/src/main/AndroidManifest.xml`, `gradle/libs.versions.toml`). File contents outside this worktree could not be
searched in this run, so this rests on those files and on names. Our own records say the same ("White Noise has no
calls", `docs/calls.md:574`). MDK's push has two platforms, one registration per account and no priority or call field;
Transponder has no VoIP push. **So "a call as White Noise does it" does not exist.** What we can do with the same pieces is
in part 4, cards 9 to 12.

## 2. What we have, and what differs

| Piece | Ours today | Compared with White Noise |
| --- | --- | --- |
| Token and registration rules | `core/crates/domain/src/notify/push/flow.rs` over `plugins/push` (`src-tauri/src/push/device.rs`): register, turn on and off with roll-back, take back before sign-out, restore after a failed exit, on by default for a new account. 64 tests. Behind the Cargo feature `push`, which no build turns on ([push.md](push.md)) | The same rules, translated. Off |
| Server key and relay | `PC_PUSH_SERVER_PUBKEY_HEX`, `PC_PUSH_RELAY_HINT`, read when the Rust code is compiled (`src-tauri/src/push/mod.rs`, checked in `core/crates/domain/src/notify/push/config.rs`). No build script or release doc sets them | The same idea. Our default hint is the first inbox relay, which is `wss://relay.us.whitenoise.chat` (`core/crates/marmot/src/runtime/deployment.rs:10-14`): it must become our own `wss://relay.peoples.chat` |
| iOS push plugin | Permission and token work. It crashed the app by setting the app delegate to nil and back; since #1086 it adds the token callbacks to tao's delegate class before launch and never sets the delegate ([push.md](push.md#before-the-feature-is-switched-on)). No `aps-environment` entitlement | White Noise owns its app delegate (SwiftUI's adaptor), so it has no such trick |
| iPhone notification extension | None (#255, parked). What it has to call exists: `pc_wake_collect` (`src-tauri/include/peoples_chat_wake.h`), with White Noise's budgets and decisions and tests ([notifications.md](notifications.md#the-wake-collector)). Open: review finding F6 (the C function polls MDK without the app's executor), and nobody has run it inside an extension | The whole of White Noise's `Shared/` logic is translated; the target, its entitlements and the proof on a phone are missing |
| App Group, keychain | The store is already in the App Group's container; group names are placeholders, "neither group is registered with Apple yet" (`src-tauri/gen/apple/Config/Shared.xcconfig:8-11`). Whether the extension can read the keys with MDK's keychain defaults is untested *(inferred)* | White Noise registers both and gives the extension both |
| App closes its store in the background | Yes (`core/crates/domain/src/session/lifecycle/`, [runtime.md](runtime.md#ios)); a held store answers `runtimeOwnershipContention` | The same |
| Android push plugin | Token, rotation, auto-init off until needed, capability check (`plugins/push/android`). A push only raises an event for the running app: in a dead process it sets a flag and nothing more *(inferred from `PushEvents.kt:37-41`)* | White Noise's coordinator, one-shot service and WorkManager job are missing |
| Android without the app open | "Keep connected": a foreground service holds the relays (`plugins/background`, #253). A process the service started alone "shows nothing until the app is opened once" (`plugins/background/README.md`) | White Noise's service starts the presenter on the process's own state. Ours is tied to Tauri's page |
| Settings | Local notifications, previews, mentions, Keep connected. No push switch (`src/features/settings/system/NotificationsPage.tsx:6-7`) | "Native Push" on iPhone; "Push notifications / Local notifications" on Android |
| Calls | Ours, not White Noise's: signals of kind 10 inside the chat, a ring of 30 s, signals older than 60 s ring nothing ([calls.md](calls.md)); CallKit and a self-managed ConnectionService with a full-screen incoming call (`plugins/call`). Rings only while the app runs | No counterpart |
| Server | None | Transponder, two instances (staging, production) |
| Test phones | An Android phone and an iPhone are set aside; the iPhone's trust and Developer Mode steps and the paid Apple account are open (#153, https://github.com/peoples-chat/client/issues/153; #61, https://github.com/peoples-chat/client/issues/61) | |

Earlier cards this plan replaces or takes up: #4 (push wake-up on iOS, the go or no-go test), #29 (deploy a test
Transponder), #30 (register and share the token: built as #256), #31 (the extension: the same as #255), #32 (20 messages to
a locked iPhone), #61 (Apple account and push key). Part 4 says which card takes each.

## 3. Running Transponder ourselves

**What it needs** (`transponder: docs/deployment.md`, `config/default.toml`):

| | |
| --- | --- |
| A host | Any Linux machine we control. For a test: 1 vCPU, 1 GB. Small production: 2 vCPU, 2 GB, 20 GB disk (`docs/deployment.md:14-19`). No database, nothing to keep but its configuration and keys |
| Network | **No inbound port** (only SSH for us). Outbound 443 to the relays, `api.push.apple.com` (and `api.sandbox.push.apple.com`), `fcm.googleapis.com`, `oauth2.googleapis.com` (`:47-63`). Health and metrics on `127.0.0.1:8080`, kept private. No domain name, no TLS certificate |
| Its Nostr key | Made on the host: `transponder generate-keys --output secrets/server_private_key` (file mode 0600, or it refuses to start). The public key it prints goes into the app's build. Losing it means every phone must register again with a new build (`:87-91`, `:248`) |
| APNs | An APNs auth key (`.p8`) with its Key ID, the Team ID, the bundle id `dk.alexandra.peoples.chat`, `environment` `sandbox` or `production` (`config/default.toml:139-170`) |
| FCM | A Firebase project's service-account JSON (`:172-180`) |
| Relays | The list it listens on. It must contain the relay the app gives as hint. It hears only what arrives while it is connected: a trigger sent while it is down is lost, and the message waits for the next one or for the app being opened |
| How it runs | One binary under systemd (an example unit is in its repository), or Docker. The Docker build needs a login at `dhi.io`; the plain binary needs Rust 1.95 and nothing else (`docs/deployment.md:113-181`) |

One instance serves one bundle id, one Firebase project and one APNs environment. A build installed from Xcode gets
sandbox tokens; TestFlight and the App Store get production tokens *(to check)*. White Noise runs two instances with two
keys for that. We start with one.

**The smallest setup**

1. One small Linux VM (or the machine that already runs `relay.peoples.chat`, if that is ours to use), Transponder built
   from the pinned commit above, under systemd, health on localhost.
2. `[relays] clearnet = ["wss://relay.peoples.chat"]`, and the app built with `PC_PUSH_RELAY_HINT=wss://relay.peoples.chat`.
   The relay must take kind 1059 events from keys it has never seen. White Noise's relays "accept only the event kinds
   White Noise needs" ([device-linking-protocol.md](device-linking-protocol.md)); they do take 1059, but our push should not
   hang on somebody else's relay.
3. `[apns] payload_mode = "mutable_alert"`, `alert_title = "peoples.chat"`, `alert_body = "New encrypted message"`: the
   words our extension's fallback already uses ([notifications.md](notifications.md)), so a push the extension could not
   improve reads the same. `environment = "sandbox"` while we test with development builds.
4. `[fcm] enabled = true` with the service account.
5. Later, for a release: a second instance (or the same one switched) with `environment = "production"` and its own key.

**Cost.** The VM: a few euros a month at any European host *(to check; this run could not look prices up)*. Apple
Developer Program: 99 USD a year, needed for any iPhone build that lasts anyway (#61). Firebase Cloud Messaging: free.
Transponder: MIT, free. Our time: the server has no state, so upkeep is updates and watching `/ready`.

**What the operator, Apple and Google see.** We, as operator, see device tokens in memory while sending, and which tokens
were woken together; never accounts, chats or text (`transponder: README.md:26-27`, spec `:745-757`). Apple and Google see
that the app on a device got an empty push at a time; nothing else. The relays see a sealed event to the server's key
from a throw-away key.

**Other options, against "no outside services"**

The decision is recorded as "Needs an outside service, out of scope for now: signing keys and store accounts, push
server and keys, TURN, GIF search" ([scope.md](scope.md)); the wording "no outside services, 2026-12-02" itself is not in the
repository.

| Option | Fits? |
| --- | --- |
| **Transponder on our host, APNs and FCM behind it** (this plan) | The server is ours. Apple's and Google's push services are outside services and cannot be replaced: see the next two rows. They carry no content |
| iPhone without APNs | Not possible. iOS starts nothing of a closed app for the network except through APNs. Background refresh runs when iOS likes, often hours later, and not at all for a swiped-away app *(to check)* |
| Android without FCM: "Keep connected" | Built (#253), and White Noise's own fallback. No outside service at all. Costs a permanent notification and battery, and some makers' phones kill it. It stays as the choice for phones without Google Play, and for people who refuse Google |
| Android with UnifiedPush or a self-hosted ntfy | Not as White Noise does it: the spec knows APNs and FCM only (`0x01`, `0x02`), MDK and Transponder likewise. It would be our own protocol change, and it still needs a permanent connection held by another app |
| White Noise's Transponder | Not possible: a server can only wake the app whose Apple and Google credentials it holds (spec `:41-44`) |
| A hosted push company | An outside service that would see our tokens; no gain over Transponder |

So the honest answer: **with Transponder on our own host, the only outside parties are Apple and Google, and for a
closed iPhone app there is no other way.** That is decision 1 in part 5.

## 4. The cards

In order. Each is S or M. "Lab" means the factory's test phones (#153, https://github.com/peoples-chat/client/issues/153), which workers may not touch: a
lab proof is run by the foreman or Brian with the build the card produced, and its result goes into the card. Cards 1 to
5 need nothing from Brian. From card 6 on, part 5 must be there.

| # | Card | Size | Needs | Proof |
| --- | --- | --- | --- | --- |
| 1 | **iOS push plugin: no more app-delegate reset.** `plugins/push/ios/Sources/RemoteNotificationCallbacks.swift` gets the two token callbacks without setting `UIApplication.shared.delegate`, as [push.md](push.md#before-the-feature-is-switched-on) points 1 and 2 ask | S | | Simulator, newest iOS and the oldest we support, built with `--features push`: create an account, type in its name field, in search and in settings, background and back, ten times, no crash. No phone needed |
| 2 | **Builds can carry push.** `scripts/build.ts` and `docs/release/` pass `--features push`, `PC_PUSH_SERVER_PUBKEY_HEX` and `PC_PUSH_RELAY_HINT` when they are set, and fail a release build that has one without the other. The default hint becomes `wss://relay.peoples.chat`. iOS: `aps-environment` in `project.yml` by configuration (`development`, `production`). Android: where `google-services.json` goes. The default build stays without push | S | 1 | Tests of the build script's rules; `src/push-plugin.test.ts` still shows the default build without the plugin; a simulator build with the feature and no key starts, asks for no token and offers no push |
| 3 | **Settings offer push.** iPhone: the "Native Push" switch with White Noise's texts, "Native Push setup is incomplete." and "Try Again", and the developer rows (`ios: whitenoise-ios/Settings/NotificationSettingsView.swift`, `NotificationSettingsViewModel.swift`). Android: "Delivery" with "Push notifications" and "Local notifications", Push hidden without Google Play services, the switch between them confirmed before the old way stops (`android: J/ui/settings/NotificationsScreen.kt`, `J/state/NotificationDeliveryControllerModeSelection.kt`, `J/state/NativePushDelivery.kt`). Shown only in a build with push | M | 2 | Browser tests with the fake back end for every state; screenshots at 390 and 1280, light and dark |
| 4 | **Android: notifications from a process without the page.** What `plugins/background/README.md` lists as missing: a process the service started alone shows notifications (the presenter runs on the process's state, as White Noise's `ensureNotificationRuntimeStarted`, `android: J/state/AppState.kt:3894-3909`) | M | | Rust and Kotlin tests of the rules. Lab: Keep connected on, restart the phone, do not open the app, send a message from the second phone: the notification appears |
| 5 | **Android: a push starts what is needed.** Translate `PushWakeRecoveryCoordinator`, `PushWakeRecoveryScheduler`, `PushWakeRecoveryWorker`, `PushWakeAttemptBudget` and the one-shot start of the service (`remoteMessaging`, 30 s wake lock, four tries from 30 s to 240 s, several pushes one catch-up). New dependency: WorkManager, as White Noise's | M | 4 | Tests of the dispatch decision (owner, service, job, refused start, used-up tries) as White Noise's `PushWakeRecoveryCoordinatorTest`. Lab proof comes with card 8 |
| 6 | **A Transponder for tests.** A folder `packaging/push-server/` with our `config.toml`, the systemd unit, a runbook `docs/push-server.md` (install, keys in place, update, what to back up, how to read `/ready` and the metrics) and the pinned commit; then the foreman installs it on the host. Takes up #29 | S | Brian 2 to 6 | `/ready` answers 200 on the host (a relay is connected and a provider is configured). The public key is written into the card for card 2's build |
| 7 | **The iPhone notification extension** (this is #255, taken out of "not now", with F6). A target in `project.yml` that survives regenerating the project, linking the Rust static library; `NotificationService.swift` calls `pc_wake_collect` and applies the `WakeReport` (primary, additional, quiet, badge, fallback); `serviceExtensionTimeWillExpire` delivers what is ready. Translate `ios: NotificationServiceExtension/NotificationService.swift`, `Shared/NotificationServiceWakeCoordinator.swift`, `Shared/NotificationContentDecorator.swift`. Takes up #31 | M | 1, 2 | Simulator: `xcrun simctl push` with a payload like the server's (`mutable-content`, the generic words), app closed, two accounts over a local relay: the notification names the sender and the text; with the relay stopped it shows the generic words. Output and screenshots in the card. Lab proof is card 8 |
| 8 | **Proof: a message wakes both phones.** With cards 1 to 7 in one signed build and the test server: iPhone locked, app swiped away; Android app swiped away, and once in Doze (`adb shell dumpsys deviceidle force-idle`). 20 messages each from the other phone. Takes up #4 and #32 | S | 3, 5, 6, 7, Brian 7 | Recorded per phone: how many of 20 arrived, the time from send to notification, what the notification said, Transponder's counters before and after. Pass: all 20 on each, the text shown when previews are on. Also: turn Native Push off, send again, nothing arrives; sign out, send again, nothing arrives |
| 9 | **A call wakes the other phone: the sender's side.** MDK sends a wake only for chat, poll and thread messages (`mdk: crates/marmot-app/src/client/push.rs:1239-1262`), and the function that sends one is not public (`:985-1023`). Our `call.invite` is a custom event of kind 10 (`core/crates/domain/src/calls/mod.rs`). First check the same in `v0.19.0`; then ask MDK for a way to send the group's wake with a custom event, and take the release that has it. No fork | S | Brian 9 | A Rust test with two clients and a local relay standing in for the server: an invite publishes one kind 1059 event to the server's key; no other call signal does |
| 10 | **Android: a closed app rings.** After a push's catch-up, the calls of every account are followed in the process without the page (they already are "from their start", `plugins/call/README.md`), so a `call.invite` still inside its 30 s reaches Telecom and the full-screen incoming call. An invite past its time shows "Missed call" | M | 5, 9 | Lab: app swiped away, phone locked, the second phone calls: it rings, Answer opens the call and both hear each other; ten calls, the time from Call to ringing for each. Once in Doze |
| 11 | **iPhone: the extension hands a call to the app.** The wake collector also reports a live `call.invite` (who, voice or video, `call_id`, what is left of its 30 s). The extension then calls `CXProvider.reportNewIncomingVoIPPushPayload`, which starts the app as a VoIP push would; `plugins/call` gets a `PKPushRegistry` and reports the call to CallKit at once, before the store is open, and the call machine joins it after the catch-up. Needs the `voip` background mode and, for the extension, the entitlement `com.apple.developer.usernotifications.filtering` *(to check: Apple's documentation, read before starting)*. No VoIP token is sent to anyone, and the server stays as it is | M | 7, 9, Brian 8 | Simulator as far as it goes (the collector's report; the app's handling of the payload, fed by a test). Lab: iPhone locked, app swiped away, the second phone calls: CallKit's screen rings, Answer connects; ten calls with times |
| 12 | **iPhone, until Apple grants the entitlement: a call as a notification.** The extension shows "Incoming call" from the caller with a ringtone sound and the time-sensitive level; a tap opens the app, which takes the call if it still rings; otherwise "Missed call" | S | 7, 9 | Simulator with `xcrun simctl push` and an invite on the local relay. Lab: the same call as card 11, tapped within 30 s, connects |
| 13 | **Proof: calls, and the ring time.** Cards 10 to 12 on both phones, both directions, on Wi-Fi and on mobile data. If the time from Call to ringing leaves too little of the 30 s, this card says by how much; changing the ring time is a product decision and is asked then | S | 10, 11 or 12 | The table of times in the card; pass or fail per direction |
| 14 | **Release.** A production server (or the test one switched to `production` with a new key), the release builds with its key, [push.md](push.md), `plugins/push/README.md`, `CHANGELOG.md` and the known limits updated, the per-chat push debug view if a tester needs it (`ios: whitenoise-ios/Group/GroupPushDebugPresentation.swift`) | S | 8, 13 | A TestFlight or signed build and a release APK pass card 8's test once more against the production server |

Not cards: the token registration and its rules (#256, built), asking for permission (#920, built), the wake collector's
decisions (built), reply and mark-as-read on notifications (built in `plugins/notify`).

Known limits that stay, as in White Noise: an iPhone alert cannot be taken back once it woke the extension, so an account
with local notifications off and Native Push on still gets the generic banner; a force-stopped Android app gets nothing
until opened; a member who left a chat can still wake a phone until its token changes; a trigger sent while the server is
down is lost.

## 5. What Brian must provide

Nothing below was created by this card.

| # | What | Where it goes |
| --- | --- | --- |
| 1 | **A decision:** are Apple's and Google's push services acceptable as the only outside services, with our own server in front (part 3)? Without APNs a closed iPhone app cannot be woken at all. If no: Android stays on "Keep connected", iPhone gets nothing while closed, and cards 6 to 14 are dropped | A comment on this card |
| 2 | **Apple Developer Program** membership (99 USD a year), and in it: the app id `dk.alexandra.peoples.chat` with the Push Notifications capability; a second app id for the extension (`dk.alexandra.peoples.chat.NotificationService`); the App Group `group.dk.alexandra.peoples.chat` on both; the keychain group. This is #61 | The Team ID goes into the signing configuration (yours and the foreman's; workers never touch it) and into the server's `[apns] team_id` |
| 3 | **An APNs auth key** (`.p8`) of that team, and its Key ID | Only on the push server: `/etc/transponder/credentials/AuthKey_<KeyID>.p8`, mode 0600; `[apns] key_id`. Never in the repository or in a build |
| 4 | **A Firebase project** with an Android app `dk.alexandra.peoples.chat` | `google-services.json`: on the build machine in `src-tauri/gen/android/app/` (not committed) and as a CI secret. A **service-account key** (JSON) that may send messages: only on the server, `/etc/transponder/credentials/service-account.json` |
| 5 | **A host**: a small Linux VM (1 vCPU, 1 GB is enough to start) with SSH for the foreman, and who looks after it. Or the word that the machine of `relay.peoples.chat` may run it | Its address goes to the foreman only. No DNS name needed |
| 6 | **The relay:** is `wss://relay.peoples.chat` ours, and does it take kind 1059 events from unknown keys? | `[relays] clearnet` on the server; `PC_PUSH_RELAY_HINT` in the build |
| 7 | **The test phones ready:** the iPhone trusted by the Mac and in Developer Mode, the Android phone plugged in (the open steps of #153), and signed builds possible (item 2) | The lab beside the factory Mac, as #153 says |
| 8 | **For calls on iPhone:** a request to Apple for the entitlement `com.apple.developer.usernotifications.filtering` on the extension's app id (a form on Apple's developer site; it takes days) *(to check before asking)*. Without it card 12 is what an iPhone gets | The extension's entitlements, by the foreman |
| 9 | **For calls: a yes** to asking the MDK maintainers for a way to send a wake with a custom event (card 9), and to waiting for that release | A comment on this card |

Not needed from Brian: Transponder's own key (made on the host by the install, its public half goes into the build as
`PC_PUSH_SERVER_PUBKEY_HEX`), a domain, a certificate, any account at White Noise.

## Proposed cards

Ready to be created, in this order. Areas and sizes as the factory writes them.

1. **iOS push plugin: get the token callbacks without resetting the app delegate.** mobile, S. Proof: simulator, ten runs, newest and oldest iOS.
2. **Builds can carry push: feature, server key, relay hint, `aps-environment`, `google-services.json`.** infra, S; needs 1.
3. **Settings offer push: Native Push on iPhone, Push or Local on Android.** frontend, M; needs 2.
4. **Android: show notifications from a process without the page.** mobile, M.
5. **Android: a push starts the service or a job, with White Noise's tries and budget.** mobile, M; needs 4.
6. **A Transponder for tests: configuration, unit, runbook, install.** infra, S; needs Brian 2 to 6. Replaces #29.
7. **#255, taken up again: the iPhone notification extension, with F6.** mobile, M; needs 1, 2. Replaces #31.
8. **Proof: 20 messages wake a locked iPhone and a closed Android app.** foreman, S; needs 3, 5, 6, 7 and Brian 7. Replaces #4 and #32.
9. **Calls: an invite sends a wake (MDK).** core, S; needs Brian 9.
10. **Android: a closed app rings for a call.** mobile, M; needs 5, 9.
11. **iPhone: the extension hands a call to CallKit.** mobile, M; needs 7, 9 and Brian 8.
12. **iPhone: a call as a notification, until the entitlement is there.** mobile, S; needs 7, 9.
13. **Proof: calls ring closed phones, with times.** foreman, S; needs 10 and 11 or 12.
14. **Release with push: production server, builds, docs.** foreman, S; needs 8, 13.

For Brian, not for workers: #61 (Apple account and push key) and #153 (the phones) stay as they are and are items 2, 3
and 7 of part 5; a new human card for the Firebase project (item 4) and one for the host (item 5).
