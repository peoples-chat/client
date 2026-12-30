# Notify

The phone's local notifications while the app runs: MDK's notifications become the phone's, a newer one of a chat
replaces the one before, reading a chat takes them away, and a tap opens the chat. What a notification says and whether it
is shown is decided in Rust ([notifications.md](../../docs/notifications.md)); the native sides only show, take away, list
and report taps. Translated from White Noise iOS's `AppNotifications.swift`, with Android's lock-screen version and
channels from its `LocalNotificationPresenter*`.

| Where | What it holds |
| --- | --- |
| `plugins/notify/src/lib.rs` | `Notify`: what the back end calls. On a desktop system everything answers `Unsupported` |
| `plugins/notify/ios`, `plugins/notify/android` | Show (now or after a delay), replace, take away pending and delivered ones, list the delivered ones, taps |
| `core/crates/domain/src/notify/presenter.rs` | The rules: which update becomes which notification, what a read takes away, the taps that wait |
| `core/crates/domain/src/ports/notifier.rs` | The port `Notifier`: what the core asks of the phone, what a notification is made of, and what the phone says about one |
| `core/crates/domain/src/notify/local/` | The subscription to MDK's notifications, carrying the rules out, the actions (`act.rs`) and the badge (`badge.rs`) |
| `core/crates/domain/src/api/local_notifications.rs` | The commands |
| `src-tauri/src/plugins/notify/mod.rs` | The plugin as the core's `Notifier`, and the notifications of the process |
| `src-tauri/src/plugins/notify/convert.rs` | The plugin's types and the core's, each way |
| `src/features/notifications/LocalNotifications.tsx` | Opens a tapped notification's chat, tells the back end which chat is on screen, the toasts |

The page cannot call the plugin. It also asks the user to allow notifications, and says whether they are: where and why the
app asks is in [notifications.md](../../docs/notifications.md#asking-to-notify). In a build with push the push plugin asks
instead ([push](../push/README.md)).

| Call | iOS | Android | Desktop |
| --- | --- | --- | --- |
| `permission()` | `getNotificationSettings`: `granted` (also provisional and ephemeral), `notDetermined`, `denied` | `granted` when notifications are on (and on 13 and later `POST_NOTIFICATIONS` is given); `notDetermined` while the system would still ask; else `denied` | `Unsupported` |
| `request_permission()` | `requestAuthorization([.alert, .badge, .sound])`, then what holds | On 13 and later the system's question for `POST_NOTIFICATIONS` when it is not given; then what holds | `Unsupported` |
| `open_settings()` | The app's notification settings (`openNotificationSettingsURLString`) | `ACTION_APP_NOTIFICATION_SETTINGS` | `Unsupported` |

## Rules (as White Noise's)

- **While the runtime runs** the back end follows MDK's notifications, and subscribes again after a failure, after one
  second and then twice as long each time, up to a minute. The first failure is told once, "Notifications unavailable", until
  an update comes again. On iOS the runtime is closed in the background, so the notification extension (task 54) shows
  what comes then. **Once per process**: the notifications' state is the process's (`plugins::notify::process`, which
  the app's core is built with), and whoever starts following first, the page or Android's background connection,
  follows for both.
- **Without the page** (Android, a process the background connection started after a restart or an update, as White
  Noise's service does with `ensureNotificationRuntimeStarted`): the same rules decide on the process's own runtime and
  preferences, and the back end posts over JNI through `ProcessNotifications` (`android/…/Posting.kt`), with the
  application's context. Nothing is on screen, so no chat is held back for that. A failure has nobody to be told to. The
  actions are offered once a page in the process has given their words; an action while no page runs is refused as
  below. See [background](../background/README.md#notifications-without-the-page).
- **Which are shown** is decided as in [notifications.md](../../docs/notifications.md): not one's own messages, not an
  account whose local notifications are off, not an archived chat, not a muted one unless a mention breaks through, not
  the chat on screen while the app is in front. A switch or a chat list that cannot be read shows; a mute that cannot be
  read, or a preferences file, holds back. Archived chats are read once per account for two seconds.
- **What it says** follows the preview mode: `generic` shows the app's name and "New encrypted message", `senderOnly`
  who wrote, `senderAndMessage` the text. Nicknames are not used: they are in the web view's storage.
- **Replace.** Messages of one chat within two seconds share one id, `foreground-chat:…`: the notification waits two
  seconds and the next one replaces it, counting "N new messages". An invite or a notice is shown at once under MDK's key.
- **Remove on read.** When MDK confirms a read (`markTimelineMessageRead`), the waiting notification of the chat goes if
  its newest message was read, and the delivered message notifications of the chat go: all of them when nothing is unread
  any more, else those of the message read. Never the notice that an action failed. Opening a chat while the app is in
  front takes away its waiting one. Signing an account out or removing it takes away its waiting ones.
- **Tap target.** A tap opens the notification's chat in its account, at its message. Taps that come before the page
  (the one that started the app) wait, the newest 32; the page opens them once somebody is signed in and the app is
  unlocked, so the newest stays open. A tap for an account that is not here, or signed out, opens nothing.
- **The badge.** On iOS the app icon shows the unread total of every signed-in account (`applicationBadgeCount`,
  [accounts.md](../../docs/accounts.md)): the back end follows MDK's totals while the runtime runs and writes each one,
  one after the other; a total that is not known leaves the badge, zero takes it away, and a refusal by the system
  (badges turned off) is no failure. iOS draws the number only once the user has allowed notifications, which the
  push plugin asks for; until then the system keeps the count and shows nothing. Android has no number to set: its launcher marks the icon while the app has
  notifications, which a read takes away.
- **A failure** to add a notification is told: "Notification failed", "We'll keep trying in the background."

## The native sides

Both keep White Noise's keys in the notification (`dm_account_ref`, `dm_group_id_hex`, `dm_notification_key`,
`dm_message_id_hex`, `dm_is_mention`, `dm_account_id_hex`), so what the notification extension shows is read back the same
way. A message's notification has the category `dm_message_actions`, with the actions below.

- **iOS.** The plugin is the `UNUserNotificationCenter` delegate from its start, before the launch ends, so the tap that
  starts the app is not lost. All calls to the center run on one serial queue, in order. A delayed one is a pending request
  with a time trigger. In front, a notification shows as a banner with sound, unless it is quiet or a fallback.
  `setBadgeCount` runs on the same queue, which waits until the system has taken the count.
- **Android.** A notification is posted under its id as tag, so a newer one replaces it; a delay is a handler on the main
  thread. Posting is the process's (`Posting`), not the plugin's: the plugin and `ProcessNotifications` (the back end
  without the page) share the waiting ones and the actions' words. It is private on the lock screen, which shows the generic words. Channels, made at first use with high
  importance: `messages_dm`, `messages_group`, `mentions`, `reactions_v2`, `invites_v2`, `group_membership_v1`. A tap
  opens the app with the action `chat.peoples.notify.OPEN_NOTIFICATION` and the route in its extras, read once on a cold
  start and on a new intent. Without the permission (Android 13 and later) or with notifications off nothing is posted,
  and `show` still answers without an error: that is no failure, so no "Notification failed" toast follows each message
  (White Noise Android's `decideNotificationPost` answers no post when it cannot post).

The words are English, as the wake collector's: what the phone is told while the page may sleep cannot go through the
page's translation.

## Reply and Mark as read

A message's notification offers **Reply** (a text field: "Message", button "Send") and **Mark as read**, neither of which
opens the app. Translated from White Noise iOS's `Core/AppState+NotificationActions.swift`, `Core/NotificationActionRouting.swift`,
`Shared/NotificationActionCategory.swift` and `Core/AppNotifications.swift`, with Android's `notifications/NotificationAction.kt`
and `NotificationActionReceiver.kt` for its native half. The rules are in `core/crates/domain/src/notify/actions.rs`;
`core/crates/domain/src/notify/local/act.rs` carries them out.

| Where | What it holds |
| --- | --- |
| `plugins/notify/ios` | The category `dm_message_actions` with `dm_action_reply` (a `UNTextInputNotificationAction`) and `dm_action_mark_read`, both without `.foreground`; a response holds a background task until the back end is done |
| `plugins/notify/android` | Both actions on a message's notification, sent to `NotifyActionReceiver` (not exported); the reply's text through `RemoteInput`; the receiver's `goAsync` for at most eight seconds |
| `core/crates/domain/src/notify/actions.rs` | Which response is which operation, the time budget, what is done with MDK, the failure notices |

### Rules (as White Noise's)

- **Offered** only by the notification of a message with its message id, as `NotificationActionCategory.identifier`: not by
  invites, notices, "N more messages" or a failure notice. The words come from the back end at launch (`registerActions`),
  before the first notification.
- **Reply** sends the text trimmed; an empty one does nothing. Over 8,000 characters (as the reader counts them, the
  composer's limit) nothing is sent and the user is told "Message too long", "Shorten your message, then send again."; the
  text is never shortened. It is sent with `send_tagged_text`, which waits until it is published. Then the message it
  answers counts as read (`initialize_chat_read_state`, then `mark_timeline_message_read`); a read that fails then is no
  failure of the reply.
- **Mark as read** sets up the chat's read state, then marks the message and all before it read. MDK refusing is "Couldn't
  mark as read".
- **After a read**, notifications go as after any read MDK confirmed (above): all the chat's when nothing is unread, else
  those of the message. A sent reply or a read also takes away the delivered notification with the exact key, unless it is a
  chat's batch (`foreground-chat:…`), which the read decides on.
- **One at a time.** Actions run after one another, as White Noise's queue: two would open and close runtimes on the same
  folder.
- **The runtime.** The app's when it runs, or when it is wanted and coming back. On iOS in the background, where the app's
  runtime is closed, a second one is opened on the same folder with the cursor **Frozen** (so it never moves MDK's cursor past
  events it had no time to receive), started, used, and closed; it counts the badge for the icon before it closes.
- **Time.** 20 seconds. In the background iOS's `backgroundTimeRemaining` decides: six seconds are kept for closing the
  storage, and with less than a second left for the work the action is not tried. A start by the system without a screen is
  capped at 18 seconds. A reply that was sent before the time ran out is no failure.
- **Failure** says "Reply not sent" or "Couldn't mark as read", and "Open the chat to try again.". While the app is in front
  it is a toast (`notificationProblem`); else a notification `action-failure:<key>` whose tap opens the chat, which no read
  takes away and which shows also while the app is in front; when the phone does not take it, a toast.
- **Android's card**: the system keeps a replied notification spinning until the app changes it. When the action
  succeeded the card goes; else it is shown again as it was, without sound. An action that comes while no page runs (the
  app was swiped away) cannot be carried out: the card is shown again and a toast says "Open the chat to try again.".
- Nothing is logged: what crosses the boundary has a `Debug` that names its type only.

### Left out, and why

- **React** (Android's third action, quick reactions): not in the task, and iOS has none.
- **Queued work on Android** (`NotificationReplyWorker`, `NotificationMarkReadWorker`, the encrypted reply store and the retry
  store): it needs a back end that runs without the activity. Here the back end lives with the page, so an action while no
  page runs is refused with "Open the chat to try again." (see above).
- **App lock on Android** ("Unlock to reply"): the app's lock is held by the page, which the receiver cannot ask; iOS checks
  none either.
- **The deadline tightened when the app goes to the background during an action** (`setNotificationActionBackgroundEntryHandler`),
  and one shared cutoff for responses queued together at a start without a screen: each action has its own budget, and iOS's
  expiration of the background task still ends it.
- **Desktop**: White Noise's Mac and Linux apps offer no actions, and the desktop notifications here (`core/crates/domain/src/notify/desktop.rs`)
  have none to offer.

## Commands and events

| Command | What it does |
| --- | --- |
| `takeNotificationRoutes()` | The routes of the notifications opened since the last call, oldest first. Empty on a desktop system |
| `setNotificationFocus({ appActive, accountRef, groupIdHex })` | Which chat is on screen, and whether the app is |
| `notificationPermission()` | `notDetermined`, `denied` or `granted`, as the system says now, without asking. None on a desktop system |
| `openNotificationSettings()` | Opens the system's notification settings of the app. False on a desktop system or when refused |

`notificationOpened` (`{}`): take the routes. `notificationProblem` (`{ kind }`): tell it in a toast. `kind` is
`unavailable` ("Notifications unavailable"), `failed` ("Notification failed"), both with "We'll keep trying in the
background."; or, for an action that failed while the app is in front, `replyNotSent` ("Reply not sent") and
`markReadFailed` ("Couldn't mark as read"), with "Open the chat to try again.", and `replyTooLong` ("Message too long",
"Shorten your message, then send again.").

Between the back end and the native sides (`plugins/notify/src/lib.rs`): `registerActions({ reply, send, placeholder,
markRead, openChatToTryAgain })`; the event `{ type: "action", id, kind: "reply" | "markRead", route, text?, context:
"foreground" | "background" | "coldBackgroundLaunch", backgroundTimeRemaining? }` on the channel of `listen`; and
`actionDone({ id, succeeded })`. `show` takes `isActionFailure` for the failure notice.

## Tests

`core/crates/domain/src/notify/actions_tests.rs` (the actions' rules, MDK scripted), `core/crates/domain/tests/notification_actions.rs`
(a reply on a frozen runtime while the app's is suspended, and Mark as read on the running one, over a relay on this
machine), `src/notify-plugin.test.ts` (what the native halves promise, read as text),
`core/crates/domain/src/notify/presenter_tests.rs` (the rules, without a phone),
`core/crates/domain/src/api/local_notifications.rs` (the commands and the flows over a scripted phone: the order at the
start, a tap, a read, a refusal, an action that fails, and a missed call and a text over the radio),
`src-tauri/src/plugins/notify/convert.rs` (what the native halves read and write, field for field),
`core/crates/domain/src/notify/local/process_tests.rs` (without the page: an invitation and a message over a relay shown by the
process's poster, the rules, one follower per process), `android/src/test/…/PostingTest.kt` (the waiting ones, and the
JNI signature both sides hold to), `LocalNotifications.test.tsx` (the page,
with the fake back end: `fakePhone({ notificationRoutes })` holds taps, `notificationFocus` what the page said). The native
sides were run on the iOS simulator: see the pull request.
