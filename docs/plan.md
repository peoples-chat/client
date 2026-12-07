# Plan

What the new app is made of, task by task, and what is finished. A tick is made by the worker in the same change as the work,
so a ticked task is merged here: reviewed, and `npm run verify` passed on the result. Numbers are issue numbers; from 900
they are local tasks without an issue. A task starts when the tasks it needs are ticked.

## Foundations

- [x] **#200** Scaffold: the Tauri app for five platforms, with its checks
  <br>infra, M; needs nothing
- [x] **#202** Core runtime owner
  <br>rust-core, M; needs #200
- [x] **#203** IPC contract: typed commands, events and errors
  <br>rust-core, M; needs #200
- [x] **#204** Build system and release skill, like eddie.chat
  <br>infra, M; needs #200
- [x] **#205** Subscription registry and account scope
  <br>rust-core, M; needs #202 #203
- [x] **#206** Moss tokens, light/dark theme, fonts, icons, primitives
  <br>frontend, M; needs #200
- [x] **#207** Typed IPC wrapper, mock backend with fixtures, i18n plumbing, `userFacingError`
  <br>frontend, M; needs #203
- [x] **#208** App shell: responsive phone and desktop layout
  <br>frontend, M; needs #206 #207
- [x] **#209** Two-client test harness
  <br>infra, M; needs #202
- [x] **#210** iOS project
  <br>mobile, M; needs #200
- [x] **#211** Android project
  <br>mobile, M; needs #200
- [x] **#212** Windows and Linux builds
  <br>infra, M; needs #200

## Accounts, chat list and messages

- [x] **#213** Accounts: core commands
  <br>rust-core, M; needs #205
- [x] **#214** Welcome and create profile
  <br>frontend, M; needs #208
- [x] **#215** Onboarding commands and subscription, epoch-aware approvals
  <br>rust-core, M; needs #213
- [x] **#216** Import key and setup check
  <br>frontend, M; needs #214 #215
- [x] **#217** Relay repair, relay editor and checkpoint recovery
  <br>frontend, M; needs #216
- [x] **#218** Chat list windows, query windows, pin/mute/archive/manual unread, row DTO and diff
  <br>rust-core, M; needs #205
- [x] **#219** Chat list screen
  <br>frontend, M; needs #208 #218
- [x] **#220** Conversation windows
  <br>rust-core, M; needs #205
- [x] **#221** Timeline engine
  <br>frontend, M; needs #208 #220
- [x] **#222** Message bubbles
  <br>frontend, M; needs #221
- [x] **#223** Sends, drafts, read state
  <br>rust-core, M; needs #220
- [x] **#224** Composer, optimistic rows, send queue, size limits, draft binding, read marker
  <br>frontend, M; needs #221 #223
- [x] **#225** Message mutation commands
  <br>rust-core, M; needs #223
- [x] **#226** Message actions menu
  <br>frontend, M; needs #222 #224 #225

## People, groups, media and search

- [x] **#227** Directory and profiles
  <br>rust-core, M; needs #213
- [x] **#228** New chat and people picker, start direct chat, unreachable/outdated states
  <br>frontend, M; needs #219 #227
- [x] **#229** Groups: core commands
  <br>rust-core, M; needs #220
- [x] **#230** Group lifecycle: core commands
  <br>rust-core, M; needs #229
- [x] **#231** New group flow and requests
  <br>frontend, M; needs #228 #229
- [x] **#232** Group details, members, edit name/image, promote, remove, disappearing timer
  <br>frontend, M; needs #231
- [x] **#233** Leave and disband groups, advisories, recovery card, quarantined groups
  <br>frontend, M; needs #230 #232
- [x] **#234** Attachment reads: Rust URI scheme, range requests, transfers
  <br>rust-core, M; needs #220
- [x] **#235** Attachment uploads: core commands
  <br>rust-core, M; needs #223 #234
- [x] **#236** Attachment menu, tray, paste, drag and drop, file picker, upload states
  <br>frontend, M; needs #224 #235
- [x] **#237** Media bubbles, albums, video, files, GIF tap-to-load, viewer with zoom and save
  <br>frontend, M; needs #222 #234
- [x] **#238** Voice messages: record and play
  <br>frontend, M; needs #236 #237
- [x] **#239** Emoji picker, recents, sticker tray, packs, emoji sets, custom emoji rendering
  <br>frontend, M; needs #224 #225 #237
- [x] **#240** Polls
  <br>frontend, S; needs #226
- [x] **#241** In-chat and global search, shared media library
  <br>frontend, M; needs #221 #234
- [x] **#242** Profile view and edit, avatar crop, nicknames, own QR and share link
  <br>frontend, M; needs #227

## Safety, devices, settings and desktop

- [x] **#243** Safety and network commands
  <br>rust-core, M; needs #213
- [x] **#244** Block, report, blocked list, group report queue, history notices, compromise warning
  <br>frontend, M; needs #226 #243
- [x] **#245** Linked device commands and monitors
  <br>rust-core, M; needs #213
- [x] **#246** Linked devices
  <br>frontend, M; needs #245
- [x] **#247** Settings home, account switcher, appearance, language, keys export, sign out, wipe, erase
  <br>frontend, M; needs #208 #213
- [x] **#248** Settings: notifications, privacy, network, storage
  <br>frontend, M; needs #243 #247
- [x] **#249** Import 11-language catalogue from `Localizable.xcstrings`, plurals, missing-key check
  <br>frontend, M; needs 23 other tasks
- [x] **#250** Notification projection and policy  and wake collector with a C ABI
  <br>rust-core, M; needs #213 #218
- [x] **#251** Desktop integration
  <br>infra, M; needs #219 #250

## Phones

- [x] **#252** iOS lifecycle plugin
  <br>mobile, M; needs #202 #210
- [x] **#253** Android background delivery
  <br>mobile, M; needs #211 #250
- [x] **#254** Local notification plugin
  <br>mobile, M; needs #210 #211 #250
- [ ] **#255** iOS notification extension linking the wake collector, budget and fallback
  <br>mobile, M; needs #250 #252; not now
- [x] **#256** Push token plugin  and registration flow
  <br>mobile, M; needs #210 #211 #213
- [x] **#257** QR scan, mobile deep links, biometric app lock, screen privacy
  <br>mobile, M; needs #210 #211 #242
- [x] **#258** Share out and photo picker plugin
  <br>mobile, M; needs #211 #236

## Defects

- [x] **#906** The app crashes on a plain launch (SIGBUS); relays for development
  <br>rust-core, M; needs #904 #905
- [x] **#911** Development builds on computers don't use the keychain
  <br>rust-core, S; needs nothing
- [x] **#950** Links, GIFs and file drop work in the real app
  <br>frontend, M; needs nothing
- [x] **#965** Android release build crashes at start: stack overflow in the IPC command thread
  <br>rust-core, M; needs nothing
- [x] **#966** Two accounts exchange messages on the iOS simulator; a white screen at first start
  <br>mobile, M; needs nothing
- [x] **#968** Release builds start when debug builds have used the same Mac
  <br>rust-core, M; needs nothing
- [x] **#969** Adding photos and files in the desktop app
  <br>frontend, M; needs nothing
- [x] **#970** Messages sent in the same second arrive out of order
  <br>rust-core, S; needs #923
- [x] **#971** A linked device shows "Unknown user"
  <br>frontend, S; needs #923
- [x] **#972** A declined invitation still counts as a member
  <br>frontend, S; needs #923
- [x] **#1012** Profile photo: change it later, and take one with the camera
  <br>mobile, M; needs nothing
- [x] **#1021** Hide "Diagnostics & improvements": the app sends no usage data
  <br>frontend, S; needs nothing
- [x] **#1022** Make the flaky browser tests steady
  <br>frontend, S; needs nothing
- [x] **#1037** The nightly end-to-end runs failed
  <br>infra, S; needs nothing
- [x] **#1040** GitHub's Verify fails: two dispatch tests set Tauri's runtime twice in one process
  <br>infra, S; needs nothing

## Device linking

- [x] **#1016** Linking: transport, QR code format and sealed frames
  <br>rust-core, M; needs nothing
- [x] **#1017** Linking flow A: new device shows the code, old device scans
  <br>rust-core, M; needs #1016
- [x] **#1018** Linking flow B: old device shows the code, new device scans
  <br>rust-core, M; needs #1016 #1017
- [x] **#1019** Linking screens on phone and computer, with import-the-key
  <br>frontend, M; needs #1017 #1018
- [x] **#1020** Linking end to end: two apps over a local relay
  <br>infra, S; needs #1019

## Migration follow-ups

- [x] **#905** Connect the real app to its back end: Welcome, accounts, chats
  <br>frontend, M; needs #214 #219 #902
- [x] **#909** Leave push out of the app until there is a push server
  <br>mobile, M; needs #905
- [x] **#913** Remote signer (NIP-46): core commands
  <br>rust-core, M; needs nothing
- [x] **#914** Remote signer (NIP-46): sign-in and session screens
  <br>frontend, M; needs #913
- [x] **#915** Forward messages
  <br>frontend, M; needs nothing
- [x] **#916** Link preview cards and Nostr cards
  <br>frontend, M; needs nothing
- [x] **#917** Threads
  <br>frontend, M; needs nothing
- [x] **#918** Chat folders
  <br>frontend, M; needs nothing. Replaced by #1079: a fixed filter (All, Direct, Groups, Archived), no folders.
- [x] **#919** Notification actions: reply and mark read
  <br>mobile, M; needs #254 #920
- [x] **#920** Ask for notification permission without push
  <br>mobile, S; needs #254
- [x] **#924** Add members to an existing group
  <br>frontend, M; needs nothing
- [ ] **#1023** Guardian recovery (placeholder)
  <br>rust-core, M; needs nothing; not now
- [x] **#1025** Radio: spike: the radio format on MDK v0.19.0
  <br>rust-core, M; needs nothing
- [x] **#1026** Radio: radio transport, mock mesh and fake radio
  <br>rust-core, M; needs #1025
- [x] **#1027** Radio: packet format, radio store and inbox
  <br>rust-core, M; needs #1026
- [x] **#1028** Radio: radio records in the direct chat's state
  <br>rust-core, M; needs #1027
- [x] **#1029** Radio: reach, path choice, airtime and confirmation
  <br>rust-core, M; needs #1028
- [x] **#1030** Radio: radio messages in the timeline
  <br>rust-core, M; needs #1029
- [x] **#1031** Radio: pair a radio over USB, and the Radio settings page
  <br>frontend, M; needs #1030
- [x] **#1032** Radio: chat list and chat on radio
  <br>frontend, M; needs #1031
- [x] **#1033** Radio: lab run on real radios
  <br>rust-core, M; needs #1032
- [x] **#1042** Radio fallback: notice soon when the relay is back while the internet stayed up
  <br>rust-core, S; needs #1033
- [x] **#1043** Radio over Bluetooth on Android: scan, pair and connect a MeshCore radio
  <br>mobile, M; needs #1031
- [x] **#1044** Radio over Bluetooth on iPhone: scan, pair and connect a MeshCore radio
  <br>mobile, M; needs #1043
- [x] **#1045** Radio over Bluetooth on macOS: pair and connect a MeshCore radio from the app
  <br>mobile, M; needs #1044
- [x] **#1046** Radio switches: notify when a contact comes within radio range, and share my radio address with direct contacts only
  <br>frontend, S; needs #1031
- [x] **#1047** Notify about a message that arrived by radio, also on a locked phone
  <br>mobile, M; needs #1032
- [x] **#1049** Radio tests that time out under load: wait for events, not for the clock
  <br>rust-core, S; needs nothing
- [x] **#1064** Bring the plan and the UI decisions up to date for calls and radio
  <br>frontend, S; needs nothing

## Review findings

- [x] **#925** The conversation screen in the app
  <br>frontend, M; needs nothing
- [x] **#926** Shared media and in-chat search reachable
  <br>frontend, M; needs #925
- [x] **#927** One search on the chat list, readable colours
  <br>frontend, M; needs nothing
- [x] **#928** Android back closes sheets, dialogs and viewers first
  <br>frontend, M; needs nothing
- [x] **#929** Phones: on-screen keyboard and theme in the native chrome
  <br>mobile, M; needs #925
- [x] **#930** Settings: consistent wording, icons and layout
  <br>frontend, M; needs nothing
- [x] **#931** Small component fixes from the design review
  <br>frontend, M; needs nothing
- [x] **#932** Android: keep the shared runtime alive past the activity
  <br>mobile, M; needs nothing
- [x] **#933** Connectivity recovery on desktop and iOS
  <br>rust-core, M; needs nothing
- [x] **#934** No file paths from the web view: attachments, share out, share in
  <br>rust-core, M; needs nothing
- [x] **#935** Runtime owner hardening
  <br>rust-core, M; needs nothing
- [x] **#936** Small privacy and correctness fixes in the back end
  <br>rust-core, M; needs nothing
- [x] **#937** macOS and iOS bundle keys: microphone, encryption
  <br>infra, S; needs nothing
- [x] **#939** Notification settings reach the notifier
  <br>frontend, M; needs nothing
- [x] **#940** The app follows account events
  <br>frontend, M; needs nothing
- [x] **#941** Blocked people are treated as blocked
  <br>frontend, M; needs nothing
- [x] **#942** Remove an account on this device, and a real erase
  <br>rust-core, M; needs nothing
- [x] **#943** Retry after a failed sign-up resumes setup
  <br>rust-core, M; needs nothing
- [x] **#944** Pictures in the chat list and headers, and the app badge
  <br>frontend, M; needs nothing
- [x] **#945** Unlinked device and second-device flows
  <br>frontend, M; needs nothing
- [x] **#946** Help, About and licences
  <br>frontend, M; needs nothing
- [x] **#947** Small fixes from the accounts review
  <br>frontend, M; needs nothing
- [x] **#949** One owner for the account scope
  <br>frontend, M; needs nothing
- [x] **#951** Error boundaries
  <br>frontend, M; needs nothing
- [x] **#952** Typing does not redraw the timeline
  <br>frontend, M; needs nothing
- [x] **#953** Media follows the download setting
  <br>frontend, M; needs nothing
- [x] **#954** Every group change through the advisory loop, and a fake that refuses
  <br>frontend, M; needs nothing
- [x] **#955** Voice playback intent
  <br>frontend, M; needs nothing
- [x] **#956** Small front-end fixes
  <br>frontend, M; needs nothing
- [x] **#957** Search in Rust, if it is slow
  <br>rust-core, M; needs nothing
- [x] **#958** Open chats follow expiry and pruning
  <br>frontend, M; needs nothing
- [x] **#959** Show and acknowledge group change notices
  <br>frontend, M; needs nothing
- [x] **#960** Mark as read from the chat list
  <br>frontend, M; needs nothing
- [x] **#961** Video dimensions on send
  <br>rust-core, M; needs nothing
- [x] **#962** Composer and attachment parity
  <br>frontend, M; needs nothing
- [x] **#963** Group details follow MDK's rules
  <br>frontend, M; needs nothing
- [x] **#964** Every event and command has a consumer
  <br>frontend, M; needs nothing

## Design: matching the boards

- [x] **#973** First-run card and "Link your computer" reach the app
  <br>frontend, S; needs nothing
- [x] **#974** Linked devices page as 1.9.1
  <br>frontend, M; needs #971
- [x] **#975** Create profile as the original board
  <br>frontend, S; needs nothing
- [x] **#976** Export account key: file, QR code and clipboard
  <br>rust-core, M; needs nothing
- [x] **#977** Chat list rows in the design's words
  <br>frontend, S; needs nothing
- [x] **#978** Archived as a row, no Left filter
  <br>frontend, M; needs nothing
- [x] **#979** Delete chat and Leave group from the chat list
  <br>frontend, M; needs nothing
- [x] **#980** Message requests as drawn
  <br>frontend, M; needs nothing
- [x] **#981** People by name, not by key
  <br>frontend, M; needs #972
- [x] **#982** Chat details for a chat of two
  <br>frontend, M; needs #979
- [ ] **#983** Timer and shared media for a chat of two
  <br>frontend, S; needs #982; not now
- [x] **#984** Group details in the design's shape
  <br>frontend, M; needs #924 #963 #972
- [x] **#985** Member sheet
  <br>frontend, S; needs #984
- [ ] **#986** Disappearing-message picker and media library as drawn
  <br>frontend, M; needs #931 #953; not now
- [ ] **#987** Stickers: plain "Add stickers" page and default packs
  <br>frontend, S; needs nothing; not now
- [x] **#988** Message menu, reactions and message info
  <br>frontend, S; needs nothing
- [x] **#989** Media viewer bar
  <br>frontend, S; needs nothing
- [x] **#990** Conversation header, camera button and timer line
  <br>frontend, S; needs nothing
- [x] **#991** New chat and new group layout details
  <br>frontend, S; needs #981
- [x] **#1001** Settings home, profile and Advanced, as the revised 1.8.1
  <br>frontend, M; needs nothing
- [x] **#1002** Welcome and Welcome back wording without "accounts"
  <br>frontend, S; needs nothing
- [x] **#1003** Relays as account relays and inbox relays, with connection state
  <br>frontend, S; needs nothing
- [x] **#1004** Link a device as the revised board, on phone and computer
  <br>frontend, M; needs nothing
- [x] **#1005** Privacy page as the board, also on a computer
  <br>frontend, S; needs #1001
- [x] **#1006** Attach sheet as redrawn
  <br>frontend, S; needs #969
- [x] **#1007** Share a contact
  <br>frontend, M; needs #1006
- [x] **#1008** Share a location
  <br>mobile, M; needs #1006
- [x] **#1010** Sign in on a new device by scanning the key's QR code
  <br>frontend, M; needs #976

## Calls

- [x] **#992** Spike: Google's libwebrtc from the Rust core on every platform
  <br>mobile, M; needs nothing; priority 20
- [x] **#993** Call signalling protocol and back-end commands
  <br>rust-core, M; needs nothing; not now
- [x] **#994** Call state machine and the fake back end
  <br>frontend, M; needs #993; not now
- [x] **#995** Incoming call and voice call screens
  <br>frontend, M; needs #994; not now
- [x] **#996** Two-person voice call with real media
  <br>frontend, M; needs #992 #993 #995; not now
- [x] **#997** Call entry points in chats
  <br>frontend, S; needs #996; not now
- [x] **#998** Two-person video
  <br>frontend, M; needs #996; not now
- [x] **#999** Call log
  <br>frontend, M; needs #993 #997; not now
- [x] **#1000** Phone call plugin: system call UI and audio routing
  <br>mobile, M; needs #996; not now
- [x] **#1048** Calls: keep libwebrtc's BoringSSL apart from SQLCipher's OpenSSL, and turn real media on
  <br>rust-core, M; needs #996
- [x] **#1050** Calls on Android: start Google's libwebrtc with the app's context, and real audio on the Pixel
  <br>mobile, M; needs #1000 #1048
- [x] **#1013** Group calls up to four people as a mesh
  <br>rust-core, M; needs #996 #998; not now

## Research

- [x] **#1009** Guardian recovery: research and a protocol description for security review
  <br>infra, M; needs nothing
- [x] **#1011** Keyless device linking: research and a protocol description for security review
  <br>infra, M; needs nothing
- [x] **#1014** Presence, typing and read receipts: research and a protocol description for review
  <br>infra, M; needs nothing
- [x] **#1015** Keyless device linking: revise around QR in both directions
  <br>infra, S; needs nothing

## Tooling and tests

- [x] **#901** Fix tests that fail under load
  <br>frontend, S; needs #214
- [x] **#902** Run the app on simulators and devices during development
  <br>infra, M; needs #210 #211
- [x] **#903** mise: tool versions and tasks
  <br>infra, M; needs #904
- [x] **#904** Use npm and node only: drop bun
  <br>infra, M; needs #902
- [x] **#907** A flaky message test: expired messages and reading
  <br>rust-core, S; needs #225
- [x] **#908** Choose the default iOS simulator
  <br>infra, S; needs #902 #903
- [x] **#910** Rust tests in parallel: no waiting in line
  <br>rust-core, M; needs #906
- [x] **#912** A flaky browser test: the media viewer while it loads
  <br>frontend, S; needs nothing
- [x] **#921** Installable builds for macOS and Android, without a dev server
  <br>infra, M; needs nothing
- [x] **#922** End-to-end tests: two apps talking over a real relay
  <br>infra, M; needs nothing
- [x] **#923** End-to-end scenarios for every migrated feature
  <br>infra, M; needs #922 #925
- [x] **#938** Rust formatting checks every source file
  <br>rust-core, S; needs nothing
- [x] **#948** dev:ios and plain-launches pass the local relay to the simulator
  <br>infra, S; needs nothing
- [x] **#967** Dev commands on a free port, so agents don't block each other
  <br>infra, S; needs nothing
- [x] **#1024** First beta on every platform we can build
  <br>foreman, M; needs 24 other tasks
- [ ] **#1034** Merge noise-migration into main
  <br>foreman, M; needs #1036; priority 46
- [x] **#1035** One board: merge the old and the new board
  <br>foreman, S; needs #1034
- [x] **#1036** Beta 2 with the radio fallback
  <br>foreman, S; needs #1024 #1033

## Later, not planned yet

- From White Noise: backups, signing with a remote signer (NIP-46), forwarding and link previews, actions on notifications,
  threads, chat folders, audit log, updater and release.
- In the design only, later (Brian, 2026-12-02): radio (from the earlier client, once the core app is ready), guardian
  recovery and keyless linking (after the research is reviewed), invite links, group calls, receipts and typing, note to self.
- Needs an outside service, out of scope for now: signing keys and store accounts, push server and keys, TURN, GIF search.
- Dropped: verifying a contact, group permissions.
