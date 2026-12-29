# Where every Rust file goes

Part of the [core library spec](README.md). The left column is a path under `src-tauri/src/` at `b31aea7e`; the right
column is where it is at the end of phase 2. Phase 1 makes the moves; phase 2 empties `commands/` and thins the shell.

Rules for every move:

- A file's tests move with it: `x_tests.rs` beside `x.rs`, `command_tests.rs` beside the commands it tests (in the core: `api/<area>_tests.rs`).
- A file keeps its header: the SPDX line and the line that names its White Noise source.
- A file that names Tauri and has rules is split: the rules go to the crate named here, the Tauri part stays in the
  shell or goes to `pc-tauri`. The table says "split" and how.
- The crate's rules of what it may name are in [README.md](README.md#42-crates). Where a file breaks them today, the
  table says what is cut.
- What the compiler fills in means the new crate after a move: `env!("CARGO_PKG_VERSION")`, `CARGO_CRATE_NAME`,
  `CARGO_MANIFEST_DIR`, `module_path!()`, a path in `include_str!`. Search the files for them before they move, and
  give the value from the app where it is the app's. A test that moves with the file and reads the same macro still
  passes: the updater said the core crate's version for one commit of P1.9d that way.

How the split of `radio/`, `calls/`, `linking/` and `media/` was found: from each file's `use crate::…` lines and the
outside crates it names, tests left out. A file that names no other module of ours and no MDK crate is a leaf.

## pc-wire

`core/crates/wire/src/`

| From | To | Notes |
| --- | --- | --- |
| `ipc.rs`: `U64Text`, `redact!`, `saturating_u32` | `lib.rs` | The rest of `ipc.rs` converts MDK's types and goes to `pc-marmot` |
| `radio/pairing.rs`: `RadioPairingProblem` | `problems.rs` | Done in P1.7a. `error.rs` carries it in `CommandError`; the radio names it again from here |
| `radio/channels.rs`: `RadioChannelProblem` | `problems.rs` | the same, done in P1.7a |
| `calls/machine.rs`: `CallProblem` | `problems.rs` | the same, for `pc-calls`, done in P1.7a |

## pc-rules

`core/crates/rules/src/`. New code for the most part: it is where the rules of [inventory.md](inventory.md) land that
have no I/O. In phase 1 it takes what Rust has more than once:

| From | To | Notes |
| --- | --- | --- |
| `notify/sanitize.rs` | `text.rs` | Done in P1.6, whole. The app names it `notify::sanitize` |
| `link_previews/text.rs` | `preview_text.rs` | Done in P1.6, whole, with `display_host`. The app names it `link_previews::text` |
| `people/address.rs` | `address.rs`, `hosts.rs` | Done in P1.6. The tables of hosts that are not public are `hosts.rs` |
| the tables of characters, three times in those files | `chars.rs` | Done in P1.6: one definition each |
| `notify/shared.rs`: `is_location`, `shared_contact` | `content.rs` | Done in P1.6, whole. What a text message is besides text. `is_giphy_envelope` is still in `text.rs` and `gif_url` in `media/giphy.rs`: they join it when `media/giphy.rs` moves. Phase 4 adds the view model's `content` on top |
| `preview_text.rs`: `display_host`; `desktop/links.rs`: the app's schemes and the longest link | `links.rs` | `desktop/links.rs` done in P2.6a, whole. Phase 4 adds the allow-list and the IDN warning from the front end |
| `push/config.rs`: `normalized_relay`; `people/refresh.rs`: `MAX_RELAYS` | `relays.rs` | Phase 4 adds the front end's relay rules |
| `conversation/markdown.rs` | `markdown.rs` | Done in P1.6, behind the feature `markdown`. It parses and bounds; it names `marmot-markdown` only. `markdown_content_tokens` stays with the conversation: it asks `cgka-traits` what a chat message is |
| `desktop/save.rs`: `sanitized_file_name_if_usable` | `files.rs` | Done in P2.6a, with the other names of a saved file. `key_export/file.rs` uses it |
| `search/mod.rs` (in `pc-domain` since P1.9c): `fold`, `matches` | `search.rs` | the folding a query and a text share |
| `ids.rs`: `endpoints`, and the parsing of hex that needs no MDK type | `ids.rs` | `normalize_member_ref` names `nostr` for NIP-19, which this crate may |
| new | `limits.rs` | Every number the front end also needs, in one value ([README.md](README.md#46-what-the-front-end-sees), C6) |

## pc-meshcore

`core/crates/meshcore/src/`, with `fuzz/` and `presets.json`.

| From | To | Notes |
| --- | --- | --- |
| `radio/mod.rs` | `lib.rs` | The trait `Radio`, `Mesh`, `RadioError` |
| `radio/meshcore.rs`, `ble.rs`, `cable.rs`, `ports.rs` | the same names | The links. `BleCentral`, `UsbHost`, `RadioPorts` are implemented by the shell |
| `radio/format.rs` | `format.rs` | Names `cgka_traits::app_event` for the event id a packet rebuilds: allowed |
| `radio/airtime.rs`, `keys.rs`, `reach.rs`, `record.rs`, `radio_log.rs`, `settings.rs` | the same names | No module of ours named. `radio_log::install` is given the app's module names, whose `log` calls it bridges besides the crate's own |
| `radio/background.rs` | `pc-domain`'s `radio/` | Done in P1.9a, with `path.rs`, whose `Carrying` it names. Its one static is the app's until `Core` has it (D7) |
| `radio/apply.rs`, `channels.rs`, `inbox.rs`, `pairing.rs`, `path.rs` | `pc-domain/radio/`, done in P1.9a | Each names the store or the records of an account: `path.rs` holds `RadioRecords`, the three files beside it are its children, and `inbox.rs` reads the store. They stayed in the app's `radio` module at P1.2 and move with it in P1.9. Cutting them with a trait, as `records.rs` has `ChatState`, is a change of design and not a move |
| `radio/mock.rs` | stays | The kit names it `radio` (see pc-testkit) |
| `radio/fake_state.rs` | `pc-domain`'s `radio/` | Done in P1.9a. It implements `ChatState` of `records.rs` |
| `src/features/radio/presets.json` (the front end's tree) | `presets.json` | `radio/settings.rs` reads it with `include_str!("../../../src/features/radio/presets.json")` today. The front end gets the countries from a command (inventory S-24) |
| `core/crates/meshcore/fuzz/` | `fuzz/` | The target `radio_packet` and its seeds. `radio/format.rs` names the seeds' folder in a test |
| `fake-radio/` | `core/crates/fake-radio/` | Done in P1.2b. The package keeps its name |
| `src-tauri/examples/verify_radio/` | `pc-domain`'s `examples/verify_radio/` | Done in P1.9f, and not in this crate as first planned: the lab run sends through MDK with two clients of `pc-testkit` and the radio path of `pc-domain`, which this crate may not name. `npm run verify:radio` says `-p pc-domain`. `search_timing.rs` went with it |

Stays out of this crate, in `pc-domain/radio/`: `store.rs` (names `marmot_account` for the account's home),
`records.rs` (MDK), `scope.rs`, `overlay.rs`, `view.rs`, `settings_view.rs`, `notice.rs`.

## pc-calls

`core/crates/calls/src/`. The feature `calls-media` moves here; the shell's feature of that name turns it on.

| From | To | Notes |
| --- | --- | --- |
| `calls/signal.rs`, `machine.rs`, `sdp.rs`, `line.rs`, `missed.rs` | the same names | The protocol and the state machine. `missed.rs` and `system.rs` take `Call`, `CallList`, `CallState`, `CallDirection`, `MediaState` from `calls/mod.rs`: those types come along into `lib.rs` |
| `calls/media.rs`, `engine_start.rs`, `video.rs` | the same names | The engine's traits |
| `calls/webrtc.rs`, `screen.rs`, `screen_mac.rs`, `android.rs` | the same names | libwebrtc. `webrtc.rs` and `screen_mac.rs` start threads with the app's stack size: `STACK_SIZE` in `lib.rs` is the same number as `executor::STACK_SIZE`, held by a test in the app, until the core's builder passes it in (P2.1). `android.rs` has a JNI function: see "What stays in the shell" |
| `calls/system.rs` | `system.rs` | Not in P1.3: it used the types of `tauri_plugin_call` (`AudioRoute`, `EndReason`, `Report`, `SystemEvent`). Since P2.6d they are defined in the core (`ports/call_screen.rs`) and the shell converts. What carried the rules out (`plugins/call.rs`) is `phone.rs` beside it, over the port `PhoneCallScreen` |
| `calls/fake_media.rs` | stays | `pc-calls`' own unit tests use it. The kit names it `calls` (see pc-testkit) |
| `src-tauri/tests/call_media.rs`, `call_media_webrtc.rs` | `pc-domain`'s `tests/` (P1.9) | They run two clients over a relay, which needs MDK: not this crate's. `scripts/test-calls-media.ts` names them. Done in P1.9e. For `call_media_webrtc.rs`, and for every test of the crate that makes the real engine, `pc-domain` has a feature `calls-media` of its own, which the app's turns on, and a `build.rs` that gives its tests `-ObjC` on a Mac, as `pc-calls` has for its own |
| `src-tauri/tests/ssl_symbols.rs` | stays | It checks the app's link; `src-tauri/build.rs` gives it the engine's path |

Stays out, in `pc-domain/calls/`: `mod.rs` (signals over MDK), `history.rs` (MDK), `notice.rs`.
`src-tauri/build.rs` keeps the link arguments for libwebrtc (`-ObjC`, the renamed engine): they belong to the final
program.

## pc-linking

`core/crates/linking/src/`

| From | To | Notes |
| --- | --- | --- |
| `linking/mod.rs`, `frame.rs`, `wire.rs`, `qr.rs`, `limits.rs`, `schedule.rs` | the same names | |
| `linking/flow_a.rs`, `flow_b.rs`, `session.rs` | the same names | `session.rs` has its own relay client (`nostr-sdk`, `transport-nostr-adapter`): allowed |

Stays out, in `pc-domain/identity/linking/`: `device.rs` (2,062 lines: accounts, the scope, the runtime, a Tauri
event).

## pc-media

`core/crates/media/src/`

| From | To | Notes |
| --- | --- | --- |
| `media/write/kinds.rs`, `quality.rs`, `thumbhash.rs`, `waveform.rs`, `video_dim.rs` | the same names | |
| `media/write/prepare.rs` | `prepare.rs` | Uses `ipc` for `U64Text` only |
| `media/write/limits.rs` | `limits.rs` | Its one number from `marmot_app` (the largest send) is written out; the app's test `the_largest_send_is_mdks` holds it to MDK's |
| `media/write/shrink.rs` | `shrink.rs` | Split, with the port `VideoShrinker` (P2.2): the trait and its rules here; the Tauri call goes with `shrink_apple.rs` to the shell. Until then it stays in the app |
| `calls/video.rs` shares nothing with it | | stays in `pc-calls` |

Stays out, in `pc-domain/media/`: `chosen.rs`, `flow.rs`, `outbox.rs`, `uploads.rs`, all of `read/`, `giphy.rs`.

## pc-marmot

`core/crates/marmot/src/`

| From | To | Notes |
| --- | --- | --- |
| `runtime/owner.rs`, `host.rs`, `lease.rs`, `config.rs`, `error.rs`, `storage_root.rs`, `legacy_id.rs`, `development.rs`, `development_secrets.rs` | `runtime/` | Done in P1.7b, with their tests. `storage_root.rs` names `objc2_foundation` for the app group's folder: the folder is given by the shell. The test that a start makes no keychain call uses the app's accounts and scope and is the app's `runtime/keychain_tests.rs` until the accounts move (P1.9) |
| `runtime/deployment.rs` | `runtime/deployment.rs` | Done in P1.7b. `MediaServer`, which it named from `network`, is defined here now. That every rendezvous relay fits a code is a test of the app's `linking/relays_tests.rs`. `scripts/build.ts` and four tests of `src/` read this file by path |
| `runtime/state.rs` | `runtime/state.rs` | Done in P1.7b. Split: `RuntimeStateChanged` was a Tauri event in the app's `runtime/state.rs`; since P2.3b it is a plain type in `pc-domain`'s `session/app.rs`, told by the core |
| `runtime/testing.rs` | stays | Behind the feature `test-support`: the crate's own unit tests use it. The kit names it `runtime` |
| `subscriptions/registry.rs`, `source.rs`, `cursor.rs` | `subscriptions/` | Done in P1.7b, with their tests. `source.rs` also has the `SubscriptionSource`s of MDK's relay liveness and account setup, which were in `network/mod.rs` and `onboarding/mod.rs`, and `blocks.rs` (from `safety/`) that of the block list: only the crate that defines the trait may give it to MDK's types |
| `subscriptions/message.rs` | `subscriptions/message.rs` | Done in P1.7b. Split: `SubscriptionChannel` and its `CommandArg` are the app's `subscriptions/channel.rs` and go to `pc-tauri`; `MessageSink` stays and becomes the door's `Sink<T>` |
| `subscriptions/testing.rs` | stays | Behind the feature `test-support`, as `runtime/testing.rs`. The kit names it `subscriptions` |
| `error.rs`, `error_tests.rs` | `error.rs` | Done in P1.7a. `CommandError` and MDK's table of errors. The three problem enums come from `pc-wire` |
| `ids.rs` | `ids.rs` | Done in P1.7a, whole. What names `cgka_traits::GroupId` and `marmot_app` |
| `ipc.rs`: `SelfMembership`, `MessageTag`, `TimelineMessageQuery` and their conversions | `wire.rs` | Done in P1.7a. The app names it `ipc` |
| `executor.rs` | `executor.rs` | Done in P1.7b: the Tokio runtime with the stack MDK needs. Handing it to Tauri (`install`), the thread for what is not asynchronous and the tests about the app's start stay in the shell |

## pc-domain

`core/crates/domain/src/`. Everything else that is not the shell's. The groups are those of
[README.md](README.md#43-folders); P1.9 moves one group in each pull request.

| From | To | Cut on the way |
| --- | --- | --- |
| `scope/account.rs`, `session.rs` | `session/account.rs`, `active.rs` | Done in P1.9d. `session.rs` has another name, as a module may not have its folder's. What `scope/mod.rs` started (`launch`, `page_replaced`) is in the app's `launch.rs` since P2.0b and becomes `Core::start` and `Core::page_replaced` |
| `commands/subscriptions.rs`: `AccountScopeInfo` | `session/account.rs` | Done: in `scope/account.rs` since P2.0a, so that `accounts/` and `onboarding/` no longer name `commands`, and moved with it in P1.9d |
| `accounts/` | `identity/accounts/` | Done in P1.9d. The turn of the tests with a runtime (`TURN`) is `accounts::testing`, behind `test-support`. Its events and its `launch` were cut in P2.0b |
| `onboarding/mod.rs`, `types.rs`, `protected_key.rs` | `identity/onboarding/` | Done in P1.9d. `clipboard.rs` (AppKit, UIKit) stays in the shell, later behind `Pasteboard` |
| `nip46/` | `identity/nip46/` | Done in P1.9d; `launch` was cut in P2.0b. The state `RemoteSigners` becomes a field of `Core` (P2.1) |
| `key_export/mod.rs`, `file.rs` | `identity/key_export/` | Done with `DesktopShell` (P2.2i): the save panel is the port's, the share sheet `Picker`'s. `clipboard.rs` (`arboard`) stays in the shell behind `Pasteboard` |
| `devices/` | `identity/devices/` | Done in P1.9d; the events of `events.rs` and `launch` were cut in P2.0b |
| `linking/device.rs` | `identity/linking/device.rs` | `CodeLinkChanged`; 32 Tauri lines, the most of any domain file |
| `chats/` | `chats/list/` | Done in P1.9a. `command_tests.rs` stayed with the commands and is `api/chats_tests.rs` since P2.4h. The conversion of a `StickerRef` to MDK's, which was in `stickers/mod.rs`, is beside the type |
| `groups/`, `groups/lifecycle/` | `chats/groups/` | Done in P1.9d; the events of `lifecycle/events.rs` and `launch` were cut in P2.0b |
| `invites/` | `chats/invites/` | Done in P1.9d; `InviteJoined` and `launch` were cut in P2.0b |
| `people/` | `chats/people/` | Done in P1.9d. `serve_avatar` is the app's `schemes.rs` since P2.0b (D5); `reqwest` moved with it and goes behind the port `Fetch` (P2.2). The answers its tests fetch are `people::testing`, behind `test-support` |
| `safety/` | `chats/safety/` | Done in P1.9d |
| `conversation/window.rs`, `timeline.rs`, `cache.rs`, `media.rs`, `markdown.rs`, `mod.rs` | `conversation/`, the same names | Done in P1.9d. They stay directly in `conversation/`: a folder `window/` with a `window.rs` in it gains nothing. `markdown.rs` is what stayed when the parsing went to `pc-rules`. `threads_tests.rs` tests commands and stays with them |
| `messages/` | `conversation/messages/` | Done in P1.9d |
| `mutations/` | `conversation/mutations/` | Done in P1.9d; `MessagesExpired` and `sweep::launch` were cut in P2.0b |
| `polls/`, `forward/` | `conversation/polls/`, `forward/` | Done in P1.9d |
| `search/` | `conversation/search/` | Done in P1.9c. `command_tests.rs` stayed with the commands and is `api/search_tests.rs` since P2.4h |
| `link_previews/` | `conversation/link_previews/` | Done in P1.9d; `launch` was cut in P2.0b. `reqwest` moved with it and goes behind `Fetch` (P2.2) |
| `stickers/`, `emoji/` | `conversation/stickers/`, `emoji/` | Done in P1.9d. `stickers::pictures::serve` is the app's `schemes.rs` since P2.0b (D5) |
| `media/read/` | `media/read/` | Done in P1.9d. `serve.rs` followed in P2.5 (D5), without Tauri's side of the scheme, which is the shell's `schemes.rs`; its test of the page's content policy reads `tauri.conf.json` and is there too. `handoff.rs` named `objc2_foundation` for the protection of a copy on a locked iPhone: `handoff::open` is given it, and it is the shell's `media/read/protection.rs`, later a method of `Picker`. The events and `policy::launch` went in P2.0b |
| `media/write/chosen.rs`, `flow.rs`, `outbox.rs`, `uploads.rs`, `limits.rs`; `media/giphy.rs` | `media/write/`, `media/giphy.rs` | Done in P1.9d. `shrink.rs` moved too: the trait `VideoShrinker`, and a fake encoder behind `test-support`; `shrink_apple.rs` stays in the shell. `flow.rs` named `plugins::share::PickedFiles`; since P2.0a it is given where the picker keeps the copy a handle names, and the state stays beside the share plugin until `Picker` (P2.2); `OutgoingMediaChanged` |
| `storage/` | `media/storage/` | Done in P1.9d |
| `radio/store.rs`, `records.rs`, `overlay.rs`, `view.rs`, `settings_view.rs`, and `apply.rs`, `channels.rs`, `inbox.rs`, `pairing.rs`, `path.rs`, `background.rs`, `fake_state.rs`, with their tests | `radio/` | Done in P1.9a. `fake_state.rs` is behind the feature `test-support`. The app's `install_radio_log` adds the app's modules to the crate's |
| `radio/scope.rs` | `radio/scope.rs` | Done in P1.9d: it names the scope, the connectivity and `notice.rs`, and moved with the scope |
| `radio/notice.rs` | `radio/notice.rs` | Done in P1.9d. Since P2.0b the app's `launch.rs` gives it `desktop::radio_text` (since P2.2i the core's `notify::desktop_follow::radio_text`) or `plugins::notify::radio_text`. Since P2.2l the core chooses (`notify/notices.rs`), and the phone's is `notify::local::radio_text` |
| `calls/mod.rs`, `history.rs` | `calls/` | Done in P1.9d. `system.rs` and `android.rs` stay in the shell. The engine's feature `calls-media` is chosen by the app, whose manifest names `pc-calls` for that |
| `calls/notice.rs` | `calls/notice.rs` | Done in P1.9d. Since P2.0b the app's `launch.rs` gives it `desktop::missed_call` (since P2.2i the core's `notify::desktop_follow::missed_call`) or `plugins::notify::missed_call`. Since P2.2l the core chooses (`notify/notices.rs`), and the phone's is `notify::local::missed_call` |
| `notify/` without what went to `pc-rules` | `notify/` | Done in P1.9b. `fixtures.rs` is behind the feature `test-support`; `command_tests.rs` stayed with the commands and is `api/notifications_tests.rs` since P2.4h |
| `wake/mod.rs` | `notify/wake/mod.rs`, with its tests | Done in P1.9b. `wake/ffi.rs` stays in the shell |
| `push/flow.rs`, `off.rs`, `calls.rs`, `restore.rs`, `config.rs`, `types.rs`, `wake/mod.rs`, `wake/attempt.rs`, `wake/store.rs` | `notify/push/` | Since P2.2j; `wake/` since P2.6c, with its tests. `flow.rs`, `off.rs` and `types.rs` used the push and notify plugins' types: they are defined in `ports/push.rs`, and the shell converts. The push server's key is read at compile time (`scripts/build.ts`) by the shell (`push/mod.rs`), which gives it to `config.rs` |
| `plugins/notify/presenter.rs`, `actions.rs` | `notify/presenter.rs`, `actions.rs` | Done in P2.6b. They used `tauri_plugin_notify`'s types: defined in `ports/notifier.rs`, and the shell converts (`plugins/notify/convert.rs`) |
| `desktop/notifications.rs` | `notify/desktop.rs` | Done in P2.6a: which notifications a computer shows and where a click goes |
| `plugins/background/supervisor.rs`, `delivery.rs`, `network.rs` | `notify/background/` | Done in P2.2k. `Device` in `delivery.rs` is the port `Background`; `LocalNotifications` is the core's push (`AppPush`) |
| `network/` | `network/` | Done in P1.9d |
| `connectivity/mod.rs`, `recovery.rs` | `network/connectivity/` | Done in P1.9d. `mod.rs` names no Tauri since P2.0b and moved too; who tells it that the network returned is the shell, later behind `Connectivity` |
| `updates/mod.rs`, `schedule.rs`, `store.rs` | `updates/` | Done in P1.9d; `UpdateStatusChanged` was cut in P2.0b. `plugin.rs` and `key.rs` stay in the shell |
| `desktop/badge.rs`, `menu.rs`, `preferences.rs`, `launch_at_login.rs` | `session/desktop/` | Done in P2.6a, and with them what writes a saved file (`save.rs`). They name no Tauri crate: what the badge counts, what the menu offers, the trait for login items |
| `plugins/lifecycle/scene.rs`, `background_task.rs`, `app_group.rs` | `session/lifecycle/` | They name no Tauri crate: when the runtime is suspended and resumed. Done in P2.6e, with their tests |
| `commands/<area>.rs`, all 39 | `<group>/<area>/api.rs` and `api/` | Phase 2 (P2.4). `commands/mod.rs` and its macros are replaced by the command table |
| `events.rs` | `ports/events.rs` (there since P2.1a, with the first eleven events) | The six shell events become variants of `CoreEvent` that the shell's ports raise |

## pc-tauri

`core/crates/tauri/src/`

| From | To | Notes |
| --- | --- | --- |
| `bindings.rs` | `bindings.rs` | Done in P2.4i. The builder and the test `typescript_bindings_are_in_step`, which writes `src/backend/bindings.ts` |
| `dispatch.rs` | `dispatch.rs` | Done in P2.4i. Which thread a command runs on, and the size of its future. `src-tauri/tests/dispatch_stack.rs` came along, as `tests/dispatch_stack.rs` |
| `subscriptions/channel.rs`: `SubscriptionChannel`, `ChannelId` | `channel.rs` | Done in P2.4i |
| `commands/` | `commands/` | Done in P2.4i. One file per area, each two lines: the names of the core's table and `table_commands!` over it. `mod.rs` has the macros and `Door` |
| `schemes.rs` | `schemes.rs` | Done in P2.4i. Tauri's side of `avatar`, `sticker`, `attachment` over the functions of D5. Its test of the page's content policy reads `tauri.conf.json` and stays in the app (`capability_tests.rs`) |
| `events.rs`, and `Front` of `launch.rs` | `events.rs` | Done in P2.4i. `EventSink` over Tauri's events, with today's names |
| `accounts/`, `scope/`, `onboarding/`, `nip46/command_tests.rs` | `ipc_tests/` | Done in P2.4i. The four tests that call commands as the web view does |
| new | `lib.rs`: `install(builder)`, `events(app)`, `hold(app, core)`, `page_replaced`, `focus_changed` | Done in P2.4i. What `lib.rs`'s `run` did for the core: the handler, the schemes, the events. The core is built in the setup, so `hold` takes it there, not `install` |

## pc-testkit

`core/crates/testkit/src/`

| From | To |
| --- | --- |
| `src-tauri/tests/support/` (`client.rs`, `relay.rs`, `mod.rs`) | `two_clients/`. Done in P1.8 |
| `runtime/testing.rs`, `subscriptions/testing.rs` | They stay in `pc-marmot` behind `test-support`: its own unit tests use them. The kit names them `runtime` and `subscriptions` (P1.8) |
| `notify/fixtures.rs` | In `pc-domain`'s `notify/` since P1.9b, behind `test-support`: its own unit tests use it |
| `radio/mock.rs`, `calls/fake_media.rs` | They stay in `pc-meshcore` and `pc-calls`: the mock is written against the radio's own checks, which are not public, and `pc-calls`' unit tests use the fake engine. The kit names them `radio` and `calls` (P1.8) |
| `radio/fake_state.rs` | In `pc-domain`'s `radio/` since P1.9a, behind `test-support` |
| `src-tauri/examples/relay.rs` | `examples/relay.rs`. Done in P1.8; `scripts/test-e2e.ts` builds it with `-p pc-testkit`, and the dev host starts it |
| The `Kit` each `command_tests.rs` builds | Not here. The tests of the commands are unit tests of `pc-domain` since P2.4h (`api/<area>_tests.rs`), and their kits build a `Core`: they stay beside the tests. What they share (the relay's name, the turn, a quiet core, the sink of a window's messages) is in `api/chats_tests.rs` |

Tests of two clients (`src-tauri/tests/two_clients.rs`, `invites.rs`, `calls.rs`, `call_mesh.rs`, `call_media.rs`,
`call_media_webrtc.rs`, `radio_records.rs`, `radio_sending.rs`, `radio_transport/`, `notification_actions.rs`, `wake.rs`) are in
`core/crates/domain/tests/` since P1.9e, with `handle_spike.rs`, `nickname_spike.rs` and `radio_spike.rs`. They are
programs of their own that link `pc-domain` as the app does, so the crate names itself among its test dependencies for
the feature `test-support`. `src-tauri/.config/nextest.toml` names their programs in its groups: the names stay, the
file stays beside the workspace's root. `plain_launch.rs` and `ssl_symbols.rs` test the app's start and link and stay
with the shell, and `dispatch_stack.rs` is `pc-tauri`'s.
The examples (`src-tauri/examples/verify_radio/`, `search_timing.rs`) are `core/crates/domain/examples/` since P1.9f, and
the app's test dependencies name nothing of MDK.

## What stays in the shell

`src-tauri/src/` at the end of phase 2. Guard G3 holds its size, and that no module here exports the core's names
again (P2.1c): what is under `crate::` is the app's own.

| File | Why it is the shell's |
| --- | --- |
| `main.rs`, `lib.rs` | Builds the ports, the core and the window. `lib.rs` shrinks to that |
| `runtime/launch.rs` | The app's start and exit, Android's activity, the window |
| `plugins/mod.rs`, `phone.rs`, `call.rs`, `radio.rs`, `share.rs` | The Rust side of each native plugin: the port's implementation |
| `plugins/notify/mod.rs`, `android.rs`, `convert.rs` | The same. Since P2.2l `mod.rs` is the port `Notifier` for this phone and holds the notifications of the process; what it followed and carried out, and `badge.rs`, are the core's `notify/local/` |
| `plugins/background/mod.rs`, `android.rs`, `process.rs` | The same; `android.rs` has nine JNI functions Kotlin calls by name |
| `plugins/lifecycle/mod.rs`, `ios.rs` | UIKit's notifications |
| `desktop/shell.rs`, `mod.rs`, `owner.rs`, `save.rs`, `links.rs` | The window, tray, menu bar, panels, Touch ID and Windows Hello. `links.rs` and `save.rs` lose their rules to `pc-rules`. Since P2.2i `shell.rs` is the port `DesktopShell` for this computer, and what it followed and decided is the core's |
| `launch.rs`, `schemes.rs` | `launch.rs` builds the core over the runtime, puts its state in Tauri's hands until the commands take `core` (P2.4), and makes each `CoreEvent` a Tauri event (since P2.1a; before, since P2.0b, it started each area). `schemes.rs`: Tauri's side of the three schemes, each one call of the core (D5, since P2.5) |
| `push/mod.rs`, `device.rs` (was `native.rs`), `wake/android.rs` | The push plugin as the core's `PushDevice`, the notify plugin as its `PermissionAsker`; three JNI functions |
| `wake/ffi.rs` | `pc_wake_collect` and `pc_wake_free`, which the iPhone's notification extension calls; `src-tauri/include/peoples_chat_wake.h` |
| `calls/android.rs`'s JNI function | Kotlin calls it by name; what it does is in `pc-calls` |
| `onboarding/clipboard.rs`, `key_export/clipboard.rs` | AppKit, UIKit, `arboard` |
| `media/write/shrink_apple.rs` | The system's encoder, through a plugin |
| `media/read/protection.rs` | Foundation's file protection for a lent copy on a locked iPhone (`objc2`) |
| `updates/plugin.rs`, `updates/key.rs` | Tauri's updater; `build.rs` includes `key.rs` |
| `e2e.rs`, `smoke.rs` | The bridge of the end-to-end tests, which P3.9 removes, and the packaged app's check |
| `capability_tests.rs` | Reads `capabilities/main.json` |
| `build.rs`, `tauri.*.conf.json`, `capabilities/`, `gen/`, `icons/`, `include/` | Tauri's |

The JNI and C functions stay here because the system finds them by name in the one library the app ships. Each is a
call into the core and nothing else.

## Cuts

The lines in domain modules that reach into `commands`, `plugins` or `desktop` today, and what replaces each:

| Line | Reaches | Becomes |
| --- | --- | --- |
| `accounts/types.rs`, `accounts/mod.rs`, `onboarding/types.rs` | `commands::subscriptions::AccountScopeInfo` | Done in P2.0a: the type is the scope's (`scope/account.rs`), and went to `session/account.rs` with it (P1.9d) |
| `calls/notice.rs` (two lines) | `desktop::missed_call`, `plugins::notify::missed_call` | Done in P2.2l: the core's notices show it through `DesktopShell` or `Notifier`. From P2.0b until then the file handed a missed call to a hook that `launch.rs` set |
| `radio/notice.rs` (two lines) | `desktop::radio_text`, `plugins::notify::radio_text` | Done in P2.2l, as `calls/notice.rs` |
| `key_export/mod.rs` (two lines), `key_export/file.rs` | `desktop::choose_file`, `plugins::share::outbound`, `desktop::save` | Done in P2.2i: `DesktopShell` and `Picker`; the file-name rule to `pc-rules` |
| `media/write/flow.rs` | `plugins::share::PickedFiles` | Done in P2.0a: `stage` takes a lookup from a handle to the copy's path. The state itself becomes part of `Picker` (P2.2) |
| `runtime/launch.rs` (four lines) | `plugins::lifecycle`, `plugins::background::process`, `plugins::notify` | The file stays in the shell |
| `push/wake/android.rs` | `plugins::{background, notify}` | The file stays in the shell |
| `error.rs` (three lines) | `radio::RadioPairingProblem`, `radio::RadioChannelProblem`, `calls::CallProblem` | `pc-wire` |
| `scope/account.rs` | the slots of `calls`, `emoji`, `media`, `messages`, `radio`, `stickers` | No cut: the scope and those areas are all in `pc-domain` |
| `media/read/handoff.rs` | `objc2_foundation`: the protection of a copy on a locked iPhone | Done in P1.9d: `handoff::open` is given the protection; the shell's is `media/read/protection.rs`. A method of `Picker` (P2.2) |

Tauri in domain files, by kind:

| Kind | Where | Becomes |
| --- | --- | --- |
| `#[derive(tauri_specta::Event)]` and `.emit(app)` | `accounts/`, `devices/events.rs`, `groups/lifecycle/events.rs`, `invites/mod.rs`, `mutations/sweep.rs`, `media/read/policy.rs`, `media/write/outbox.rs`, `linking/device.rs`, `updates/mod.rs`, `runtime/state.rs`, `push/types.rs` (until P2.2j), `radio/notice.rs` | `CoreEvent` through `EventSink` (P2.3). Since P2.0b the 13 of them that the areas of P1.9d define are plain types, and `events.rs` gives each its Tauri event (`Told<T>`, `named!`). The other three files stayed in the shell until their code moved; since P2.3b no type in the shell derives `Event`, and nothing there emits but `events.rs` |
| `pub(crate) fn launch(app: &AppHandle)` and `app.manage(…)` | 25 calls in `lib.rs` | `Core::start` and fields of `Core` (P2.1). Since P2.0b the 16 of the areas of P1.9d are in one file of the shell, `launch.rs` |
| A URI scheme's handler | `people/mod.rs`, `people/pictures.rs`, `stickers/pictures.rs`, `media/read/serve.rs` | D5 (P2.5). Done. Since P2.0 the areas of `avatar` and `sticker` answer an `http::Response`; since P2.5 `attachment`'s does too, and all three are functions of `Core` (`avatar`, `sticker`, `attachment`), which `schemes.rs` in the shell calls |
| A Tauri plugin's types in a rule | `calls/system.rs`, `push/flow.rs`, `push/off.rs`, `push/types.rs`, `plugins/notify/presenter.rs`, `actions.rs` | The types are defined in the core; the shell converts. Push's are since P2.2j (`ports/push.rs`), the notifications' since P2.6b (`ports/notifier.rs`), the call screen's since P2.6d (`ports/call_screen.rs`). `media/write/shrink.rs` was one: since P2.0a the share plugin's encoder is in `plugins/share.rs`, behind the trait `VideoShrinker` |
| `tauri::ipc::Channel` | `subscriptions/message.rs` | `Sink<T>` (D3) |
| `tauri::State` and `AppHandle` as parameters | every file of `commands/` | `core` and the ports (P2.4) |

## Files outside `src-tauri/src/` that a move touches

| File | What names the old place |
| --- | --- |
| `src/` (105 files, 40 of them tests; 179 paths) | Guard tests read Rust files by path: `android-project.test.ts`, `build-config.test.ts`, `background-plugin.test.ts`, `invite-protocol.test.ts`, `e2e.test.ts`, `calls-spike.test.ts`, `group-links.test.ts` and others. The other files name them in comments |
| `docs/*.md` (266 paths) | Each area's document names its files. `docs/architecture.md` has the table of folders |
| `plugins/*/` (54 paths) | READMEs, Kotlin and Swift comments |
| `scripts/build.ts`, `dev.ts`, `licenses.ts`, `test-rust.ts`, `test-e2e.ts`, `test-calls-media.ts`, `webrtc-engine.ts`, `version.ts` | `runtime/deployment.rs` by path, and `push/mod.rs` (was `push/config.rs`) in a comment; the manifest; the package's name in `Cargo.lock` |
| `package.json` | `verify:radio` and `bindings` name the manifest: add `-p` |
| `src-tauri/gen/apple/`, `gen/android/` | Four paths, and how each project finds the library: P1.1 builds both |
| `CLAUDE.md`, `.github/` | A few paths each: Brian's to change |
