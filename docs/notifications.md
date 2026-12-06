# Notifications: what they say, which are shown, and the wake collector

`src-tauri/src/notify/` decides what a notification of MDK becomes and whether it is shown. `src-tauri/src/wake/` is the
wake collector the iOS notification extension calls. Nothing here shows a notification: the desktop (task 50), the
phone plugin [notify](../plugins/notify/README.md) and the notification extension (task 54) do, with what this gives
them. Translated from White Noise iOS's `Shared/` folder.

| File | What it holds | White Noise source |
| --- | --- | --- |
| `notify/projection.rs` | `make_presentation`: one `NotificationUpdate` becomes a `NotificationPresentation` (title, body, route, thread, category, sender) | `LocalNotificationProjection.swift`, `NotificationActionCategory.swift` |
| `notify/text.rs` | `NotificationText`: titles and bodies as data, and their English for the wake | the same, and `Localizable.xcstrings` |
| `notify/sanitize.rs` | One-line previews (240 characters), names (80), group names (100), reactions (8), `https` pictures of public hosts, short npubs, GIF envelopes, `<t:…>` times | `ContentSanitizer.swift`, `IdentityPresentation.swift`, `RemoteGiphyMedia.swift`, `MarkdownTimestampTokenText.swift` |
| `notify/shared.rs` | A message that is only a shared location or person: its preview is "Location" or "Contact: {nickname}", never the maps link or key (#1060) | `SharedLocationPresentation.swift`; Android's `LocationShare.kt`, `UserShare.kt` |
| `notify/policy.rs` | `should_present`, the per-chat gate, a wake's decision, ordering, eight additional and eight summaries | `NotificationPresentationPolicy.swift` |
| `notify/batch.rs` | Two-second windows per chat while the app runs: "3 new messages", taken away on read | `Core/ForegroundNotificationBatch.swift` |
| `notify/service.rs` | A wake's budget (18 s, waits 8 s, at least 250 ms), archived keys, one read per account | `NotificationServiceProjection.swift` |
| `notify/radio.rs` | A text that came over the radio as a notification of a message, its "· by radio" mark, and the relay copies not told again ([radio.md](radio.md#notifying-a-radio-text-1047)) | none: White Noise has no radio |
| `notify/preferences.rs` | The device's choices in `notification-preferences.json` beside MDK's folder | `ChatMuteStore.swift`, `NotificationPreviewStore.swift`, `MutedChatMentionsStore.swift` |
| `notify/state.rs` | The commands' work and errors | `ChatMuteStore.swift` |
| `wake/mod.rs`, `wake/ffi.rs` | The wake collector and its C functions; header `src-tauri/include/peoples_chat_wake.h` | `NotificationServiceWakeCoordinator.swift` (one session) |
| `src/features/notifications/text.ts` | `notificationText(text)`: the words of a `NotificationText`; `notifyErrorMessage(error)` | |
| `src/i18n/en/notificationText.ts` | The English sentences | `Localizable.xcstrings` |

## Commands

| Command | Answers | Fails with |
| --- | --- | --- |
| `chatNotifyMode(scopeId, groupIdHex)` | `ChatNotifyState { mode, mutedUntilMs, afterMute }` | `NotifyError` |
| `setChatNotifyMode(scopeId, groupIdHex, mode)` | the same, after the change. `nothing` mutes until unmuted; `all` and `mentionsOnly` end any mute | `NotifyError` |
| `notificationPreferences()` | `{ previewMode, mentionsBreakThroughMute }` | `NotifyError` |
| `setNotificationPreviewMode(mode)` | the same, after the change | `NotifyError` |
| `setMentionsBreakThroughMute(enabled)` | the same, after the change | `NotifyError` |

`NotifyError` is `{ code: "preferencesUnwritable" }` (the file could not be written; nothing changed),
`{ code: "preferencesUnavailable" }` (the app has no data folder), or an `OpenError` (`scopeClosed`, a `RuntimeError`, or a
`CommandError` such as `InvalidHex`). `notifyErrorMessage` words them. A mute for a while stays `setChatMuted` of
[chats.md](chats.md).

Types for the next tasks, in `bindings.ts`: `NotificationPresentation`, `NotificationText`, `NotificationPlan`,
`NotificationFocus`, `WakeReport`.

## Rules (as White Noise's)

- **Modes.** `all`; `mentionsOnly` passes mentions only; `nothing` (muted) passes a mention only when the device lets
  mentions break through a mute (on by default). MDK's mute wins while it holds; when a mute for a while runs out the chat
  is back to its own mode, so "mentions only" survives it. Unmuting (`setChatNotifyMode(…, "all")`) brings every message back.
  The user chooses a chat's mode in the "Notifications" row of a group's details, or of a person's profile for a chat of two
  (`src/features/notifications/ChatNotifications.tsx`, ui-decision 113).
- **A new preview mode** takes away every notification that waits in the two-second window (they were worded in the old
  mode); those shown stay. White Noise: `cancelForegroundBatches` after `setPreviewMode`.
- **Preview modes.** `generic` (the default: nothing is shown until the user asks) is the app's name and "New encrypted
  message", with no sender, picture or actions, exactly what a wake with nothing shows. `senderOnly` names who wrote, never
  what. `senderAndMessage` shows the text.
- **Not shown**: the account's own messages, accounts whose local notifications are off, archived chats, the chat open on
  screen while the app is in front.
- **A wake** shows the newest as the alert, adds up to eight more one by one, and when more than nine remain puts the rest in
  one "N more messages" per chat, at most eight, the last one folding the remaining chats. A wake whose every notification
  was held back is delivered quietly with the generic words: the alert cannot be dropped.
- **Fail safe.** A preferences file that cannot be read makes every chat muted, mentions not break through and previews
  generic. A mute that cannot be read is a mute. A switch that cannot be read is on, and a chat list that cannot be read
  archives nothing (both are attention, not privacy).
- **While the app runs**, messages of one chat within two seconds become one notification under one id per chat; from the
  second on the body is "N new messages" (unless generic) and the newest message's route stays. 32 chats at most are
  collected at once.
- Nothing here logs. A `WakeReport` carries message text only in what is to be shown; its outcome is safe to log.
- **Reply and Mark as read** from a message's notification, on iOS and Android: see the plugin
  [notify](../plugins/notify/README.md#reply-and-mark-as-read). A desktop notification has no actions, as in White Noise's
  Mac and Linux apps.

## The wake collector

`pc_wake_collect(app_data_dir, max_wait_ms)` (see the header) opens the app's folder as the app would, but with
`CursorPersistence::Frozen`: a wake that had a fraction of a second must never move MDK's durable cursor past events it did
not receive; the app's next catch-up fetches them again and deduplicates. It then calls
`collect_notifications_after_wake` with what is left of the 18-second budget (8 s at most, 250 ms at least), reads the
device's choices once, each account's switch once, MDK's mute per chat, the chat lists only of accounts that pass the cheap
gates, the badge only with six seconds left, decides, and closes the runtime whatever happened. While the app holds the
folder it answers `runtimeOwnershipContention`; out of budget, `expired`. Both deliver the generic words.

Rust callers use `wake::collect(WakeOptions)`. Tests: `src-tauri/src/wake/tests.rs` (decisions over fake reads, a real
runtime on an empty folder, a held folder, an exhausted budget) and `src-tauri/tests/wake.rs` (two clients over a local
relay: a message sent while the app is suspended is shown by the wake, and the app still receives it afterwards).

## Asking to notify

A phone shows nothing until the user allows the app to notify. The app asks, through the plugin
[notify](../plugins/notify/README.md) (`UNUserNotificationCenter.requestAuthorization` on iOS, `POST_NOTIFICATIONS` on Android
13 and later), in the places where White Noise iOS does, and nowhere else (`NotificationCoordinator.swift`):

| Where | Why | What follows | Code |
| --- | --- | --- | --- |
| An account is new here: made here (also a further profile), or signed in with its key or a remote signer, once its setup is done | Local notifications are on by default for a new account, so they need the permission now; White Noise's `enableNotificationsByDefault` | Allowed: the account's local notifications are on. Refused: they are off | `Accounts::added` → `push::off::NoPush::enable_by_default` |
| Settings › Notifications, turning **Local Notifications** on, or **Allow Notifications** | What the user turns on cannot work without it; `setLocalNotificationsEnabled` | Refused: the switch stays off and says "Notifications are disabled in system settings." | `NoPush::set_local` |

Never at launch, never when switching accounts, and never when local notifications are turned off. Each new account is asked once per run, also when its setup says more than once that it
is done. The question itself appears once: afterwards both systems answer what the user chose, without asking, and only the
system's settings change it.

The refusal is not stored by the app: the settings read the system's answer (`notificationPermission()`: `notDetermined`, `denied`, `granted`, or none on a computer) when they open, after
each change, and when the app comes back to the front. While nobody was asked they show "Allow notifications to use these
options." with **Allow Notifications**; after a refusal "Notifications are off" with **Open Settings**, which opens the app's
notification settings in the system (`openNotificationSettings()`). Until notifications are allowed the device's choices
(preview, mentions in muted chats) cannot be changed, as in White Noise.

A computer is not asked by the app: its system asks when the desktop integration first shows a notification
([desktop.md](desktop.md)), and the settings show no permission. A build with push ([push.md](push.md)) asks through the
push plugin instead, as [its README](../plugins/push/README.md) says.
