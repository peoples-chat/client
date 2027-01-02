# The contract between the front end and Rust

How commands, errors, ids and numbers cross the boundary. `docs/architecture.md` says where the files are.

## Commands

One module per area in `core/crates/domain/src/api/`, each with the table of its commands before the functions the
table names:

```rust
crate::api! { $ app as app_api;
    /// The versions of the app and of MDK.
    fn app_info(core) -> AppInfo;
}
```

A new command touches its area's module only. A new area is a new file there, and in `pc-tauri` a file of two lines in
`core/crates/tauri/src/commands/` plus its name in `areas!` in `commands/mod.rs` (a test compares them). Two commands
may not have the same name, in any area.

| Area | Commands |
| --- | --- |
| `accounts` | `listAccounts()`, `createIdentity(profile)`, `signOut(accountRef)` and more: see [accounts.md](accounts.md) |
| `app` | `appInfo()` |
| `background` | `backgroundConnection()`, `setBackgroundConnectionEnabled(accountRef, enabled)`, which fail with a `BackgroundError`: see [background](../plugins/background/README.md) |
| `chats` | Windows over the chat list, queries, pins, mutes, unread marks, archive: see [chats.md](chats.md) |
| `conversation` | Windows over a conversation: open, page, anchor, latest, jump: see [conversation.md](conversation.md) |
| `desktop` | Notifications and their clicks, the menu bar, the tray, launch at login, the download folder; on a phone `unsupported`: see [desktop.md](desktop.md) |
| `devices` | Linking devices, the linked ones, sign-ins, the compromise warning: see [devices.md](devices.md) |
| `forward` | `forwardDestinations(scopeId)`, `prepareForward(scopeId, groupIdHex, messages)`, `sendForward(scopeId, forwardId, destinations)`: see [forward.md](forward.md) |
| `groups` | Creating, members, admins, profile, picture, invitations, direct chats: see [groups.md](groups.md) |
| `group_lifecycle` | Leaving, deleting here, ending, change advisories, recovery: see [group-lifecycle.md](group-lifecycle.md) |
| `lifecycle` | `runtimeState()` and `startRuntime()`, which fails with a `RuntimeError`: see [runtime.md](runtime.md) |
| `local_notifications` | `takeNotificationRoutes()`, `setNotificationFocus(focus)`, `notificationPermission()`, `openNotificationSettings()`: the phone's notifications, see [notify](../plugins/notify/README.md) |
| `media_read` | Attachments: reading, downloads, history, copies: see [attachments.md](attachments.md) |
| `media_write` | Attachments: into the draft, uploads with progress and cancelling, the send with them: see [uploads.md](uploads.md) |
| `messages` | Sends, drafts and what was read: see [messages.md](messages.md) |
| `nip46` | Remote signers: pairing, signing in, an account's session: see [remote-signer.md](remote-signer.md) |
| `mutations`, `polls` | Edits, deletions, reactions, search, disappearing messages; polls: see [mutations.md](mutations.md) |
| `threads` | `sendThreadMessage(scopeId, groupIdHex, parentMessageIdHex, text, tags)`: an answer in a thread, see [threads.md](threads.md) |
| `stickers`, `emoji` | Sticker packs; emoji sets and custom emoji: see [stickers.md](stickers.md) |
| `notifications` | `notificationSettings(accountRef)`, `setNativePushEnabled(accountRef, enabled)` and more, which fail with a `PushError`: see [push](../plugins/push/README.md), and [push.md](push.md) for what the app answers now. `chatNotifyMode(scopeId, groupIdHex)`, `setChatNotifyMode(…, mode)`, `notificationPreferences()`, `setNotificationPreviewMode(mode)`, `setMentionsBreakThroughMute(enabled)`, which fail with a `NotifyError`: see [notifications.md](notifications.md) |
| `onboarding` | `listOnboarding()`, `beginOnboarding(nsec)`, `openOnboarding(scopeId, channel)` and more: see [account-setup.md](account-setup.md) |
| `people` | `normalizeMemberRef(memberRef)`, search, the directory, profiles, follows, avatars: see [people.md](people.md) |
| `network` | Relay lists, relay connections, key packages: see [network.md](network.md) |
| `phone` | The lock, screen privacy, the camera's permission, opened links: see [phone](../plugins/phone/README.md) |
| `safety` | Blocks, reports, notices, the diagnostics consent: see [safety.md](safety.md) |
| `share` | The share sheet and the photo picker: see [share](../plugins/share/README.md) |
| `storage` | The space attachments take: see [storage.md](storage.md) |
| `subscriptions` | `activateAccountScope(accountRef)`, `deactivateAccountScope()`, `closeSubscription(subId)`, `ackSubscription(subId)`: see [subscriptions.md](subscriptions.md) |
| The others | none yet |

Reads of the database block. Put them in `spawn_blocking` in an `async` command: a command that is not `async` runs on the
main thread.

## Events

| Event | Payload | When |
| --- | --- | --- |
| `accountsChanged` | `{ list }` | The accounts changed: see [accounts.md](accounts.md) |
| `accountScopeChanged` | `{ scope }` | A change of accounts changed the active one |
| `appFocusChanged` | `{ focused }` | The app's window got or lost the focus |
| `attachmentPermissionChanged` | `{}` | What may be downloaded automatically changed: see [attachments.md](attachments.md) |
| `backgroundConnectionChanged` | `{ stop }` | Android's background connection turned off by itself: see [background](../plugins/background/README.md) |
| `desktopNotificationDue`, `desktopNotificationOpened`, `menuCommandChosen` | `{ presentation }`, `{}`, `{ command }` | On computers: see [desktop.md](desktop.md) |
| `devicesChanged`, `deviceUnlinked` | `{ accountIdHex, … }` | See [devices.md](devices.md) |
| `groupNoticeRaised`, `groupStateUpdated` | `{ accountIdHex, groupIdHex, … }` | See [group-lifecycle.md](group-lifecycle.md) |
| `linkOpened`, `scenePhaseChanged` | `{}`, `{ change }` | On phones: see [phone](../plugins/phone/README.md) |
| `shareReceived` | `{}` | On Android: see [share](../plugins/share/README.md) |
| `messagesExpired` | `{ accountIdHex, groupIdsHex }` | Messages disappeared: see [mutations.md](mutations.md) |
| `notificationOpened`, `notificationProblem` | `{}`, `{ kind }` | On phones: see [notify](../plugins/notify/README.md) |
| `pushRegistrationFailed`, `pushStatusChanged` | `{}` | See [push](../plugins/push/README.md) |
| `runtimeStateChanged` | `{ state }` | The runtime's state changed: see [runtime.md](runtime.md) |

## Errors

A command that can fail returns `Result<T, CommandError>` (`core/crates/marmot/src/error.rs`, the crate `pc-marmot`). `AppError`,
`DirectoryError`, `Nip46Error`, `ChatListQueryError` and the two window errors of `marmot-app` convert with `?`.

The front end gets a value, not an exception:

```ts
const result = await backend.commands.normalizeMemberRef(text);
if (result.status === "ok") show(result.data.npub);
else if (result.error.code === "InvalidIdentity") …
```

- An error is its `code` and that code's data in camelCase: `{ code: "UnknownGroup", groupIdHex: "…" }`. The codes are
  the variant names of White Noise's `MarmotKitError` in MDK v0.19.0, so its apps' handling can be translated line by line.
- `ErrorCode` is the union of all codes and `errorCodes` the list, for tables that must be complete.
- What an error is decides its code, not which layers of MDK wrapped it. MDK's own table of wrapped errors
  (`error_kind_table`) is a test here. Whatever has no code is `Runtime`.
- A call that never reached the command (an unknown command, a bad argument, no permission) is a fault in the app: it
  throws an `Error` with a fixed text. Tauri's own text can quote the arguments, so it is dropped.

Privacy:

- Never show `details` to the user: choose the text by `code`.
- Never log an error's fields or its `Display`. Log `error.code()`. `{:?}` prints the code only.
- Types with text, keys, paths or bytes get `redact!(Type)` (`core/crates/wire/src/lib.rs`, named in the app through
  `core/crates/marmot/src/wire.rs`, `ipc` in the app) instead of `derive(Debug)`.

## Ids and addresses

Parse what the front end sends with `core/crates/marmot/src/ids.rs`:

| Function | Takes | Gives |
| --- | --- | --- |
| `group_id_from_hex` | hex of 1 to 1024 bytes, any case, with spaces around | the group id |
| `optional_group_id_hex` | the same, or nothing, or blank | lowercase hex, or none |
| `optional_message_id_hex` | hex of 32 bytes, or nothing, or blank | lowercase hex, or none |
| `normalize_member_ref` | a hex account id or an `npub`, alone or in a `nostr:` or `marmot://profile/` link | the account id and the `npub` |
| `endpoints` | relay URLs | trimmed, without blanks and repeats, in order |

Group ids are not 32 bytes: most are 16, and any length is legal. Bad ids are `InvalidHex`, bad people `InvalidIdentity`.

## Values

| Rust | Wire |
| --- | --- |
| field names | camelCase, named as White Noise's `…Ffi` records |
| enums without data | camelCase text: `"deviceRemoved"` |
| enums with data | an object with a tag, as `CommandError` has `code` |
| epochs, sequences, revisions (`u64`) | decimal text, with `U64Text`: JavaScript numbers are exact up to 2^53 |
| times (Unix seconds), limits | a number; mark a `u64` time `#[specta(type = u32)]` |
| counts that are only shown | a number, with `saturating_u32` |
| bytes | never: hex for ids, a URL for media. One exception: a cropped photo of a profile or a group goes up as base64 |

`ipc.rs` also has the types several areas share: `SelfMembership`, `MessageTag`, and `TimelineMessageQuery` with its checks.

## The fake

`src/backend/fake/areas/` has one file per Rust area (a test compares them). Commands answer with `ok(data)` or
`fail({ code: … })`, and keep their state in the area's function. To make a screen show something else:

```ts
const backend = createFakeBackend({ normalizeMemberRef: async () => fail({ code: "RuntimeBusy" }) });
backend.fail("normalizeMemberRef", { code: "RuntimeBusy" }); // the next call; a third argument says how many
backend.refuse("appInfo"); // the next call throws
const gate = backend.hold("appInfo"); // calls wait: await gate.reached, then gate.release()
backend.calls("normalizeMemberRef"); // the arguments of each call
backend.emit("appFocusChanged", { focused: true });
```

In the browser build the address says it: `/?hold=appInfo`, `/?refuse=appInfo`, `/?fail=normalizeMemberRef:RuntimeBusy`.

The fake knows the people in `fakePeople`, in every form Rust accepts.

## In the front end

- `unwrap(backend.commands.x())` gives the data or throws a `BackendError`, whose text is the code only.
  `hasCode(error, "ConversationWindowStale")` asks for a code, answered or thrown.
- `useLoad(load)` is data with `loading`, `ready` and `failed`; late answers are ignored. Keep `load` the same function
  between renders (`useCallback`): another one loads again.
- `useBackendEvent(name, handler)` listens while the component is shown.
- Text for an error: `userFacingError` ([architecture.md](architecture.md#errors)).
