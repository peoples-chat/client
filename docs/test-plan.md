# Release test plan

Manual verification for a release of peoples.chat. Run it on the release builds, after `npm run verify`,
`npm run test:e2e` and, with the lab radios, `npm run verify:radio` are green.

| Chapter | What | When |
| --- | --- | --- |
| [1 Release gate](#1-release-gate) | The smallest end-to-end run, the platform pass, and what no automatic test can show | Every release |
| [2 Full suite](#2-full-suite) | Every implemented feature, also where automatic tests exist | A minor release; for a patch release, the workflows of the areas it touched |
| [3 Preliminary](#3-preliminary-features-not-finished-yet) | Features that are planned, half built, or wait for an outside service | When the feature lands; a passing workflow then moves to chapter 1 or 2 |

**Marking.** Tick a step when it passed. Leave a failed step open and write the issue number after it. In tables, replace
☐ with ✔ or ✘; "–" means the platform does not have the feature.

## 0. Setup

### Devices and builds

| | Platform | Build under test | What only this platform has |
| --- | --- | --- | --- |
| **I** | iPhone, iOS 18 or later | TestFlight | WKWebView, keychain and App Group, suspension in the background, CallKit, Bluetooth radio, Swift plugins |
| **A** | Android 8 or later, arm64 | Play internal track, or the release APK | Android's WebView, Keystore, the background connection, Telecom, Bluetooth and USB radio, Kotlin plugins |
| **M** | Mac, Apple silicon | `.dmg`, and the App Store `.pkg` when it is released | WKWebView, keychain, Dock and menu bar, Photos, screen sharing, Bluetooth and USB radio |
| **W** | Windows 10 or 11, x64 | `-setup.exe` | WebView2, credential store, tray, Windows Hello. No calls yet. USB radio only |
| **L** | Linux, Ubuntu 22.04 or 24.04 | `.deb` | WebKitGTK, Secret Service, tray. No app lock, no screen sharing. USB radio only |

Also needed: two MeshCore radios on the same preset, a second network (mobile data), a Bluetooth headset, and White Noise
on any device.

### Accounts

Three accounts span the five platforms. Linking the second devices uses both phones' cameras and both linking flows.

| Account | First device | Linked in S4 |
| --- | --- | --- |
| Alice | A | L |
| Bob | M | I |
| Carol | W | |

### How the five platforms are covered with the least work

- **Shared code is tested once.** Every screen (React) and the whole core (Rust, MDK) are the same on all five. Chapter 2
  therefore runs on one phone and one computer, the **home pair**. Rotate it each release: I+W, A+M, I+L, A+W, I+M, A+L.
- **Platform code is tested on each platform**, in two places only: the smoke run (1A), where every platform installs,
  links, sends and receives, and the platform pass (1B), one row per platform-specific part.
- **A step with a platform in brackets** (`[I]`, `[A M]`, `[phone]`, `[computer]`) runs there. A step without one runs on
  the home pair (chapter 2) or on the devices its workflow names (chapter 1).
- **A patch release** may cut the platform pass to the platforms its changes reach:

| The release changed | Run the platform pass on |
| --- | --- |
| `src/`, `src-tauri/src/` outside `desktop/` | The home pair |
| `plugins/*/ios`, `src-tauri/gen/apple` | I, and M for the radio and share plugins |
| `plugins/*/android`, `src-tauri/gen/android` | A |
| `src-tauri/src/desktop/`, `packaging/`, `tauri.conf.json` | M, W, L |
| Tauri, MDK, libwebrtc, the Rust toolchain, a build script or CI workflow | All five |

## 1. Release gate

### 1A. Smoke run: one pass end to end

One sitting, in this order. It is the minimum that says the release works.

**S1. Install and start** `[I A M W L]`
- [ ] Each build installs from its release channel and starts to Welcome, without a crash or a white screen.
- [ ] Settings › Help › About shows the release's version on each.

**S2. Two new profiles and a chat** `[A M]`
- [ ] Alice on A: "New user", name and photo, Continue. Asked to allow notifications; allow. The chat list is empty.
- [ ] Bob on M: the same. Carol on W: the same.
- [ ] Alice scans Bob's code with A's camera (Bob: his profile's code). A request reaches Bob; he accepts.
- [ ] A text each way; a reply; a reaction. Each shows on the other side within seconds, with one tick.
- [ ] Alice sends a photo and a voice message. Bob sees the photo and hears the recording.

**S3. A group on three platforms** `[A M W]`
- [ ] Alice makes a group with Bob and Carol, with a name and a picture. Both get the invitation and accept.
- [ ] Each writes once. All three see the three messages, in order, with the senders' names.

**S4. Link the second devices** `[L+A, I+M]`
- [ ] Alice: L shows its code, A scans it and approves. L asks "Sign in as Alice?"; yes. L gets Alice's chats.
- [ ] Bob: M shows its code, I scans it. I shows three pictures; on M, choose the row with the same pictures. I gets
  Bob's chats.
- [ ] Each account's Linked devices lists both devices, on both.

**S5. Every platform sends and receives** `[I A M W L]`
- [ ] In the group, each of the five devices sends a text and a photo. All arrive on the other four; a linked pair shows
  its own account's messages as sent, once.
- [ ] I and A each send a voice message, M one more. Each plays on the four other devices.
- [ ] A message read on A is no longer unread on L, and the same for M and I.

**S6. Calls** `[I A M L W]`
- [ ] Alice on A (mobile data) calls Bob; answer on I (Wi-Fi). Both hear each other. Turn video on both; both see each
  other. Hang up. The chat shows the call with its length; the call log has it.
- [ ] Bob on M calls Alice; answer on L. Sound and video both ways. Record the result: calls on Linux were never run by the
  build machine.
- [ ] Alice calls Carol on W. Known limit, no calls on Windows: the app stays up and says the call failed.

**S7. Offline, back, restart** `[I A M W L]`
- [ ] Cut the network on each device in turn: the offline band shows. Write a message: it waits with a clock.
- [ ] Network back: the band goes, the message is sent, and what the others wrote meanwhile arrives.
- [ ] Quit and start each app: same profile, chats, and the draft that was typed. No sign-in.

**S8. Radio** `[A M]`, when radios are at hand
- [ ] Pair one radio to A by Bluetooth and one to M by USB (Settings › Radio). Each chat partner's radio is learned in the
  chat of two.
- [ ] Network off on both: the honey banner "No internet. Radio is on." Alice writes; it arrives on M marked as radio, and
  Alice sees it confirmed.
- [ ] Network back: no message is doubled, and a message that waited goes out.

**S9. White Noise** `[home pair]`
- [ ] A White Noise user and Alice start a chat of two, each in turn; text, reply, reaction and a photo both ways.
- [ ] The White Noise user is in a group with Alice and Bob; names, messages and a member's removal show right on both
  apps.

### 1B. Platform pass

One row per platform-specific part. Do each cell on that platform; the other side of an exchange may be any device.

| # | Check | I | A | M | W | L |
| --- | --- | --- | --- | --- | --- | --- |
| P1 | Packages: every package of the release installs and starts (M: arm64 and x64 `.dmg`, the `.pkg`; L: `.deb`, `.rpm`, `.AppImage`). First-start warnings are the known ones (Gatekeeper, SmartScreen) | ☐ | ☐ | ☐ | ☐ | ☐ |
| P2 | Update over the previous release: profile, chats, settings and linked devices are kept | ☐ | ☐ | ☐ | ☐ | ☐ |
| P3 | Keys: after a restart of the device the profile opens without sign-in. M: the keychain question appears once. L without a Secret Service: a plain "couldn't start" screen with Retry, no crash | ☐ | ☐ | ☐ | ☐ | ☐ |
| P4 | Look in this web view, light and dark: Welcome, chat list, a chat with every kind of bubble, group details, a sheet, the media viewer, Settings. Fonts, icons, safe areas and scrolling are right; nothing is cut off | ☐ | ☐ | ☐ | ☐ | ☐ |
| P5 | Typing: æ ø å, emoji and pasted text. Phone: the on-screen keyboard keeps the composer in view and Return makes a new line. Computer: Return sends, Shift+Return makes a new line | ☐ | ☐ | ☐ | ☐ | ☐ |
| P6 | Sending media: a photo from the library or a folder, a file, a video (made smaller on I, A, M; refused when too large on all). Phone: a photo from the camera. Computer: a pasted image and a dropped file | ☐ | ☐ | ☐ | ☐ | ☐ |
| P7 | Receiving media: a photo opens in the viewer, a video plays, a file is saved (phone: Save to phone puts it in the photo library; computer: the Downloads folder) | ☐ | ☐ | ☐ | ☐ | ☐ |
| P8 | Voice: the microphone question appears once; a recording made here plays on I, on A and on a computer | ☐ | ☐ | ☐ | ☐ | ☐ |
| P9 | Notifications: with the app in the background a message shows the system's notification; a tap opens that chat; the unread count shows (app icon, Dock, or "(3) peoples.chat" in the title). Phone: Reply and Mark as read work from the notification | ☐ | ☐ | ☐ | ☐ | ☐ |
| P10 | Lifecycle: ten minutes in the background or asleep, then back: the missed messages arrive. Switch Wi-Fi to mobile data or another network: the app reconnects by itself. Force quit and start: fine | ☐ | ☐ | ☐ | ☐ | ☐ |
| P11 | Links: a `peopleschat:` link opens the app at the chat, both when the app is closed and when it runs. Computer: a second start brings the running app forward. Phone: share a photo into the app from another app, and share one out | ☐ | ☐ | ☐ | ☐ | ☐ |
| P12 | Calls: voice and video with another platform, 2 minutes, sound both ways. Phone: the system's call screen, speaker, earpiece and Bluetooth headset. M: share the screen | ☐ | ☐ | ☐ | – | ☐ |
| P13 | Radio by Bluetooth: find, pair with the PIN, send and receive a text with the network off | ☐ | ☐ | ☐ | – | – |
| P14 | Radio by USB cable: pair, a text each way, unplug and plug in: it reconnects | – | ☐ | ☐ | ☐ | ☐ |
| P15 | App lock: turn it on, leave and return: the system asks (Face ID, fingerprint, Touch ID, Windows Hello); a wrong answer keeps the app locked. L: not offered | ☐ | ☐ | ☐ | ☐ | – |
| P16 | The system's own controls. A: Back closes a sheet, dialog or viewer before it leaves the chat. I: the app-switcher cover hides the chat. M: menu bar, ⌘N, ⌘, and ⌃⌘S. W, L: Ctrl+N, Ctrl+, the tray with Show and Quit, "Close to tray", "Launch at login" | ☐ | ☐ | ☐ | ☐ | ☐ |
| P17 | Camera scans: a person's code, the profile key's QR code at sign-in, a linking code | ☐ | ☐ | – | – | – |
| P18 | Language: with the system in Danish the app is in Danish; dates and 12 or 24 hours follow the system | ☐ | ☐ | ☐ | ☐ | ☐ |

### 1C. What only a person can check

No automatic test reaches these: the end-to-end tests run the front end in Chromium on a computer, without media
servers, a camera, a microphone, the system's notifications or real hardware.

**M1. Media through real media servers** (boards 1.5.4, 1.5.5, 1.5.9, 1.5.11, 5.2.30 to 5.2.33)
- [ ] An album of four photos arrives as one album; the profile photo and the group picture show on the other side.
- [ ] A file over 50 MB is refused with the limit named. A HEIC photo is refused or converted, never sent broken.
- [ ] While sending, the composer is free at once and the message shows progress; with the network cut it stays as not
  sent, with Retry and Delete.
- [ ] A sticker from a pack and a custom emoji show as pictures on the other side.
- [ ] The + menu offers Poll in a group; the poll made there can be answered on the other side.
- [ ] Settings › Chats and storage › Download media automatically set to Never: a new photo waits for a tap.
- [ ] Manage storage shows the size, and freeing space removes downloaded media, not messages.

**M2. Voice messages with a real microphone** (boards 1.5.6)
- [ ] `[phone]` Hold to record, slide to cancel; hold, lock, then send. `[computer]` Click, finish, listen to the draft, send.
- [ ] Playback at 1x, 1.5x and 2x; a recording that scrolls out of view stops.
- [ ] Microphone refused in the system: the app says so and does not record.
- [ ] A recording from A plays in White Noise on an iPhone or Mac. Record the result: the format may differ.

**M3. Notifications from the system** (boards 1.8.8, 5.4.3 to 5.4.6, 5.4.19)
- [ ] A new profile is asked once. Refused: Settings › Notifications says they are off, with Open Settings.
- [ ] "Show in notifications": name and message, name only, and neither. Each shows exactly that; the default shows
  "New encrypted message".
- [ ] A muted chat stays silent; a mention in it notifies while "Mentions in muted chats" is on. A chat on "Only
  mentions" notifies for a mention only.
- [ ] Three messages within two seconds become one notification that counts them. The open chat does not notify.
- [ ] The unread count on the icon equals the sum over every profile, and clears when all is read.
- [ ] `[A]` "Keep connected in the background" on, restart the phone, do not open the app: a message still notifies.
- [ ] `[computer]` A click on a notification opens the chat at its message, also for another profile.
- [ ] A call that rang out shows "Missed call from …"; with "Notify me about calls" off it does not.

**M4. Calls with real sound and pictures** (boards 1.7.2 to 1.7.4, 2.1.5)
- [ ] Two different networks (home Wi-Fi and mobile data): the call connects within 10 seconds. Record the networks
  where it does not: there is no TURN relay yet.
- [ ] Ringtone on the called side, ringback on the caller's; decline; let it ring out.
- [ ] Mute, speaker, camera off and on, Switch camera `[phone]`; each is seen or heard on the other side.
- [ ] `[I]` Lock the phone during a call: the call goes on; the system's call screen controls it. `[A]` The same.
- [ ] A phone call from the mobile network during a call: the app's call is held or ended, never stuck.
- [ ] `[M]` Share screen: macOS asks for permission once; "Entire screen" and a window can each be shared; the bar says
  "You are sharing your screen"; Stop sharing brings the camera back as it was.
- [ ] A group call with three or four profiles (not W): each hears and sees the others; one leaves and joins again; a
  fifth is refused.
- [ ] `[computer]` A call that rings while the window is behind others shows a notification; a click brings it forward.

**M5. Radio on real radios** (boards 1.4.2, 1.5.2, 1.8.5, 1.8.6, 2.1.7)
- [ ] `[I A]` With the phone locked and the network off, a radio text arrives and notifies, marked as by radio.
- [ ] `[I]` Everything with a radio on a real iPhone: pairing, a text each way, the link kept in the background. It was
  never tried on one before 0.1.6.
- [ ] Radio switched off and on again, or out of range and back: the app reconnects without a new pairing.
- [ ] "Notify when a contact comes within radio range" notifies once when the other radio is heard.
- [ ] The relay comes back while the internet stayed up: waiting messages go out within seconds.
- [ ] A radio on another preset shows the warning. "Forget this radio" asks, then forgets it across a restart.

**M6. Phone features** `[I A]` (boards 1.8.9, 5.4.11)
- [ ] App lock with Auto-lock after a minute: locked on return after that time, not before; always locked at a start.
- [ ] A chat link opened while locked waits for the unlock; with two profiles the app asks which one to open it with.
- [ ] Sharing into the app opens "Share to" with the active profile's chats and a search; the chosen chat takes it.
- [ ] Share a location: the receiver's tap opens the maps app. Share a contact: the receiver can start a chat from it.
- [ ] The profile photo can be taken with the camera and changed later.

**M7. Computer features** `[M W L]` (boards 2.1.8, 6.3.3)
- [ ] Downloads go to the chosen folder, never over an existing file; "Ask where to save each file" shows Save As.
- [ ] With the tray on, closing the window keeps the app running and notifying; Quit ends it.
- [ ] The window made narrow: the chat list goes down to avatars; the details panel replaces the chat.
- [ ] `[M, App Store build]` In the sandbox: launch at login, a second start, a clicked link, sending and saving a file,
  the microphone, the camera and a USB radio all work.

**M8. Things that take time**
- [ ] Disappearing messages set to the shortest time: the messages go on both sides when the time is over.
- [ ] "Mute for 1 hour" ends by itself. A linking code renews after two minutes, and the old one is refused.
- [ ] A day of normal use on one phone and one computer without a crash, a stuck spinner or a battery warning.

**M9. The release itself**
- [ ] The changelog's Added, Changed and Fixed entries are each seen working in the builds.
- [ ] The Known limits in the changelog are still true, and nothing new belongs there.
- [ ] TestFlight's "What to Test" and the Play track show this release's notes and version.
- [ ] About & licenses lists the licence, the notices and the source link, and they open.

## 2. Full suite

Every implemented feature, on the home pair unless a step names a platform. Two profiles that know each other, a third
for groups. Look at each screen once in dark and once in light, at phone and at computer width.

**F1. Welcome, new profile, first day** (boards 1.1.1, 1.1.3, 1.2.3, 5.2.3, 5.4.9, 5.4.10, 6.1.1)
- [ ] Welcome has the logo, one sentence, "New user" and "I already have a profile".
- [ ] Create profile: name, About, a photo with the crop; the note that the profile is public. Continue waits for a name.
- [ ] The empty chat list says so and offers New chat; the first-run card and "Link your computer" lead somewhere and go
  once there is a chat.
- [ ] A start that fails shows the failure screen with Retry.

**F2. Signing in with the key** (boards 1.1.2, 5.1.2 to 5.1.7, 6.1.2)
- [ ] The key pasted, opened from a saved file with its password, and `[phone]` scanned as a QR code each sign in.
- [ ] A wrong key and a wrong password are each refused in plain words.
- [ ] The checks run on one screen; the relay step proposes servers, can be edited, and "Discard Changes" undoes it.
- [ ] After signing in, the chats come only through linking; the app offers it.
- [ ] A failed sign-up can be tried again and finishes.
- [ ] Remote signer (NIP-46): pair with a signer app, sign in, send a message; end the session in Settings.

**F3. Profiles on one device** (boards 5.1.10, 5.1.14 to 5.1.18)
- [ ] Add a second profile; switch between them; each has its own chats, drafts and unread count.
- [ ] Sign out of one: the app asks which profile to open. With none left: Welcome.
- [ ] "Remove From This Device" keeps the profile elsewhere; "Delete profile" is seen by the other person.
- [ ] "Erase app data" removes every profile here and works offline; the app starts empty.
- [ ] A profile signed out on another device is cleared here at once.

**F4. Own profile and key** (boards 1.8.2, 1.8.4, 5.1.11 to 5.1.13, 5.1.19, 5.1.20)
- [ ] Edit name, About and photo in place; Save and Cancel appear with the first change; the other side sees the change.
- [ ] Your code: the QR code, "Share my invite link" `[phone]`, "Copy my invite link" `[computer]`.
- [ ] Profile key: a password typed twice, then save as a file and show as a QR code; both sign in elsewhere (F2).
- [ ] More options holds the public key and the plain key, each with Show and Copy.

**F5. Chat list** (boards 1.4.1, 1.4.5, 5.2.1, 5.2.4, 5.2.24, 5.3.24, 2.1.1)
- [ ] The filters All, Direct, Groups and Archived each show the right chats, and say so when empty.
- [ ] Rows: "Photo", "Voice message", "Poll: …", a location, a contact; time today, "Yesterday", weekday, date.
- [ ] Holding a row `[phone]` or its menu `[computer]`: pin, mute for each length, archive, mark unread and read.
- [ ] "Delete chat" removes it from this device only; the other person's next message brings it back.
- [ ] "Leave group" from the list asks first, and asks for a new admin when you are the only one.
- [ ] A group you left stays in the list with "You left"; a removal says "You were removed".

**F6. Search** (boards 1.4.4, 5.2.34, 5.2.35, 1.6.4)
- [ ] The list's field finds chats under Chats and messages under Messages; a result opens at its message.
- [ ] No result says so. `[computer]` ↓, ↑ and Return choose and open a message.
- [ ] Search inside a chat steps through the matches.
- [ ] Shared media lists Media, Voice, Files and Links; an item opens, and "Go to message" jumps to it.

**F7. New chat and people** (boards 1.4.3, 2.1.4, 5.2.5 to 5.2.9, 1.6.1, 5.1.21, 5.1.22)
- [ ] People you follow come first. Search by name, link and name@domain finds a person; a tap opens the chat.
- [ ] Two people of one name each get a second line. Nobody found, and a person who can't get messages yet, say so plainly.
- [ ] A private key pasted into the search is refused.
- [ ] A person's page: Message, Mute, Search, "Add to contacts", a nickname only you see, "Groups in Common".
- [ ] Starting a chat with someone you already have a chat with opens that chat.

**F8. Requests** (boards 1.4.6, 5.2.10 to 5.2.13, 5.3.17)
- [ ] A request from a person: "Wants to chat with you", readable before answering; Block, Delete, Accept.
- [ ] A group invitation names who invited you and the group; Block, Decline, Accept. Decline shows on the inviter's side.
- [ ] Invited as the only admin: the app says to accept and choose another admin first.

**F9. Conversation** (boards 1.5.1, 1.5.7, 5.2.14 to 5.2.17, 5.2.29)
- [ ] Sending shows a clock, then one tick. Time shows at the end of a run of messages.
- [ ] Offline: "Not delivered. Tap for options." with Retry and Delete.
- [ ] Opening a chat with unread messages lands on "New messages"; the date stays pinned while scrolling; the arrow
  returns to the newest.
- [ ] A draft is kept per chat. A long text grows the field to half the window.
- [ ] A link opens; a misleading link asks first; a link gets its preview card, and a Nostr link its card.
- [ ] @ offers the group's members; the mention is marked and notifies.
- [ ] A group shows each sender's name in the bubble; a tap on it opens their profile.
- [ ] Join, leave, rename and timer changes show as lines in the chat.

**F10. Message actions** (boards 1.5.3, 1.5.8, 5.2.18 to 5.2.22)
- [ ] The menu: Reply, Forward, Copy, Edit, Select, Info, Report (others' messages), Delete.
- [ ] The six reactions and the emoji picker; a press on a chip toggles yours; holding it lists who reacted.
- [ ] Edit shows "Edited" on both sides; a tap on it shows the history.
- [ ] Delete for everyone removes it on both sides; delete for me only here.
- [ ] Message info: sent, received, when it disappears, and for a radio message its hops.
- [ ] Select several, then copy or delete them. Forward a text and a photo to another chat.
- [ ] Reply in a thread: the thread opens, counts its replies, and the other side sees it.
- [ ] A tap on a quoted message jumps to the original.

**F11. Media in depth** (boards 1.5.4, 1.5.5, 1.5.11, 5.2.30, 5.2.31)
- [ ] `[phone]` The attach drawer: recent photos, Photos and videos, Camera, File, More (Poll, Location, Contact, GIFs).
  `[computer]` The same choices in a menu; `[M]` photos from Photos.
- [ ] The viewer: zoom, next and previous, Save, Forward, Delete, "Go to message".
- [ ] A video shows its size and plays on a tap. A PDF is saved, not shown. A GIF loads on a tap.
- [ ] A failed upload offers "Retry upload".

**F12. Emoji, stickers, polls** (boards 1.5.9, 5.2.32, 5.2.36, 5.2.37)
- [ ] The emoji tray: recents; `[computer]` search. An emoji as a message and as a reaction.
- [ ] The sticker tray: add a pack, send a sticker, remove the pack.
- [ ] A poll: question, answers, several answers allowed, an end time. Vote, change the vote; counts agree on both sides.

**F13. Groups** (boards 1.6.5 to 1.6.7, 2.1.3, 5.2.25, 5.3.19 to 5.3.28)
- [ ] New group: choose people (chips with first names), then name, description and photo.
- [ ] Details: the member count, Mute, Search, Disappearing messages, Media, Notifications, Add members.
- [ ] An admin edits name, photo and description with the pencil; members see the change and a line in the chat.
- [ ] A tap on a member: Message, View profile, Make admin or Remove as admin, Remove from group.
- [ ] Group admin: Reports, "Stop being an admin", "End group". Not shown to a member.
- [ ] Leave group: one question. The only admin chooses a new admin first.
- [ ] An ended group, and one you left, say so where the composer was, with Delete chat.
- [ ] Invited back into a group you left: Rejoin brings it back.
- [ ] Two admins change the group at the same moment: the app waits, then offers to try again; nothing is lost.

**F14. Chat details and disappearing messages** (boards 1.6.3, 5.2.23, 5.2.26, 5.2.27, 5.3.18, 5.4.19)
- [ ] Details of a chat of two: Mute, Search, nickname, Notifications, Block, Report, Delete chat.
- [ ] An admin sets a timer; the header shows it and a line names who set it. A member sees it but cannot change it.
- [ ] Setting a timer on a chat with messages asks first, since older messages go at once.
- [ ] Notifications for one chat: all messages, only mentions, nothing. The list's bell agrees.

**F15. Safety** (boards 5.3.29 to 5.3.35, 5.3.16)
- [ ] Block from a profile, a message and a request: their messages are hidden, the chat says you blocked them, with Unblock.
- [ ] Settings › Privacy › Blocked lists them with a count; Unblock brings the messages back.
- [ ] Report a message in a group: the reasons, and the note that the group sees it. The admin's Reports list has it with
  Keep and Delete for everyone.
- [ ] A chat that missed messages says "Some messages in this chat may be missing." once, and can be acknowledged.
- [ ] Quarantined groups lists a chat that could not be opened, or says there are none.

**F16. Linked devices** (boards 1.1.4, 1.9.1, 1.9.2, 2.1.10, 5.3.1 to 5.3.15, 6.2.1)
- [ ] Linked devices lists each device with its name and when it was linked; a tap offers Rename and Remove device.
- [ ] Both linking flows (S4), plus: a wrong row, "None of these", Cancel on the approval, and "No, stop" each end with
  nothing linked and a plain reason on both devices.
- [ ] `[computer to computer]` "Import my key instead", then the symbols compared on both.
- [ ] A sign-in with the key elsewhere shows "Was this you?": yes links it; "No, it wasn't me" warns what is at risk.
- [ ] A removed device says so and offers to sign in again or delete its chats.
- [ ] A third person sees one sender, whichever device wrote.

**F17. Settings** (boards 1.8.1, 1.8.7 to 1.8.12, 2.1.8, 5.4.1 to 5.4.20, 6.3.1 to 6.3.3)
- [ ] Appearance: theme (system, light, dark), the five chat colours, the five text sizes, and each language.
- [ ] Notifications: the switches of M3, call and message sounds.
- [ ] Privacy: Blocked, App lock, "Hide screen in the app switcher" `[phone]`, "Default timer for new chats" (a new chat
  starts with it), "Hide message text in notifications" `[computer]`.
- [ ] Chats and storage: Link previews off removes the cards; "Keep muted chats archived" keeps a muted chat in Archived
  when a message arrives; Keep media.
- [ ] Relays and servers: each relay says Connected or Not reachable; Edit adds and removes one; "Publish again" appears
  only while a list is not published.
- [ ] More settings: the name, other servers, the signer row.
- [ ] Help: "Report a bug" opens the issue page; About & licenses.
- [ ] `[computer]` This computer: "Launch at login", the tray switches, the download folder.

**F18. Calls: screens and log** (boards 1.7.1 to 1.7.4, 2.1.5, 2.1.6)
- [ ] A call starts from a chat's header, from its details, and from New call in the call log.
- [ ] The incoming screen names the caller and voice or video; the call minimised shows a bar that returns to it.
- [ ] The call log: All and Missed; a row calls back; a call's page shows its details.
- [ ] In a group call, "Add people" lists who is not in the call; "Ring again" rings them; an admin can add members.
- [ ] During a call, a second caller is told you are busy and nothing rings; you cannot start a second call yourself.

**F19. Radio: screens** (boards 1.4.2, 1.5.2, 1.8.5, 1.8.6, 2.1.7)
- [ ] Settings › Radio: the paired radio, Heard recently, both switches (range notice, and sharing the radio's address
  with direct contacts only).
- [ ] The chat list marks who can be reached by radio; a waiting chat says "Message waits for internet".
- [ ] In a chat on radio the pill says "Internet is down. Messages now go by radio."; a chat that cannot go by radio says
  why. A group waits for the internet.
- [ ] A photo or a reaction is not sent by radio; it waits.
- [ ] Adding a third person to a chat of two ends its radio use.

**F20. Everywhere**
- [ ] Each sheet is a bottom sheet on a phone and a centred dialog on a computer, and closes with Esc or its handle.
- [ ] Back and Escape leave each screen to where it was opened from.
- [ ] No screen shows a key, an npub or a relay address where a name would do.
- [ ] One other language end to end (not English or Danish): no missing texts or cut-off buttons on the main screens.
- [ ] A screen that fails shows the error card with a way on, not a white page.

## 3. Preliminary: features not finished yet

Checks to write the real tests from. A workflow here is expected to fail or be absent today; the line under its title
says what it waits for.

**N1. Push: a message wakes a closed phone** `[I A]`
Waits for: the push server, signed builds with the `push` feature, the Firebase project. The settings, the Android wake
and the iPhone notification extension are built.
- [ ] Settings › Notifications offers "Native Push" `[I]`, and Delivery with "Push notifications" or "Local
  notifications" `[A]`. A build without push shows neither.
- [ ] `[I]` With no token or server: "Native Push setup is incomplete." and "Try Again" completes it.
- [ ] `[A]` Without Google Play services, push is not offered and the page says why. Changing the delivery never leaves a
  gap without either.
- [ ] iPhone locked and the app swiped away; Android swiped away, and once in Doze: 20 messages from the other phone, all
  20 notify. Record the time from send to notification.
- [ ] With previews on, the notification names the sender and the text; with the relay unreachable it says "New
  encrypted message". The badge counts.
- [ ] Reply and Mark as read from a pushed notification work without opening the app.
- [ ] Native Push off, then send: nothing arrives. Signed out, then send: nothing arrives.
- [ ] Known limits hold and no more: local notifications off with Native Push on still shows the generic banner `[I]`; a
  force-stopped app gets nothing until opened `[A]`.

**N2. Push: a call rings a closed phone** `[I A]`
Waits for: N1, and a way in MDK to send a wake with a call.
- [ ] `[A]` App swiped away, phone locked: the call rings full screen; Answer connects, both hear each other. Ten calls;
  record the time from Call to ringing. Once in Doze.
- [ ] `[I]` The same with the system's call screen; or, until Apple grants the entitlement, an "Incoming call"
  notification whose tap takes the call.
- [ ] A call noticed after its 30 seconds shows as missed.
- [ ] Both directions, on Wi-Fi and on mobile data.

**N3. Calls still to come**
Waits for: a TURN relay, the call engine on Windows, call links, a forwarding server for larger groups.
- [ ] A call between two networks that fail today (M4) connects through the relay.
- [ ] `[W]` Voice and video with each other platform; P12 then gets a W cell.
- [ ] `[W L]` Share screen; `[M]` a second display can be chosen.
- [ ] "Create a call link" in the call log; the link opens a call for someone outside the chat.
- [ ] Opening the app during a group call shows the call and a way to join.
- [ ] A call with more than four people.

**N4. Guardian recovery** (boards 1.3.1 to 1.3.4, 1.9.3, 1.9.4, 2.1.9; `docs/recovery-protocol.md`)
Waits for: the security review of the protocol, then the build (#1023).
- [ ] Setting up: a recovery passphrase is made and confirmed; three guardians are chosen from your contacts.
- [ ] Each guardian gets a request and can accept or decline; Settings › Recovery shows who accepted.
- [ ] On a new phone, "Recover with guardians": with the passphrase and three guardians, each with their own code, the
  profile returns and the device ends as a linked one.
- [ ] Two guardians, a wrong passphrase, or a wrong code each fail, with a plain reason and nothing revealed.
- [ ] A guardian is replaced, and one is removed; the removed one can no longer help.
- [ ] Changing the passphrase keeps the guardians working.
- [ ] Recover without internet: in person by scanning the guardian's code, and by radio.
- [ ] A guardian's own app shows what they hold and for whom, and nothing of the secret.

**N5. Inviting people** (boards 1.2.1, 1.2.2, 1.2.4, 1.2.5)
Waits for: invite links. Today the link is the profile's link.
- [ ] "Bring your people" and "Invite one person" make a link for one person.
- [ ] On a phone without the app the link leads to the install, and after the first start to a chat with the inviter.
- [ ] The inviter sees the pending invitation and then the new chat.

**N6. Receipts, typing and presence** (boards 1.5.1, 1.5.8, 1.8.9; `docs/presence-protocol.md`)
Waits for: review of the protocol.
- [ ] Delivered and read marks on a sent message; "Read by" in a group's message info.
- [ ] "… is typing" while the other writes, gone within seconds of stopping.
- [ ] The privacy switches turn each off both ways; White Noise shows nothing odd for either.

**N7. Radio still to come** (boards 1.5.10, 1.6.7)
- [ ] A group goes by radio ("Radio for this group").
- [ ] Mesh channels: read and write in a public channel.
- [ ] A Meshtastic radio pairs and carries a text.
- [ ] Heard recently shows the hops.
- [ ] `[I]` The radio is heard for longer than iOS's half minute in the background.
- [ ] `[W L]` A radio pairs over Bluetooth.

**N8. Drawn or decided, not built**
- [ ] A chat of two has its own timer and shared media (#983).
- [ ] The timer's "Custom time", and the media library as drawn: Media, Files, Links (#986; boards 5.2.28, 5.2.35).
- [ ] The plain "Add stickers" page and our own default packs (#987; board 5.2.33).
- [ ] GIF search (needs a provider's key). Sending a custom emoji; a reaction with a custom emoji shows its picture.
- [ ] "Also send to peoples.chat" when reporting (needs a moderation team).
- [ ] Note to self. Encrypted backup and recovery words. "Keep messages".
- [ ] Usernames, or the address as name@domain, on the profile.
- [ ] Per-message downloads in message info, and exporting a chat.
- [ ] Terms of Service at sign-up (built, switched off until the documents exist).
- [ ] The app updates itself, or says a newer version exists `[M W L]`.
- [ ] `[L]` Keys without a Secret Service; a Flatpak. `[W]` Windows on ARM.

## Coverage of the design

Pages 3 and 4 (dark) are pages 1 and 2 again and are covered by P4 and the dark pass of chapter 2.

| Boards | Workflows |
| --- | --- |
| 1.1 Getting started, 5.1, 6.1 | S2, F1 to F4, F16 |
| 1.2 Inviting people | F1, F4, N5 |
| 1.3 Recovery setup, 1.9.3, 1.9.4, 2.1.9 | N4 |
| 1.4 Chats, 5.2.1 to 5.2.13, 2.1.1, 2.1.4 | S2, F5 to F8, F19 |
| 1.5 Conversation, 5.2.14 to 5.2.37 | S2, S5, M1, M2, F9 to F12, N6, N7 |
| 1.6 People and groups, 2.1.2, 2.1.3, 5.3.17 to 5.3.35 | S3, F7, F13 to F15 |
| 1.7 Calls, 2.1.5, 2.1.6 | S6, P12, M4, F18, N2, N3 |
| 1.8 Settings, 2.1.7, 2.1.8, 5.4, 6.3 | M3, M6, M7, F17, F19, N1 |
| 1.9 Devices, 2.1.10, 5.3.1 to 5.3.16, 6.2 | S4, F16 |
| Removed boards: 1.6.2 Verify contact, 1.8.3 Account, 5.1.1 | None |
