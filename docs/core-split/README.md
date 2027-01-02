# The core library: spec for splitting the business logic from the front end

All business logic moves into a Rust library that people review with care. The front end shows what the library sends
and tells it what the user did. This document says what is built, where each file goes, in which order, and how each
step is checked. Nothing here is built yet.

- **Decided:** 2026-12-28, by Brian (section 2).
- **Starts from:** `b31aea7e`, `main` on 2026-12-28 with #559 (`design/profile-wall`) and #561
  (`zoom-images-and-avatars`) merged. Section 11 is the list of first steps.
- **Measured at:** the front end at `b714f4e3` (the head of #561, before #559 came in), Rust at `84d56c17`. Checked
  again at `b31aea7e`: the two changed three lines of Rust (`people/pictures.rs`); the sizes of the fake and the browser
  tests below are that commit's; the wall #559 added is in [inventory.md](inventory.md#the-wall). Front-end facts are
  given by file and name, not by line.

The other files in this folder:

| File | What it holds |
| --- | --- |
| [file-map.md](file-map.md) | Where every Rust file of today goes, and which other files a move touches |
| [inventory.md](inventory.md) | The business logic that is in the front end today, item by item, with what it becomes |
| [dev-host.md](dev-host.md) | The real core behind a WebSocket, which replaces the TypeScript fake |

## 1. In short

- **Three zones.** The core (Rust, reviewed by people), the shell (Tauri wiring and the native plugins, reviewed by
  people, small) and the front end (React, where agents work freely).
- **One door.** Every command is declared once, in a table in the core. A Tauri adapter and the dev host are both made
  from that table. The front end can reach the core in no other way.
- **The front end holds no business logic.** It gets view models that are ready to show, sends one command for each
  thing the user means to do, and keeps only what is about the screen: layout, scrolling, gestures, animation, wording.
- **A workspace first, a second repository last.** The core is cut out inside this repository, as crates under `core/`.
  It moves to its own repository when its interface has stopped changing every week (phase 5).
- **The fake back end goes.** Browser tests run against the real core in a dev host. Component tests get a stub that
  answers with recorded view models and has no behaviour of its own.
- **Order:** workspace and leaf crates (phase 1), the door (phase 2), the dev host (phase 3), then the logic moves out
  of TypeScript area by area (phase 4), then the repository split (phase 5). The dev host comes before the logic moves,
  so that no rule has to be written in Rust and again in the fake.

## 2. Decisions

Brian, 2026-12-28. Recorded in [DECISIONS.md](../designs/DECISIONS.md), "The core library":

| Decision | Why |
| --- | --- |
| All business logic lives in a Rust library, which gets its own repository and is reviewed by people. Agents work freely in the front end | A reviewed core makes fast front-end work safe. Of the 38 commits of the two weeks before, 25 changed only the front end and 4 changed Rust |
| The split is made inside this repository first, as a Cargo workspace. The library moves out when its interface is stable | Over 100 pieces of logic move out of TypeScript, and each changes the interface. Across two repositories each such change is two pull requests |
| The TypeScript fake back end is replaced by a dev host: the real core behind a WebSocket | The fake is 12,794 lines that copy the back end's rules by hand, and every browser test trusts it |
| The shell (`src-tauri/`, `plugins/`) is reviewed by people as the core is. Its rules move into the core | It is small but decides about the app lock, notifications and the background connection |
| The review of core and shell is kept by hand: no CODEOWNERS file and no rule in GitHub. A pull request that changes `core/`, `src-tauri/` or `plugins/` is merged by a person who has read all of it (P2.7). A person merges every other pull request too | No fixed list of owners. The factory bot, which merged its own pull requests, is being retired |
| The library is `core/`, its repository `peoples-chat/core`, and its crates start with `pc-` | After the `pc_wake_` functions |
| The end-to-end bridge through the app's hidden web view is removed when its scenarios pass on the dev host (P3.8, P3.9) | After the split it would test only `pc-tauri`, which is generated from the table the dev host uses, and two small tests cover that. It never tested the app's own web view, the pictures' URI schemes, the keychain or a release build. It needs a build of the whole app, so it runs in neither `npm run verify` nor CI, and its hidden web view stalls (#1074) |

## 3. Where we are

| Fact | Number | How it was measured |
| --- | --- | --- |
| Rust in `src-tauri/src/` | 136,786 lines, tests included | `wc -l` |
| Commands | 372 in `bindings.ts`; `src-tauri/src/commands/` is 10,804 lines in 39 files | `grep` |
| Events | 29 | `collect_events!` in `bindings.rs` |
| Commands that take Tauri's `AppHandle` | 59 (54 for the real web view only, 5 for any) | `grep` |
| Rust modules that name an MDK crate | 31 of 36 | `use` lines, tests left out |
| Lines in Rust domain modules that reach into `commands`, `plugins` or `desktop` | 15 | `grep`, listed in [file-map.md](file-map.md#cuts) |
| The fake back end, `src/backend/fake/` | 12,794 lines in 61 files, tests left out | `wc -l` |
| Business logic found in the front end | 108 items, and 3 for the wall | three audits, [inventory.md](inventory.md) |
| Keys in the web view's storage that hold domain data | 24, and one IndexedDB database | [inventory.md](inventory.md#web-storage) |
| Browser tests | 819 in 138 files, each run at 2 widths in 2 themes | `grep` |
| End-to-end scenarios | 31 in 13 files | `grep` |
| CI: the Rust job | 37 to 43 minutes | `gh run view`, two runs of 2026-12-27 |
| CI: a browser shard, the front-end job | 14 to 20 minutes, 5 minutes | the same runs |
| Paths under `src-tauri/` named by other files | 179 in `src/` (115 different), 266 in `docs/`, 54 in `plugins/`, 9 in `scripts/` | `grep` |

Three findings shape the plan:

1. **The Rust domain code is nearly free of Tauri already.** Tauri is in `commands/`, `plugins/`, `desktop/` and a
   handful of `launch` and `events` files. Many rules are already written "without the phone" behind a trait
   (`plugins/notify/presenter.rs`, `calls/system.rs`, `radio/ble.rs`).
2. **The command functions are not thin.** They hold orchestration (`activate_account_scope` filters accounts and opens
   the radio; `send_text_with_client_token` orders sends and hands the text to the radio) and they are bound to
   `tauri::State`.
3. **The front end rebuilds meaning from raw records.** Much of it is White Noise's Swift view models translated one to
   one. The window Rust sends for a conversation is rewritten five times in TypeScript before it is shown.

## 4. The target

### 4.1 Zones

| Zone | Where (phases 1 to 4) | Where (after phase 5) | Who changes it |
| --- | --- | --- | --- |
| Core | `core/` | the repository `peoples-chat/core` | Anyone by pull request; a person reviews every line |
| Shell | `src-tauri/`, `plugins/` | the same, in this repository | The same |
| Front end | `src/`, `tests/` | the same | Agents, freely; a person merges |

The shell is not a place for rules. What decides something moves to the core and reaches the platform through a port
(4.5). What is left in the shell moves bytes: it shows a notification it was handed, opens a panel, reads a Bluetooth
frame.

### 4.2 Crates

```
core/crates/
  wire/       pc-wire       What crosses a boundary and has no behaviour: U64Text, redact!, problem enums
  rules/      pc-rules      Pure functions: text, links, hosts, relay addresses, key formats, limits. No I/O
  meshcore/   pc-meshcore   The radio: transport, packet format, paths, airtime, pairing. Names meshcore-rs
  calls/      pc-calls      Calls: signals, the state machine, SDP, the media engine. Names libwebrtc
  linking/    pc-linking    The device-linking protocol: frames, the two flows, the QR code
  media/      pc-media      What is done to bytes: kinds, shrinking, ThumbHash, waveforms
  marmot/     pc-marmot     Hosting MDK: the runtime owner, leases, subscriptions, the error table, ids
  domain/     pc-domain     Our logic, area by area, and the door (4.4)
  tauri/      pc-tauri      The Tauri adapter: generated commands, channels, URI schemes, bindings.ts
  devhost/    pc-devhost    The dev host (dev-host.md)
  testkit/    pc-testkit    What tests share: the relay, two clients, and under one name each crate's test doubles
  fake-radio/               The fake MeshCore radios of the tests (`peoples-chat-fake-radio`)
```

Which crate may depend on which (an arrow reads "may depend on"):

```
pc-tauri ──┐
pc-devhost ┼──▶ pc-domain ──▶ pc-marmot ──▶ pc-wire
shell ─────┘        │
                    ├──▶ pc-meshcore ──▶ pc-wire
                    ├──▶ pc-calls ─────▶ pc-wire
                    ├──▶ pc-linking
                    ├──▶ pc-media
                    └──▶ pc-rules        (every crate may depend on pc-rules and pc-wire)
```

| Crate | May name | May not name |
| --- | --- | --- |
| `pc-wire` | `serde`, `specta` | anything else of ours, MDK, Tauri, `tokio` |
| `pc-rules` | `pc-wire`, `url`, `unicode-*`, `nostr` for NIP-19 only, and `marmot-markdown` behind the feature `markdown`, since it needs the Odin compiler | `tokio`, `marmot-app`, Tauri, the network, the file system |
| `pc-meshcore` | `pc-wire`, `pc-rules`, `meshcore-rs`, `tokio-serial`, `cgka-traits` for the event id a packet rebuilds | `marmot-app`, `marmot-account`, Tauri, the other leaf crates |
| `pc-calls` | `pc-wire`, `pc-rules`, `libwebrtc`, `image`, `jni` on Android for the engine's start | MDK, Tauri, the other leaf crates |
| `pc-linking` | `pc-rules`, `nostr`, `nostr-sdk`, `transport-nostr-adapter`, `marmot-pairing` | `marmot-app`, Tauri, the other leaf crates |
| `pc-media` | `pc-wire`, `pc-rules`, `image` | MDK, Tauri, the other leaf crates |
| `pc-marmot` | `pc-wire`, `pc-rules`, every MDK crate | Tauri, the leaf crates, `pc-domain` |
| `pc-domain` | every crate above | Tauri, any Tauri plugin, `objc2`, `jni`, `arboard`, `notify-rust` |
| `pc-tauri` | `pc-domain`, `tauri`, `tauri-specta` | MDK crates, the leaf crates directly |
| `pc-devhost`, `pc-testkit` | `pc-domain` and below; `pc-devhost` also `pc-testkit`, for a world's relay | Tauri |
| shell | `pc-tauri`, `pc-domain` for its ports, Tauri and its plugins, the system's crates | MDK crates, `meshcore-rs`, `libwebrtc` |

MDK cannot be fenced into one crate without wrapping its whole interface: 31 of the 36 modules name one of its crates, because the app
is a layer over `marmot-app`. So the line is drawn differently. `pc-marmot` holds what hosts MDK and what changes
mechanically when MDK is upgraded: the runtime, the subscription sources, the table of errors, the conversions of ids.
`pc-domain` holds our logic, which calls MDK through a lease. Inside `pc-domain`, each area keeps its MDK calls and its
`From<marmot_app::…>` conversions in one file, `native.rs`, so that an upgrade touches files one can name. Guard G1
(section 7) holds this for new code and lets the list of older files only shrink.

The two crates that today join the radio and calls to chats do not meet in the leaf crates. `chats` overlays radio
reach on rows, `conversation` shows call lines, `notify` reads all three: those joins are in `pc-domain`.

### 4.3 Folders

The full tree, with every file of today mapped, is in [file-map.md](file-map.md). Inside `pc-domain` the 30 areas are
grouped, and each area has the same files:

```
core/crates/domain/src/
  lib.rs          Core, and nothing else that is public
  api/            the command table (4.4), one file per group
  ports/          the traits the shell and the dev host implement (4.5)
  session/        the account scope, the session, settings, the app lock
  identity/       accounts, onboarding, sign_up, nip46, key_export, devices, linking
  chats/          list, groups, invites, people, safety, note_to_self
  conversation/   window, presentation, composer, messages, mutations, polls, threads, forward, search,
                  link_previews, stickers, emoji
  media/          read, write, storage
  radio/          the radio path of an account, over pc-meshcore
  calls/          calls of an account, over pc-calls
  notify/         policy, projection, text, wake, push
  network/        relays, key packages, connectivity
  updates/
```

An area's files, by what they are for. An area has only those it needs:

| File | Holds |
| --- | --- |
| `api.rs` | The functions the command table names: one per intent or query. The only functions an adapter calls |
| `view.rs` | View models: what the front end shows, `Serialize` and `specta::Type` |
| `flow.rs`, `machine.rs` | State machines that outlive one call: a sign-up, a pairing, a send on its way |
| `rules.rs` | Decisions without I/O. One shared by areas is in `pc-rules` instead |
| `native.rs` | Every call to MDK and every conversion from its types |
| `store.rs` | What the area keeps on disk |
| `tests/` | Tests over a real runtime and a relay in the test's process |

### 4.4 The door

`pc-domain` has one handle, `Core`, and one table of commands.

```rust
// core/crates/domain/src/lib.rs
pub struct Core { /* the runtime owner, the session, the subscription registry, the stores, the ports */ }

impl Core {
    pub fn builder() -> CoreBuilder;          // takes the ports and the storage root
    pub async fn start(&self);                // what lib.rs's `setup` does today, in the same order
    pub async fn stop(&self);
    pub fn page_replaced(&self);              // a web view loaded a new page: close what the old one had open
}
```

```rust
// core/crates/domain/src/api/conversation.rs  (the shape; spike S1 made the macro, see section 10)
api! { $ conversation as conversation_api;

    /// Sends text. Answers once the message is stored here.
    async fn send_text(core, scope_id: U64Text, group_id_hex: String, text: String,
                       mentions: Vec<Mention>, client_token: String) -> Result<SendAccepted, OpenError>;

    /// Opens the window over a conversation. Updates go to `sink` until the subscription is closed.
    async fn open_conversation(core, scope_id: U64Text, group_id_hex: String, at: OpenAt,
                               sink: Sink<ConversationUpdate>) -> Result<Opened<ConversationView>, OpenError>;
}
```

From that one table:

- `pc-tauri` gets a `#[tauri::command]` function per entry, whose body is the call and nothing else, and the list for
  `tauri_specta::collect_commands!`. `bindings.ts` is generated from it as today.
- `pc-devhost` gets a dispatcher from a command's name and its JSON arguments to the same call.
- A test gets the list, to check that every command has a test with its name.

Rules of the door:

- **D1.** An adapter adds nothing: no check, no conversion, no default. A command's wrapper is one expression.
- **D2.** No entry takes a Tauri type. What a command needs from the platform it gets from a port in `Core`.
- **D3.** A subscription's entry takes a `Sink<T>`. `pc-tauri` gives it a Tauri channel, the dev host a WebSocket.
  `MessageSink` in `subscriptions/message.rs` is this trait already.
- **D4.** Events go through one port, `EventSink`, as one enum, `CoreEvent`. `pc-tauri` gives each variant its Tauri
  event, with today's names.
- **D5.** The three URI schemes (`avatar`, `sticker`, `attachment`) are functions of `Core` from a path to a response
  (status, media type, bytes or a file range). `pc-tauri` registers them; the dev host serves them over HTTP.
- **D6.** The shell has no commands of its own at the end of phase 2. What `commands/phone.rs`, `share.rs`,
  `desktop.rs`, `background.rs`, `local_notifications.rs`, `updates.rs`, `lifecycle.rs` and `app.rs` do becomes core
  commands over ports, so that the dev host can answer every command the front end has.
- **D7.** What belongs to one app hangs on `Core`, not on the process. The dev host holds many cores in one process (a
  world's person and each of the other people), where the app holds one. A `static` in a core crate holds only what
  every core may share: the executor, a lock on a file, a table that never changes. Of the 27 statics outside tests in
  the files that move to the core, ten look like one app's state: the app's handle in `calls/notice.rs` and
  `radio/notice.rs` (three, which become ports), `radio/background.rs`, the current log and its mirror in
  `radio/radio_log.rs`, `connectivity/mod.rs`, the attached listeners in `calls/mod.rs`, and the two search turns in
  `commands/search.rs`. P2.1 reads each and moves what is one app's (guard G9).

During phases 1 and 2 the wire does not change: `src/backend/bindings.ts` stays the same byte for byte (guard G2). The
interface changes in phase 4 only, one area at a time.

### 4.5 Ports

A port is a trait in `core/crates/domain/src/ports/`. The shell implements it over Tauri and the native plugins, the dev
host with a fake, a test with a script. A port has no rule in it: its methods say what to do, never whether.

| Port | What the core asks of it | Implemented today by | Comes from |
| --- | --- | --- | --- |
| `EventSink` | Deliver a `CoreEvent` to whoever shows the app | `tauri_specta::Event::emit` at 29 places | new |
| `Notifier` | Show, replace and take away a phone's notification; list the delivered ones; the badge of the app's icon; the system's permission and its settings; report a tap or an action | `plugins/notify/mod.rs` | `ProcessPoster` in `plugins/notify/mod.rs`, widened, since P2.2l. A computer's notifications are `DesktopShell`'s: its page words them, a phone's are worded in the core, so the two did not become one port. `ProcessPoster` stays beside it, for an Android process without the page. `Notices`, which was its first part since P2.1b, is no port any more: the core shows a missed call and a text over the radio itself, through whichever of the two it was given |
| `CallScreen`, `PhoneCallScreen` | Tell the system's call screen about a call; report what the user did there; audio routes | `plugins/call.rs` | the split `calls/system.rs` already makes. `CallScreen` is there since P2.2d: the microphone and the settings for recording the screen, which the commands ask. `PhoneCallScreen` is there since P2.6d: a phone's own call screen, told of the calls and listened to. A computer's core is given none |
| `OwnerAuth` | Whether the device can prove its owner; ask for the proof; hide the window's content | `plugins/phone.rs`, `desktop/owner.rs` | new, since P2.2e |
| `Platform` | Which system it is; the app's theme on what the system draws; the camera's permission; the system's settings of the app; the link the system opened the app with; a file made unreadable while the device is locked (since P2.2f) | `plugins/phone.rs`, `media/read/protection.rs` | new, since P2.2e. The opened link was `Scene`'s in the plan: the page takes it with a command, so it is asked for here, and `Scene` is what the system tells |
| `Scene` | The app came to the front, went away, was opened with a link | `plugins/lifecycle/`, `plugins/phone.rs` | `plugins/lifecycle/scene.rs`. Since P2.6e the rules are the core's (`session/lifecycle/`): the app tells them the phases (`Lifecycle::handle`) and gives them iOS's background tasks, the trait `BackgroundTasks` that was there |
| `BleCentral`, `UsbHost`, `RadioPorts` | Scan, connect, move frames | `plugins/radio.rs`, `radio/ports.rs` | exist |
| `Picker` | The photo picker, the open and save panels, the share sheet, what another app shared | `plugins/share.rs`, `desktop/save.rs` | new. The open panel since P2.2g; the share sheet, the pickers and the photo library since P2.2h, with the system's types as the core's own. The save panel is not there yet |
| `Pasteboard`, `Board`, `ExpiringClipboard` | Read a pasted key once and clear it; copy with an expiry | `onboarding/clipboard.rs`, `key_export/clipboard.rs` | `Pasteboard` and `Board`, in one file of the ports. They stay three traits: a pasted key needs the clipboard's count of changes, which only Apple's systems have; a computer's clipboard is put on and cleared; a phone's takes the lifetime with the copy |
| `VideoShrinker` | Make a film smaller with the system's encoder | `media/write/shrink_apple.rs`, `plugins/share.rs` (Android) | exists; the core is given it since P2.2g |
| `Network` | Whether there is a network | the web view's `navigator.onLine`, Android's network callbacks | new; see [inventory.md](inventory.md), S-39. That it came back is told to the core, not asked of a port: `Core::connectivity().network_returned()` (P2.1b). Its first part is there since P2.2f: whether the system tells of its networks by itself, so that the page's word is not taken where it does |
| `Background` | Android's foreground service: start, stop, whether the system took it | `plugins/background/mod.rs` | `Device` in `plugins/background/delivery.rs`. Done in P2.2k (`ports/background.rs`) |
| `PushDevice`, `PermissionAsker` | Ask the system for a push token; ask the user whether the app may notify | `push/device.rs`, `push/mod.rs` | `Device` in `push/flow.rs` and `Asker` in `push/off.rs`. Done in P2.2j (`ports/push.rs`) |
| `Updater` | Check for, download and install an update | `updates/plugin.rs` | `UpdateSource` in `updates/mod.rs` |
| `DesktopShell` | A notification and its click, the tray, the menu bar, the badge, the panels that ask where a file goes, the user's folders, launch at login. Done in P2.2i (`ports/desktop.rs`); a link opens in the browser through Tauri's opener, from the page | `desktop/shell.rs` | `LaunchAtLoginService`, which the port answers with, and the functions of `desktop/shell.rs` |
| `Locale` | The system's languages and region | the web view's `navigator.languages` | new |
| `Fetch` | An HTTP GET to an address that was checked (pictures, link previews, GIPHY, NIP-05) | `reqwest` in `people/` and `link_previews/` | new, so that the dev host answers without a network |
| `Clock` | The time | `SystemTime::now` | new, only where a rule is about time (S3 in section 10) |

### 4.6 What the front end sees

These rules hold for every area once its part of phase 4 is done. They are the test of "is this still business logic in
the front end".

- **C1. View models, not records.** What Rust sends is ready to show. A message arrives with its `delivery`, the
  `actions` it offers, its `content` as a tagged value (`chat`, `poll`, `location`, `contact`, `remoteGif`, `call`,
  `system`, `unsupported`), its one-line `summary` and every name already chosen. The front end never reads a Nostr
  kind, a tag, an epoch or an invalidation status.
- **C2. One command for one thing the user means.** "Leave this group" is one command, also when it means promoting a
  successor first. A flow with steps is a state machine in Rust with a subscription to its state; the front end shows
  the state and sends the next press.
- **C3. What is on its way is Rust's.** A message that was just sent is in the window Rust sends, with
  `delivery: sending`, under the id it keeps. An edit, a deletion or a reaction shows at once because Rust applies it to
  its own window before it publishes, and takes it back with an error event if it fails. The front end never makes a
  record up.
- **C4. Subscriptions, not questions on a timer.** Where the front end today gets a ping and reads everything again
  (radio, the call log, accounts, updates) or asks on a timer (storage, upload progress, setup readiness, the signer's
  approval), Rust sends the changed view model.
- **C5. Text is the front end's; what the text is about is Rust's.** Rust sends a key and values
  (`{ key: "groupRenamed", by: "Ana", name: "Trip" }`), the front end picks the sentence in the user's language.
  Notifications that are shown without the web view keep the Rust wording they have (`notify/text.rs`).
- **C6. Limits travel as data.** One `limits` value, read once, has every number the front end needs while the user
  types (message length, radio bytes, name lengths, poll options, relay count). Rust checks again when the command
  comes, and answers a typed error for each field.
- **C7. Errors are codes.** No error's `details` is read or matched. An error that today means "it worked after all"
  becomes a normal answer.
- **C8. Rust keeps what must outlive the page.** Settings that change behaviour, nicknames, what was deleted for me,
  invite records, the journal of a sign-up: all in the core's store, removed with the account by `remove_account`.
  The web view's storage keeps only how the app looks (theme, language, text size, the width of the list).
- **C9. One import of the old storage.** Version 0.1.16 has domain data in the web view's storage. The first start of a
  version whose core keeps it, the front end reads the old keys and hands them over with one command,
  `import_web_storage`, then deletes them when Rust says it has them. The app lock's keys go first, before the first
  screen is shown. The list of keys is in [inventory.md](inventory.md#web-storage).

What keeps the app fast:

- A command answers when the change is stored on the device, never when the network has it. That is so today for sends.
- A call into Rust is a local call. Whatever happens once for a tap or once for a pause in typing can ask Rust.
- What happens for every key or every frame stays in the web view and uses data Rust sent before: the counter under the
  composer uses the limit, the mention list filters the roster it has, the down arrow compares order keys Rust gave.

### 4.7 What stays in TypeScript

- Layout, the shell around screens, navigation, what is open.
- Scrolling: anchors, paging edges, the pinned date, the place of the reader.
- Gestures, animation, the polaroid pile, the page's pattern and stamps (WebGL).
- The camera, the microphone, `MediaRecorder`, WebAudio, the canvas: they exist only in the web view. Their results go
  to Rust as bytes.
- Editor mechanics: the caret, the growth of the field, the IME, where the mention list opens.
- Wording, plurals, dates and numbers in the user's language.
- Grouping that depends on the screen or the time zone: day headings, clusters of bubbles by minute.
- One reducer that applies a window update, and one transport for subscriptions. Both are generic.

### 4.8 The front end's folders afterwards

```
src/
  backend/
    bindings.ts        generated; nobody edits it
    backend.ts         the Backend interface, derived from the bindings
    tauri.ts           the transport inside the app
    host.ts            the transport to the dev host (dev-host.md)
    subscription.ts    opening, acknowledging, reopening: no rule about any area
    window.ts          the one reducer for window updates (today chatList.ts and conversation.ts, each with its own)
    hooks.ts, context.tsx, create.ts
    testing/           stub.ts, intercept.ts, fixtures/ (dev-host.md, "Component tests")
  app/, shell/, ui/, styles/, i18n/      as today
  features/<area>/     components and what is about the screen
```

Gone from `src/backend/`: `fake/`, and the helpers that hold rules (`attachments.ts`, `avatars.ts`, `people.ts`,
`chatListQuery.ts`, `uploads.ts`, `external.ts`), each when its item in the inventory is done. A feature folder keeps
its components; its `rules.ts`, `model.ts`, `store.ts` and `plan.ts` files shrink to what is about the screen or go.

## 5. The dev host

[dev-host.md](dev-host.md) has the design. In one paragraph: `pc-devhost` is a program that runs the real core with
MDK's `test-support`, a relay in its own process, the fake radio and fakes for every port. A page talks to it over a
WebSocket on 127.0.0.1. Each page gets a world of its own, started from a snapshot of a named scenario. Other people in
a scenario are real cores in the same world, driven by the test. It replaces the fake for `npm run dev` and the browser
tests. It is never in a release build.

## 6. Phases and work packages

Each package is one pull request unless it says otherwise, starts with `Closes #<issue>` and passes `npm run verify`.
"Moves only" means: files move and paths are corrected, no behaviour changes, no test is rewritten, and `bindings.ts` is
the same. Sizes are S, M and L.

A package that moves files also corrects every path that names them, in the same pull request: in `src/` (guard tests
read Rust files by path), `docs/`, `plugins/`, `scripts/` and `packaging/`. `CLAUDE.md` and `.github/` name a few such
paths too; those are Brian's to change, and each package lists them in its pull request.

### Phase 0: prepare

| Id | What | By | Depends on | Done when |
| --- | --- | --- | --- | --- |
| P0.1 | Commit this folder. Add the decisions of section 2 to `docs/designs/DECISIONS.md` | agent | | on `main` |
| P0.2 | Remove the untracked folder `core/` at the root of the checkout. It holds build output of the proof of concept (`core/fuzz/target/`), nothing tracked | Brian, on each machine | | `git status --ignored` shows no `core/` |
| P0.3 | Guards G3 to G7 (section 7), each with today's number as its ceiling | agent | P0.1 | the guards pass and fail when a number is raised |
| P0.4 | Spike S1: the command table (section 10). Done: the answers are in section 10, and the spike's branch has the macro, seven commands of three areas made from it, and the dispatcher of `pc-devhost` | agent, reviewed | P0.1 | the spike's questions are answered in its pull request; nothing merged into the app |
| P0.5 | Spike S2: a world of the dev host in time (section 10) | agent, reviewed | P0.1 | the same |
| P0.6 | A front-end-only pull request skips the Rust job in CI (section 8). Independent of all else | Brian | | such a pull request runs no Rust job |
| P0.7 | `docs/wall-plan.md`, section 5, is brought in line with this spec: the wall's back end is built in the core, its commands are entries of the command table, and `src/backend/wall.ts` goes when they are in `bindings.ts` ([inventory.md](inventory.md#the-wall)) | agent | P0.1 | the plan names `core/` and the table, and no file under `src-tauri/src/` |

### Phase 1: the workspace and the crates (moves only)

| Id | What | Size | Depends on | Done when |
| --- | --- | --- | --- | --- |
| P1.1 | `src-tauri/Cargo.toml` becomes the root of a workspace with the members `../core/crates/*` and `default-members` that name the shell and all of them. `[workspace.dependencies]` holds the MDK tag, the nostr revision and every version two crates share. `[patch.crates-io]` and the profiles stay in the root. `pc-wire` is the first member, with `U64Text`, `redact!`, `saturating_u32` | M | P0 | `npm run verify` is green with no change to `scripts/verify.sh`; `cargo nextest list` shows a test of `pc-wire`; `npm run version`, `npm run licenses` and the Rust cache of CI still work; a phone build and a desktop build still build |
| P1.2 | `pc-meshcore`, in two steps. **a**, done: the files that name no other module of ours (the trait and its types, `meshcore`, `mock`, `ble`, `cable`, `ports`, `format`, `keys`, `airtime`, `record`, `reach`, `settings`, `radio_log`) and the fuzz target, which now builds without MDK's store. **b**, done: `fake-radio/` is a member, under `core/crates/`. `background.rs` goes with `path.rs` in P1.9: the hook it counts is `path.rs`'s type, and its one static is the app's (D7); `presets.json` moves when the front end gets the countries from a command (S-24); `mock.rs` stays, and `pc-testkit` names it `radio` (P1.8) | L | P1.1 | G1 holds for it; `npm run verify:radio` runs |
| P1.3 | `pc-calls`, with the feature `calls-media`: the signals, the state machine, the media engine and libwebrtc. `system.rs` waits for its port (P2.2), since it speaks in the call plugin's types; the two-client call tests stay with the app until P1.9 | L | P1.1 | G1; `npm run test:calls-media` runs; the link arguments in `src-tauri/build.rs` still apply |
| P1.4 | `pc-linking`: all of `linking/` but `device.rs`. Its fake relay is `testing.rs` behind the feature `test-support`, which the app's tests of `device.rs` turn on | M | P1.1 | G1 |
| P1.5 | `pc-media`: `kinds`, `quality`, `thumbhash`, `waveform`, `video_dim`, `prepare` and `limits`, whose one number from MDK is written out and held by a test in the app. `shrink.rs` stays until its Tauri call is a port (`VideoShrinker`, P2.2) | M | P1.1 | G1 |
| P1.6 | `pc-rules`. Done for what moved as whole files: `text.rs`, `preview_text.rs`, `address.rs`, `content.rs` and, behind the feature `markdown`, `markdown.rs`. What was the same in several of them is once: the tables of characters (`chars.rs`) and the IPv4 table (`hosts.rs`), each checked against every copy over all its inputs before the copies went. What answers differently stays two rules, with a test that lists where: the two checks of a picture's address (Q5). The rules that are parts of files (`display_host`'s neighbours in `desktop/links.rs`, `normalized_relay`, the file name, the search folding, `ids.rs`) come with their areas in P1.9. See [file-map.md](file-map.md#pc-rules) | M | P1.1 | each rule that is the same has one definition in Rust; the tests of the copies all pass against it |
| P1.7 | `pc-marmot`, in two steps. **a**, done: what every area speaks in, `error.rs` (`CommandError`), `ids.rs` and `ipc.rs` (as `wire.rs`). The three problem enums `CommandError` names (`RadioPairingProblem`, `RadioChannelProblem`, `CallProblem`) are `pc-wire`'s `problems.rs`. **b**, done: `runtime/` but `launch.rs`, `subscriptions/` and the runtime of `executor.rs`, in one step, because `OpenError` is made from `RuntimeError` and from all that becomes a `CommandError`, which Rust allows only where `OpenError` is defined. For the same reason the three `SubscriptionSource`s of MDK's own types that were in `network`, `onboarding` and `safety` are in `subscriptions/` now. In the shell until phase 2: `RuntimeStateChanged` (a Tauri event), `SubscriptionChannel` (a Tauri channel), `executor::install` and the test that a start makes no keychain call. `runtime/testing.rs` and `subscriptions/testing.rs` are behind the feature `test-support`, and stay (P1.8) | L | P1.1 | G1 |
| P1.8 | `pc-testkit`. Done: the relay and the clients of the two-client tests (`two_clients/`) and the relay as a program (`examples/relay.rs`). The doubles that a crate's own unit tests use stay in that crate behind its feature `test-support`, and the kit names them again (`runtime`, `subscriptions`, `calls`, `radio`): built for its tests, a crate is another crate to the compiler than the one the kit links, so a double from the kit would not fit. `radio/fake_state.rs` and `notify/fixtures.rs` name types of `pc-domain` and move with their groups in P1.9; the `Kit` of the command tests comes in P2.4. **b**, done: the kit is behind its feature `kit`, which its users turn on in their dev-dependencies. Tauri builds the app for a release with `cargo build --bins --release` in `src-tauri/`, which selects every default member, and Cargo compiles each crate once with the features any selected member asks for: from P1.8 until this step the kit asked MDK for `test-support` as a plain dependency, so a release of the app would have been compiled with MDK's test paths. Without `kit` the crate is empty and depends on nothing. `src-tauri/tests/build_features.rs` fails when a plain build of the workspace has any test feature; a crate that is only for tests or development (the dev host) does as the kit does | M | P1.7 | no test builds its own relay or runtime kit; a plain build of the workspace has no test feature |
| P1.9 | `pc-domain`, in steps by what names what. Counted before the first step, by a script that reads each file's `use` lines: of the 141 files of the areas outside tests (about 44,600 lines), 56 (about 17,400 lines) name neither Tauri nor, through any chain, a file that does. Those move as they are. **a**, done: `radio/` but `scope.rs` and `notice.rs`, and `chats/` as `chats/list/`; the two name each other and nothing else of the app. **b**, done: `notify/` and the wake collector (`wake/mod.rs`, as `notify/wake/`). **c**, done: `search/`, as `conversation/search/`: the last area that moves whole. The other 30 or so of the 56 (the conversation's window, the order of messages, devices, updates, `push/wake/`) are single files of areas whose `mod.rs` stays for now. They wait and move with their area: moved alone, each would make what its area keeps private the crate's public interface for the time between, and be touched twice. The other 85 files hang together through a few with a thin Tauri part, an area's `launch` and the events it emits (`accounts/mod.rs`, `scope/mod.rs`, `people/mod.rs`, `invites/mod.rs`), and through `scope/account.rs`, which holds a slot of `calls`, `media`, `radio` and `stickers`. Modules of one crate may name each other in a circle; crates may not. So for those the cut comes first, in place in the app (P2.0), and they move together after it. **d**, done: the 107 files of 24 areas, in one step, to the places [file-map.md](file-map.md) gives them (`scope/` is `session/`, `connectivity/` is `network/connectivity/`, `storage/` is `media/storage/`). The app's module of each area names the crate's again and keeps what names the system: `calls/system.rs` and `android.rs`, `media/read/serve.rs`, `media/read/protection.rs`, `media/write/shrink_apple.rs`, `onboarding/clipboard.rs`, `updates/key.rs` and `plugin.rs`. The tests of the commands stay beside the commands (`<area>/command_tests.rs`, `conversation/threads_tests.rs`) and move with them (P2.4). What they share with the crate's own tests is behind its feature `test-support`. One more cut came up in the move: the protection of a lent copy on a locked iPhone is `objc2`, which `pc-domain` may not name, so `handoff::open` is given it. The 15 lines that reach into `commands`, `plugins` and `desktop` are cut on the way ([file-map.md](file-map.md#cuts)) | L each | P1.2 to P1.8 | G1; `src-tauri/src/` holds only what [file-map.md](file-map.md#what-stays-in-the-shell) lists, plus `commands/` |

Phase 1 was checked for Cargo itself: with the root in one folder and members beside it, `cargo test`, `cargo clippy
--all-targets` and `cargo fmt --all --check`, each with `--manifest-path` of the root, cover every member. `Cargo.lock`
and `target/` stay beside the root. `cargo nextest` was not installed where this was tried: P1.1 checks it.

### Phase 2: the door

| Id | What | Size | Depends on | Done when |
| --- | --- | --- | --- | --- |
| P2.0 | The cuts before the move, in place in the app, so that the rest of the areas can leave it (P1.9d) before `Core` exists: `Core` names every area's state, so it can only be written where they all are. **a**: what the areas took from Tauri and need not. Tasks start through `pc_marmot::executor::spawn`, on the runtime the app gave Tauri; the answer of a scheme is the crate `http`'s, which Tauri names again; `AccountScopeInfo` is the scope's; adding an attachment is given where the picker keeps a copy, not the picker's state; the share plugin's encoder is beside the plugin. **b**: an area's events are plain types, and the shell gives each its Tauri event (`Told<T>` in `events.rs`), with today's names; what the areas do with Tauri at the start (their state into Tauri's hands, their tasks, their events) is in one file of the shell, `launch.rs`, which P2.1 takes over, and Tauri's side of the schemes `avatar` and `sticker` is `schemes.rs`. The two notices (`radio/notice.rs`, `calls/notice.rs`) hand what they have to a hook that `launch.rs` sets, one for the process, until they are ports (P2.2) | M each | P1.9c | `bindings.ts` is the same; the files of P1.9d name no Tauri |
| P2.1 | `Core` and its builder. The 25 `launch` calls of `lib.rs` become `Core::start`, in the same order. The 19 kinds of Tauri state become fields of `Core`; the shell manages one `Core`. One app's state leaves the statics (D7). It is written in `pc-domain`, after P1.9d, and takes over the `launch.rs` files P2.0 left in the app. In steps. **a**, done: `Core` (`door.rs`) holds the state of the areas that `launch.rs` made (the registry, the session, the accounts, people, link previews, the attachment policy, the link requests, the updater, the remote signers) and starts their seven tasks; what they tell goes through `EventSink` as a `CoreEvent` (the first eleven events of P2.3). Each kind of state is a handle, so that the app can put the core's own copy in Tauri's hands for the commands, until they take `core` (P2.4). Where it differs from "in the same order": the state is made where `launch::scope` was, so the link requests, the updater and the remote signers exist a little earlier; the tasks start at the end of the setup, after the shell's own launches, so following the network and the attachment policy start a little later. Each of the tasks follows the runtime whether it is open yet or not, and nothing before `Core::start` waits for one. **b**, done: the statics that were one app's hang on `Core` (D7, G9). The recovery of the connection is a handle, `Connectivity`; on Android the process makes it, because the background service can start before the app, and the core is built with that one. The radio paths that carry the messages (`Carriers`) and what follows the calls (`CallFollowers`) are the core's. A missed call and a text over the radio go to the first port of 4.5, `Notices`; a contact within radio range is a `CoreEvent`. An account's scope reaches all of these through `AccountScope::around`. So `launch::core` is called right after the runtime's launch, before the plugins that ask the core for them. Left as they are, with the reason on G9's list: the radio's log (the `log` crate has one logger in a process), the media engine, the executor, the locks on files. The two search turns are in `commands/search.rs` and become the core's when it moves (P2.4): G9 fails then if they stay statics. The state the shell still makes for an area (`ChosenFiles`, the radio's ports) waits for the ports (P2.2). **c**, done: the app names the core where it uses it. Its 24 modules that only named a module of the core again (`accounts`, `chats`, `conversation` and the others, left from when the app's tests used those names) and the three names in `lib.rs` (`error`, `ids`, `ipc`) are gone, and the modules that hold code of the app's own (`runtime`, `radio`, `media`, `wake`, `updates`, `onboarding`, `calls`, `desktop`, `executor`, `plugins/notify`, `plugins/background`) no longer export the core's names beside it: `crate::runtime::launch` is the app's, `pc_marmot::runtime::AppRuntime` the core's, and the path says which. G3 fails on a `pub use pc_…` in the app | L | P1.9 | `lib.rs` builds the ports, the core and the window, and nothing else; the launch tests pass; a test starts two cores in one process, and what one does the other does not see (G9) |
| P2.2 | The ports of 4.5, each with the shell's implementation and a scripted one in `pc-testkit`. In steps. **a**, done: the radio's ports. The trait was there (`RadioPorts`); what was the shell's was the state that held them. The shell makes them in its setup and gives them to the builder (`CoreBuilder::radio_ports`), and `Core::radio_ports` answers them, so the sixteen commands of `radio` and `activate_account_scope` are tables of the core (335 of 420). A core that is given none pairs no radio, as a phone without Bluetooth. **b**, done: `Pasteboard`, its first half: the clipboard a pasted key is taken off. The rule (the clipboard's generation at the paste, and clearing only what has not changed since) is `identity/onboarding/clipboard.rs` in the core with its tests; AppKit's and UIKit's pasteboard stay in the shell's `onboarding/clipboard.rs` and are given to the builder (`CoreBuilder::pasteboard`). The app's core has it; a test's has none, or a scripted one. The two commands are in the table of `onboarding` (337 of 420). **c**, done: `Pasteboard`, its second half: a copied key stays on the clipboard for two minutes. The rule for a computer (only the app's own copy is cleared, a later copy replaces the pending clear, and a copy still there goes when the app ends) is `identity/key_export/clipboard.rs` in the core with its tests, over the port `Board`: put, read, clear. A phone's native side keeps that rule itself, so a phone gives the core the port `ExpiringClipboard`, which takes the key with its lifetime. The shell gives the builder the one its system has (`CoreBuilder::secret_clipboard`): `arboard` on a computer, the phone plugin on a phone. `copy_secret_text` is the first entry of the table `key_export` (338 of 420); saving the key as a file waits for the picker. **d**, done: `CallScreen`, its first part: what the commands ask the system at a call. The port is the microphone before a call is placed or taken, the loudspeaker of a call the system's call screen holds, and the system's settings for recording the screen; that a refused microphone refuses the call is the core's (`api/calls.rs`). The app's is `plugins/call.rs` over the phone plugin and the call bridge, given to `CoreBuilder::call_screen`. The last four commands of `calls` are in its table (342 of 420), and `commands/calls.rs` has none of its own. What the system's call screen is told of the calls, and what the user does there, stays the app's until its rules move (P2.6). **e**, done: `OwnerAuth` and `Platform`: the system the app runs on, as the ten commands of `phone` ask it. `OwnerAuth` is whether the device can prove its owner, the prompt, what is kept from sight and the cover's release; `Platform` is which system it is, the app's theme on what the system draws, the camera's permission, the system's settings of the app, and the link the system opened the app with. The types the page sends and gets are the core's (`ports/platform.rs`); the phone plugin keeps its own of the same shape for its native sides, and the app converts between the two, with a test that both say the same in JSON. The app's is `plugins::phone::System`: a phone's through the plugin, a computer's through `desktop/owner.rs` and the window. `phone` is a table (352 of 420). The shell's ceiling stays: the conversions weigh what the commands did. **f**, done: `Network`, and two things the build and the system know. `Network` is one question: whether the system tells of its networks by itself, which Android does once its callbacks run. Where it does not, the page's word counts: `connectivity_restored` and `set_media_connectivity` ask it and are the core's. What Android tells still goes to the attachments' policy from the app (`plugins/background`) until that moves (P2.6). `Platform` gained the file that is made unreadable while the device is locked, which the copy of an attachment needs before it is lent (`open_attachment_handoff`), and the builder takes the relay of the build's push server for `other_servers` (`CoreBuilder::push_relay`). `network` and `media_read` are tables (367 of 420). **g**, done: `Picker`, its first part, and what else the eight commands of `media_write` asked the app for. `Picker` is where the copy is that a phone's picker made, by its handle, and a computer's open panel. The builder takes the system's encoder for a film (`VideoShrinker`, which was a trait of the core already) and the folder for what can be made again; the core keeps the folder it was given for the device, where an account's outbox is. What the open panel gave is the core's state (`Core::chosen_files`), and `outgoingMediaChanged` is a `CoreEvent`. `media_write` is a table (375 of 420). **h**, done: `Picker`, the rest of it but the save panel: the share sheet, the photo picker, the Mac's photo picker, the photo library and its newest, and what another app shared. The rules were the app's because they read the share plugin's types: what a share must have, that only a lent copy goes out, which types the photo library takes, the handles of the picked copies, the tokens of the strip. They are `media/share.rs` and `api/share.rs` in the core now, over the port's own types (`ports/picker.rs`); the plugin keeps its own for its native sides and the app converts (`plugins/share.rs`). The picked copies, the strip's tokens and the waiting share are the core's state; `mediaPickChosen` and `shareReceived` are `CoreEvent`s, and what another app shared is told to the core (`Core::share_received`). A scripted picker is beside the port (`ports::picker::testing::Scripted`). `share` is a table (384 of 420). **i**, done: `DesktopShell`, and with it what the computer's integration followed and decided. The port is the computer besides the page: a notification shown and its click, the tray with its words, the tray's tooltip, the menu bar, the badge, the two panels that ask where a file goes, the user's folders for downloads and documents, the app's name, the login items. A phone's core is given none, and its commands answer `unsupported` as they did when they were compiled out. What was the app's because it read Tauri's state is the core's: the desktop's state (`Core::desktop`), the choices applied to the tray, MDK's notifications followed and given to the page when due (`notify/desktop_follow.rs`), the unread totals followed for the badge and the tooltip (`session/desktop/attention.rs`), a save from the attachment server (`session/desktop/download.rs`), and the key as a file through the save panel or the share sheet (`identity/key_export/`). `desktopNotificationDue`, `desktopNotificationOpened` and `menuCommandChosen` are `CoreEvent`s; the window's focus and a chosen menu item are told to the core (`Core::focus_changed`, `Core::menu_item_chosen`). A scripted computer is beside the port (`ports::desktop::testing::Scripted`). `desktop` and `key_export` are tables (399 of 420). The app keeps the window, the tray's icon, the Mac's menus, `notify-rust`, the dialogs and the links the system opens the app with (`desktop/shell.rs`), and hands a missed call and a text over the radio back to the core on a computer until `Notifier` is one port. **j**, done: `PushDevice`, and with it push. The port is the device's push service (its status, the question, a token asked for, FCM's own tokens on or off); beside it is `PermissionAsker`, the system's question in a build without push. Both are in `ports/push.rs`, with the types the system answers with, which the push and notify plugins have in the same shape and the app converts (`push/mod.rs`, `push/device.rs`). The flow, what a build without push has instead, the calls to MDK, the server of the build and what an interrupted sign-out gives back are `notify/push/`. A core that is given a device has the flow over it, one that is given none has the question only (`Core::push`); the build's feature `push` decides which the app gives. A token the system brings is told to the core (`Core::push_device_event`), and on a phone the registrations follow the runtime and the accounts from `Core::start`. `pushStatusChanged` and `pushRegistrationFailed` are `CoreEvent`s. A scripted phone is beside the port (`ports::push::testing::Scripted`). The eight commands about push are in the table of `notifications` (407 of 420). The app keeps the two plugins' adapters, the build's two values and Android's wake (`push/wake/`), which is a later step. **k**, done: `Background`, Android's foreground service that keeps the runtime connected while the app is away: its status, and the choice kept with the service started or stopped (`ports/background.rs`). Every other system's core is given none, and its connection is unavailable as it was. The rules of the switch (`delivery.rs`), how the service starts the runtime (`supervisor.rs`) and what Android's callbacks say about the network (`network.rs`) are `notify/background/`; the app's Android code names them as before. That the connection turned off by itself is told to the core (`Core::background_stopped`), and `backgroundConnectionChanged` is a `CoreEvent`. A scripted Android phone is beside the port (`ports::background::testing::Scripted`). `background` is a table, and `set_local_notifications_enabled`, which takes the connection with it when it turns off, is in the table of `notifications` (410 of 420). The app keeps the plugin's adapter, the process the service can start without the app (`process.rs`) and the JNI functions (`android.rs`). **l**, done: `Notifier`, a phone's notifications, and with it what the app followed and carried out. The port is the phone: a notification shown now or after its delay, the waiting and the delivered ones taken away, the delivered ones listed, the badge of the app's icon, the words of the actions, an action's end, the permission as the system says it now, its settings, and what the user does with a notification (`ports/notifier.rs`). A computer's core is given none. What the notifications keep (`LocalNotifications`: the presenter, the page's phone, one action at a time, the process's poster, that they are followed once), the subscription to MDK's notifications with its retries, a notification decided and shown, an action carried out on the app's runtime or on a frozen one, and the badge following the unread totals are `notify/local/`. On Android the service can show notifications before there is an app, so the app makes that state for the process and builds the core with it (`CoreBuilder::local_notifications`), as it does with the recovery of the connection. `Core::start` gives the phone the actions' words, listens to it, and follows MDK's notifications, in that order. `notificationOpened` and `notificationProblem` are `CoreEvent`s. A missed call and a text over the radio are the core's to show (`notify/notices.rs`): through the desktop integration where the core has a shell, else through the phone, and `CoreBuilder::notices` is gone with the app's choice between the two. A scripted phone is beside the port (`ports::notifier::testing::Scripted`). The four commands of `local_notifications`, `set_notification_preview_mode`, `mark_timeline_message_read` and the four by which an account leaves are in tables: all 420 are, and no file of `commands/` has a command of its own (P2.4's last step makes `pc-tauri` of them). The app keeps the plugin's adapter (`plugins/notify/mod.rs`), the conversions, the process's state and Android's JNI poster | L, in three | P2.1 | `pc-domain` names no Tauri type (G1) |
| P2.3 | `CoreEvent` and `EventSink`. The eleven events the core's own tasks and the accounts tell are done with P2.1a, and the contact within radio range with P2.1b; the others follow their code into the core (P2.4, P2.6). With P2.6d 25 of the 29 were `CoreEvent`s. **b**, done: the last four, which the app told by itself, are `session/app.rs` in the core. The runtime's state the core follows from the moment it is built and tells from `Core::start`. The window's focus, the app coming and going and a link the system opened are told to the core by whoever runs it (`Core::focus_changed`, `scene_changed`, `link_opened`), and the core tells the page; a scene's change is the core's type (`ports/platform.rs`), which the app converts the phone plugin's into. All 29 are `CoreEvent`s, and `bindings.rs` lists none of its own | M | P2.1 | the 29 events arrive under today's names; `bindings.ts` is the same |
| P2.4 | The command table and `pc-tauri`, one pull request per group of 4.3. A command's body moves from `commands/<area>.rs` into the area's `api.rs` with `State<…>` replaced by `core`; the command tests call the `api` function. In steps. **a**, done: the spike's code as it was (section 10, S1): `api!`, the shell's `table_commands!` and `Door`, `pc-devhost`'s calls by name, and the first seven commands (`app_info`, `send_text_with_client_token`, the five of the conversation window). The functions are in `core/crates/domain/src/api/<area>.rs` beside their table for now, and the app's commands stay in `src-tauri/src/commands/` until all are tables; `pc-tauri` is the last step. **b**, done: the conversation group, 54 commands: the sends and drafts of `messages` (what marks a message as read waits for the `Notifier` port, P2.2), `mutations`, `polls`, `threads`, `forward`, `search`, `link_previews`, `stickers` and `emoji`. The two search turns are the core's (`Core::searches`), not statics. A table's Tauri commands are in the area's module `table`, so the area's own names are the core's functions and a test's `use crate::commands::<area>::*` calls those. **c**, done: the chats group, 99 commands: `chats`, `groups`, `group_lifecycle`, `invites`, `people` and `safety`. Their test kits build a `Core`, three of them without Tauri; `CoreBuilder::people` gives a core the people's fetcher, which a test scripts. **d**, done: the identity group, 75 commands: `onboarding` (the two that read and clear the clipboard wait for the `Pasteboard` port), `devices`, `nip46`, and of `accounts` all but the four by which an account leaves, which tell push and the notifications (P2.2). `CoreBuilder::signer_relays` says where a remote signer is met. An area with commands of both kinds names them all in the order `bindings.ts` has them. **e**, done: media and the network, 53 commands: `media_read` (the hand-off to another app needs the shell's protection of the file, and the web view's word about the network its policy), `media_write` (the seven that upload and send; the eight that take files in need the picker, the staging folder and the shrinker of the shell, P2.2), `network` (not the network's return nor the build's servers), `storage` and `lifecycle`. **f**, done: 30 commands of four areas: `calls` (16; placing and taking a call ask the phone for the microphone, the loudspeaker is the phone's and the screen-recording settings the system's: four wait for P2.2), `updates` (all five: the two that took the app took it for the updater only, and their tasks start on the core's executor), `notifications` (the six of a chat's and the calls' choices; push and the preview mode wait for the `Push` and `Notifier` ports) and `subscriptions` (not `activate_account_scope`, which opens a paired radio on the shell's ports). **g**, done: linking by code, 11 commands, after the ports of P2.2e. `linking/device.rs` (2,062 lines, the driver of both flows on both devices) took the app only for three kinds of state and one event: it takes the core, its links are `Core::code_links`, and `codeLinkChanged` is a `CoreEvent`. The approval asks the port `OwnerAuth`, on a phone only, as before. `pc-domain` depends on `pc-linking` and `marmot-pairing` now, and the app on neither (363 of 420). **h**, done, after the last commands were tables (P2.2, P2.6): the tests of the commands are the core's. They called the core's functions already and are beside them now, `api/<area>_tests.rs`, as unit tests of `pc-domain`: 13,300 lines that build without Tauri. A kit that held a mock app for its state holds a `Core`; a window's messages arrive at a sink of the test's own, as the JSON the page gets, instead of a Tauri channel. The kits stay with the tests in `pc-domain` and do not go to `pc-testkit`: a kit builds a `Core`, and for `pc-domain`'s own unit tests the kit's `Core` would be another crate's type (the reason of P1.8). `pc-domain`'s tests take the relay from `pc-testkit`, which names nothing of `pc-domain`. With them went the tests of a process without the page (`notify/local/process_tests.rs`) and of a development build's secrets (`identity/accounts/keychain_tests.rs`). The app keeps what is its own: the four tests that call commands through Tauri's IPC (`accounts`, `scope`, `onboarding`, `nip46`), which go to `pc-tauri`; that a build has a media engine with its feature `calls-media`; and a Mac's picker and encoder into a draft (`media/write/draft_tests.rs`), on a client of `pc-testkit`. **i**, done: `pc-tauri` (`core/crates/tauri/`). The app's `commands/`, `bindings.rs`, `dispatch.rs`, `events.rs`, `schemes.rs` and the channel are that crate's, with `tests/dispatch_stack.rs` and the four tests through Tauri's IPC (`src/ipc_tests/`). `Front`, which makes each `CoreEvent` its Tauri event, came from the app's `launch.rs` into `events.rs`. The app calls `pc_tauri::install` on Tauri's builder for the handler and the schemes, builds its core with `pc_tauri::events` as what it tells, and gives it to `pc_tauri::hold`; the page's reload and the window's focus go through `pc_tauri::page_replaced` and `focus_changed`. Where it differs from the file map's `install(builder, core)`: the core is built in Tauri's setup, after the runtime, so it cannot be an argument of what is called on the builder before; `hold` takes it there. Only the core is in Tauri's hands now: the nine kinds of state the app managed beside it for the commands are read through it. `npm run bindings` builds `pc-tauri` alone. What the build is (`about()`, from the app's version and its build script) and the test of the page's content policy stay in the app. The crate's tests name MDK and `pc-marmot` for a runtime and its accounts; outside tests it names `pc-domain`, Tauri and `tauri-specta` | L each | P0.4, P2.2 | `src-tauri/src/commands/` is gone; `bindings.ts` is the same; the core's tests build without Tauri |
| P2.5 | The three URI schemes (D5). Done: `Core::avatar`, `Core::sticker` and `Core::attachment` answer an `http::Response`; the shell's `schemes.rs` registers them and calls the core | M | P2.1 | they answer the same bytes and headers; `api/media_read_tests.rs` passes |
| P2.6 | The shell's rules move: `plugins/notify/presenter.rs` and `actions.rs`, `plugins/background/supervisor.rs` and `delivery.rs`, the policy in `desktop/notifications.rs`, `push/flow.rs`. In steps. **a**, done: the desktop's files that name no Tauri, as the file map places them. Which notifications a computer shows and where a click goes is `notify/desktop.rs`; what the badge counts, what the menus offer, the user's choices, launch at login and how a saved file gets to the disk are `session/desktop/`; which links are the app's own and the names of saved files are `pc-rules` (`links.rs`, `files.rs`). The app names them as before (`desktop::badge` and so on). What is left of `desktop/` in the app is the window, the tray, the menu bar, the panels, the prompts for the owner, and the commands, which waited for `DesktopShell` (P2.2i). **b**, done: the rules of a phone's notifications. Which of MDK's updates becomes which notification, what a read takes away, where a tap goes and the channels are `notify/presenter.rs`; which response to a notification is which operation, how long it may take, what it does with MDK and what the user is told when it fails are `notify/actions.rs`. They were written in the notify plugin's types: what a notification is made of and what the phone says about one are defined in the core (`ports/notifier.rs`), and the app converts field by field (`plugins/notify/convert.rs`). The app still follows MDK's notifications and carries the rules out (`plugins/notify/mod.rs`), until `Notifier` is a port (P2.2l). **c**, done: what an Android push starts. Who takes the wake on (the running app, the service once, a job), the job to queue, one run of the job, the one try at a time with its ten seconds for the notifications, and the budget of four tries kept in a file are `notify/push/wake/`, with their tests; they named no Tauri and no Android. Their three locks are one process's by their nature and are on G9's list. The app keeps `push/wake/android.rs`, the JNI functions Kotlin calls them through, which names them as before. **d**, done: a phone's own call screen. What the system is told as the calls change and what its buttons mean (`calls/system.rs`) were the app's because they were written in the call plugin's types: a report, an end's reason, what the user did and a route are defined in the core now (`ports/call_screen.rs`), and the app converts case by case (`plugins/call.rs`). What carried the rules out moved with them (`calls/phone.rs`): it follows every account's calls from their start, names the other person, tells the system one report after another, knows whether the system holds a call (`PhoneCalls::held`, which keeps an iPhone's runtime open), and does what the system's buttons ask. The phone is the port `PhoneCallScreen` (tell, listen), given to the builder on a phone only; the loudspeaker left `CallScreen`, since the core tells the system itself. `callAudioChanged` is a `CoreEvent`. **e**, done: the app's life on iOS. When the runtime is closed and opened as the app goes and comes, what a call the system holds and a radio that carries the messages keep open (`scene.rs`), the background task that is ended exactly once (`background_task.rs`) and where the App Group keeps the files (`app_group.rs`) are `session/lifecycle/`, with their tests; they named no Tauri and no UIKit. The app keeps `plugins/lifecycle/ios.rs`, which tells them the phases and is their `BackgroundTasks` | L | P2.2 | G3: the shell is under its ceiling and names no MDK crate |
| P2.7 | The review rule starts: a pull request that changes `core/`, `src-tauri/` or `plugins/` is merged by a person who has read all of it, never by an agent. `CLAUDE.md` says so, so that an agent leaves such a pull request open and says which folders it changed | Brian: `CLAUDE.md` | P2.6 | the rule is in `CLAUDE.md` |

### Phase 3: the dev host

| Id | What | Size | Depends on | Done when |
| --- | --- | --- | --- | --- |
| P3.1 | `pc-devhost`: the server, worlds, one scenario. `src/backend/host.ts`. `npm run dev:host`. **a**, done: all of that, behind the crate's feature `host` (P1.8, step b), with a world built anew each time; `npm run test:host` runs the tests of `tests/host/` against it at both widths. What [dev-host.md](dev-host.md) has beyond it comes with the package that needs it: a world's platform and the refusal of a relay elsewhere (P3.2), snapshots (P3.3), controls (P3.4) | L | P2.4, P0.5 | the app runs in a browser against it: sign up, start a chat, send |
| P3.2 | A fake for every port, set by the world's options. In steps, by the rows of [dev-host.md](dev-host.md#the-platform). **a**, done: the options are the parameters of the page's address, read by the dev host; a world is a Mac, a Linux or a Windows computer or an iPhone or an Android phone (`Platform`, `OwnerAuth`, `DesktopShell`), and its core has the folders the app gives its own. **b**, done: a phone's notifications (`Notifier`, `PermissionAsker`), with the permission its address says. **c**, done: a phone's build with push (`PushDevice`), with the token its address says the system gives, or what it says the phone lacks. **d**, done: a world's core fetches nothing and offers a remote signer the world's relay (`CoreBuilder::pages` is new in `pc-domain`, beside `people`). **e**, done: a computer's updater (`UpdateSource`), with what its address says its checks find or why the build has none, and the link the app was opened with. **f**, done: an engine for calls (`MediaEngine`) on the world's own network, or none (in `pc-domain`, `calls_available` asks the engine a core was given whether it carries calls: `MediaEngine::carries_calls`). **g**, done: a world has a media server, for what is sent in a chat; pictures of people and groups cannot be in a world ([dev-host.md](dev-host.md#the-platform)). **h**, done: link previews, from the pages the dev host has, and the device's answer about diagnostics (`pc-domain` exports `FetchedPage`, which a `PageTransport` answers with). **i**, done: a computer's open panel and the Mac's Photos picker (`Picker`), with real files of the world's user. **j**, done: a phone's photo picker, photo library and share sheet (`Picker`), with `photos` and `save`. **k**, done: a device's clipboard, in memory (`SecretCopies`, `Pasteboard`), and a computer's save and folder panels, whose user agrees at once (`DesktopShell`). **l**, done: a phone's own call screen (`PhoneCallScreen`), which answers for the loudspeaker, and an Android phone's background service (`Background`). **m**, done: the radios near a device, to pair (`RadioPorts`), as mock radios on a mesh of the world's | L | P3.1 | each address of today's fake that sets a platform has its option ([dev-host.md](dev-host.md#the-platform)) |
| P3.3 | Scenarios and the other people in them. **a**, done: a scenario fills the page's own person too, and `default` is Ava's account with the chats the fake starts with, built anew for each world. **b**, done: a world starts from a snapshot of its scenario when it is asked for with a slot, as the tests' fixture asks (`TestRelay::start_with` and `events` in `pc-testkit`, `MemorySecretStore::copy` in `pc-marmot`'s test support). **c**, done: the fake's call worlds, `call-incoming`, `call-answered` and `call-failed`, which are `default` with a call that begins when the page follows its calls. **d**, done: the dev host is built with its dependencies optimized (the profile `host`), and its SQLite does not count its memory, the two things spike S2 left for it. **e**, done: the list of what today's browser tests start from, [browser-tests.md](browser-tests.md), which names the scenarios still to come; each is made when the first folder that needs it moves (P3.5) | L | P3.1 | each world of today's fake has a scenario ([dev-host.md](dev-host.md#scenarios)) |
| P3.4 | The test's controls: `intercept.ts` for holding, refusing and failing a command and for answering one with what the test gives, and the controls over the other people. **a**, done: `intercept.ts`, which a page over the dev host has as `window.host`. **b**, done: a test has somebody else of the world do something, by any command of their core (`POST /worlds/<id>/as/<name>`, `world.as("Ana")` in the fixture) | M | P3.3 | every control today's tests use has one ([dev-host.md](dev-host.md#controls)) |
| P3.5 | The browser tests move, one pull request per folder of `tests/browser/` (about ten). Both back ends can be chosen until the last. A test of a state that only hand-made data gives uses the stub ([browser-tests.md](browser-tests.md)). **a**, done: a file of `tests/browser/` runs against either back end once its `test` is that of `tests/browser/either.ts` and `tests/host/both.ts` lists it. The address it loads says which world: `/` is one of `default`, `/?new` one of `new`, and the other parameters are the world's options. Nine files of the whole app do, 31 tests ([browser-tests.md](browser-tests.md#the-first-files)); `npm run test:browser` and CI run them against the fake as before. **b**, done: eight more files, whose tests that load the app (ten) run against the dev host too; their other tests load a page that makes its own fake, in both runs. **c**, done: five of the seven files that waited: `default` has a second profile, a world answers for the Nostr addresses of its people, the dev host names the MDK it links, a sign-up's one error of a world is left out of what a test allows, and a time a test fixes is the present ([browser-tests.md](browser-tests.md#the-first-files)) | L each | P3.2 to P3.4, P3.6 | all 819 tests pass against the dev host or, for such a state, the stub, at both widths, light and dark; the suite takes no more than 1.5 times as long as before |
| P3.6 | The stub and the fixtures, for component tests and for the browser tests of a state that only hand-made data gives. **a**, done: the stub, `src/backend/testing/stub.ts`, and the tests of the back end's own hooks (`src/backend/hooks.test.tsx`) run on it and no longer on the fake. Still to do: the fixtures the dev host writes, and the Rust test that keeps them true | M | P3.3 | a Rust test fails when a fixture the dev host writes is stale, and when a hand-written one is not a value of its type |
| P3.7 | The browser tests' fake is switched off: `create.ts` picks the dev host outside the app. `verify.sh` and CI build the dev host first (section 8) | Brian for the two guarded files | P3.5 | `npm run dev` and `npm run test:browser` use the dev host |
| P3.8 | The end-to-end scenarios run on the dev host: a dev host process per person and the tests' relay in a process of its own, as the harness started two apps and the relay. `tests/e2e/harness/processes.ts`, `fixtures.ts` and `steps.ts` stay; the front end uses `src/backend/host.ts` in place of the bridge's client. **Done**, with P3.9: a dev host started with `--relay` has its worlds on that relay, each one person alone (the scenario `alone`); the front end is the release build, served by `vite preview`; the scenarios were brought up to the screens of today, which they had fallen behind while nothing ran them ([e2e.md](../e2e.md)) | L | P3.3 | the 31 scenarios pass on the dev host, each five times in a row; `npm run test:e2e` builds no app |
| P3.9 | The bridge goes: `src-tauri/src/e2e.rs`, the feature `e2e`, `tests/e2e/bridge/`, `tests/e2e/harness/hub.ts`, the bridge's part of `docs/e2e.md`. What only it tested gets two small tests. One in `pc-tauri`, with Tauri's test web view as `tests/dispatch_stack.rs` makes it: sign up, subscribe to a chat over a real `Channel`, send, and see the message on the channel and the event under its name. One in the smoke open (`smoke.rs`): the packaged app's page gets one message over a channel, so a release build's web view is tested too, which the bridge never did. `packaging/package.ts` still refuses a package that reads the bridge's variable. **Done**: `core/crates/tauri/tests/web_view.rs`, and in the smoke open the page opens the subscription that needs no profile, listens for `accounts-changed` and makes a profile, for which the smoke's runtime names a relay that does not answer | M | P3.8 | no file names the feature `e2e`; both tests pass, and fail when a channel's message is dropped |

### Phase 4: the logic moves

One slice per row of the table below. A slice does all of this, in one pull request or a short chain:

1. The view model, the intent or the state machine in Rust, with tests over a real runtime.
2. The front end changes to show it and send it.
3. The TypeScript logic, its unit tests and its part of the fake are deleted. Component tests of the area use the stub.
4. The guards' ceilings go down to the new numbers (G4 to G7).
5. `## Differences` in the pull request names each behaviour that changed, for example a rule that was only in
   TypeScript and is now enforced.

| Id | Slice | Inventory items | Why here |
| --- | --- | --- | --- |
| P4.1 | The core's settings store, and `import_web_storage` (C8, C9). **Done**: the store (`session/settings.rs`, a file in the device's folder), the import, and the settings with no logic of their own. A key that a state machine or a view model reads moves once, with the slice that moves that logic, through the same import: W-3 to W-5 with P4.2, W-6 with P4.6, W-7 with P4.7, W-8 with P4.8, W-1 and W-2 with P4.14, W-15 and W-16 with P4.15, W-14 with P4.17, W-9 and W-10 with P4.20, W-23 and W-24 with P4.22, W-11 to W-13 with P4.23 | W-17 to W-22, S-35, X-3 | every later slice stores something |
| P4.2 | The app lock. **Done**: `session/lock.rs` runs it, fed by the scene; the page draws its state; W-3 to W-5 are imported before the lock says how it is | S-1, W-3 to W-5 | security |
| P4.3 | What came from others: sanitising text, the Markdown tree, links and their warnings, GIF admission, reading shared documents. **Done**: a message comes with its body (`rules/src/message_body.rs`): the text made safe and bounded, its looks, each link with what pressing it does (`rules/src/link_policy.rs`), and what it may preview. MDK's Markdown tree no longer crosses the door. The page writes three things into the body: the names of those mentioned, moments, and its word for a picture. The core says whether a GIF may play, attached (`attached_gif_plays`) or at GIPHY (`media/src/gif.rs`), and reads a shared text file or contact (`document_preview`, `media/read/document.rs`). Text that is not a message's body (a poll, a caption, a reaction) is made safe on the page until its slice | C-8, C-9, C-22, C-23, C-35 | security |
| P4.4 | Links into the app, QR codes, invite links: one `resolve_link`. **Done**: `rules/src/links.rs` reads a link, a scanned code or a pasted reference (`parse_link`), and nothing else does: `resolve_link` answers what it names, the search for people reads it through the same rule, and `chat_link_destination` says in which account a chat opens. The page does what it is answered. It still writes the profile's link (O-32) | S-13 | security |
| P4.5 | Keys: formats, the export password, the clipboard. **Done**: `classify_key_input` says what a text of the sign-in's key form is, and the page reads no key; the core keeps the paste of a key and takes it off the clipboard when `begin_onboarding` ends or the form is left (`key_paste_began`, `key_paste_made`, `key_form_left`); a protected copy's password has its minimum in the core, which refuses a shorter one, and the page reads it from `limits`, the first of them (C6). The sign-in's steps are still the page's (O-6) | O-7, S-19 | security |
| P4.6 | Removing an account, wiping, erasing: one command each. **Done**: `sign_out` answers whether the account is signed out, and `remove_account` takes an account's id and answers for one that is gone already, so the page asks nothing before or after; the core keeps that an erase of everything was begun (`session/settings.rs`, W-6) until `finish_app_data_erasure`, which the page calls when the web view is empty too, and which stays for as long as the web view keeps something of an account (W-7 to W-16); the files pictures were cut from are the core's (`chats/people/originals.rs`, W-25, handed over once from IndexedDB) and go with any account and with an erase. What the page still keeps of an account goes when the core says `accountRemoved`, and moves with its own slice | S-3, O-33, W-6, W-25 | privacy |
| P4.7 | Nicknames, the one name a person is shown under, and what a notification may say. **Done (a)**: the names an account gives to others are the core's (`chats/people/nicknames.rs`, `nicknames.json` beside MDK's folder, W-7 handed over once; commands `nicknames` and `set_nickname`), go with the account, and name the sender in every notification the core makes: on a computer, on a phone while the app runs, in a push wake, and of a missed call. A call that rings while a computer's window is not in front (`notify/calls.rs`) and a contact within radio range (`notify/radio.rs`) are decided and named in the core and reach the page as `desktopNotificationDue`, which the page only words. **Done (b)**: the name somebody is shown under is chosen by one rule in the core (`chats/people/types.rs` `shown_name`) in every answer that names a person (`displayName` of a known person, a profile, a search result; `resolvedName`), and `contacts` gives a picker's people in their order with who is followed (`accountFollows` is gone). The page puts the nickname first with one helper, `shownName`, and derives no name from a profile; the nickname moves into the core's answers with the view models of P4.9 and P4.17 to P4.19 | S-10, S-11, S-12, O-27, O-28, W-7 | privacy; notifications on a phone cannot use nicknames today |
| P4.8 | Deleted for me, blocked authors: applied in Rust's windows, search and gallery. **Done**: what an account deleted for itself is the core's (`conversation/hidden.rs`, `hidden-messages.json` beside MDK's folder, W-8 handed over once; command `hide_message`), goes with the account, and with what the people it blocked wrote is left out of the conversation window, both searches, `timeline_messages` (whose page says where it began, `oldest`) and the gallery (`conversation/withheld.rs`). A window follows MDK's block list and the hidden messages of its chat, and is sent again when either changes; a blocked person's radio row is left out too, which MDK cannot do. MDK 0.24 leaves blocked people out of its own rows already, and an answer to one of them keeps its quote's place without a preview, so the page shows "Message unavailable" there. The page keeps no list of either and filters nothing | C-16, W-8 | privacy |
| P4.9 | The message view model (C1): kind and content, delivery, actions, summary, quotes, custom emoji, previews. **Done (a)**: each message and each quote comes with `content`, what it is (`conversation/content.rs`: a text, a location, a contact, a GIF at GIPHY, a poll, what an agent did, a line of the group, a call, what the app cannot show, deleted, or nothing to show), and each message with `mine` and `delivery` (Q4). The page knows no Nostr kind and reads no tag or invalidation to draw a message; it still writes what it sends as a location or a contact until P4.11, and reads a chat row's preview until P4.17. **Done (b)**: each message comes with `actions`, what the message allows (`conversation/actions.rs`: retry, reply, forward, copy, edit, and how it is deleted), and a window's header with `canModerate` and `composer`, whether something can be written and why not; a group's record says whether it `takesMedia`. The page joins what a message allows with what the account may do in the chat, and reads no invalidation to decide it. How many sends may wait stays the page's until P4.11. **Done (c)**: a window's people come named by what the account calls them first (`nickname`, and `displayName` with it), and an open window is sent again when the account changes a name (`NicknameChanges`, followed with what is withheld). The page names the senders, the quoted, those mentioned and those in a line of the group from the window's people, and no longer from its own copy of the nicknames. A quote's words are the page's (C5) from what the core says the quoted message is: its `content`, its deletion and its sticker; the first line of its text is drawn from its body as the bubble's is, with the names and moments the page writes. **Done (d)**: each message comes with `textRuns`, its text cut where it draws the picture of a custom emoji, and `emojiPictures`, the attachments that are such pictures and are not forwarded (`conversation/custom_emoji.rs`). The page reads no tag to draw a custom emoji or to forward | C-4, C-5, C-6, C-20, C-21, C-30, C-31 | everything in the conversation builds on it; shared with `notify` and the chat list |
| P4.10 | Threads, reactions, polls, the emoji and sticker library. **Done (a)**: each message of a window comes with `replies`, how many answers in its thread the window has, and `threaded`, whether it is in the thread of a message the window has and so not in the conversation; each message says whether it quotes in its thread (`quotesInThread`, from its `q` tag). MDK 0.24 counts no answers, so the window counts those it has loaded, as the page did. The page reads no tag. Whether a thread can be answered stays the page's, and so does reading MDK's refusal of a parent that is gone, until the sends are the core's (P4.11). **Done (b)**: `create_poll` takes the poll as it was written, how long it lasts and what it answers; the core makes its text as MDK takes it and refuses what is wrong with `PollRefused` and its field (`conversation/polls/draft.rs`), and `limits` has how many options there may be. `send_sticker` takes what it answers too, and the core writes the reply's tags (C-19). The page checks no poll and writes no tag. **Done (c)**: the core keeps each account's library of sticker packs and emoji sets, and the page follows it (`openLibrary`, `conversation/emoji/library.rs`): what is installed, the installs under way and how far each is, which MDK counts and the core reads every 200 ms instead of the page asking, and `automaticPacks`, the packs whose stickers load without a tap. An install is known by its set; the relays are read once a session unless asked again, and an author's sets whenever a whole key names one; a set says the hosts of its pictures (`hosts`). `installedCustomEmoji` and `mediaAutoDownloadsNow` are gone: the library has what they answered. Who reacted and who voted (C-34) move to P4.11, as they show reactions and votes that are on their way. **Done (d)**: a window closes a poll it shows at its deadline (`conversation/polls/clock.rs`): MDK says whether a poll is open only when it reads the row, so the window is converted again when the next one closes, and sends it closed; each message's `actions` say whether it can be voted in (`vote`: a poll that is open and reached the group, one a recipient confirmed included). The page keeps no clock for a poll and reads no delivery to vote. What a press chooses (`toggledSelection`) goes with the vote that is on its way, to P4.11 | C-17, C-18, C-19, C-36 | |
| P4.11 | The composer: drafts, sends, what is on its way, retries, mentions, the read marker; who reacted and who voted. **Done (a)**: a window has the account's media messages on their way at its end, as rows the core makes as MDK's will be, until MDK's row with their token is there (`conversation/outgoing.rs`); each has `outgoing`, its attachments, whether they are still handed over, and how far its upload is, which the window reads every 250 ms while one is uploaded. The outbox has a message from its Send, while its files are copied out of the draft. The page makes no row of a media message and asks for no upload's progress; it keeps when each is settled, for the texts sent after it, and which failed, to tell, until the texts are sent by the core. **Done (b)**: the core sends the texts too, with an answer or without, through the same outbox (`sendOutgoingText`): a text waits for the messages sent before it, is kept as failed when the app quits, has Retry and Delete as a media message has, and is refused when it is blank, longer than `limits.messageLengthMaximum` (`MessageTooLong`; it is never shortened) or when the chat has 200 still being sent. `replyToMessageWithClientToken` and `sendMessageDraftWithClientToken` are gone. The page keeps no row of a text on its way, no queue of sends and no count of them: Send empties the composer, the draft lets go as at any change, and a text the core refuses comes back when nothing was typed since. **Done (c)**: the core tries a message relays refused again (`retryFailedSend`, `conversation/messages/retry.rs`): the attempts, what each error means, and how the row shows meanwhile, which the window lays over MDK's row (sending, then sent until MDK's row says so). The page asks once and says how it went; it keeps no delivery of its own and reads no message to find one. **Done (d)**: the core keeps the read marker (`markSeen`, `conversation/read_marker.rs`): the page says which messages are on the screen while the app is in front, and the core marks the newest one that can be marked once the scrolling stops, from the places of the chat's open window and what MDK saved as read; it waits for a runtime that does not run. The page keeps no order key of MDK's to mark. **Done (e)**: the core keeps each chat's composer (`conversation/composer/`, `openComposer`): what is written and its draft, saved 250 ms after the last change, read patiently while the runtime does not run and again when it runs, the conflict with a draft changed elsewhere, who can be mentioned and by which name, the keys that go into the draft and the message for the names in the text, the length as it is sent, and Send, which hands the text or the draft's attachments to the outbox and gives back what it refused. The page keeps the field's text for each keystroke and tells each change with a sequence; it shows what the core says once the core has its last change (C-1, C-10). It no longer reads the draft, the roster or a key, makes no text of a mention, and starts no media message itself. **Done (f)**: the core lays an edit, a deletion for everyone and the account's reactions over MDK's rows from when they are asked for until the rows have them, and takes back only what a refusal changed (`conversation/mutations/pending.rs`, C-3); it decides which reactions overlap and sends nothing for those, and after a `ReactionNotFound` shows the reactions MDK says the account has. The page keeps no edit, deletion or reaction of its own and lays nothing over the window; it keeps what was deleted for the user since the chat opened, for the media viewer. **Done (g)**: the core keeps who reacted to a message (`openReactionDetails`, `conversation/mutations/reactors.rs`, C-34): grouped by emoji with the account's reactions on their way, and read again when MDK says the chat changed, when those on their way change, and when the runtime runs again. The page names them and orders them by name, and reads nothing again itself. **Done (h)**: the core keeps who voted in a poll (`openPollVotes`, `morePollVotes`, `conversation/polls/votes.rs`, with `conversation/follow.rs`, which both sheets share): a page at a time, by option, with who the account blocked marked, read again from the start when MDK says the chat changed or the runtime runs again, and whether the poll is gone. The page shows it and asks for the next page; it reads no votes, keeps no cursor, and no update of the window that only moves its revision reaches the screen any more. **Done (i)**: the core runs a window's commands (`conversation/navigation.rs`, C-33): one at a time with its newest revision, a command other states overtook tried again up to three times, what waited behind a jump or a move to the latest dropped, no other page while one MDK still makes may come (`awaitingPage`), nothing asked for the latest while the window follows it, an anchor only when it changes, a page around the message the user sees, a jump to a message the window has as an anchor, and a window whose message is gone opened at the latest (`targetGone`). The commands take no revision, count or deadline. The page keeps what the reader wants (`intent`), whether a page loads, and how its jump ended. **Done (j)**: each row has its place in MDK's order as text that sorts as the rows do (`orderKey`, C-7), which the down arrow compares; the page builds no order key and reads no epoch for it. **Done (k)**: an answer in a thread and an edit have a composer in the core too (`openTextComposer`, `conversation/composer/text.rs`, C-10): who is mentioned, with the chat composer's members, the text that is sent, whether an edit changes it, and the Send, by the token of a message not published yet. The page keeps the field's text and tells each change; it has no mention rules but what is typed after an "@" and who matches it. **Done (l)**: a press on a poll's option goes to the core (`voteInPoll`, `conversation/polls/choice.rs`), which decides what it votes for and lays the vote on its way over the row as `pendingSelection` until MDK's row counts it, as it does an edit (`mutations/pending.rs`, C-3). The page keeps no vote and reads no row to vote. **Done (m)**: each reaction in a window says what a press on it does (`press`, `conversation/mutations/press.rs`, C-34): take back all of the account's reactions when it is the only one, add another's when it is one emoji (`pc_rules::emoji`), or show who reacted. The page has no rule for a press | C-1, C-2, C-3, C-7, C-10, C-11, C-32, C-33, C-34 | the largest state machine in the front end |
| P4.12 | Attachments: admission, kinds, the media send, voice, forwarding, downloads, progress. **Done (a)**: the composer takes the files (`addComposerAttachments`, `conversation/composer/attach.rs`, C-12, C-14): it refuses what does not fit before a file is read (`media/write/admission.rs`: how many, how large, nothing in it, too much together), keeps the tiles of what is on its way in and how far each is, which it reads every 250 ms, the tiles of what the Mac's picker still copies, and the refusals until they are dismissed, files are added again or the message is sent; new sound takes the place of the text and of the earlier sound. The page reads a file only once the core gave it a tile and brings it by that tile (`stageComposerAttachment`); it measures nothing, keeps no tile and no refusal, and asks for no progress. **Done (b)**: a recording goes to the composer too (`addComposerVoiceNote`, `conversation/composer/voice.rs`, C-29, S-36): it refuses it when the message is full but the sound it replaces, puts it in place of the text and the earlier sound, names it, and says whether the hold that ended it sends it, from what the composer had when the hold began (`beginComposerVoiceHold`). The page records and keeps the bytes to play back; it reads no draft, changes none (`beginDraftChange` and `endDraftChange` are gone), and asks for no copy's progress. The bit rate and the waveform of a recording (C-28) came in (f). **Done (c)**: the core asks for an attachment and waits for it (`acquireAttachment`, `media/read/acquire.rs`, S-15): it answers when the attachment is kept here, with its reference and size, or why it will not be (no key, failed, no room, unavailable, too large, larger than a preview, gone meanwhile); it judges each of the 19 states of a download. The page makes the address and stops waiting when it is asked to; it follows no download to wait for one and keeps no table of states. **Done (d)**: the core forwards (`prepareForward`, `sendForward`, `forwardDestinations`, `conversation/forward/plan.rs`, `destinations.rs`, C-15): it gets every attachment of the messages before anything is sent, names what cannot be had, keeps 30 messages and 50 MiB a message, gives each message in each chat a token kept with the forward, sends one chat after the other, counts what MDK took, and offers the chats where the user can write. The page gives it what the window shows of each message, and keeps the 30 and the 5 to draw the selection and the check rows. **Done (e)**: the core says what an attachment is (C-13): each reference has its `kind`, `isGif`, `extension` and `documentFormat` (`conversation/media.rs`, `Nature`), and a draft's attachment, one on its way and one of the storage settings their `kind`. The page has no table of types and reads no name to tell a kind. **Done (f)**: the core makes a recording's waveform of the levels the recorder measured (`waveform::from_levels`, C-28), and says what a voice note is recorded at (`voiceBitsPerSecond`, by the saved quality). The page hands over the levels and asks the microphone for that rate. A sound that came is still decoded in the web view for its length and waveform (`voice/analysis.ts`): MDK sends neither, and the core has no decoder for the Opus some web views record (that would take libopus, a C library, into the core); the web view decodes whatever it plays. **Done (g)**: `attachmentPreview` and `findAttachment` (S-16), which paged the history on the page, had no caller left and are gone; the shared media library's own paging is P4.13's | C-12, C-13, C-14, C-15, C-28, C-29, S-15, S-16, S-36 | |
| P4.13 | Search, shared media and links, finding a message. **Done (a)**: the core searches all messages and a conversation from the query as typed (`searchMessages`, `conversationSearchMatches`, `api/search.rs`, `conversation/search/text.rs`, C-25, C-26): it cuts the words, picks the chats (the list and the archived ones, asked again while MDK prepares one), names the senders (the account's nickname, else the name known here), cuts the snippets and adds each chat's row, and answers the words. The page sends the query, draws the answer and marks the core's words in the current match; it has no word rule, no snippet and no name of its own. **Done (b)**: the core reads a chat's links for the shared media library (`sharedLinks`, `conversation/search/links.rs`, C-24): from the newest 2000 messages the account sees, where the searches read them, each link once a message, cut from its punctuation, drawn on one line and flagged when its host is in `xn--`, and it says where it stopped. The page asks once and draws the answer; it reads no message for links and keeps no link rule. **Done (c)**: the core finds a message by its id (`timelineMessage`, `api/mutations.rs`, C-27), for the viewer's Forward and Delete when the message is not in the window; none when it is gone or the account does not see it. The page reads no rows around the message's time. **Done (d)**: the pages of a chat's attachments have no pictures of custom emoji, and the core reads past pages left empty so, 20 at most (`attachmentHistoryPage`). The library reads one page for each it shows, and neither it nor the viewer tells the emoji apart. **Done (e)**: the core answers what the viewer pages through (`mediaGallery`, `media/read/gallery.rs`, C-27): the chat's pictures and films of messages the account sees, oldest first, an album in its order, no GIF, from the newest through the message it was opened at and a page older, and the older ones a page at a time. The page puts what is not sent yet after them, shows the loaded messages' until the core answered, and reads again around what is shown when anything changed; `joined`, the merging refresh and the history's own paging are gone | C-24, C-25, C-26, C-27 | |
| P4.14 | The session, the start of the app, whether there is a network. **Done (a)**: the page tells the core what its web view says of the network, at the start and at each change (`networkChanged`, `network/online.rs`, S-39), and nothing else: the core decides that the network came back (a word of `true` after one of `false`, where Android does not tell), what is downloaded by itself, and whether the app is offline, once the network stayed gone for three seconds; `offline` answers it and `offlineChanged` follows it. `connectivityRestored` and `setMediaConnectivity` are gone, and the page has no timer of its own. **Done (b)**: where the app is (S-2, W-1, W-2) is the core's root (`session/root/`): the phase, the accounts that can be opened, the active one and the setup the sign-in shows, the retries of the accounts' read on six codes, what a list the core tells takes, the choice kept for the next start in `settings.json`, and the accounts held back while their sign-up or setup is not finished. It reads nothing before the page opens it (`openRoot`), after the web view's keys were handed over; each change is told as `rootChanged`, not a subscription, as it must reach the page while the runtime does not run, and the page shows the newest version. What the user does is `sendRoot`: `retry`, `select`, `chooseProfile`, `refresh`, `enter` (the chats of an account whose sign-up or setup finished here) and `closeSetup`. The page's `signUp.accounts` and `signIn.accounts` are gone. **Done (c)**: what the settings show of the profiles (S-33): which the switcher lists, the active one first, the others beside the active one, those only their key brings back, and each row's mark come with the root's view (`profiles`, of the newest list the core read or told), by the accounts' refs; each account's count and what is unread in the others come with the attention (`rowCount`, `elsewhere`), which is told again when another account is active. The page joins the refs with the accounts it reads, and keeps the rows where they were while the switcher closes | S-2, S-33, S-39 | |
| P4.15 | Sign-up, account setup, sign-in, recovery. **Done (a)**: the key form signs in with `signIn` (`api/onboarding.rs`, O-6): what MDK refuses until the user decided comes back as a question (`removeUnlinked`, `recover`), and the same call with the user's yes takes the steps, removing the unlinked account and beginning again, or resetting the setup. The page asks and calls again; it reads no error code and removes nothing itself **Done (b)**: the recovery before the key form (O-9). Which profiles are broken and which need only their key, what their owners published, and what a reset or a removal takes are the core's (`identity/onboarding/recovery.rs`, `recoveryProfiles`, `recoverProfile`, `removeBrokenProfile`); what the recovery did is kept while the app runs (`Core::recoveries`). The page shows the profiles, runs one action at a time and keeps a card as it was until it is done. **Done (c)**: the relay lists of the account setup (O-4, O-5). Which address is a public relay's, its host and its text are `pc_rules::relays`; a repair's rows, whether it can be approved, the list the user edits and what is wrong with it, whether a proposal is valid and the defaults come with the snapshot (`identity/onboarding/relays.rs`), and the editor asks `enteredRelay` and `checkRelayDraft`. The page keeps `address.ts` for the settings' relays (S-9, P4.24) and the fake; what a relay step offers is still the page's (`plan.ts`, O-3, with O-2). **Done (d)**: the account setup runs in the core (O-2, `identity/onboarding/setup.rs`). It keeps the latest snapshot and the one a running command started from, runs one command at a time and the checks after it, and says what failed, whether something waits for the person and whether the chats can be opened (`SetupView`). The screens follow it with `openAccountSetup` and send it `sendAccountSetup`, `cancelAccountSetup` and `refreshAccountSetup`; whether the updates reach the screen, the step being reviewed and the chats opening are the page's. The single steps (`advanceOnboarding` and the others) stay commands: the fake's copy of the setup sends through them, so that its tests can hold and refuse one. **Done (e)**: the checklist, the profile's screen and the notice about this device (O-3, first part, `identity/onboarding/plans.rs`). How a step is shown, whether a step without a form failed and its findings each once, which step is reviewed and whether the checks stopped, what the profile's screen offers and the day another installation published come with the snapshot and the `SetupView`; the page words them. Which accounts can be used moves with the session (P4.14). **Done (f)**: what a relay step offers and says (O-3, second part, `identity/onboarding/relay_plan.rs`): its actions and those asked about first, whether it is stuck, its status, title, explanation and findings each once, what its action publishes, the lists it shows and whether the proposal is inconclusive come with the step (`relayPlan`), and the offers for when the screen goes back to editing first. The page keeps what its own last action led to, a failed edit, search or check, and words the rest. **Done (g)**: the sign-up runs in the core (O-1, `identity/sign_up/`), with its journal in a file of the device's folder, which takes the web view's once (W-15). It creates the account, waits for its setup (every 250 ms, up to 60 s, resuming it after a failure), uploads the photo, publishes the profile and makes the note to self, one run at a time, and finds the account it made after a restart; starting over removes it. It keeps the invite an opened link leads to and says which account is held back meanwhile. The screen follows it (`openSignUp`), reads what an earlier run left once (`restoreSignUp`) and sends it what the user does (`sendSignUp`); it keeps the field's text while an edit is on its way, the photos it chose, and the opening of the app with the account | O-1 to O-6, O-9 | |
| P4.16 | Remote signers. **Done (a, b)**: what a state allows (S-34): the signer's status says what the settings offer (`actions`: the way back that fits the state, then Disconnect), and the updater's whether About shows it, the row's button and the band (`shown`, `rowAction`, `band`). The page leaves out "I've finished" until it opened the check's page, which only it knows. **(b)** the pairing (O-8): a flow in the core that the screen follows and sends what the user does; the review of the grants comes by group. The page keeps the link's text, the clipboard and the opening of a check's page | O-8, S-34 | |
| P4.17 | The chat list: rows, actions, note to self, left chats, search, the cards. **Done (a)**: a row says whether it is the account's note to self (`noteToSelf`, `chats/list/notes.rs`), from its first state: the core reads the members of a row of that name once, before it sends the row. The page keeps no store of them and reads no members to draw a row, a card or a conversation. **Done (b)**: a row says what its swipes and its menu offer, in order (`offer`, `chats/list/offer.rs`): a chat of two is deleted and not left, the note to self is not left, a leave under way offers neither. Read from a row is one command (`markChatRead`), and a mute is asked for by its length (`setChatMuted` takes a `MuteDuration`), its end measured by the core's clock. The page only draws and words the actions. **Done (c)**: a row says what it is called (`title`: the account's name for the other person first, then the note to self, then MDK's), the state beside it (`status`), its `badge`, and what its preview says (`saying`: a departure, a request, the draft, nothing, or the last message with who sent it, named as the account names them, and what kind it is), with `expiresAtMs`. An open window is sent again when the account renames somebody (`Renaming`). The page reads no kind, membership or nickname to word a row; a blocked peer's preview is still the page's. **Done (d)**: a search is one command (`searchChats`, `chats/list/search.rs`): the core builds MDK's query, cuts the text to what MDK takes, reads the chats and the groups the account left that it finds, and answers with the windows that show them and whether more were found. The core waits while MDK prepares the list, for the search and for `chatListIds`; the page builds no filter tree and retries nothing by error code. **Done (e)**: a tab or what a search found is one window (`openChatsWindow`, `chats/list/with_left.rs`): the core merges the groups the account left into the chats' window in MDK's order (the archived ones under Archived), counts its own sequences, and sends a page, an anchor or the way to the top to the window it is for. The page names the tab and keeps no merge, order or query of its own. **Done (f)**: the core keeps the muted chats of the active account archived while the device asks for it, whatever is on screen (`chats/list/muted.rs`, which follows the settings' changes), and gives a direct chat started without a time the device's default timer. **Done (g)**: what the device knows of a profile's backup is the core's (`identity/backup.rs`, `backups.json` beside MDK's folder, W-14 handed over once; `profileBackup`, `markProfileBackedUp`, told by `profileBackupChanged`), and goes with the profile. The core looks for the first real chat among the newest active and archived chats while the account is open (`chats/list/real_chat.rs`), and says whether the chat list offers the backup now and when it will next (`backupCard`, `backupCardShown`), for a key this device holds. The page keeps the card it shows until it is put away or the profile is backed up. **Done (h)**: the first days of a profile are the core's (`openFirstDays`, `chats/list/first_days.rs`): how many chats besides the note to self the newest active and archived ones hold, and which people card is due, with the days its invitation link has left; the core sends the answer again when a chat, an invitation or the day changes. The page draws the card and Get set up and counts nothing | O-10 to O-14, O-16, S-20, S-28 to S-30 | |
| P4.18 | People and profiles; the wall's back end, if it is built by then. **Done (a)**: the other person of a direct chat that MDK cannot name has their profile fetched by the core while a window of the chat list shows the row, and one not found is asked for again after a minute, then twice as long each time, at most an hour (`chats/people/warmup.rs`). The page asks for no profile to name a row. **Done (b)**: what a screen shows of somebody is one subscription (`chats/people/followed.rs`): `openPerson`, for a profile's screen, sends what the device knows and then what the relays have; `openPeople`, for a list, sends what it knows of each, once each in their order, and then the profiles of those it had no name for, fetched one after the other. The page fetches no profile to name somebody. **Done (c)**: the form of the own profile is the core's (`identity/profile_form.rs`): what it starts from (`profileDraft`), whether it has a name, which field cannot be published and what Save publishes (`checkProfile`), with the rules of `pc-rules` that notifications already used. Somebody's profile comes with its well-formed `address` and its `about` made safe to show. The page keeps what is typed and when an error is said; it cleans and checks no field. **Done (d)**: a picker of people is the core's (`chats/people/picker.rs`): `openPeoplePicker` reads the account's people once and sends, for what is typed (`typeIntoPeoplePicker`), those of them it matches, then those a search finds once the typing stops, each once and those followed first; or the one person a key, a link or an address names, whether that address is theirs, and whether they are one of those never offered. It says what the list shows when it has nobody, the name to invite, and fetches the names of the account's first people it lacks. The page keeps the text and words what it says. **Done (e)**: whether a profile offers Follow is the core's (`followState`): one of this device's own accounts is not followed from here, and not asked about; `canFollow` is gone from the page. The picker names people without the nicknames of this device's own accounts, as the page did. X-1 and X-2 wait for the wall, which is not built (`src/backend/wall.ts`). **Done (f)**: a notification's picture is checked as before a fetch (`address::image_url`), as Q5 was answered | O-15, O-32, S-31, X-1, X-2 | |
| P4.19 | Groups: leaving, ending, changing, invitations, notices, recovery | O-17 to O-26 | |
| P4.20 | Devices and linking; joining by an invite | O-29, O-31, S-14 | |
| P4.21 | Calls | S-4 to S-7, S-37 | |
| P4.22 | The radio | S-23 to S-27 | |
| P4.23 | Notifications, push and the background connection | S-8, S-21, S-22 | |
| P4.24 | Relays, key packages, storage, updates | S-9, S-17, S-18, S-32, S-38 | |
| P4.25 | The fake is deleted. `src/backend/` is as in 4.8 | | all above |

P4.1 to P4.8 go first, in that order. After them, slices of different groups can run side by side; P4.9 comes before
P4.10 to P4.13.

### Phase 5: the repository

Section 9.

## 7. Guards

Each guard is a test in the repository. One with a ceiling or a list is a ratchet: it may go down in a pull request and
never up. The pull request that moves something out lowers it. G3 to G7 are `src/core-split.test.ts`, and their numbers
and lists are `src/core-split.ratchet.json`. The two ceilings on lines (G3, G5) are today's numbers rounded up, to the
next thousand and the next hundred, so that work on other things does not fail them before the moves begin.

| Id | Holds | How | From |
| --- | --- | --- | --- |
| G1 | The crates depend on each other only as 4.2 allows, and name only the outside crates it allows | A test over `cargo metadata` for the edges, and over `use` lines for the names. `marmot_app::` in `pc-domain` only in `native.rs` files and in a list of older files that may only shrink | P1.1, a crate at a time |
| G2 | The wire does not change in phases 1 and 2 | `typescript_bindings_are_in_step` (exists); a pull request of those phases that changes `bindings.ts` is refused in review | now |
| G3 | The shell is thin | A ceiling on the lines of Rust in `src-tauri/src/` (137,000 at the start, 131,000 after P1.2a, 124,000 after P1.4, 122,000 after P1.5, 115,000 after P1.3, 113,000 after P1.6, 110,000 after P1.7a, 104,000 after P1.7b, 88,000 after P1.9a, 84,000 after P1.9b, 83,000 after P1.9c, 51,000 after P1.9d, of which about 21,500 are in test files, 50,000 after P2.1a, 49,600 after P2.5, 49,400 after P2.4a, 47,900 after P2.4b, 45,400 after P2.4c, 44,200 after P2.4d, 42,900 after P2.4e, 42,300 after P2.4f, 41,800 after P2.2a, 41,700 after P2.2b, 41,400 after P2.2c, 41,300 after P2.2d, 38,600 after P2.4g and P2.2f, 38,400 after P2.2g, 37,100 after P2.2h, 35,300 after P2.6a, 34,200 after P2.2i, 31,100 after P2.2j, 30,100 after P2.2k, 28,300 after P2.6b, 27,100 after P2.2l, 25,800 after P2.6c, 24,800 after P2.6d, 23,100 after P2.6e, 9,400 after P2.4h, when the tests of the commands left, 7,200 after P2.4i, when the commands themselves went to `pc-tauri`, 7,000 after P2.1c), and on the files there that name `marmot_app`, `marmot_account`, `cgka_traits`, `meshcore_rs` or `libwebrtc` (165 at the start, 160 after P1.2a, 151 after P1.3, 147 after P1.7a, 134 after P1.7b, 121 after P1.9a, 112 after P1.9b, 111 after P1.9c, 112 after P2.0b, which is one more for one step: `radio/notice.rs` names MDK's notification, which it hands on, and leaves the shell with P1.9d, 48 after P1.9d, 47 after P2.5, 46 after P2.4a, 45 after P2.4b, 40 after P2.4c, 39 after P2.4d, 36 after P2.4e, 34 after P2.4f, 33 after P2.4g, 32 after P2.6a, 30 after P2.2i, 26 after P2.2j, 24 after P2.6b, 23 after P2.2l, 22 after P2.6c, 21 after P2.6e, 3 after P2.4h: the tests that call the commands of accounts, scopes and remote signers through Tauri; none after P2.4i, when they went to `pc-tauri`). Since P2.1c also: no file there exports a name of a core crate again (`pub use pc_…`) | P0.3, enforced fully at P2.6 |
| G4 | The front end reads no protocol | In `src/` outside tests, the fake and `src/backend/bindings.ts`: no Nostr kind as a number, no read of `.tags`, `sourceEpoch`, `invalidationStatus` or an error's `details`, no bech32 code, no `setInterval` but in the files listed as moving only the screen. For each, a list of the files that still do (4, 4, 6, 3, 8, 31, and 6 that poll), which may only shrink | P0.3 |
| G5 | The fake shrinks | A ceiling on the lines in `src/backend/fake/`, tests left out: 12,800 at the start (12,794 counted), 0 at P4.25 | P0.3 |
| G6 | The web view stores only looks | The files that may use the web view's storage are listed (eight: theme, language, the list's width, the recent and quick emoji, `developer.enabled.*`). The 21 other files that do, and the 24 keys with `wall.enabled`, are lists that may only shrink | P0.3 |
| G7 | A number is defined once | The 38 constants of [inventory.md](inventory.md#numbers-kept-twice), each by its file and name, are a list that may only shrink | P0.3 |
| G8 | Every command has a test | From the command table: each name appears in a test of its area | P2.4 |
| G9 | One app's state is not in a static (D7) | The statics of the core crates outside tests are a list, each with what it holds and why every core may share it. A static that is not on the list fails. And P2.1's test with two cores in one process | P2.1 |

G4 is the guard that lets agents work freely afterwards: a rule that creeps back into the front end fails a test, not a
review.

## 8. Verify and CI

`scripts/verify.sh`, `.github/` and `CLAUDE.md` are Brian's. What each phase needs of them:

| When | File | Change |
| --- | --- | --- |
| P0.6 | `.github/workflows/verify-noise.yml` | The job `scope` gives a second answer, `rust`, which is false when every changed file is under `src/`, `tests/browser/`, `docs/` or `design/`, or is a root document, and `src/backend/bindings.ts` is not among them: the test `verify.sh` has for `VERIFY_BASE`. The job `rust` runs only when it is true |
| P1.1 | none | `--manifest-path src-tauri/Cargo.toml` covers the members through `default-members`. The Rust cache's `workspaces: src-tauri -> target` still names the right folder |
| P1.1 | `scripts/verify.sh` | Nothing is needed. A change under `core/` is not on its list of front-end paths, so the Rust layer runs; it is not on its list of Rust paths either, so the browser layer runs too, which is right from phase 3 on |
| P2.7 | `CLAUDE.md` | The rule of P2.7: which folders a person reviews and merges. Nothing in `.github/` |
| P3.7 | `scripts/verify.sh`, the workflow | The browser tests need the dev host: build it once (`cargo build -p pc-devhost`), in CI in a job of its own whose program the four shards download. A change to Rust now runs the browser tests: remove `src-tauri/(src\|tests)/` from the list that leaves them out |
| P3.7 | `CLAUDE.md` | "it has a fake with the same interface" becomes the dev host; the architecture section names `core/` |
| P3.8 | `scripts/verify.sh`, the workflow | The end-to-end scenarios can join the browser layer, since they need only the dev host and the relay. Today they run in neither |
| Phase 5 | all three | Section 9 |

What a pull request runs at the end:

| It changes | Rust lints and tests | Type check, unit tests | Browser tests |
| --- | --- | --- | --- |
| The front end only | no | yes | yes, against the dev host of the core's pinned version |
| The shell only | the shell's (a few minutes) | yes | yes |
| The core (after phase 5: in its own repository) | all of the core's | the core's fixtures and bindings | the app's suite against the new core, before a version is tagged |

## 9. Phase 5: the repository

Start when two weeks have passed in which no pull request changed both `core/` and `src/`.

1. `git filter-repo --path core/ --path-rename core/:` on a fresh clone makes the new repository with the history of
   every file under `core/`. History from before a file moved there stays in this repository; the first commit of the new
   one says so and names the commit here.
2. The new repository gets `LICENSE`, `NOTICE.md` (the White Noise sources stay named in each file's header), its own
   `rust-toolchain.toml`, `Cargo.toml` as a workspace root with the `[patch.crates-io]` entries and profiles that were in
   `src-tauri/Cargo.toml`, its own verify script and CI with the full Rust suite.
3. A version of the core is a tag. Each tag has: the crates, the generated `bindings.ts` with the tag in its first line,
   the fixtures, and the dev host as a program for macOS on Apple silicon and Linux on x86-64, each with a checksum.
4. This repository depends on the tag: `pc-tauri = { git = "…/core", tag = "v…" }`, as it depends on MDK's. The
   `[patch.crates-io]` entries stay here too, since a patch applies only from the root manifest of what is built.
5. `npm run core -- <tag>` sets the tag in `src-tauri/Cargo.toml`, copies `bindings.ts` and the fixtures, and fetches the
   dev host, checking its checksum as `scripts/setup.sh` does for Odin. A unit test compares the tag in `Cargo.toml` with
   the first line of `bindings.ts`, so the front end's checks notice a mismatch without building Rust.
6. `npm run core -- --path ../core` points Cargo at a checkout beside this one, for work that changes both. Such a change
   is merged in the core first, tagged, then used here.
7. The core's CI runs this repository's browser suite against a candidate before it is tagged, so that a core version
   that breaks the app is not tagged.
8. A person reviews and merges every pull request of the core, by the rule of P2.7: kept by hand there too, and no
   agent merges in that repository.

MDK is upgraded in the core. Every program that opens MDK's store must link the same tag: the app, the iPhone
notification extension and Android's background service all build from the shell's one library, which links one core,
so that stays true.

## 10. Risks, spikes and questions

### Spikes, before the phase that needs them

**S1. The command table (P0.4, before P2.4).** Questions: Can one declaration make both a `#[tauri::command]`
`#[specta::specta]` function and a JSON dispatcher entry, with `bindings.ts` the same byte for byte as today's for the
converted commands? Does `dispatch.rs`, which sizes each command's future, still get its list? Do a subscription's
`Sink<T>` and a command without arguments or without an error fit? Try it on `messages` (sends), `conversation`
(subscriptions) and `app` (plain reads). If a `macro_rules!` macro cannot do it, try a derive-style procedural macro in
a crate of its own. Fallback if neither is good: write the Tauri wrappers by hand in `pc-tauri`, generate only the
dispatcher from a list, and let G8 compare the two lists.

Answered on the branch `core-split/spike-s1-command-table`, with `app_info`, `send_text_with_client_token` and the five
commands of the conversation window. That code is in the app since P2.4a:

- **One declaration makes both: yes, with `macro_rules!` alone.** No procedural macro, no new dependency. `api!`
  (`core/crates/domain/src/api/mod.rs`) reads an area's table and makes a macro that hands the table on to whatever
  macro it is called with. The shell's `table_commands!` makes the Tauri commands from it, the dev host's `json_calls!`
  the calls by name. `bindings.ts` is the same byte for byte, and regenerating it changes nothing.
- **`dispatch.rs` gets its list from the table.** `table_commands!` ends in `area_commands!`, with the names of the
  area's commands that are not in a table yet beside it, so an area can move one command at a time.
- **Every shape fits.** The 420 commands of today are six shapes: they wait or not, and answer with a `Result` (372),
  with something else (40) or with nothing (8). (Counted again from `bindings.ts` in P2.2e. The spike counted 408 and
  360: its count missed twelve commands that answer with a `Result`, and the tallies of P2.4 and P2.2 said "of 408"
  and were one low until then.) The table tells them apart, and a test in `api/mod.rs` holds the text an
  adapter gets for each. A `Sink<T>` is a `Box<dyn MessageSink<T>>`: the app gives it its channel, the dev host a
  function that takes JSON.
- **A real core answers over JSON.** `pc-devhost`'s test opens a conversation window, sends a message and gets the
  window's update, with names and JSON only and no Tauri.

What P2.4 has to know:

- **The table is the door's header; the function is beside it.** An entry is a signature and the doc comment that goes
  into `bindings.ts`. The function of the same name in the same module does the work. rustfmt formats no macro's body,
  so the functions stay outside it. The signature is written twice, and `api!` checks the two against each other when
  `pc-domain` alone is compiled: whether it waits, its arguments, its answer, and that what waits is `Send`.
- **`core` is first, a sink is last.** All thirteen subscriptions of today have their channel as the last argument.
- **The order of an area's commands is its list's.** `bindings.ts` has the commands in the order the app collects them,
  which was the order of the area's `area_commands!` list and not always that of its file. A table is in that order.
  An area with commands of both kinds names them all in that order where it makes its commands, each of the table's
  as `table name` (found in P2.4d).
- **No answer is not `()`.** specta writes `-> ()` as `null` in `bindings.ts` and no answer as `void`, so the app's
  adapter writes a command that answers with nothing without an answer (found in P2.4c).
- **An area's `api` module names again every type its table names.** A type in a table is resolved where an adapter
  expands it, so an adapter says `use pc_domain::api::<area>::*`.
- **The core is an argument of its own kind in the app.** `Door` copies the handle out of Tauri's state. It borrows
  nothing, which the 16 commands that wait and answer without a `Result` need: Tauri refuses those a borrowed `State`.
- **What a table cannot say goes through a port first.** About 100 of the 420 commands take an `AppHandle` or a state
  that is the shell's (the radio's ports, push, notifications, the desktop, picked files). They move after P2.2; the
  others need no port.
- **The build's own values are given.** `app_info` reads `CARGO_PKG_VERSION`, `MDK_VERSION` and `MDK_COMMIT`, which
  are the app's: `Core::builder` takes them as an `AppInfo`, as it took the version for the updater.
- **The command tests change with their commands.** A test calls `pc_domain::api::<area>::<name>(&core, …)`, and its
  kit builds a `Core`. Since P2.4b the app's `commands::<area>::<name>` is that function too: the Tauri command of the
  same name is in `commands::<area>::table`. A test of something private to a command's file moves into the core with it.
  `dispatch.rs`'s test that reads the source for `async fn` reads the tables too.
- **A table's depth is the compiler's.** `api!` takes one step per entry and per argument, and the default limit is
  128 steps. The largest areas of today need 97 (`onboarding` with 26 commands, `media_read` with 22). An area that outgrows it is split in two
  tables, or `pc-domain` raises `recursion_limit`.

**S2. A world in time (P0.5, before P3.1).** Questions: How long does a world take to start from a snapshot (a copy of
a data folder with its development secrets, and of the relay's events)? How much memory does one hold? How long does one
shard of the browser suite take with it? Pass: a world is ready within 300 ms at the 95th percentile on a CI runner, and
the projected suite is within 1.5 times today's. Fallback if it fails: the browser tests that only look at a screen
(galleries, states of one component) use the stub and fixtures; only tests that act run against the dev host.

**S3. Time (during P3.3).** Answered by P3.3e ([browser-tests.md](browser-tests.md#time)): no browser test needs the
core's clock moved. The question was: MDK reads the system's clock. A test that needs "five minutes later" (disappearing messages,
a mute that ends, clusters of bubbles) cannot move the core's clock. Find which browser tests need it. Each either gets a
scenario whose data was made with times in the past, or becomes a Rust test with Tokio's paused clock and a component
test with a fixture.

### Risks

| Risk | What limits it |
| --- | --- |
| Moves collide with other open work, since much of it touches paths that move | Phase 1 is nine to seventeen pull requests of moves. Do each when few pull requests are open, merge within the day, and rebase the others. P1.9's groups are chosen so that one feature's work is in one group |
| 445 paths under `src-tauri/` are named elsewhere, 179 of them by guard tests in `src/` | Each move corrects them in the same pull request; the guard tests fail until it does, so none is forgotten |
| MDK is upgraded while files move | An upgrade goes in between two packages, never inside one. `pc-marmot` and the `native.rs` files are where it lands |
| A crate that is only for tests is a member of the workspace, and a plain build compiles the app with the features it asks of MDK | Such a crate asks for them behind a feature of its own that only dev-dependencies turn on (P1.8b). `src-tauri/tests/build_features.rs` fails when a plain build has a test feature |
| The phone builds find the library by paths in the Xcode and Gradle projects | P1.1 builds both before it is merged. The library's name and its crate stay `peoples_chat_lib` in `src-tauri/` |
| A rule that was only in TypeScript is now enforced, and something that worked is refused | Each slice of phase 4 lists these under `## Differences`; the two functions that disagree today about a message's delivery (C-5) are settled by a person, not by which was moved |
| Data in the web view's storage is lost or left behind at the upgrade | C9, and a test per key in P4.1 that starts from 0.1.16's storage |
| The dev host makes the browser suite slow or unsteady | S2's fallback. The relay and the other people are in the world's own process, so no test waits on another |
| The front end's speed suffers where a rule moved | The three rules at the end of 4.6. Each slice of phase 4 that touches typing or scrolling says in its pull request what runs per key or per frame, and that it asks nothing of Rust |
| Two crates need each other after all | The leaf crates were chosen from the `use` lines: `radio`'s transport files, `calls`' machine and signal files and all of `linking` but `device.rs` name no other module of ours. Where a leaf file does (`radio/apply.rs`, `inbox.rs`, `pairing.rs`, `path.rs` name the store or the records), it gets a trait as `radio/records.rs` has `ChatState`, or it goes to `pc-domain` |

### Questions for Brian

- **Q1.** Answered on 2026-12-28: the end-to-end bridge is removed (section 2, P3.9). What is given up: after P3.9 no
  test drives the real front end through Tauri. A person with the app on a device is then the only one who sees the
  whole app, as today for everything the bridge leaves out.
- **Q2.** Answered on 2026-12-28: the names stand (section 2).
- **Q3.** Answered on 2026-12-28: no named reviewers. The review is kept by hand (section 2, P2.7).
- **Q4.** Answered on 2026-12-30: a sent message that a recipient confirmed is sent, also when it was invalidated (C-5).
  MDK 0.24 clears the invalidation of a confirmed row itself (mdk#1291); `delivery` holds to it either way.
- **Q5.** Answered on 2027-01-02: a notification's picture is checked as before a fetch (`address::image_url`), which
  refuses more than `text::image_url`: five special-purpose IPv6 blocks, a backslash, a space inside. Done in P4.18f.
  `text::image_url` stays the check of the picture a sign-up publishes; the test
  `the_sign_ups_check_of_a_picture_is_not_the_fetchs` lists where the two differ. The three ways a line is cut to
  length (by scalars in `text.rs`, by what a reader sees as one character in `preview_text.rs`) stay three rules for
  this migration.

## 11. First steps

Both pull requests are merged, so nothing waits.

1. Pull `main` (`b31aea7e` or later). If Rust changed since, look the changed files up in [file-map.md](file-map.md):
   `git diff --stat b31aea7e -- src-tauri/src plugins fake-radio core`.
2. Commit this folder (P0.1). No other document and no test names a file in it, so nothing else changes.
3. P0.2 on each machine that had the proof of concept checked out.
4. Answer Q4 before P4.9 (done), and Q5 before the slice that takes the rules of a profile's fields (O-32).
5. Open an issue for each package of phase 0 and phase 1 from section 6, each naming what it depends on. Start one
   only when this folder is on `main`, since the issue tells whoever does it to read it.
