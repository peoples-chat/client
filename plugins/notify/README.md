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
| `src-tauri/src/plugins/notify/presenter.rs` | The rules: which update becomes which notification, what a read takes away, the taps that wait |
| `src-tauri/src/plugins/notify/mod.rs` | The subscription to MDK's notifications, and carrying the rules out |
| `src-tauri/src/commands/local_notifications.rs` | The commands |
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
  what comes then.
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
way. A message's notification has the category `dm_message_actions`; its actions (reply, mark as read) are task 61.

- **iOS.** The plugin is the `UNUserNotificationCenter` delegate from its start, before the launch ends, so the tap that
  starts the app is not lost. All calls to the center run on one serial queue, in order. A delayed one is a pending request
  with a time trigger. In front, a notification shows as a banner with sound, unless it is quiet or a fallback.
  `setBadgeCount` runs on the same queue, which waits until the system has taken the count.
- **Android.** A notification is posted under its id as tag, so a newer one replaces it; a delay is a handler on the main
  thread. It is private on the lock screen, which shows the generic words. Channels, made at first use with high
  importance: `messages_dm`, `messages_group`, `mentions`, `reactions_v2`, `invites_v2`, `group_membership_v1`. A tap
  opens the app with the action `chat.peoples.notify.OPEN_NOTIFICATION` and the route in its extras, read once on a cold
  start and on a new intent. Without the permission (Android 13 and later) or with notifications off nothing is posted,
  and `show` still answers without an error: that is no failure, so no "Notification failed" toast follows each message
  (White Noise Android's `decideNotificationPost` answers no post when it cannot post).

The words are English, as the wake collector's: what the phone is told while the page may sleep cannot go through the
page's translation.

## Commands and events

| Command | What it does |
| --- | --- |
| `takeNotificationRoutes()` | The routes of the notifications opened since the last call, oldest first. Empty on a desktop system |
| `setNotificationFocus({ appActive, accountRef, groupIdHex })` | Which chat is on screen, and whether the app is |
| `notificationPermission()` | `notDetermined`, `denied` or `granted`, as the system says now, without asking. None on a desktop system |
| `openNotificationSettings()` | Opens the system's notification settings of the app. False on a desktop system or when refused |

`notificationOpened` (`{}`): take the routes. `notificationProblem` (`{ kind: "unavailable" | "failed" }`): tell it.

## Tests

`src-tauri/src/plugins/notify/presenter_tests.rs` (the rules, without a phone), `LocalNotifications.test.tsx` (the page,
with the fake back end: `fakePhone({ notificationRoutes })` holds taps, `notificationFocus` what the page said). The native
sides were run on the iOS simulator: see the pull request.
