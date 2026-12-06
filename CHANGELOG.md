# Changelog

## [0.1.5] - 2026-12-06

Calls, radios over Bluetooth, and Danish.

### Added
- Calls with one person: voice and video, from a chat's header or its details, with an incoming-call screen, mute,
  camera on and off, and speaker. Calls show in the chat as a line with their length, or as missed. On phones the system's own call screen and audio routing are used. Calls are
  end-to-end encrypted: they are set up inside the chat, and media goes directly between the two devices.
- A call log with all and missed calls, to call back from or start a new call.
- Radio over Bluetooth: pair a MeshCore radio from Settings > Radio on Android, iPhone and Mac (USB keeps working on
  computers). On phones the radio stays connected in the background and with the screen locked.
- A message that arrives by radio shows a notification, also on a locked phone, and only once when its internet copy
  follows.
- Radio settings: be told when a contact comes within radio range (optionally only while the internet is down), and
  choose to share your radio address with direct contacts only.
- Danish: choose Dansk in Settings > Appearance > Language, or let the app follow a Danish system language.

### Changed
- On macOS, Windows and Linux the app is now `dk.alexandra.peoples.chat` too, as on the phones. The first start after
  the update takes over the chats and settings of the earlier desktop version, once.
- When the relay comes back while the internet stayed up, messages that waited go out within seconds.
- Android releases are signed with the upload key and sent to Google Play's internal testing by the release build; the release no longer
  carries the AppImage bundler's own tools.

### Fixed
- Radio records are retired as soon as someone is added to a direct chat.
- Tests that failed only under load or when every test ran in one process.

### Known limits
- Calls ring only while the app is open; waking a phone for a call needs a push service that is not built yet.
- Calls use a public STUN server to find each side's address, and have no relay (TURN) yet, so some networks cannot
  connect.
- Group calls come in a later version.
- The Windows app has no calls yet: a call to it rings and fails when taken.
- Radio carries text in chats with one person only; Meshtastic radios and mesh channels come later.

## [0.1.4] - 2026-12-04

Version 0.1.3 was tagged but never released.

### Changed
- On Android and iOS the app is now `dk.alexandra.peoples.chat`. A phone sees it as a new app: install it beside the old
  one, sign in with your key, and remove the old one.

### Fixed
- The iOS project and the app's own version check carry the release version, and `npm run version` now sets the iOS
  project's version too, so a release tag can no longer disagree with it.

## [0.1.2] - 2026-12-04

The first beta of peoples.chat: a private messenger for people you know, end-to-end encrypted with the Marmot protocol
(MLS over Nostr relays) and able to talk with White Noise, with a LoRa mesh radio as a fallback when there is no
internet. Builds for macOS, Android, Windows and Linux; iPhone follows when the Apple developer account is approved.
Version 0.1.0 was tagged but never released, and 0.1.1 was skipped.

### Added
- Start as a new user with a name and a photo, or bring your profile from another device; no phone number or email.
- Link a phone and a computer by scanning a code in either direction and checking three symbols, or by importing your
  profile key (pasted, from a file, or scanned).
- Chats with one person and groups: invitations and message requests, group details, members and admins, adding and
  removing people, leaving and ending a group.
- Messages: replies, reactions, edits with history, deleting, forwarding, threads, mentions, link previews, message
  details, search in a chat and across chats, chat folders and archived chats.
- Photos, videos, files, voice messages, polls, stickers and emoji; share a contact or a location (opens your maps app).
- Disappearing messages, blocking and reporting, notifications with reply and mark as read.
- Settings: profile and profile key, linked devices, appearance, privacy, More settings for notifications, storage and the
  relays your profile and invitations use.
- Desktop layout with chat list, conversation and details side by side.
- Radio fallback: pair a MeshCore radio over USB in Settings > Radio. In a chat with one person whose radio you know, a
  text message goes over the radio when no relay can be reached, and its normal copy follows once the internet is back.
  Each side shares its radio with the other inside the encrypted chat, automatically.
- The chat list and the chat show when a contact can be reached by radio and when their radio was last heard; messages
  sent or received by radio are marked, with their delivery confirmation.
- The radio reconnects by itself when it is unplugged and plugged in again.

### Known limits
- Radio works for chats with one person and plain text only (no photos, reactions or groups), over USB; Bluetooth radios
  and Meshtastic come later.
- No calls yet, and no push notifications while the app is closed on a phone.
- The Android build is not yet signed for Google Play, and iPhone builds wait for Apple.
