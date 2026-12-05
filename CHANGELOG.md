# Changelog

## [0.1.5] - 2026-12-04

### Added
- Danish: choose Dansk in Settings > Appearance > Language, or let the app follow a Danish system language.

### Changed
- On macOS, Windows and Linux the app is now `dk.alexandra.peoples.chat` too, as on the phones. The first start after
  the update takes over the chats and settings of the earlier desktop version, once.
- Android releases can be signed with the upload key and sent to Google Play by the release build; the release no longer
  carries the AppImage bundler's own tools.

### Fixed
- Two tests that failed when every test ran in one process, as GitHub's check runs them.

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
