# The computer: notifications, badge, tray, menus, links, launch at login, downloads

The files below are the computer's integration, in the core: its rules, its state, its commands, and what follows
MDK for it. The system itself is behind the core's port `DesktopShell`, which `src-tauri/src/desktop/` implements for
macOS, Windows and Linux; `src/features/desktop/` is the page's side. A phone's core is given no shell: the state is
there and every command answers `unsupported` (or nothing). Translated from White Noise for Mac (the
notifications, the badge, launch at login, the menus, the download folder) and for Linux (the tray, closing to it, starting in
it, the title's count).

| File | What it holds | White Noise source |
| --- | --- | --- |
| `core/crates/domain/src/notify/desktop.rs` | Which of MDK's notifications are shown while the app runs, batched, and where a click goes | `mac/Core/WorkspaceState+Notifications.swift`, with `core/crates/domain/src/notify` (iOS `Shared/`) |
| `core/crates/domain/src/session/desktop/badge.rs` | The unread total: the Dock's badge, the window's title elsewhere, the tray's tooltip | `mac/Core/Notifications/DockBadgeController.swift`, `ApplicationBadgeCountProjection.swift`; `lin/main.odin`, `lin/shell.odin` (`tray_tick`) |
| `core/crates/domain/src/session/desktop/menu.rs` | The menu bar's commands, what they need, their words | `mac/Features/Conversation/MessengerCommands.swift` |
| `core/crates/rules/src/links.rs` | Links in a launch's arguments | `lin/main.odin`, `mac/Core/MarmotProfileLink.swift` |
| `core/crates/domain/src/session/desktop/launch_at_login.rs` | Turning it on and off | `mac/Core/LaunchAtLogin.swift`, `lin/settings_pages.odin` (`apply_autostart`) |
| `core/crates/rules/src/files.rs`, `core/crates/domain/src/session/desktop/save.rs` | Names for saved files, and writing them | `mac/Core/Media/MediaFileDownloader.swift`, `MediaDownloadWriter.swift`, `MediaDownloadDestination.swift` |
| `core/crates/domain/src/session/desktop/preferences.rs` | `desktop-preferences.json` beside MDK's folder | `lin/settings.odin`, `MediaDownloadDestination.swift` |
| `core/crates/domain/src/session/desktop/mod.rs` | The state, and what the tray and the menu bar show: the tray while a choice wants it, a window hidden in it only while it is there | `lin/tray.c`, `lin/sdlrl/sdlrl.odin`, `mac/Session/NotificationResponseRouter.swift` |
| `core/crates/domain/src/session/desktop/attention.rs` | MDK's unread totals followed: the badge when it changes, the tray's tooltip | `mac/Core/Notifications/DockBadgeController.swift`, `lin/shell.odin` |
| `core/crates/domain/src/session/desktop/download.rs` | A save: where it goes, which panel asks, the copy from the attachment server | `mac/Core/Media/MediaFileDownloader.swift`, `MediaDownloadDestination.swift`, `MediaDownloadPanels.swift` |
| `core/crates/domain/src/notify/desktop_follow.rs` | MDK's notifications followed, what decides about each read, the due ones given to the page, a click kept for it | `mac/Core/WorkspaceState+Notifications.swift`, `MacLocalNotificationCenter.swift` |
| `core/crates/domain/src/api/desktop.rs` | The commands | |
| `core/crates/domain/src/ports/desktop.rs` | The port `DesktopShell`: what the core asks of the computer, and a scripted one for tests | |
| `src-tauri/src/desktop/shell.rs` | The port for this computer: the window, the tray, the menu bar, the system's notifications and panels, the login items | `lin/tray.c`, `lin/sdlrl/sdlrl.odin`, `mac/Core/Notifications/MacLocalNotificationCenter.swift`, `MediaDownloadPanels.swift` |
| `src/features/desktop/` | Words a notification, opens a clicked one, does the menu's commands, the Desktop settings | `mac/Session/NotificationResponseRouter.swift` |

`mac/` is `whitenoise-mac/whitenoise-mac/`, `lin/` is `whitenoise-linux/app/`.

## Commands and events

| Command | What it does |
| --- | --- |
| `desktopSystem()` | `macos`, `windows`, `linux`; none on a phone |
| `setDesktopNotificationFocus(visible)` | The chat on screen, `{ accountRef, groupIdHex }` or none |
| `showDesktopNotification({ identifier, title, body })` | Shows what `desktopNotificationDue` brought, in the page's words. `notificationFailed` |
| `takeOpenedNotification()` | Where the last click goes, once: a `NotificationRoute` |
| `setDesktopLabels(labels)`, `setMenuState(state)` | The words of the menus and the tray; what the screen allows |
| `desktopPreferences()`, `setCloseToTray(on)`, `setStartInTray(on)`, `setAlwaysAskWhereToSave(on)`, `chooseSaveFolder(title)` | The computer's choices. `preferencesUnwritable`: nothing changed |
| `saveAttachment(url, fileName, mediaType, folderTitle)` | Saves an attachment from its `attachment:` address: `{ type: "saved", fileName }` or `cancelled`. `attachmentUnreadable`, `saveFailed` |
| `launchAtLogin()`, `setLaunchAtLogin(on)` | `{ enabled, failed }` |

Events: `desktopNotificationDue { presentation }`, `desktopNotificationOpened {}`, `menuCommandChosen { command }`.

## Rules (as White Noise's)

- **Notifications.** MDK's notification stream is followed while the runtime is open. Not shown: the account's own; one shown
  already (the last 256 are remembered, as on a Mac); an account whose notifications are off or cannot be read; an archived chat; an
  invitation not yet accepted, except the invitation itself; a chat whose mode holds it back (`notify/`); the chat on screen
  while the window has the focus. A chat whose state cannot be read rings with the generic words. Messages of one chat within
  two seconds become one notification that counts them (`notify/batch.rs`). The core names the sender by the receiving
  account's nickname for them first; the page words it and gives it back.
- **A click** brings the window to the front and opens the chat on its account, at its message. A click that comes while the
  app starts or is locked waits for the chats; a newer one replaces it. An account that is not signed in here gets "This
  notification is for an account or chat that is no longer available."
- **The badge** is the total of every account (unread messages and chats that only want attention, at least one for an account
  with something unread). An unknown total leaves the badge as it is; zero clears it. A Mac shows it on the Dock; Windows and
  Linux in the window's title, "(3) peoples.chat".
- **The tray** is there while "Close to tray" or "Start minimized to tray" is on (both off at first). Its menu is Show and
  Quit; a click on the icon shows the window. Its tooltip is "peoples.chat · 5 unread" for the active account. Closing the
  window hides it only while the tray is there; otherwise the app ends. Turning both off while the window is hidden shows it.
  Starting minimized hides the window only when the tray could be made.
- **The menu bar** (a Mac): Settings… ⌘,, New Chat… ⌘N (over the chats), Toggle Sidebar ⌃⌘S, Conversation › Info / Hide Info
  (for an open chat), and the standard Edit, Window and app menus. Windows and Linux have no menu bar; Ctrl+, and Ctrl+N do the
  same there.
- **Links.** `peopleschat:` and `marmot:` are registered (`tauri.conf.json`). The first launch's link, a Mac's link event, and a
  second launch's link (which hands over to the running app and ends) all go to `takeOpenedLink`; what they mean is
  `src/features/lock/links.ts`.
- **One running app.** A second launch brings the first to the front.
- **Launch at login** is off until turned on. The system is not asked when it already is as wanted; a failure says so.
- **Downloads** go to Downloads until another folder is chosen, never over a file that is there ("photo 2.jpg", up to 999, then
  a random suffix), never under their own name before they are complete. A chosen folder that is not there now (a drive taken
  out) is not forgotten: the next save asks for a folder and keeps the answer. "Ask where to save each file" (off) shows Save
  As instead. Names from the wire are cut to their last part, lose `:` and what Windows refuses, leading dots and trailing dots
  and spaces, and are at most 200 bytes with their extension.

## App lock

d-settings (2.1.8, design audit P12), on Privacy under App security. White Noise's Mac app has no lock (its
`PrivacySecuritySettingsView.swift` leaves App Security out); this is the phone's lock (`plugins/phone/README.md`) with the
computer's own prompt, in `src-tauri/src/desktop/owner.rs` behind `lockCapability` and the lock's commands.

- **A Mac:** LocalAuthentication's `deviceOwnerAuthentication`: Touch ID or a paired watch where there is one, else the login
  password. No entitlement or Info.plist entry is needed.
- **Windows:** Windows Hello (`UserConsentVerifier`): face, fingerprint or PIN. Without Hello set up the row says so and stays off.
- **Linux: not offered.** polkit is the only system prompt, and it needs an action file installed into `/usr/share/polkit-1`
  (an AppImage cannot) and asks for an administrator, not for whoever is at the computer. The page shows only "Hide message
  text in notifications" there.
- **When it asks:** at launch, and when the window comes back after it was closed to the tray (the shell sends the page
  `scenePhaseChanged`: background on close, active on show). There is no Auto-Lock row: a computer's window is not "left" the
  way a phone's app is.
- **"Hide message text in notifications"** is the device's preview mode as a switch: on unless it is "Name and message";
  turning it on chooses "Name only". The three choices stay on the Notifications page.

## Not here

- iOS and Android: tasks 53 to 57 show notifications there.
- Find in conversation, search all messages and the Conversation menu's mute, archive and unread items: the page has no
  in-chat search yet, and the chat actions belong to the chat list.
- macOS asks for notification permission the first time a notification is shown, through the older notification center that
  `notify-rust` uses, and only for a bundled build.
