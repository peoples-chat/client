# Architecture

peoples.chat is a Tauri 2 app: a Rust back end over MDK's `marmot-app`, and a React front end in the system web view.

## Folders

| Folder | What it holds |
| --- | --- |
| `src/` | The front end: React, TypeScript, Vite |
| `src/backend/` | The boundary to the Rust side, and its fake. Nothing else imports `@tauri-apps/api` |
| `src/app/` | The root: `ConnectedApp.tsx` (the one place that gives the screens their sources), `session.ts` (the core's view of where the app is: starting, failed, signed in or not, the active account), `navigation.ts` (what is open), `screens.tsx` (which component is shown where) |
| `src/shell/` | The frame around every screen: rail and tab bar, list column, main pane, details; `layout.ts` says which fit |
| `src/features/onboarding/` | Welcome and creating a profile, see [onboarding.md](onboarding.md) |
| `src/features/chats/` | The chat list, see [chats.md](chats.md) |
| `src/features/people/` | New chat and the people picker, see [new-chat.md](new-chat.md) |
| `src/features/profile/` | Profiles, nicknames, the own code and link, see [profile.md](profile.md) |
| `src/features/conversation/Conversation.tsx` | The conversation of an open chat: the one place where the parts below, the polls, media, voice, emoji, safety and search meet. `ChatPane` mounts it |
| `src/features/conversation/timeline/` | The messages of an open conversation and the reader's place in them, see [timeline.md](timeline.md) |
| `src/features/conversation/composer/` | Writing and sending, what is on its way, drafts and what is read, see [composer.md](composer.md) |
| `src/features/conversation/attach/` | The composer's +, its tray, paste and drop, see [attach.md](attach.md) |
| `src/features/conversation/messages/` | The bubbles and system lines, see [bubbles.md](bubbles.md) |
| `src/features/conversation/actions/` | What can be done with a message, see [message-actions.md](message-actions.md) |
| `src/features/conversation/previews/`, `core/crates/domain/src/conversation/link_previews/` | Link preview cards, Nostr event cards and their switch, see [link-previews.md](link-previews.md) |
| `src/features/conversation/threads/` | Threads: the thread view, the count of answers, Reply in thread, see [threads.md](threads.md) |
| `src/features/polls/` | Polls: asking, voting, who voted, see [polls.md](polls.md) |
| `src/features/search/` | Search in a conversation and of all messages, shared media, see [search.md](search.md) |
| `src/features/media/` | Pictures, albums, films, GIFs and files in bubbles, and the viewer, see [media.md](media.md) |
| `src/features/voice/` | Voice messages: recording with a hold, a lock and a slide to cancel, the voice note in the draft, playing with the waveform and the speed, see [voice.md](voice.md) |
| `src/features/emoji/` | The emoji picker, stickers, sticker packs, emoji sets and custom emoji, see [emoji.md](emoji.md) |
| `src/features/settings/account/` | Settings home, account and appearance, see [account-settings.md](account-settings.md) |
| `src/features/settings/system/` | Relays, key packages, notifications, storage, developer tools, see [system-settings.md](system-settings.md) |
| `src/i18n/` | The translation layer; `en/` is the English text, one file per feature |
| `src/ui/` | The design system: icons, buttons, fields, rows, sheets, toasts. Import from `src/ui`; every state is in `tests/browser/gallery/` (`npm run dev`, then `/tests/browser/gallery/index.html`) |
| `src/app/theme/` | The theme the user chose: `useTheme()` |
| `src/styles/` | `tokens.css` (colours and sizes by role, light and dark) and `base.css` |
| `src-tauri/src/` | The back end: a library (`lib.rs`) and a thin binary (`main.rs`) |
| `core/crates/marmot/src/runtime/` | The owner of the `marmot-app` runtime and our deployment, see [runtime.md](runtime.md) |
| `core/crates/marmot/src/subscriptions/`, `core/crates/domain/src/session/` | Live data and the active account's lifetime, see [subscriptions.md](subscriptions.md) |
| `src-tauri/src/plugins/` | What talks to the phone's system, one folder each. `lifecycle/`: UIKit's side of the app's life on iOS, whose rules are `core/crates/domain/src/session/lifecycle/`, see [runtime.md](runtime.md) |
| `core/crates/domain/src/identity/accounts/` | The account list, signing in and out, keys, unread counts, see [accounts.md](accounts.md) |
| `plugins/phone/`, `src/features/lock/` | App lock, screen privacy, the QR scanner, opened links, see [phone](../plugins/phone/README.md) |
| `plugins/call/`, `src-tauri/src/plugins/call.rs`, `core/crates/domain/src/calls/system.rs` and `phone.rs` | The phone's own call screen and call audio: CallKit on iOS, a self-managed ConnectionService on Android, Speaker and headsets, see [call](../plugins/call/README.md) |
| `plugins/background/`, `src-tauri/src/plugins/background/`, `core/crates/domain/src/notify/background/`, `src/features/background/` | Android's background connection: the foreground service, its start after a restart, the runtime without an activity, the network, see [background](../plugins/background/README.md) |
| `plugins/radio/`, `src-tauri/src/plugins/radio.rs`, `core/crates/meshcore/src/ble.rs` | MeshCore radios over Bluetooth on Android, iOS and macOS (the iOS Swift, built for the Mac, beside its USB ports): scan, bond, connect, frames both ways, the `connectedDevice` service and iOS's `bluetooth-central` mode with state restoration, see [radio](../plugins/radio/README.md) |
| `plugins/share/`, `core/crates/domain/src/media/share.rs`, `src-tauri/src/plugins/share.rs`, `src/features/share/` | The share sheet for attachments and links, and the phone's photo picker, see [share](../plugins/share/README.md) |
| `plugins/push/`, `src-tauri/src/push/`, `core/crates/domain/src/notify/push/`, `src/features/push/` | Push tokens and registering them, see [push](../plugins/push/README.md). Not in the app for now: [push.md](push.md) |
| `plugins/notify/`, `src-tauri/src/plugins/notify/`, `core/crates/domain/src/notify/local/`, `src/features/notifications/LocalNotifications.tsx` | The phone's local notifications while the app runs: show, replace, take away on read, open on a tap, see [notify](../plugins/notify/README.md) |
| `core/crates/domain/src/notify/` (the wake collector is its `wake/`), `src-tauri/src/wake/ffi.rs`, `src/features/notifications/` | What a notification says and whether it is shown; the device's choices; the wake collector and its C functions, see [notifications.md](notifications.md) |
| `core/crates/domain/src/session/desktop/`, `src-tauri/src/desktop/`, `src/features/desktop/` | The computer: notifications and where a click goes, the badge, the tray, the menu bar, links and one running app, launch at login, the download folder, see [desktop.md](desktop.md) |
| `core/crates/domain/src/conversation/` | The messages of an open conversation and their Markdown, see [conversation.md](conversation.md) |
| `core/crates/calls/` (`pc-calls`), `core/crates/domain/src/calls/` | Calls in the chat, no server: in the crate the envelope, the state machine and the media engine (libwebrtc, feature `calls-media`, on by default, its BoringSSL renamed apart from SQLCipher's OpenSSL by `scripts/webrtc-engine.ts`); in the app the signals over MDK, the call log and the commands, see [calls.md](calls.md) |
| `core/crates/domain/src/chats/groups/`, `src/features/groups/` | Groups: creating, members, admins, invitations, see [groups.md](groups.md) and [new-group.md](new-group.md); leaving, ending, recovering, see [group-lifecycle.md](group-lifecycle.md) |
| `core/crates/domain/src/media/read/`, `src/backend/attachments.ts` | Attachments: reading, downloads, history, copies, see [attachments.md](attachments.md) |
| `core/crates/domain/src/media/write/`, `src/backend/uploads.ts` | Attachments: into drafts, uploads, sending them, see [uploads.md](uploads.md) |
| `core/crates/domain/src/conversation/messages/` | Sends, drafts and read state, see [messages.md](messages.md) |
| `core/crates/domain/src/conversation/mutations/`, `core/crates/domain/src/conversation/polls/` | Edits, deletions, reactions, polls, disappearing messages, see [mutations.md](mutations.md) |
| `core/crates/domain/src/conversation/stickers/`, `core/crates/domain/src/conversation/emoji/` | Sticker packs, emoji sets and their pictures, see [stickers.md](stickers.md) |
| `core/crates/domain/src/identity/onboarding/` | Signing in with a key: the setup's checks, approvals and recovery, see [account-setup.md](account-setup.md) |
| `core/crates/domain/src/identity/nip46/` | Remote signers (NIP-46): pairing, signing in, an account's session, see [remote-signer.md](remote-signer.md) |
| `core/crates/domain/src/identity/devices/`, `src/features/devices/` | Linked devices, sign-ins, the compromise warning, see [devices.md](devices.md) |
| `core/crates/domain/src/chats/people/` | Finding people, profiles, follows, pictures, see [people.md](people.md) |
| `core/crates/domain/src/chats/safety/`, `src/features/safety/` | Blocks, reports, notices, the diagnostics consent, see [safety.md](safety.md) |
| `core/crates/domain/src/network/` | Relays and key packages, see [network.md](network.md) |
| `core/crates/domain/src/media/storage/` | The space attachments take, see [storage.md](storage.md) |
| `core/crates/` | The core library's crates, members of the workspace whose root is `src-tauri/Cargo.toml`. The Rust under `src-tauri/src/` moves here crate by crate, see [core-split/README.md](core-split/README.md) |
| `core/crates/domain/tests/` | Tests of two back ends over a local relay, see [two-client-tests.md](two-client-tests.md) |
| `src-tauri/tests/` | Tests of the app's start and link (`plain_launch.rs`, `ssl_symbols.rs`) |
| `tests/e2e/` | Two people's apps over a local relay, each the real core in a dev host of its own with the front end in a browser page, driven with Playwright: `npm run test:e2e`, see [e2e.md](e2e.md) |
| `src-tauri/icons/` | Launcher icons, generated by `npm run icons` from `design/assets/` |
| `src-tauri/gen/` | Generated schemas and the iOS and Android projects. Only the projects are committed, see below |
| `packaging/` | Linux desktop files, and the check that unpacks and opens a package. See [release/desktop.md](release/desktop.md) |
| `tests/browser/` | Playwright tests against the fake back end |
| `scripts/` | `setup.sh` (Odin into `.tools/`), `verify.sh`, `with-tools.ts` and `cargo.sh` (build environment), `icons.ts`, `version.ts`, and what the release workflow calls |

## The back-end boundary

All protocol state lives in `marmot-app`. The Rust side is a thin, typed layer over it, and the front end holds view
state only.

- `core/crates/domain/src/api/` has one module per area: the table of its commands and the functions it names. See
  [ipc.md](ipc.md) for the contract. The errors, the parsing of ids and what areas share on the wire are the crate
  `pc-marmot`'s (`error.rs`, `ids.rs`, `wire.rs`); what has no behaviour (`U64Text`, `redact!`) is in the crate
  `pc-wire`, `core/crates/wire/`.
- `core/crates/tauri/` (`pc-tauri`) is the core as Tauri has it. `src/commands/` makes a Tauri command of every entry of
  the tables, `src/bindings.rs` registers the commands and events with Tauri and generates `src/backend/bindings.ts`.
- `core/crates/tauri/src/dispatch.rs` decides the thread a command is dispatched on: an `async fn` on the runtime's
  threads, a plain `fn` where it is called. See [runtime.md](runtime.md#the-thread-a-command-arrives-on).
- `src/backend/backend.ts` derives the `Backend` interface from those bindings.
- `src/backend/tauri.ts` implements it with the Rust side, `src/backend/fake/` in memory. `create.ts` picks: the Rust
  one inside the app, the fake in a plain browser.
- Screens get it with `useBackend()`, and use `useLoad` and `useBackendEvent` (`src/backend/hooks.ts`) for data with its
  loading and failed states, and for events.

Two checks keep both sides in step: the Rust test `typescript_bindings_are_in_step` fails when `bindings.ts` is stale, and
`npm run check` fails when an implementation lacks a command.

## Adding a command

1. Write the function in its area's module in `core/crates/domain/src/api/`. It takes `&Core` first. If it can fail it
   returns `Result<T, CommandError>`. Its types derive `Serialize` (and `Deserialize` for arguments) and `Type`, with
   `#[serde(rename_all = "camelCase")]`. Test it in the area's `_tests.rs` beside it.
2. Add its entry to the table `api!` in the same file, and to the table in [ipc.md](ipc.md). The Tauri command and the
   dev host's call are made from the entry.
3. `npm run bindings`, and commit `bindings.ts`.
4. Add it to its area in `src/backend/fake/areas/` (`npm run check` fails until you do) and use it:
   `useBackend().commands.yourCommand()`. A new area also needs a file there and its name in `index.ts`.

## Adding an event

1. Every event is the core's. The area defines the struct, deriving `Serialize, Deserialize, Type` and no `Event`,
   since an area names no Tauri. Add a variant to `CoreEvent` (`core/crates/domain/src/ports/events.rs`) and tell it
   through the core's `EventSink`. In `pc-tauri`, give it its name in the list `named!` of
   `core/crates/tauri/src/events.rs`, which also registers it, and its line in `Front` there, which makes each
   `CoreEvent` its Tauri event. What the system tells the app (the window's focus, the app coming and going, a link) reaches the page the
   same way: the app tells the core (`Core::focus_changed`, `scene_changed`, `link_opened`), which tells the event.
2. `npm run bindings`.
3. Listen with `backend.listen("yourEvent", handler)`. In tests, `createFakeBackend().emit("yourEvent", payload)`.

## Adding a screen

1. Put its component in a folder under `src/` and name it in `appScreens` (`src/app/screens.tsx`); its comments say what
   each place is. Open things with `useApp().navigation`, and start a pane with `<PaneHeader>` and details with
   `<DetailsHeader>` (`src/shell/headers.tsx`): they bring back and close. A list reads `useNavigation().items` for the
   selected row. `tests/browser/shell/` is an example of all of it, on stand-in screens.
2. Put its text in its feature's file in `src/i18n/en/` and show it with `useT()`. Take colours and sizes from
   `tokens.css`.
3. Phone first; the desktop rules go in `@media (min-width: 900px)`. Test ids (`data-testid`) come with the tests.
4. Add a Vitest test next to it and a Playwright test in `tests/browser/`. Playwright runs each test four times: 390 and
   1280 px, light and dark. Save screenshots to `evidence/<issue>/`.

## Text

- The English text is in `src/i18n/en/`, one file per feature. The file `chats.ts` has the keys `chats.…`.
- In a component: `const t = useT()`, then `t("chats.title")` and `t("settings.version", { version })`. It shows again when
  the language changes. Elsewhere: `t` from `src/i18n`, at the moment the text is needed, not kept.
- A text that depends on a number is `{ one: "{count} chat", other: "{count} chats" }` (the categories are
  `Intl.PluralRules`'); pass `count`. Numbers are written as the language does. Pass what is not an amount as text.
- The other ten languages are in `src/i18n/locales/`, taken from White Noise with
  `node src/i18n/locales/run-import.ts <whitenoise-ios>/Shared/Localizable.xcstrings`. What a language lacks shows in English.
- `src/i18n/locales/untranslated.ts` lists what is lacking. A new English key goes in there (`"chats.new-key": "all",`) or
  into every language, or the test of the languages fails. The import matches by the English text, keeps translations of
  our own strings, and rewrites the list.
- `src/i18n/locales/shared.ts` lists the translations spelled as the English ("OK", "GIF", "npub"); any other English text
  in a language fails the test. The import writes White Noise's there; add ours by hand.
- `setLanguage`, `useLanguage` and `languageChoices` are for the language picker.

### Errors

`userFacingError(error, fallback?)` is the only way from an error to text. It takes what a command answered or anything
thrown, and chooses by the code: an error's `details` are never shown. Where White Noise iOS has a sentence for the code,
`fallback` (already translated) does not replace it; for the others it does. `toasts.error(presentError(title, error,
fallback?))` is the same for toasts. A new code in Rust is a type error in `userFacingError.ts` until it has a sentence.

## Running and building

`npm install` first: without it, `npx tauri` fetches an unrelated old package called `tauri`.

| Command | What it does |
| --- | --- |
| `scripts/setup.sh` | Installs the Odin compiler MDK's build needs, checksum-verified (macOS on Apple silicon, Linux, Windows in Git Bash) |
| `npm run dev` | The front end in a browser, with the fake back end, at http://localhost:1420 |
| `npx tauri dev` | The app, with the real back end |
| `npm run verify:quick`, `npm run verify` | The checks; see `scripts/verify.sh` |
| `npm run cargo -- …` | `cargo` with the right environment, such as `npm run cargo -- test --manifest-path src-tauri/Cargo.toml` |
| `npm run version -- …` | Prints, sets or checks the version; see [release/README.md](release/README.md) |
| `npm run tauri -- ios …`, `npm run tauri -- android …` | The Tauri CLI with that environment, for phone builds |

MDK's build finds Odin through the variable `ODIN`. `scripts/with-tools.ts` sets it, and the larger thread stack MDK asks
for; the package.json scripts go through it, and so does `npx tauri dev` and `build` on the desktop (`build.runner` in
`tauri.conf.json`). Phone builds call cargo themselves, so start them with `npm run tauri`. On Windows, start
the desktop commands with `npm run tauri` too. Windows and Linux packages: [release/desktop.md](release/desktop.md).

The app links MDK v0.24.0 (`17ed8861`), which enables post-quantum MLS (`0x0020`, X-Wing + ML-DSA-44) by default alongside `0x0001`. Its store cannot be opened by an earlier MDK
again, so every process that opens it links the same tag: the app, the iPhone notification extension and Android's
background service all build from this crate. To move to another release, change together: the tag and the two patches in
`src-tauri/Cargo.toml`, the `rusqlite` version in `Cargo.lock` (the patched SQLCipher only applies to the version MDK
locks; a test checks it), `rust-toolchain.toml`, and the Odin version and checksums in `scripts/setup.sh`.

## iOS and Android

Both projects are committed, and how to build and change them is in their READMEs: [iOS](../src-tauri/gen/apple/README.md),
[Android](../src-tauri/gen/android/README.md). The minimum systems are iOS 18.0 (as White Noise iOS) and Android 8, API 26 (the API level MDK builds its
native code for).
