# Changelog

## [0.1.17] - 2026-12-28

Look closer at photos and profile pictures.

### Changed
- A polaroid you have lifted zooms: pinch, scroll, press twice, or use + and -. The arrow keys move around it while it is zoomed.
- Pressing your own profile picture opens the crop again, with the whole picture and your last crop, so you can zoom back out. The whole picture is kept on this device only.
- Somebody else's profile picture opens large, as a circle that fits the screen.
- Developer tools has a switch, "Profile wall (experimental)". It does nothing yet.

## [0.1.16] - 2026-12-28

The open chat comes alive.

### Changed
- What you send is stamped onto the page, and what you receive is rolled on like a sticker from the sender's corner.
- Photos are polaroids. Several photos in one message are a pile to swipe through; press it to see it close up, where "See the whole picture" opens the viewer.
- The page behind the messages has a faint pattern: half moons between two people, a meadow in a group, rain on the radio. A wave runs through it where a message lands.
- The chat glides up to make room before a new message lands. With reduced motion, messages are simply there.

## [0.1.15] - 2026-12-27

Warmer colours and a new app icon.

### Changed
- The app icon shows three people, on raspberry.
- Raspberry instead of red: Welcome, calls, badges, sending and the logo. Red stays for what went wrong or cannot be undone.
- Moss instead of green for groups and the green stamp.
- The open chat in the list has the colour of its header, and cards, menus, tiles and switches have a cut or printed edge.
- While the radio is on, polls and people's names in a group follow its dark look.

## [0.1.14] - 2026-12-27

A new linocut look, and newer encryption.

### Changed
- A new look on every screen: cut paper, printed ink, and a colour for each kind of place.
- A new profile picks a stamp, which becomes its profile picture.
- Invitations are a letter that shows the sender's picture and no longer their address, and say "Ava wants to be on your wavelength".
- On a computer, the app opens with the same Welcome as on a phone. "I already have a profile" opens the linking code, with a way back.
- Notifications slide in from above and out again.
- Polls say who asks above the question, and a poll's menu button sits in the card's corner.
- The radio slides in under a sheet, and voice messages are drawn as cut marks.
- Encryption is updated to post-quantum MLS (MDK 0.24). A device must be updated before it can link with another device on this version. A group made with a newer version asks you to update the app.

### Fixed
- Android back no longer leaves the app after it is reopened, or after a step back in a layer. It goes back from Calls to Chats, and from a chosen filter to All, before leaving the app.
- No thin lines at the edges on screens whose pixels are not whole.

## [0.1.13] - 2026-12-12

Switching profiles in one tap.

### Changed
- Your profile picture sits at the top of the chat list; tap it to switch profile or add one.
- With more than one profile, the Settings home has a "Switch profile" row under your profile.
- Advanced is the last row of the Settings home, no longer inside Privacy.

### Known limits
- As in 0.1.12: an iPhone keeps the radio only while peoples.chat is open; push notifications are not in release builds yet; calls are off by default and have no relay (TURN), and the Windows app has no calls.

## [0.1.12] - 2026-12-12

Public radio channels, a simpler Settings, and calls switched off while they are tested.

### Added
- Radio: public radio channels. While a radio is connected, the chat list has a Radio channels filter that shows the channels your radio already has, such as Public. Open one to read and send. Each channel says that it is public and that anyone nearby on it can read it. All and the other filters never show channels, and the app never changes the radio's channels.
- Back up your profile: the words and colours of your profile key, offered on the chat list after your first real chat, and on your profile.
- After signing in with your profile key: one page that says your chats are on another device, with "Link this phone" and "I no longer have that device", and a "Bring your chats over" card if you wait.

### Changed
- Calls are off for now, while they are tested. The call buttons are hidden, and Calls says how to turn them on in Settings → Developer. Incoming calls still ring.
- Settings: the home has eight rows with Invite people first, and the rest sits on one Advanced page, the last row of Privacy.
- Sign out is on your profile and asks whether to keep this device's chats or remove them, with a warning when the profile has no backup. Delete my profile is under Advanced.
- Switching profile in Settings takes you to that profile's chat list.

### Known limits
- As in 0.1.11: an iPhone keeps the radio only while peoples.chat is open; push notifications are not in release builds yet; calls have no relay (TURN), and the Windows app has no calls.

## [0.1.11] - 2026-12-11

Groups you can tell apart at a glance.

### Changed
- One circle is one person; two overlapping circles are a group. A group's photo sits in front of a second circle, and a group without a photo shows two of its members: the first two who joined after you, so the picture stays the same. Members without a photo show their initials. The same in the chat header, search and the pickers.

### Known limits
- As in 0.1.10: an iPhone keeps the radio only while peoples.chat is open; push notifications are not in release builds yet; calls have no relay (TURN), and the Windows app has no calls.

## [0.1.10] - 2026-12-11

Radio ready to show: messages by radio arrive reliably over Bluetooth, and devices link by scanning a code.

### Added
- Radio: after pairing, the app checks the radio's settings against the law in your country, the settings most of your contacts use and your country's community preset, and offers to change them. Nothing changes without your tap.
- Radio: a radio log on This radio → Advanced, to copy or share when something goes wrong. It never holds message text or keys.
- Radio: a short page before pairing, and one quiet notice in a chat when it is reachable by radio.
- Linking by QR code in both directions: the new device shows its code and the old one scans it, or the old device shows its code, the new one scans it and you pick the matching pictures. After signing in with your profile key, a device joins your others the same way, without comparing emoji.
- After linking: one page that says how far your chats have come across, and which wait for what.
- "Invite sent", and one card at a time on the chat list.

### Changed
- One vocabulary: "profile" and "profile key" throughout, and no protocol words outside Advanced.
- A profile opened from a link always offers Message and Add to contacts.
- QR codes appear at once.

### Fixed
- Radio: on a phone, messages could stay in the radio after one failed fetch over Bluetooth until the next message came, and a dropped link was rebuilt too fast.
- Linking by code failed with "Couldn't reach the network" on the real relays: a link now meets on relays that carry it.
- On a linked device, older photos stayed blurred: they open with the keys the other device sends, and a photo that cannot open says so.

### Known limits
- An iPhone keeps the radio only while peoples.chat is open; keep it open and Auto-Lock off for a radio demo.
- As in 0.1.9: push notifications are not in release builds yet, calls have no relay (TURN), and the Windows app has no calls.

## [0.1.9] - 2026-12-10

Invite the people you talk to: a link or a code puts you in a chat together, and nobody starts on an empty list.

### Added
- One-time invites. Share an invite link, or let someone scan your code: when they join, you are both in a chat at once,
  without a request to accept. A link works for one person, for 7 days, and can be turned off.
- "Add someone who is here": one screen to show your code or scan theirs.
- Someone who opens your invite link without the app gets it, types a name and lands in the chat with you.
- When someone joins from your invite, you see it straight away, with quick replies for the first message.
- Note to self: a new profile starts with a chat of its own for notes, links and photos.
- The chat list is never empty: until you have a few chats it offers to bring your people, and on a computer the empty
  pane does the same.
- A search that finds nobody offers to invite them by name.
- Links to on.peoples.chat open the app on Android and iPhone.
- Bringing your people is step 2 of sign-up: send your invite link or let someone scan your code, or do it later.
- On a computer, the first screen shows the code to link it to your phone.
- A call that fails offers "Try again" and a voice message.
- "Sent" under your newest message, in words.
- On a computer, the cursor is in the message field when a chat opens.

### Changed
- Approving a new device: compare the pictures, then one button.
- Clearer words on the way in: "Search by name", "Welcome back" and "Create profile".
- Gold is kept for radio; other notices are neutral.
- The notifications question comes after your first invite or message, not while you set up your profile.
- Signing in with a key no longer shows a checklist when nothing needs you.
- Group chats show one small picture per run of messages, and names in eight colours.
- A reaction with one vote shows no count.
- Built on MDK 0.22.0, the version White Noise ships: an admin's device opens its chats to linked devices by itself, and
  the encrypted database is SQLCipher 4.20.0. Data from this version cannot be opened by an older build.
- Smaller downloads: release builds no longer carry debug symbols.

### Known limits
- As in 0.1.8: push notifications are not in release builds yet, calls have no relay (TURN), and the Windows app has no
  calls.

## [0.1.8] - 2026-12-08

The Mac app on TestFlight.

### Fixed
- The Mac App Store build is signed with its application identifier, so TestFlight takes it; 0.1.7's Mac build was
  uploaded but could not be tested.

### Known limits
- As in 0.1.7: push notifications are not in release builds yet, calls have no relay (TURN), and the Windows app has no
  calls.

## [0.1.7] - 2026-12-07

Group calls, and fixes for what testers found in 0.1.6.

### Added
- Group calls with up to four people: start one from a group, and add people to a call while it runs.
- On the Mac, a profile or group photo can come from Photos as well as from a file.

### Fixed
- On iPhone, calling a contact no longer closes the app.
- On Android, Take photo opens the camera, for a profile or group photo and in a chat, instead of the photo picker.
- The Mac App Store build asks for macOS 12 or newer, as Apple wants of an app for Apple silicon only, so it can be
  uploaded; the Windows build and the desktop downloads on GitHub are back.

### Known limits
- Calls and messages reach a closed app only after it is opened: push notifications are in progress, and release builds
  do not carry them yet.
- Calls have no relay (TURN) yet, so some networks cannot connect. Group calls connect everyone directly with everyone
  else, which suits small groups.
- The Windows app has no calls yet.

## [0.1.6] - 2026-12-07

Videos that send, the first iPhone build, and a tidier app.

### Added
- The first build for iPhone through the App Store (TestFlight).
- On the Mac, attach photos and videos straight from Photos.
- Videos are made smaller before they are sent (720p): on iPhone, Mac and Android. A video that is still too large is
  refused when it is picked, with a message saying how large it may be.
- Sending pictures, videos and files is instant: the composer is free at once, and the message waits in the chat with
  its progress. If it fails it stays there, marked as not sent, with Retry and Delete, and you are told.
- Message details in a message's menu: when it was sent and received, and for radio messages the number of hops.
- Recent photos in the attach sheet, and saving pictures and videos to the phone's photo library.
- Share your screen in a call from a computer.
- On iPhone a live call carries on in the background and can be answered from the lock screen; call notifications
  and a "Notify me about calls" setting.
- Radio: the radio link and radio notifications work in the background on iPhone; pair a radio by USB cable on
  Android; be told when a contact comes within range.
- App lock and notification privacy on computers.
- Settings: chat colour and text size, a notifications page with call and message sounds, privacy and chat
  preferences, and your name and other servers.

### Changed
- Chat folders are gone. The chat list has a filter instead: All, Direct, Groups and Archived.
- The profile page edits in place, and exporting your key is one tap away. The app says "profile" throughout.
- Chat-list previews say what a location, contact or voice message is.

### Fixed
- The iOS build links the video framework the call engine needs.
- Blocking a contact from a message's menu works again.
- Tests that failed only now and then.

### Known limits
- Calls and messages reach a closed app only after it is opened: push notifications are in progress.
- Calls have no relay (TURN) yet, so some networks cannot connect; group calls come in a later version.
- The Windows app has no calls yet.
- If an older peoples.chat (0.1.0 to 0.1.3, app id `chat.peoples.app`) is still installed, remove it: it does not
  know calls and shows them as unsupported events.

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
