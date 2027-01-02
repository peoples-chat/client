# UI decisions the agents made that should have gone to Brian

These are the user-visible choices the workers made on their own while translating White Noise into peoples.chat. Most of them come up where White Noise and the design disagree, or where the design draws nothing. There are **133 items**. Each one says what was built, what White Noise and the design do, and asks one question. Duplicates across tasks are merged.
Sources: `local/differences/README.md`, `local/evidence/<task>/pr.md`, reviewer comments in `local/state.json`, `design/INVENTORY.md` and `design/WHITENOISE-MAP.md`. Screenshots are in the factory's `local/evidence/<task>/`. A name like `menu-*` means every width and theme of that screen.
**Checked against the build on 2026-12-09 (#437):** items 12, 13, 15, 17, 26, 27, 29, 30, 31, 33 and 97 had changed since they were written. Each now starts with an "Update 2026-12-09 (#437)" line saying what is built and since which task, and its row in the summary says the same; the rest of each item is left as it was, and no decision was changed.
**How to answer:** give the item number with "keep", or "change to …". For example, "12 keep, 67 change to the design's reactions".

## Summary

| # | Area | Decision | Built | Task |
| --- | --- | --- | --- | --- |
| 1 | Shell | Phone tab bar Chats / Calls | Design's tab bar; Calls holds the call log | 208, 999 |
| 2 | Shell | Desktop rail, settings in list column | Design | 208 |
| 3 | Shell | Chat list width | Mac's: resizable 250-300 px or 84 px avatars | 208 |
| 4 | Shell | Details panel width and placement | 280 px; replaces the pane when narrow | 208, 242 |
| 5 | Shell | Starting screen | Mac's, with "Starting Marmot" | 208 |
| 6 | Shell | Start failure screen | iOS's, with Retry | 208 |
| 7 | Shell | Offline band | Mac's words, whole window, honey colours | 208 |
| 8 | Shell | Sheets on desktop, sheet handle | Centred dialog; handle is a Close button | 206 |
| 9 | Look | Initials and avatar colours | 2 letters; WN hash over design's 3 tones | 206 |
| 10 | Look | Small visual choices | Badge 22, outline icons | 206 |
| 11 | Missing | Design features White Noise lacks | Calls and radio built; guardians, invites and others not | many |
| 12 | Onboarding | About field on Create profile | Not asked since #975 (design) | 214, 975 |
| 13 | Onboarding | Public-profile note | Not on Create profile since #975; on the profile page and the sign-in's profile step | 214, 975 |
| 14 | Onboarding | Terms step | Built, switched off | 214 |
| 15 | Onboarding | Suggested name | Starts empty since #975 (design) | 214, 975 |
| 16 | Onboarding | Texts, footer button, desktop layout | Design's texts; centred welcome; card form | 214 |
| 17 | Onboarding | "Welcome back" ways in | Chooser: other device, then key (guardians wait) | 216, 414 |
| 18 | Onboarding | Sign-in checks screens | Mac's screens in place | 216 |
| 19 | Onboarding | "This device" notice | Shown (Mac) | 216 |
| 20 | Onboarding | Discarding relay changes; editor as screens | "Discard Changes" button; screens | 216, 217 |
| 21 | Onboarding | Close while a check runs | Disabled, up to a minute (Mac) | 216 |
| 22 | Onboarding | Photo crop | Mac's zoom slider | 214 |
| 23 | Accounts | One account left after sign-out | Unsettled: Mac moves in, iOS asks; the app asks after either choice of the sign-out sheet (#428) | 213, 208, 247, 428 |
| 24 | Accounts | Removing a selected background account | Always asks | 213 |
| 25 | Accounts | Account signed out elsewhere | Cleared at once, onboarding at once | 208 |
| 26 | Settings | Account page | None since #1001: Sign out on the profile page, the rest on Advanced, the home's last row (#415, #530) | 247, 1001, 415, 530 |
| 27 | Settings | Profile row and its place | Design since #1001: the top row opens the profile | 242, 1001 |
| 28 | Settings | "Username" | Short public key; "Verified Nostr Address" | 247, 242 |
| 29 | Settings | Key export form | Design's: 12 characters, once (#976); protected copy only (#1052) | 247, 976, 1052 |
| 30 | Settings | Key export result | Save as a file, or a QR code with the text (#976) | 247, 976 |
| 31 | Settings | Copied key on the clipboard | Leaves after two minutes, this device only (#976) | 247, 976 |
| 32 | Settings | "Delete Profile" | Row "Delete my profile" on Advanced, the home's last row (#530), sheet "Delete profile"; it removes the profile from this device and leaves every chat (#428) | 247, 415, 428, 530 |
| 33 | Settings | Erase app data | "Erase everything", Advanced's last row (#415), Advanced being the home's last row (#530); erases everything on this device (#942) | 247, 942, 1001, 415, 530 |
| 34 | Chat list | Filters | Fixed chips All, Direct, Groups, Archived; no folders; left groups stay in the list | 219, 978, 1079 |
| 35 | Chat list | Long press on a row | Action sheet, no selection mode | 219 |
| 36 | Chat list | Leave / Delete in the row menu | Not offered | 219, 233 |
| 37 | Chat list | Search | Field always there; MDK search | 219 |
| 38 | Chat list | Pin, mute marks; group avatar | Design's | 219 |
| 39 | Chat list | Attachment words in previews | Design: "Photo", "Voice message" (decided) | 219, 977 |
| 40 | Chat list | Times under an hour | Design: clock time (decided) | 219, 977 |
| 41 | Chat list | First run | WN empty state + banner + link row | 219 |
| 42 | Chat list | Empty-list text | WN Mac's on both | 219 |
| 43 | Chat list | Mute lengths | Mac's (no "1 day"), sentence case | 219, 977 |
| 44 | Chat list | Density | Stored, changes nothing | 219, 247 |
| 45 | Chat list | Small row texts | "Removed from this chat"; "Someone has invited you" | 219, 231 |
| 46 | New chat | Tap on a person | Straight to the chat | 228 |
| 47 | New chat | Second line of a person row | Design: name only; address or chat count for two of one name | 228, 231, 981 |
| 48 | New chat | Search field and rows above people | Design's place; "Search by name" | 228, 414 |
| 49 | New chat | Invitation text | No address named | 228 |
| 50 | New chat | Directory search (Open Ranking) | Off | 202 |
| 51 | New chat | Opening an archived chat; outdated app | iOS: stays archived; Mac's outdated text | 228 |
| 52 | Conversation | Unread divider, pinned date, down arrow | WN's, in design tokens | 221 |
| 53 | Conversation | Spacing between messages | WN's (3 / 16 px), not design's 6 | 221, 222 |
| 54 | Conversation | Own wording for failures | "Couldn't show the message", strip | 221, 224 |
| 55 | Conversation | When the time shows on a bubble | End of a run only (WN) | 222 |
| 56 | Conversation | Ticks | No receipts; single tick for Sent | 222 |
| 57 | Conversation | Sender name and avatar in groups | Name inside bubble, picture at the end of a run; 8 colours per group | 222, 431 |
| 58 | Conversation | Failed and sending looks | "Not delivered. Tap for options."; clock only | 222 |
| 59 | Conversation | Quotes | One line, both directions | 222 |
| 60 | Conversation | Reactions on a bubble | Design's chip "❤️ 1" | 222, 226 |
| 61 | Conversation | Links MDK flags as dangerous | Never a link | 222 |
| 62 | Composer | Send button | Phone as WN; desktop always shown | 224 |
| 63 | Composer | Long text and reply bar | Field grows to half the window | 224 |
| 64 | Composer | Return key and focus | New line only with on-screen keyboard; focus on open on a computer, not on a phone | 224, 417 |
| 65 | Conversation | Answering an invitation | WN's sentence, Decline / Accept | 231 |
| 66 | Messages | Menu order, no Forward | Design's order (decided) | 226, 988 |
| 67 | Messages | Default reactions | Design's ❤️ 👍 😂 😮 😢 🙏 (decided) | 226, 988 |
| 68 | Messages | Message info | Sheet "Message info" with the design's facts (decided) | 226, 988 |
| 69 | Messages | Selection, history, reactors | Own derived screens | 226 |
| 70 | Groups | New group: steps, description, chips | Design's headers, chips and photo; WN's optional name and description | 231, 991 |
| 71 | Groups | Disappearing-message timer | WN's list (to 30 days), Cancel/Save | 231, 232 |
| 72 | Groups | Group details header and actions | WN count line; no quick actions | 232 |
| 73 | Groups | Member actions | "…" menu per row | 232 |
| 74 | Groups | Edit button, You/Admin labels | Under description; design's labels | 232 |
| 75 | Groups | Add members | Not built | 232 |
| 76 | Groups | Direct chat details | Not shown | 232 |
| 77 | Groups | Leave notices, hand-over, rejoin | In a card above the chat; design rows | 233 |
| 78 | Groups | Quarantined Groups | Settings page for everyone | 233 |
| 79 | Media | Auto-download on phones | Photos and audio download on any network | 234 |
| 80 | Media | Attachment menu | Design's drawer of four with More; desktop menu in its order | 236, 1006 |
| 81 | Media | Upload progress, camera, preview | On tiles (Mac); system camera; no preview | 236 |
| 82 | Media | File size limit | 50 MB (WN 512 MiB) | 236 |
| 83 | Media | Pictures and video sent as they are | HEIC refused; video metadata kept | 235 |
| 84 | Media | Media viewer | Save at bottom, rest in More; no Delete; dark | 237 |
| 85 | Media | Photo size in bubbles | WN's rule within design's width | 237 |
| 86 | Media | GIFs | GIPHY off (needs a key) | 236, 237 |
| 87 | Voice | Voice messages | WN speed badge; iOS phone, Mac desktop; own mixes | 238 |
| 88 | Voice | Recording format | Opus where AAC is not possible | 235, 238 |
| 89 | Stickers | Emoji and stickers tray | Design's tray; WN packs left out | 239 |
| 90 | Polls | Polls (no design) | Built from components; Mac/iOS mixes | 240 |
| 91 | Search | Search all messages | The list's one field, Chats + Messages | 241, 927 |
| 92 | Search | Shared media and in-chat search | WN title "Shared Media", 4 segments | 241 |
| 93 | Profiles | Own and other profiles | WN Edit/Done; rows; no note; desktop dialog | 242 |
| 94 | Safety | Blocked page; moderation team | Own page; Block and Report hidden | 244, 243 |
| 95 | Devices | Linking a device and new sign-ins | WN's emoji flow, not the design's QR | 246 |
| 96 | Devices | Devices page wording, buttons, default name | WN's; "Computer" etc. | 246 |
| 97 | Settings | Settings home rows | Invite people first (UI spec U13, #415); Advanced the last row, after Help, not under Privacy (Brian, #530) | 248, 1001, 415, 529, 530 |
| 98 | Settings | Notifications page | WN's switches, no push | 248, 253 |
| 99 | Settings | Chats and storage, Relays | WN's content | 248 |
| 100 | Settings | Swipes as buttons | Trash buttons, Refresh | 248 |
| 101 | Settings | Diagnostics, "What's shared" | Shortened | 248 |
| 102 | Settings | Appearance | "System", density; no colour or text size | 247, 206 |
| 103 | Settings | Languages | Mixed English and partial translations | 249 |
| 104 | Settings | Privacy and app lock | Design's page, WN's wording and defaults | 257 |
| 105 | Settings | Lock screen, cover, scanner, chat links | Own screens and wording | 257 |
| 106 | Notifications | Asking for permission | Never asked: notifications cannot show | 254, 909 |
| 107 | Notifications | Text of notifications | English; times in UTC | 250, 254 |
| 108 | Notifications | Android notifications | One per chat (iOS model) | 254 |
| 109 | Desktop | Notification click, second launch | Mac's on all systems | 251 |
| 110 | Desktop | Downloads | Downloads folder + "Ask where to save" | 251 |
| 111 | Desktop | Badge, keys, Desktop page | Title "(3)", Ctrl keys, Linux words | 251 |
| 112 | Desktop | Linux and Windows packages, Linux keys | NSIS; deb/rpm/AppImage; Secret Service | 212 |
| 113 | Notifications | A chat's All / Only mentions / Nothing | WN's picker; row in group details and profile | 939 |
| 114 | Settings | Help, About & licenses; support chat, AI agents left out | WN Android's Help and About, with licence, notices and source | 946 |
| 115 | Left out | Downloads per message, emoji reaction pictures, transcript export, default timer | Not built | 964 |
| 116 | Left out | Uploading while typing, loading media ahead of the scroll | Not built: Send uploads; tiles load when seen | 964 |
| 117 | Left out | Back-end commands no screen uses | Listed in `contract.test.ts` | 964 |
| 118 | Conversation | Retry of a failed send without catching up first | Retry at once; no account catch-up command yet | 962 |
| 119 | Calls | "Create a call link" | Left out until Brian decides | 999 |
| 120 | Calls | "Switch camera" on the You tile | Added; not in the design | 998 |
| 121 | Calls | Ringtone and ringback | Generated tones, no sound files | 995, 1000 |
| 122 | Radio | "Internet is down. Messages now go by radio." | A pill over the composer, not a line in the timeline | 1032 |
| 123 | Radio | "No internet. Radio is on." banner | Over the chat list only; a chat has its pill (settled, U23) | 1032, 427 |
| 124 | Radio | Waiting row in the chat list | "Message waits for internet", no count | 1032 |
| 125 | Radio | "Forget this radio" on the Radio page | Added, with the line on what the app never changes | 1031 |
| 126 | Radio | Hops in Heard recently | Left out: "5 minutes ago" only | 1031 |
| 127 | Radio | Radio for groups | Not built: direct chats only | 1028, 1032 |
| 128 | Calls | "Add people" in a call of two | Only in group calls; a call of two has no such button | 1067 |
| 129 | Onboarding | Going on after the sign-in checks | Chats open without a press when nobody was asked | 433 |
| 131 | Devices | How devices are linked | QR code only, both directions, pick-a-row kept; no emoji comparison, no typed code | 473 |
| 132 | Chat list | A group's avatar | Two overlapping circles: its picture in front of a plain circle, else two members' faces | 505 |
| 133 | Devices | After a key sign-in, where the chats are | A screen in place of the chats once, then a "Bring your chats over" card; the screen does not come back | 422 |

---

## 1. App shell and layout

### 1. Phone tab bar with Chats and Calls
- **Built:** the design's tab bar with Chats and Calls. Since #999 the Calls tab holds the call log of board 1.7.1: All and Missed, a call-back button on each row, New call, and a page for each call. The calls themselves came in #992 to #1000, #1048 and #1050 (`docs/calls.md`). "Create a call link" is left out (item 119). In a build without the call engine, New call is hidden (`callsAvailable`).
- **White Noise:** no tab bar and no calls. Chats is the root and the avatar opens Settings (`MainView.swift`).
- **Design:** Chats and Calls tabs (`m-chats`, `m-calls`).
- **Changed since #208:** the Calls tab was empty then, and the question was whether to drop it until calls exist. Calls exist now, so the tab has something to show.
- **Question for Brian:** keep the tab bar? It still departs from White Noise, which has none, but it no longer leads to an empty page.
- **Where:** #208 `chats-empty-phone-light.png`; #999 `evidence/999/`.

### 2. Desktop rail, and settings in the list column
- **Built:** the design's rail; the settings list sits in the list column.
- **White Noise:** the Mac has no rail; settings take the list's place.
- **Design:** rail (`d-chats`, `d-settings`).
- **Question for Brian:** keep the design's rail? (keep / Mac layout)
- **Where:** #208, `settings-desktop-light.png`.

### 3. Chat list width on desktop
- **Built:** the Mac's rules: 250 to 300 px, or 84 px as avatars only, resizable; default 300.
- **White Noise:** same (Mac).
- **Design:** a fixed 300 px.
- **Question for Brian:** keep a resizable list with the avatars-only form, or fix it at 300 px?
- **Where:** #208, `list-avatars-desktop-light.png`.

### 4. Details panel on desktop
- **Built:** 280 px, beside the chat only when the chat keeps 520 px (1168 px window with a 300 px list); otherwise it replaces the chat. A person's profile opens as a dialog, not in this panel (#242).
- **White Noise:** Mac inspector 280 to 420 px, ideally 320, always beside the chat. Profile is a sheet.
- **Design:** 280 px panel (`d-details`), also for a contact.
- **Question for Brian:** keep 280 px and replacing the chat when narrow? And should a profile open in the panel (design) or as a dialog (built)?
- **Where:** #208 `details-desktop-light.png`; #242 `person-*`.

### 5. Starting screen
- **Built:** the Mac's: logo, spinner and "Starting Marmot" (White Noise's words).
- **White Noise:** iOS shows a silent brand image; Mac shows the mark, spinner and "Starting Marmot".
- **Design:** not drawn.
- **Question for Brian:** keep "Starting Marmot" (Marmot is the protocol name), use other words (for example "Starting…"), or show the logo only as iOS does?
- **Where:** #208, `starting-phone-light.png`.

### 6. Start failure screen
- **Built:** iOS's, with a Retry button and the `src/ui` error icon (not a warning triangle).
- **White Noise:** iOS has Retry; the Mac has none.
- **Design:** not drawn.
- **Question for Brian:** keep?
- **Where:** #208, `failed-phone-light.png`.

### 7. Offline band
- **Built:** the Mac's words, across the whole window, in the honey colours.
- **White Noise:** the Mac shows it over the content column only.
- **Design:** no plain offline state; only the radio banner in `m-chats-radio` (honey there means radio).
- **Question for Brian:** keep honey and full width, or another colour, or only over the content column?
- **Where:** #208, `offline-desktop-light.png`.

### 8. Sheets on desktop, and the sheet handle
- **Built:** sheets are centred dialogs on desktop (design). On phones the handle is a Close button that can also be dragged.
- **White Noise:** iOS sheets come from the bottom and close by dragging.
- **Design:** centred dialog (`d-new-chat`); the handle is decoration (`m-chat-actions`).
- **Question for Brian:** keep both?
- **Where:** #206, `sheet-*`.

### 9. Initials and avatar colours
- **Built:** two initials ("?" with no name); White Noise's hash of the key picks one of the design's 3 tones.
- **White Noise:** one letter (`WNAvatarPreview.swift`); 9 colours by hash (`WNIdentityPalette.swift`).
- **Design:** two letters (`m-chats`); 3 tones set by hand.
- **Question for Brian:** keep two letters and 3 tones, or more colours so people are easier to tell apart?
- **Where:** #206, `components-*`.

### 10. Small visual choices in the components
- **Built:** badge 22 px with White Noise's rules (dot, 99+); the design's outline icons where White Noise has filled SF Symbols (selected, search-clear, toasts).
- **White Noise:** badge 20 px, filled icons.
- **Design:** badge 22 px, outline icons.
- **Question for Brian:** keep? (These are listed together because each is a look only.)
- **Where:** #206, `components-*`, `toast-*`.

### 11. Design features White Noise has none of
- **Built since #208:**
  - **Calls** (#992 to #1000, #1048, #1050; `docs/calls.md`): signalling over MLS, and media through Google's libwebrtc in the Rust core (STUN only, no TURN). The app has the incoming and voice call screens, two-person video, the call log, call buttons in chats, and the phone's own call screen (CallKit, ConnectionService). Group calls are #1013, not merged yet. Where calls depart from the design: items 119 to 121.
  - **Radio** (#1025 to #1033, #1042 to #1047; `docs/radio.md`): MeshCore over USB, and over Bluetooth on Android, iPhone and Mac. The app has the radio marks, the honey banner, the chat on radio, the Radio settings, both switches and the notifications. Where radio departs from the design: items 122 to 127.
- **Still not built:** in calls, "Share screen", call links and "Notify me about calls"; in radio, the "#dk" mesh channels, Meshtastic, hops and radio for groups (design audit of 2026-12-06, `calls-radio.md`).
- **Not built either:** guardian recovery and passphrase, invite links and "Bring your people", note to self, read receipts, typing indicators, link previews, encrypted backup and recovery words, "Keep muted chats archived", "Keep messages", chat colours and text size, group link and permissions, verify contact, message sound.
- **White Noise:** has none of them.
- **Design:** draws all of them (INVENTORY section 7).
- **Question for Brian:** confirm that the rest wait for their own tasks, and say which should come first. Should their rows be hidden (built) or shown as "coming soon"?
- **Where:** #219, #228, #231, #232, #242, #246, #247, #248; for calls and radio, the tasks above.

## 2. Onboarding and sign-in

### 12. About field on Create profile
- **Update 2026-12-09 (#437):** since #975 (2026-12-03, "Create profile as the original board") Create profile asks for the photo and the name only, as `m-profile-create`; there is no About field. About is still asked where a key that has no profile signs in (the setup's profile step, `SetupStepScreen.tsx`), and edited on the own profile page. The line "Built" below describes the form before #975.
- **Built:** Name and About.
- **White Noise:** asks for both (`CreateIdentityView.swift`).
- **Design:** Name only (`m-profile-create`).
- **Question for Brian:** keep About at sign-up, or Name only?
- **Where:** #214, `profile-phone-light.png`.

### 13. Public-profile note with "Learn more"
- **Update 2026-12-09 (#437):** since #975 (2026-12-03) Create profile shows only the design's key card ("Your profile key is created on this device. Nobody else holds a copy."), not the note. The note (`PrivacyNote.tsx`) is still shown under About on the own profile page and on the setup's profile step of a sign-in. The line "Built" below describes Create profile before #975.
- **Built:** shown, beside the design's key card.
- **White Noise:** has it (`WNProfilePrivacyNote.swift`).
- **Design:** key card only.
- **Question for Brian:** keep the note telling people their profile is public?
- **Where:** #214, `profile-phone-light.png`, `privacy-phone-light.png`.

### 14. Terms step before the buttons
- **Built:** the step exists but is off, because there are no documents.
- **White Noise:** shows it (`WelcomeView.swift`).
- **Design:** not in `Main`.
- **Question for Brian:** do we have Terms of Service and an Acceptable Use Policy, and at which addresses? Until then nobody is asked to agree to anything.
- **Where:** #214, `welcome-terms-phone-light.png`.

### 15. Suggested name
- **Update 2026-12-09 (#437):** since #975 (2026-12-03) the name field starts empty, as the design; no name is suggested, also not after Start over. The line "Built" below describes the form before #975.
- **Built:** the name field is filled with a suggested name.
- **White Noise:** fills one in.
- **Design:** shows a typed name.
- **Question for Brian:** keep a suggestion, or start empty?
- **Where:** #214, `profile-phone-light.png`.

### 16. Sign-up texts, footer button and desktop layout
- **Built:** the design's texts where drawn ("New user" and "I already have a profile" from the revised 1.1.1 (#1002), "Continue", "Your profile"); White Noise's for errors and the rest. "created on this device" instead of "this phone". Continue sits in a footer. Desktop is not drawn: the welcome is centred and the form is a card after `d-link`.
- **White Noise:** "Sign Up"; Continue scrolls with the form.
- **Design:** texts as above, phone only.
- **Question for Brian:** keep?
- **Where:** #214, `profile-low-phone-light.png`, `welcome-desktop-light.png`, `profile-desktop-light.png`.

### 17. "Welcome back": the ways into an existing account
- **Update 2026-12-09 (#437):** #1002 (2026-12-03) built the chooser as `WelcomeBack.tsx`; since #1019 (2026-12-04, "Linking screens on phone and computer") the app turns it on (`<Onboarding linksDevices />`), and since #414 the ways have their current names. "I already have a profile" opens "Welcome back" with two ways: "I have my other device here" ("One device shows a code and the other scans it. Your chats come along.") and "Use my profile key" ("No other device at hand? You get your profile, without your earlier chats."), which opens the key form. "Recover with guardians" is built but not offered: there are no guardians. The intro says "onto this phone" or "onto this computer".
- **Built:** the revised chooser under "Welcome back": "I have my other device here", then "Use my profile key"
  (guardians between them once #354 builds them). See the #414 note below.
- **White Noise:** opens the key form directly (`ImportIdentityView.swift`).
- **Design:** a chooser: link a device, recover with guardians, enter the key (`m-welcome-back`).
- **Question for Brian:** settled by the UI spec (U17, card #414): the chooser, with the link first.
- **Where:** #216, `key-empty-*`.
- **Changed in #414 (UI spec U17):** the line "Built: only the key form" was out of date. Since linking from a new
  device works (#1019), "I already have a profile" opens the chooser in the board's order: "I have my other device here"
  first, then guardians (once #354 builds them), "Use my profile key" last (`WelcomeBack.tsx`). Without a way beside
  the key it still opens the key form directly, as White Noise does. Evidence: `evidence/414/`.

### 18. Sign-in check and relay screens (not in the design)
- **Built:** the Mac's screens shown in place, using the cards and form of `m-profile-create`. Relay editor and search are full screens with Back, not sheets. A relay row shows the address alone. A footer with many actions scrolls in a low window.
- **White Noise:** iOS a list with sheets; Mac screens in place (`AccountSetupView.swift`, `AccountSetupStepScreen.swift`). Editor and search are sheets; rows show the host above the address.
- **Design:** not drawn.
- **Question for Brian:** keep this layout?
- **Since #433:** the checklist shows only while the checks run, and stays only when the app needs an answer (item 129). Still open.
- **Where:** #216 `checklist-review-*`; #217 `editor-list-*`, `entry-edit-*`, `step-relays-invalid-*`.

### 19. Notice about this device during sign-in
- **Built:** shown (Mac), until device linking exists.
- **White Noise:** iOS acknowledges it silently; the Mac shows it when devices cannot be linked.
- **Design:** not drawn.
- **Question for Brian:** keep showing it?
- **Where:** #216, `device-*`.

### 20. Discarding relay changes during sign-in
- **Built:** a "Discard Changes" button; Back leads to the checklist. Texts speak of discarding.
- **White Noise:** Back discards, with a separate Close; an invalid proposal also offers Edit (`AccountSetupRelayStepView.swift`).
- **Design:** not drawn.
- **Question for Brian:** keep an explicit Discard button?
- **Since #433:** unchanged; the editor opens only when MDK reports a list to fix. Still open.
- **Where:** #216 `step-relays-invalid-*`, `step-relays-manual-*`; #217 `step-relays-repair-*`.

### 21. Closing while a sign-in check runs
- **Built:** Close is disabled until the command ends, which can take a minute (Mac).
- **White Noise:** iOS cancels at once; the Mac refuses while a command runs.
- **Design:** not drawn.
- **Question for Brian:** is a disabled Close for up to a minute acceptable, or should it cancel at once as iOS does?
- **Since #433:** unchanged; the checks still run before the chats open by themselves. Still open.
- **Where:** #216, `checklist-loading-*`.

### 22. Profile photo crop
- **Built:** the Mac's zoom slider and dimmed corners; a non-retryable photo failure also has Close.
- **White Noise:** the Mac's and iOS's crop differ; the worker followed the Mac.
- **Design:** not drawn.
- **Question for Brian:** keep?
- **Where:** #214, `crop-*`.

## 3. Accounts

### 23. Signing out when one other account is left
- **Update 2026-12-11 (#428):** since #428 (UI spec U24, board 7.9.12) Sign out on the profile page is the one way out there. Its sheet offers "Keep my chats on this device" (chosen first) or "Remove my chats from this device", in place of White Noise's switch "Wipe Local Data"; the second asks for the profile's name, as before. Where this device knows of no backup of a key it holds, the sheet warns first and offers "Back up first". After either choice the app still asks which profile to open, even of one (iOS), so the question below is still open.
- **Built:** the app asks the user to choose (iOS, `core/crates/domain/src/session/root/`), also after an unlink. The root alone decides (#940): the back end never moves into the remaining account, so an answer changes `requestProfileSelection` only.
- **White Noise:** the Mac moves into it; iOS asks.
- **Design:** not drawn.
- **Question for Brian:** after a sign-out that leaves one account, open it directly or ask?
- **Where:** #213 (its open question), #208, #247.

### 24. Removing a selected background account when several are left
- **Built:** always asks which account to open.
- **White Noise:** the Mac moves into the first one when the removal came from Settings, and asks otherwise.
- **Design:** not drawn.
- **Question for Brian:** keep always asking?
- **Where:** #213.

### 25. An account signed out on another device
- **Built:** a listed but signed-out active account is cleared at once; with none left, the app goes to onboarding at once. A wipe that did not finish keeps the profile (iOS).
- **White Noise:** iOS keeps it active until the sign-out flow clears it.
- **Design:** not drawn.
- **Question for Brian:** keep?
- **Where:** #208, #213. No screenshot.

## 4. Settings: account and keys

### 26. Account page
- **Update 2026-12-11 (#415):** there is no Account page since #1001 (`AccountPage.tsx` was removed). Since #415 (UI spec U13) the settings home's top row opens the own profile page, which ends with "Sign out". The other rows are on Advanced, the home's last row since #530 (Brian, 12 December 2026: "It makes no sense to have advanced under privacy."; U13 had it as Privacy's last row): "Profile key and ID" (the key export, see 29 to 31), "Signer app" where a signer app holds the key, "Other profiles", and at the end "Delete my profile" and "Erase everything" (see 33). This replaces the update of 2026-12-09 (#437), which described #1001's profile page with Profile key, Sign out and Delete profile. The line "Built" below describes the page before #1001.
- **Built:** the design's Account page holding White Noise's Profile Keys, Delete and Sign Out; Erase is on it too.
- **White Noise:** those are rows on the settings home (`SettingsView.swift`); Erase is in Privacy & Security.
- **Design:** `m-account`.
- **Question for Brian:** keep?
- **Where:** #247, `account-*`, `account-end-*`.

### 27. Profile row of the settings
- **Update 2026-12-09 (#437):** since #1001 (2026-12-04) the top row opens the own profile page, as `m-settings` draws it, and a desktop opens that page first; there is no separate Profile row. The row's QR icon opens the own code. The line "Built" below describes the home before #1001.
- **Built:** White Noise's: the top row opens Share & Connect; Profile is its own row, after Account, so that a desktop opens Account first.
- **White Noise:** same, with Profile as a row.
- **Design:** the top row is the profile (`m-settings`).
- **Question for Brian:** keep, or make the top row open the profile?
- **Where:** #242, `settings-home-*`.

### 28. "Username" in the design
- **Built:** the short public key under the name; the profile field is labelled "Verified Nostr Address".
- **White Noise:** the same.
- **Design:** "Username" ("People can find you by this name.") in `m-profile`, `m-account`.
- **Question for Brian:** keep White Noise's label, or plan usernames?
- **Where:** #247 `home-1-*`; #242 `own-*`.

### 29. Export account key: form
- **Update 2026-12-09 (#437):** since #976 (2026-12-03) the password must be at least 12 characters, typed once, with the design's helper ("You need it to open the copy. Nobody can reset it."). Since #1052 (2026-12-06) the profile page's "Profile key" row opens the export in place, and only the password-protected copy is exported: the choice of a kind of copy and the plain copy are gone; the plain key is shown or copied, after White Noise's question, under "More options". Since #1051 the texts say "profile key". [key-export.md](key-export.md) describes it. The line "Built" below describes the form before #976.
- **Built:** the design's choice between a password-protected and a plain key, with consent before a plain key. Password rules are White Noise's: no minimum, typed twice. Hint is White Noise's ("Use a long, unique password…"). The design's note about recovery words is not shown.
- **White Noise:** two backup buttons; no minimum; typed twice (`EncryptedNsecExportSheet.swift`).
- **Design:** at least 12 characters, typed once, "You need it to open the copy. Nobody can reset it." (`m-key-export`).
- **Question for Brian:** keep White Noise's password rules, or require 12 characters as the design says?
- **Where:** #247, `export-*`, `export-plain-*`.

### 30. Export account key: result
- **Update 2026-12-09 (#437):** since #976 (2026-12-03) the protected copy is saved as a file ("Save as a file": the save panel on a computer, the share sheet on a phone, `peoples.chat profile key.txt` since #1051) or shown as a QR code with its text and a copy button ("Show as a QR code"), as the design; there is no Share of the text. The line "Built" below describes the result before #976.
- **Built:** the key shown as text with Copy and Share.
- **White Noise:** shares it as text (`IdentityView.swift`).
- **Design:** "Save as a file" and "Show as a QR code".
- **Question for Brian:** add Save as a file (needs `tauri-plugin-dialog` and `-fs`, or our own command) and the QR code?
- **Where:** #247, `exported-*`.

### 31. A copied private key stays on the clipboard
- **Update 2026-12-09 (#437):** since #976 (2026-12-03) every copy of a private key, plain or protected, goes through the native command `copySecretText`: it leaves the clipboard after two minutes, stays on this device, and is kept out of clipboard history; the hint says "Copied. It leaves the clipboard in two minutes." [key-export.md](key-export.md), "The clipboard", has each system. The line "Built" below describes the copy before #976.
- **Built:** the key stays on the clipboard.
- **White Noise:** it expires after 120 seconds and stays on this device.
- **Design:** not drawn.
- **Question for Brian:** is a native clipboard command (expiring, this device only) wanted?
- **Where:** #247 (question 3).

### 32. "Delete Profile"
- **Update 2026-12-11 (#428):** the row is "Delete my profile", the last but one row of Advanced (#415, UI spec U13), which is the home's last row since #530 (Brian, 12 December 2026: "It makes no sense to have advanced under privacy."); its sheet keeps White Noise's title "Delete profile". It does what White Noise's Delete Profile does (`SignOutForm.swift`, intent `deleteProfile`): the same `removeAccount` as signing out with the chats removed. The profile and its key leave this device and every chat is left; nothing is deleted from relays. The row said "Removes your profile and leaves every chat", which read as more than that, so it now says "Removes it from this device and leaves every chat". Its sheet warns, as the sign-out sheet does, when this device knows of no backup. The question below is still open.
- **Built:** White Noise's name "Delete Profile", as a sheet over the screens that go away.
- **White Noise:** "Delete Profile", a pushed page (`SignOutForm.swift`).
- **Design:** "Delete account".
- **Question for Brian:** "Delete Profile" or "Delete account"?
- **Where:** #247, `delete-*`.

### 33. Erase app data
- **Update 2026-12-11 (#415):** since #415 (UI spec U13) the row is "Erase everything", the last row of Advanced, after "Delete my profile"; Advanced is the home's last row since #530 (Brian, 12 December 2026: "It makes no sense to have advanced under privacy."), where U13 had it as Privacy's last row. Its hint is "Signs out every profile and permanently removes all peoples.chat data from this device." What it does is as #942 left it, below. Its place is Brian's, so "Still open: its place" is settled; White Noise has it in Privacy & Security. This replaces the update of 2026-12-09 (#437), which put it under More settings (#1001); More settings is gone.
- **Built:** on the Account page, as White Noise does it since #942. One Rust command (`eraseAppData`) removes every account on this device only (no relay is asked anything, so it works offline), closes the runtime, empties the storage folder except its lock file, deletes `notification-preferences.json`, and starts the runtime again, empty. The front end then resets its own settings. Read-only profiles no longer block it. The row uses White Noise's text ("permanently removes all peoples.chat data").
- **Changed in #942:** before, it signed each account out (asking relays to delete key packages), removed accounts one by one, left the storage folder and the preferences file, and was refused while a read-only account existed. The Fable review of 2026-12-02 (F4) found that wrong.
- **White Noise:** in Privacy & Security; `AppState.eraseAppData` removes each account locally, `closeForAppErasure`, `AppDataErasure.eraseClosedRuntime` and `clearContainerFiles`.
- **Design:** not drawn.
- **Still open:** its place (Account page here, Privacy & Security in White Noise). Other files beside the storage folder (`media-auto-download.json`, `desktop-preferences.json`, `push-restore.json`) are kept.
- **Where:** #247, #942, `erase-*`.

## 5. Chat list

### 34. Filters
- **Decided (Brian, 2026-12-06):** no chat folders: they would confuse most people. One fixed filter instead, "for only seeing direct, groups or archived".
- **Built (#1079):** four chips over the list, in the design's chip look: All, Direct, Groups, Archived; All is chosen at each start (the choice is not kept). Direct is chats with one person; Groups is every chat that is not direct (so a group you left, or a chat whose kind is not known yet, is a group). Archived is a filter, not a row or page, and the only place archived chats show; a left group that is archived, as a declined request is, shows there too. An empty filter says so ("No Direct Chats", "No Groups", "No Archived Chats"). Nothing to create, rename or order; no Unread chip. The narrow (collapsed) desktop list has no chips and shows All. A group you left or were removed from stays in All where its activity puts it, with "You left" / "You were removed".
- **Removed (#1079):** #918's folders, their settings page and the folders stored on this device (`chatFolders.<account>` in local storage, removed the first time the list shows); #978's Archived row and page.
- **White Noise:** iOS: a menu with Chats, Unread, Archived, Left (`ChatsListView.swift`); Android: editable folders with seeded defaults (`ChatFolderPreferences.kt`).
- **Design:** chips All, Unread, Groups (`m-chats`, `d-chats`); the Archived row and page (`s-m-chats-requests`, `s-m-archived`), which Brian's decision replaces with the Archived chip. The design audit's P4 (keep user folders after the chips) is overruled by the same decision.
- **Where:** #219, #978, #1079 `evidence/1079/all-*`, `direct-*`, `groups-*`, `archived-*`, `empty-*`.

### 35. Holding a chat row
- **Built:** the design's action sheet.
- **White Noise:** starts selection mode.
- **Design:** action sheet (`m-chat-actions`).
- **Question for Brian:** keep the sheet? Selection mode (bulk actions, pin reordering) is not built.
- **Where:** #219, `menu-*`.

### 36. Leave and Delete in the row menu
- **Built (#979):** the design's: the last item (and swipe) is "Delete chat" for a chat of two and for a group that is over, "Leave group" for a group the account is in. Delete removes the chat from this device only (Brian, 2026-12-02); the other person is not told, and their next message brings it back. Leave goes through the group details' flow, with the hand-over when the account is the only admin. The questions are the design's: "Delete this chat? It is removed from this device." and "Leave “…”? You'll stop getting messages from this group."
- **White Noise:** Leave for every chat the account is in, also a chat of two; Delete only once it is over (`ChatListSwipeActionsPresentation.swift`, MDK's `ChatListRowActions::for_row`).
- **Design:** "Delete chat" (`m-chat-actions`), "Leave group" above it for a group (5.3.24).
- **Decided:** Brian, 2026-12-02: the design, and Delete on this device only.
- **Where:** #979 `evidence/979/menu-*`, `delete-confirm-*`, `leave-confirm-*`, `swipe-*`.

### 37. Chat list search
- **Built:** a field that is always there; it searches through MDK as the Mac does. Opening a chat ends the search on a phone (iOS), not on a desktop (Mac).
- **White Noise:** iOS: an icon opens a search bar at the bottom.
- **Design:** a field that is always there.
- **Question for Brian:** keep?
- **Where:** #219, `search-*`.

### 38. Pin and mute marks, group avatars
- **Built:** the design's: both marks at the end of line 2; groups have the design's group icon.
- **White Noise:** pin on the avatar, mute beside the title; groups show initials.
- **Design:** as built.
- **Question for Brian:** keep?
- **Where:** #219, `chats-*`.

### 39. Attachment words in previews
- **Built:** the design's: "Photo", "Voice message", "Video", "File", "Sticker", "Poll: {question}" (no 📊); several are "3 photos", "2 videos", "2 files". MDK's row does not tell a recording from an audio file, so both say "Voice message".
- **White Noise:** "Image", "Audio", "Attachment", "📊 Poll: …".
- **Design:** "Photo", "Voice message" (m-chats; canvas note 5.2.a).
- **Decided (Brian, 2026-12-02):** the design's.
- **Where:** #219, #977, `chats-*`.

### 40. Times under an hour
- **Built:** the design's: the time of day for anything from today, then "Yesterday", the weekday, the date. No "now" and no "5m". Search results, shared media, Manage storage and New chat use the same function and follow.
- **White Noise:** "now", "25m" (`RelativeTime.swift`).
- **Design:** "14:08", "13:20", "Yesterday", "Monday" (m-chats, d-chats).
- **Decided (Brian, 2026-12-02):** the design's.
- **Where:** #219, #977, `chats-*`.

### 41. First run
- **Built:** White Noise's empty state and filters, plus the design's banner and "Link your computer" row, each shown only when it leads somewhere. The banner's text is from `m-invite`. The card disappears as soon as the account has any chat.
- **White Noise:** empty state only.
- **Design:** banner, pending invites, note to self, link your computer, no filters (`m-chats-first`); the design shows it beside the first chats.
- **Question for Brian:** keep, and when should the first-run card stop showing?
- **Where:** #219, `first-*`.

### 42. Empty list text
- **Built:** White Noise Mac's "No chats yet" / "Start a conversation", on phone and desktop.
- **White Noise:** iOS "No Chats" / "Start a new chat to send a message."; Mac as built.
- **Design:** the first-run card (item 41).
- **Question for Brian:** keep Mac's wording?
- **Where:** #219, `empty-*`.

### 43. Mute lengths
- **Built:** White Noise Mac's list, stored in MDK, in sentence case: "Mute notifications", "For 1 hour", "For 8 hours", "For 1 week", "Until I turn it back on".
- **White Noise:** the same in Title Case; iOS also has "1 Day".
- **Design:** not drawn on 1.4.5; the simplified 5.2.24 has "1 hour, 8 hours, 1 week, Until I turn it back on", in sentence case, also without "1 day".
- **Question for Brian:** add "1 day"? (Sentence case is done, #977.)
- **Where:** #219, #977, `mute-*`.

### 44. Density
- **Built:** the setting exists in Appearance and is stored, but nothing reads it yet. List rows follow the design (52 px avatars, 48 on desktop, one line).
- **White Noise:** `AppDensity` "Standard" is 56 px avatars and two preview lines.
- **Design:** no density setting.
- **Question for Brian:** keep a density setting at all, and what should "Standard" be in the list?
- **Where:** #219 (question), #247 `appearance-*`.
- **Update 2026-12-06 (#1053):** Density is removed, as the design audit (P5) asked. The timeline keeps White Noise's Standard spacing; the list follows the design.

### 45. Small row texts
- **Built:** a chat removed on one device says "You were removed from this chat.", though MDK says it is not a removal from the group. A group invitation says "Someone has invited you", as the row does not carry the inviter. When a chat moves up while the list is at the very top, the list stays at the top.
- **White Noise:** the same texts; it keeps the topmost row in place.
- **Design:** not drawn.
- **Question for Brian:** keep?
- **Where:** #219, #231.

## 6. New chat and people

### 46. Tapping a person in New chat
- **Built:** goes straight to the chat.
- **White Noise:** iOS opens the profile, whose Message button leads on; the Mac goes straight to the chat.
- **Design:** straight to the chat (no chevron, `m-new-chat`, `d-new-chat`).
- **Question for Brian:** keep?
- **Where:** #228, `starting-*`, `chooser-*`.

### 47. Second line of a person row
- **Built:** the short npub, and where a search result comes from. Also in New group.
- **White Noise:** iOS as built (`RecipientRow`).
- **Design:** name only.
- **Question for Brian:** keep the short npub (two people can share a name)?
- **Where:** #228 `people-*`, `search-*`; #231.
- **Changed in #981:** the design's, after Brian's decision of 2026-12-02 (follow the design) and board 5.2.6. Rows in New chat,
  New group, group members, the mention list and Message info show the name only, without "You follow" or "Search result".
  Where two rows share a name, each gets a second line: the address (name@domain) from the profile, or else "In N chats with
  you". MDK counts every shared chat, chats of two included, so the line says chats where the board says groups. Evidence:
  `evidence/981/`.

### 48. Search field and rows above the people
- **Built:** the design's: field on top, "Search by name" (until #414 "Name, link or name@domain"), with iOS's paste button. Rows above: as the design, each shown only once it leads somewhere.
- **White Noise:** iOS field at the bottom, "Name or npub"; rows New Group and Scan QR Code.
- **Design:** as built, plus invite link and own code on desktop.
- **Question for Brian:** keep?
- **Where:** #228, `people-*`.
- **Changed in #991:** the design's details. "Contacts" lists the people the account follows first (also those with no
  chat yet), then the others of its chats; a search keeps those followed first. Before anyone is there, one line
  replaces the list under the rows (5.2.5): "Find people by name, scan their code, or send them your link." On a
  computer "Copy my invite link" copies the link; on a phone "Share my invite link" opens the share sheet. The phone's
  page has the close header (m-new-chat). Evidence: `evidence/991/`.
- **Changed in #414 (UI spec U12):** the field says "Search by name" in New chat, New call and the contact picker. A
  pasted invite link, key (npub) or name@domain still finds the person. With directory search off (decision 50), a
  name finds only the people the app already knows.

### 49. Invitation text
- **Built:** "Get it and share your profile QR with me." with no address.
- **White Noise:** "Get it at https://whitenoise.chat and share your profile QR with me."
- **Design:** not drawn.
- **Question for Brian:** which address should the invitation name?
- **Where:** #228 (question), `invite-*`.

### 50. Directory search (Open Ranking)
- **Built:** off. People search does not ask `vertexlab.io`.
- **White Noise:** on.
- **Design:** not drawn.
- **Question for Brian:** turn it on? It sends searches to a third party.
- **Where:** #202 (question 2).

### 51. Opening an archived chat, and outdated apps
- **Built:** as iOS, an archived chat stays archived when opened, and the other person is not made admin of a separate chat. The "outdated app" notice names the person in both kinds of chat (Mac). A private key pasted into people search is refused; White Noise searches for it.
- **White Noise:** the Mac unarchives and makes the other person admin; iOS does neither.
- **Design:** not drawn.
- **Question for Brian:** keep?
- **Where:** #228 `outdated-*`; #227.

## 7. Conversation

### 52. Unread divider, pinned date, down arrow
- **Built:** all three, from White Noise. Divider text is the Mac's "New messages", with iOS's rule for leaving it out. The day is inline as in the design and pinned as a pill.
- **White Noise:** has all three (Mac "New messages", iOS "Unread").
- **Design:** none of them (only an inline "Today").
- **Question for Brian:** keep, and "New messages" or "Unread"?
- **Where:** #221, `unread-*`, `pinned-date-*`, `scrolled-up-*`.

### 53. Spacing between messages
- **Built:** White Noise's (3 px, 16 px between runs). Bubble insets are fixed.
- **White Noise:** spacing and insets follow density.
- **Design:** 6 px.
- **Question for Brian:** White Noise's or the design's spacing?
- **Where:** #221, #222.

### 54. The worker's own wording for failures
- **Built:** a failed page shows in a strip over the messages. A failed jump says "Couldn't show the message" (the worker's words) when the reason is not a missing message. A send that could not be deleted says so in the worker's words.
- **White Noise:** iOS shows the error only with no messages, and says "Original message is no longer available" for both cases.
- **Design:** not drawn.
- **Question for Brian:** keep these texts?
- **Where:** #221 `page-failed-*`; #224 `not-deleted-*`.

### 55. When the time is shown on a bubble
- **Built:** White Noise's rule (end of a run, or with an edit, deletion or unsent message), drawn inside the bubble as in the design. 12 or 24 hours as the device says.
- **White Noise:** as built (`TimelineItem.showsFooter`).
- **Design:** on every bubble, "14:02".
- **Question for Brian:** time on every bubble, or only at the end of a run?
- **Where:** #222, `direct-*`.

### 56. Ticks
- **Built:** White Noise's states (sending, sent, failed), no read receipts. Sent is the design's single tick; sending a clock; failed an info mark.
- **White Noise:** sending, sent, failed; no receipts.
- **Design:** double tick, "Delivered", "Read".
- **Question for Brian:** keep three states, or plan delivered/read receipts (not in White Noise)?
- **Where:** #222, `states-middle-*`.
- **Settled for "Sent" (UI spec U10, #412):** the three states stay, and the user's newest message in a chat or a group
  also says "Sent" in a word under it, once per chat, once it went out. One that waits keeps its clock, a failed one its
  notice, and one that went by radio its radio line (m-chat-radio). White Noise shows the tick only. Delivered and read
  wait for `docs/presence-protocol.md` (`docs/scope.md`: later). #412 `chat-*`, `group-*`, `radio-*`.

### 57. Sender name and avatar in groups
- **Built (UI spec U26, #431):** the name inside the bubble at the start of a person's run, as the design draws it, and
  White Noise's lane beside somebody else's messages in a group: 30 px, 7 px from the bubble, with their picture (or
  initials) level with the bottom of the last bubble of their run. The name and the picture open their profile. Eight
  name colours: the design's plum and blue, the link green, and brick, teal, indigo, rose and olive; none is honey (U15).
  They are given out among the group's members, in the order of their keys, each taking its hashed colour or the next
  free one, so that up to eight members all differ and every member's device shows the same. Somebody no longer a member
  has the hashed colour.
- **White Noise:** name above the bubble and an avatar lane, the avatar at the end of a run; nine name colours by a hash
  of the key, so that two people can share one.
- **Design:** name inside, no avatar; two name colours (m-group-chat).
- **Settled:** U26 moves toward White Noise for the picture, and past it for the colours, which are per group.
- **Where:** #222, `states-*`; #431, `group-chat-*`.

### 58. Failed and sending bubbles
- **Built:** failed shows White Noise's "Not delivered. Tap for options." below the bubble. Sending shows a clock only; the bubble keeps full contrast.
- **White Noise:** the same text; a sending bubble at 70 % opacity.
- **Design:** not drawn.
- **Question for Brian:** keep?
- **Where:** #222, `states-middle-*`.

### 59. Quotes
- **Built:** one line, in received bubbles too.
- **White Noise:** two lines.
- **Design:** one line, in sent bubbles only.
- **Question for Brian:** one line or two?
- **Where:** #222, `quote-*`.

### 60. Reactions on a bubble
- **Built:** the design's chip, "❤️ 1", four kinds and "+N". #222 says read-only; #226 later says a press toggles, and holding lists who reacted. The sources disagree on whether the chip toggles in the final app.
- **White Noise:** hides a count of 1; a press toggles.
- **Design:** "❤️ 1".
- **Question for Brian:** show "1", or hide it as White Noise does?
- **Where:** #222 `states-*`; #226 `reactions-*`.

### 61. Links MDK flags as dangerous
- **Built:** a link MDK marks dangerous or sensitive is never a link; a link over 16,384 characters is plain text. System rows (member added etc.) get an icon by kind.
- **White Noise:** iOS ignores the classification; cuts long links.
- **Design:** system rows with an icon; links not drawn.
- **Question for Brian:** keep?
- **Where:** #222, `link-*`, `event-*`.

### 62. Send button
- **Built:** on phones as White Noise (shown only with something to send); on desktop always shown, disabled when empty.
- **White Noise:** only with something to send (`ComposerBar.swift`).
- **Design:** always shown (`d-chats`).
- **Question for Brian:** keep the split?
- **Where:** #224, `empty-desktop-light.png`.

### 63. Long text and the reply bar
- **Built:** the field grows to half the window. The reply bar is drawn in the design's tokens.
- **White Noise:** a full-screen editor for long text; a reply bar with a line.
- **Design:** neither drawn.
- **Question for Brian:** keep the growing field, or add a full-screen editor?
- **Where:** #224, `expanded-phone-light.png`, `reply-phone-light.png`.

### 64. Return key and focus
- **Built:** Return makes a new line only when an on-screen keyboard is showing; otherwise it sends. Escape closes the mention list. On a computer, at any window width, the cursor is in the text when a chat opens, at the end of its draft (#417, UI spec U16); not while a dialog or a menu is open, a search has something in it or another field has the focus, and not when the composer comes later (an invitation accepted, a thread closed). Never on a phone, where it would raise the keyboard.
- **White Noise:** Mac: Return sends and the text is focused on opening. iOS: Return makes a new line; no focus.
- **Design:** says nothing.
- **Decided:** as White Noise, so no departure: the Mac's focus on computers, iOS's on phones (U16, #417).
- **Where:** #224, #417, `evidence/417/opened-*`, `evidence/417/phone-opened-*`.

### 65. Answering a group invitation
- **Built (#980, Brian 2026-12-02: follow the design):** the design's request. A chat of two: "Not in your contacts" under the name when the account does not follow them, "Accept to reply. {name} won't know you've seen this." with Block, Delete and Accept. A group: "{name} invited you to {group} · N members" with Block, Decline and Accept. The list row says "Wants to chat with you" with a Request label. Delete and Decline are White Noise's decline; the admin and only-admin cases use the 5.2.12 and 5.2.13 words. Block blocks the person (of a group, who invited), and MDK then hides the request. No "About this request" button.
- **White Noise:** as built (`ConversationView.swift`).
- **Design:** Block, Delete, Accept, "Not in your contacts", About, and "Karen cannot see that you have read this until you accept." (`m-request`).
- **Question for Brian:** keep, or add Block once blocking is wired there?
- **Where:** #231, `invitation-messages-*`, `invitation-*`.

## 8. Message actions

### 66. Menu order, and no Forward
- **Built:** the design's order (#988): Reply, Copy, Edit, Select, Info, then Report and Block, then Delete. The edit history opens
  from the "Edited" label only. Forward follows Reply, as the design draws it (#915); Block leaves the menu once a chat of two has its details (#982).
- **White Noise:** Reply, Edit, View edit history, Copy, Select, Info, Delete (`MessageActionsMenu.swift`).
- **Design:** Reply, Forward, Copy, Edit, Info, Delete (`m-message-actions`); 5.2.18 adds Select and Report.
- **Decided:** the design (Brian, 2026-12-02).
- **Where:** #226, #988, `menu-own-*`.

### 67. Default reactions
- **Built:** the design's ❤️ 👍 😂 😮 😢 🙏 (#988).
- **White Noise:** ❤️ 🤘 🔥 😂 🦫 🚀 (`AppState.swift:361`).
- **Design:** as built.
- **Decided:** the design (Brian, 2026-12-02).
- **Where:** #226, #988, `menu-own-*`.

### 68. Message info
- **Built:** a sheet "Message info" as 5.2.19 revises the design (#988): the bubble, Sent, Received, "Disappears" with "in 6 days",
  and "End-to-end encrypted / Only people in this chat can read it." What is not known is left out. Delete is a sheet of rows
  (5.2.20).
- **White Noise:** a sheet "Message info" with sender, short npub, status, sent, received and expires, "Unknown" where not known.
- **Design:** a page "Message details" with Delivered, Read by, Route, relays (`m-message-details`), revised in 5.2.19.
- **Decided:** the design (Brian, 2026-12-02).
- **Where:** #226, #988, `info-*`.

### 69. Selection, edit history, who reacted
- **Built:** screens made from the design's parts. Selection closes from the selection bar, not the header. An unsent message's Delete opens "Message not sent", which discards it.
- **White Noise:** selection closes from the header.
- **Design:** not drawn.
- **Question for Brian:** keep?
- **Where:** #226, `select-*`, `history-*`, `reactions-*`, `menu-failed-*`.

## 9. Groups

### 70. New group: steps, fields and chips
- **Built:** both the back chevron and ✕ on both steps; description, hints and an optional name (White Noise); chips with full names; rows with the short key; the profile's 96 px photo field; Back keeps what was typed.
- **White Noise:** chevron and ✕, description, hints (`NewGroupPickerView.swift`, `NewGroupSetupView.swift`); full names.
- **Design:** only Close; no description; first names; 84 px photo (`m-group-new-members`, `m-group-new-name`).
- **Question for Brian:** keep?
- **Where:** #231, `people-chosen-*`, `name-*`, `name-alone-*`, `name-photo-*`.
- **Changed in #991:** the design's, after Brian's decision of 2026-12-02 (follow the design), except the fields. The first
  step has the header "New group / N chosen" (also "0 chosen") with Close alone, which leaves New chat as well; the second
  has "Name the group" with Back alone, and Escape steps back there. Chips show first names (the whole name is their
  label), rows have no key (#981), and the photo is 84 px. **Kept from White Noise:** the optional name ("Group name
  (optional)", required only for a group without members, with its hints) and the Description field, as the task says: a
  group made with a name and description reaches other Marmot apps with them, and one without a name shows its members
  there as here. Next stays enabled with nobody chosen, as in White Noise, since such a group is allowed once it has a
  name. Evidence: `evidence/991/`.

### 71. Disappearing-message timer
- **Built:** White Noise's: presets up to 30 days, written "7 days"; no custom time for a new group; the editor has Cancel and Save; footer "Messages are deleted for everyone after the selected time."
- **White Noise:** as built (`GroupRetentionPresentation.swift`, `GroupRetentionEditorSheet.swift`).
- **Design:** "1 week", "4 weeks", "Custom time"; choosing applies at once; "New messages in this chat are removed from every device after this time." (`m-timer`).
- **Question for Brian:** White Noise's list and Save, or the design's?
- **Where:** #231 `timer-*`; #232 `timer-phone-light.png`.

### 72. Group details: count line and quick actions
- **Built:** "Group · 4 members" (White Noise). No quick actions (Voice, Video, Mute, Search) and no rows for Permissions, Group link or Radio.
- **White Noise:** the same count line; its Mute, Disappearing and Search actions belong to other tasks.
- **Design:** "5 members"; the four buttons and rows (`m-group-details`, `d-group`).
- **Question for Brian:** which count line, and should Mute and Search come back as round buttons here?
- **Where:** #232, `details-admin-*`.
- **Changed in #984:** the design's, after Brian's decision of 2026-12-02 (follow the design): "5 members", round buttons
  Mute and Search (Mute opens the list's mute choices, as in a chat of two), then the rows Disappearing messages; Media,
  links and files (in place of White Noise's strip); Notifications. Add members first in the list, one Group admin
  section (Reports with how many wait, Stop being an admin, End group), the Group ID behind Advanced, one Leave group row
  at the end, and every member in the desktop column. Permissions, Group link and Radio stay out
  (`evidence/984/details-*`).

### 73. Member actions
- **Built:** a "…" menu on each member row (Make Admin, Remove Admin, Remove). Tapping a row opens the profile, which has no moderation buttons.
- **White Noise:** swipe actions on a row; moderation buttons on the member's profile.
- **Design:** not drawn.
- **Question for Brian:** keep the menu?
- **Where:** #232, `member-menu-*`.
- **Changed in #985:** the design's, after Brian's decision of 2026-12-02 (follow the design) and board 5.3.20. A tap on
  somebody else's row opens a sheet titled with their name: Message, View profile, then Make admin or Remove as admin,
  and Remove from group, each admin row only where MDK allows it (White Noise's memberActions); the "…" menu is gone.
  Message is the profile's (an existing chat of two, or a new one) and is not offered for somebody blocked; Remove
  still asks first. Your own row opens nothing; stepping down stays in the Group admin section. Evidence:
  `evidence/985/`.

### 74. Edit button and You / Admin labels
- **Built:** Edit sits under the description. "You" as the name and "Admin" as plain text (design).
- **White Noise:** Edit in the navigation bar; "You" and "Admin" pills.
- **Design:** no Edit button.
- **Question for Brian:** keep?
- **Where:** #232, `details-admin-phone-light.png`.
- **Changed in #984:** a pencil in the header for admins (5.3.19), as White Noise's Edit in the navigation bar; the
  "Edit" and "Add Description" buttons under the name are gone. "You" and "Admin" stay plain text.

### 75. Adding members to an existing group
- **Built:** not built. No task covers it.
- **White Noise:** has it (`AddMembersSheet`).
- **Design:** "Add members" row (`m-group-details`).
- **Update 2026-12-02 08:10:** not a product question (White Noise and the design both have it); queued by the foreman as #924.
- **Where:** #232 (left out).

### 76. Details of a direct chat
- **Built:** the details button shows for groups only.
- **White Noise:** shows details for direct chats too.
- **Design:** `d-details` (contact panel).
- **Question for Brian:** should direct chats get a details panel (or open the profile)?
- **Where:** #232 (left out).

### 77. Leave notices, hand-over and rejoin
- **Built:** the "can't leave" and "group is ending/ended" notices sit in a card above the conversation (the composer is not mounted yet). Hand-over rows are the design's radio rows with name and short npub. The rejoin sheet has three buttons at the foot.
- **White Noise:** notices replace the composer; Mac shows an avatar per candidate; iOS lists Rejoin and Decline in a form with Cancel in the toolbar.
- **Design:** not drawn.
- **Question for Brian:** keep the notices above the chat, or move them to the composer's place once it is mounted?
- **Where:** #233, `chat-blocked-leave-*`, `chat-ending-*`, `handoff-chosen-*`, `rejoin-sheet-*`.

### 78. Quarantined Groups
- **Built:** its own settings page, shown to everyone, without a count.
- **White Noise:** iOS lists it under Developer Tools, only with developer mode on.
- **Design:** not drawn.
- **Question for Brian:** move it behind Developer Tools (the worker recommends this), or keep it visible?
- **Where:** #233, `quarantined-*`.

## 10. Media

### 79. Automatic downloads on phones
- **Built:** a phone counts as Wi-Fi, mobile and metered at once, so by default photos and audio download and video and files do not. A computer counts as Wi-Fi.
- **White Noise:** iOS reads the network kind and downloads nothing on an unknown one.
- **Design:** `m-storage` "Download media automatically: On Wi-Fi".
- **Question for Brian:** is that right until a plugin can tell the network, or should phones download nothing automatically?
- **Where:** #234 (question).

### 80. Attachment menu
- **Built:** on phones the redrawn drawer (#1006): one row of Photos and videos, Camera, File and More, the rest (Poll, then Location, Contact, GIFs, Custom Emoji when they exist) on More's page; when all fit in four, one row without More (5.2.30). On desktop the Mac's menu, in the same order. Which options appear when is White Noise's; their names are the design's; "Add attachment" (White Noise). Stickers only through the smiley. No row of recent photos (a web view cannot read the library).
- **White Noise:** iOS a dropdown; Camera, Photos and Videos, Files, GIFs, Stickers, Custom Emoji, Location, Contact, Poll.
- **Design:** drawer with recent photos; Photos and videos, Camera, File, More; More: Poll, Location, Contact, Sticker (`m-attach`, `m-attach-more`, redrawn 2026-12-02). "Add an attachment".
- **Decided (Brian, 2026-12-02):** the design, as redrawn.
- **Where:** #236, #1006 (`evidence/1006/drawer-phone-light.png`, `more-phone-light.png`, `menu-desktop-light.png`).

### 81. Upload progress, camera and preview
- **Built:** upload progress on the tray's tiles (Mac); the composer empties when the message is in. A failed upload offers "Retry upload". Camera is the system camera. No preview screen before sending (no caption pager).
- **White Noise:** iOS puts a pending bubble in the timeline and has its own camera (tap for photo, hold for video) and a full-screen preview with caption.
- **Design:** not drawn.
- **Question for Brian:** keep, and is a preview before sending wanted?
- **Where:** #236, `uploading-*`, `failed-*`.

### 82. File size limit
- **Built:** 50 MB per file ("That attachment is too large to send. The limit is 50 MB.").
- **White Noise:** up to 512 MiB from files.
- **Design:** not drawn.
- **Question for Brian:** is 50 MB acceptable, or should larger files be supported (needs a native file picker plugin)?
- **Where:** #236 (known limitation).

### 83. Pictures and videos as sent
- **Built:** HEIC, HEIF and TIFF pictures are refused. Transparent pictures are drawn on white. Re-encoded GIFs always loop. Videos go as they are: their metadata (which can include location) is not stripped.
- **White Noise:** iOS decodes HEIC, strips video metadata, keeps the GIF loop count, and uses the theme's background.
- **Design:** not drawn.
- **Question for Brian:** is it acceptable that videos keep their metadata until a video library or plugin is chosen? The worker says it "needs a decision".
- **Where:** #235.

### 84. Media viewer
- **Built:** Save at the bottom; Go to Message, Refresh, Load more, Zoom in, Zoom out in a More menu; no Delete, Forward or Share. Always dark. PDFs are saved, not shown.
- **White Noise:** Share and Forward at the bottom; Save etc. in the menu; no Delete; follows the theme.
- **Design:** Forward, "Save to phone" and Delete at the bottom; always dark (`m-media-viewer`).
- **Question for Brian:** keep, and should Delete be in the viewer as the design shows?
- **Where:** #237, `viewer-phone-light.png`.
- **Changed in #989:** the design's, after Brian's decision of 2026-12-02 (follow the design). The bar has Save ("Save to
  phone" on a phone) and Delete, which closes the viewer and opens the message's delete sheet; it is there where the message
  menu offers Delete, for a message among the loaded ones. On a phone Save hands the file to the system's share sheet (its
  Save Image / Save to Files), since the app saves to a folder only on a computer. The separate Share button is gone. More
  holds only "Go to message"; newer media are read by themselves, and older ones while the oldest is shown; zoom is the
  picture's own (pinch, double press, + and -). Forward joins the bar with #915. Evidence: `evidence/989/`.

### 85. Photo size in a bubble
- **Built:** White Noise's sizing rule within the design's width; a 16:9 photo is 236 × 133 as drawn, others keep their shape.
- **White Noise:** sized by the photo, within a square, at least 192 px.
- **Design:** fixed 236 × 132 (phone), 280 × 132 (desktop).
- **Question for Brian:** keep?
- **Where:** #237, `album-phone-light.png`.

### 86. GIFs
- **Built:** GIF search and GIPHY GIFs do not work; they show "This GIF isn't supported." or Retry.
- **White Noise:** GIPHY search, with its own key.
- **Design:** not drawn.
- **Question for Brian:** do we get a GIPHY key (or another provider), or leave GIFs out?
- **Where:** #236, #237 `gif-*`, `giphy-*`.

## 11. Voice messages

### 87. Voice messages
- **Built:** a 1x / 1.5x / 2x speed badge (White Noise). Phone width records as iOS (hold, lock, slide to cancel); desktop as the Mac (click, Finish recording, then listen in the draft), with the design's field and trash. While held, iOS's "Slide to cancel"; once locked, the design's live waveform. Cancel is the design's trash. The draft uses iOS's controls and words at both widths, plus the Mac's "Retry upload". Enter or Space on the mic starts a locked recording. A denied microphone shows iOS's toast.
- **White Noise:** iOS and Mac differ as described; the Mac shows a notice with "Open System Settings".
- **Design:** only the phone recording screen, no speed badge (`m-voice-record`).
- **Question for Brian:** keep this mix?
- **Where:** #238, `bubbles-phone-light.png`, `recording-desktop-light.png`, `draft-desktop-light.png`, `holding-phone-light.png`, `locked-phone-light.png`.

### 88. Recording format
- **Built:** AAC in MP4 where the web view can; otherwise Opus (WebM or Ogg), likely on Android. White Noise iOS and Mac may not play those.
- **White Noise:** always AAC `.m4a`.
- **Design:** not drawn.
- **Question for Brian:** accept that some voice messages may not play in White Noise, or require AAC (native recorder)?
- **Where:** #235, #238.

## 12. Emoji, stickers, polls

### 89. Emoji and stickers tray
- **Built:** the design's tray under the composer with Emoji and Stickers tabs; the pack browser opens as a sheet. Search in the emoji tab on desktop only. A remove button beside each pack (no swipe). "No emoji match your search." is the worker's line. White Noise's default sticker packs and built-in emoji are left out (its brand). Custom emoji cannot be sent yet.
- **White Noise:** stickers in their own sheet; emoji replace the keyboard; swipe to remove.
- **Design:** one tray, tabs Emoji and Stickers (`m-stickers`); Emoji tab not drawn.
- **Question for Brian:** keep, and do we want our own default sticker packs?
- **Where:** #239, `tray-stickers-phone-light.png`, `tray-emoji-*`.

### 90. Polls
- **Built:** from the design's parts, with a chart icon drawn in its style. A poll is an ordinary bubble with sender, quote, reactions and menu (iOS). A vote on its way shows a spinner (Mac). A deleted poll says "Poll unavailable" (iOS). Vote time is under the name. "Ends" is four segments; the chosen one uses soft green. Errors sit at their field (iOS). No withdrawing a vote.
- **White Noise:** Mac and iOS differ on each point above.
- **Design:** no polls.
- **Question for Brian:** keep this design?
- **Where:** #240, `polls-*`, `composer-*`, `votes-*`, `vote-sending-*`, `votes-gone-*`.

## 13. Search

### 91. Search all messages
- **Built:** one search (#927): the chat list's field shows the chats that match under "Chats", then the messages under "Messages", in the list's column at both widths. No button or dialog of its own, so no title or match count. ↓/↑ in the field choose a message (combobox), Return opens it. With chats found, a search that finds no message says nothing. Rows are the design's (avatar, title, time, "Sender: snippet") with the Mac's content. Results in archived chats open too.
- **White Noise:** the Mac keeps two: the sidebar's field filters chats, and a "Search all messages" button (⇧⌘F) replaces the sidebar with a messages-only search mode with title and count; iOS has no search of all messages.
- **Design:** one field leading to Chats and Messages (`m-chats`, `m-search`); no desktop screen.
- **Question for Brian:** keep one search, or bring back the Mac's separate button?
- **Where:** #241; #927 `list-search-results-*.png`.

### 92. Shared media and search in a chat
- **Built:** White Noise's title "Shared Media" and four segments (Media, Voice, Files, Links) in the design's control. The in-chat search strip follows the Mac's layout. A risky link shows a honey "?" glyph (the icon set has no triangle).
- **White Noise:** as built; iOS shows an orange triangle.
- **Design:** "Media, links and files" with Media, Files, Links (`m-media`); no in-chat search drawn.
- **Question for Brian:** which title and segments?
- **Where:** #241, `media-phone-light.png`, `conversation-search-phone-light.png`.

## 14. Profiles, safety, devices

### 93. Profiles
- **Update 2026-12-06 (#1052):** the own profile is now always a form, as the revised m-profile (5.1.t) draws it: no Edit or Done. Save, with White Noise's Cancel beside it, appears once a field differs from what is published, and goes once it is saved or cancelled. A photo chosen while nothing else changed is published at once (as before); while something changed it waits in the form for Save. The address keeps White Noise's label "Verified Nostr Address" and stays visible (5.1.t's "Address (name@domain)" under a closed Advanced row waits for UI 28). "Profile key" now opens the export itself (5.1.l), with the public key and the private key (White Noise's IdentityView rows, Show and Copy) behind "More options" (5.1.n); the export offers only the password-protected copy, so the plain copy, its Share and the "kind of copy" choice are gone. The earlier text below describes the page before this change.
- **Built:** own profile is shown with Edit, Cancel and Done (White Noise). Another person's profile has White Noise's rows, with Message as the design's round action. Nickname only, no note. Desktop: a dialog. Photo viewer: a dialog. Nicknames are kept after sign-out (Mac). Leaving the page while editing discards the edit.
- **White Noise:** as built, except: the photo viewer is full screen on black; Back is hidden while editing; iOS clears nicknames at sign-out.
- **Design:** own profile is always a form with no save button (`m-profile`); round actions and "Nickname and note" (`m-contact`); panel on desktop (`d-details`).
- **Question for Brian:** keep Edit/Done, and should nicknames have a note?
- **Where:** #242, `own-*`, `own-edited-*`, `person-*`, `nickname-set-*`, `photo-*`.

### 94. Blocked list and moderation team
- **Update 2026-12-04 (#1005):** Blocked with its count is now the first row of Privacy, on phones and computers, and left the settings home (design).
- **Built:** Blocked is its own settings page beside Privacy, on phones and computers. The Block question is a dialog with Block and Report, Block User, Cancel. Block and Report and the copy about "the peoples.chat team" are hidden until a moderation team is configured.
- **White Noise:** "Blocked Users" inside privacy settings; reports go to White Noise's team.
- **Design:** "Blocked" with a count as the first row of Privacy (`m-privacy`).
- **Question for Brian:** who receives reports (an npub, relays, label namespace), or do we leave reporting out? And should Blocked move into Privacy?
- **Where:** #244 `blocked-phone-light.png`, `block-question-*`; #243 and #202 (questions).

### 95. Linking a device, and new sign-ins
- **Built:** White Noise's flow: the new device asks over the relays, both screens show seven emoji with their names, the user confirms on both. No QR code or camera. New sign-ins are rows under "Sign-Ins to Review" with a menu (Link This Device…, Not Now, This Wasn't Me). "Recover with guardians instead" is not built.
- **White Noise:** as built (`NewDeviceLinkView.swift`, `DeviceLinkApprovalView.swift`, `LinkedDevicesView.swift`).
- **Design:** scan a QR code on the other device (`m-device-link`, `d-link`); a yellow card "New sign-in … Was this you?" with "Yes, it was me" / "No, remove it" (`m-devices`). MDK cannot link from that side, and its reject does not remove.
- **Question for Brian:** keep the emoji flow, and is a QR flow wanted later?
- **Answered (10 December 2026):** QR code only, in both directions; the emoji flow is gone from the screens. See item 131.
- **Where:** #246, `link-compare-*`, `approve-*`, `add-device-*`, `devices-signins-*`, `sign-in-menu-*`.

### 96. Devices page wording, buttons and device names
- **Built:** title "Devices", with White Noise's "Your Other Devices" and "This Device". Two buttons: "Add a New Device" (primary) and "Link to Another Device" (secondary). The device detail page is built from White Noise with the design's rows. This device's default name is "iPhone", "Android phone" or "Computer".
- **White Noise:** "Devices"; the same two actions; iOS names the model ("iPhone", "iPad").
- **Design:** "Linked devices", one "Link a new device" button.
- **Question for Brian:** "Devices" or "Linked devices", and one button or two?
- **Where:** #246, `devices-*`, `device-*`.

## 15. Settings

### 97. Settings home rows
- **Update 2026-12-11 (#415):** since #415 (UI spec U13, boards 7.9.1, 7.9.11 and 7.9.13) the home has eight rows under the profile row (which opens the own profile; its QR icon the code): "Invite people" (a new one-time invite, #393), Linked devices, Notifications, Appearance, Privacy (Blocked is its first row, #1005), Chats and storage, Radio (only where a radio can be paired, #1031) and Help; a computer has Desktop as a ninth, before Help. "More settings" is gone. "Advanced" ("Most people never need to change these.") is the home's last row, after Help, since #530 (next updates; U13 had it as Privacy's last row), each of its rows with one line: Relays and servers (named so since #1057), Profile key and ID, Signer app (only where a signer app holds the key), Other profiles (adds a profile, or opens the switcher), Chats that could not be opened (White Noise's Quarantined groups) and Developer tools; then Delete my profile and Erase everything. Diagnostics & Improvements is not offered (#1021). The own profile page ends with "Back up your profile" (#410, UI spec U8; the same page as Profile key and ID) and Sign out. This replaces the update of 2026-12-09 (#437), which described #1001's home and More settings. The line "Built" below describes the home before #1001. Switching was changed again by #529, in the next update.
- **Update 2026-12-12 (#529), Brian's decision, overriding U13 for switching:** "It needs to be very easy to switch, it should not be buried deep down menus." He chose both places. (1) The own picture on the chat list, the header's on a phone and the top of the sidebar on a computer (with the name, as White Noise's Mac draws it in `SidebarProfileSwitcherView.swift`), opens the profile switcher: the profiles, "Add profile", and "Settings" under them, as the Mac's menu ends with "Settings…". On a phone the picture was the way to the settings, so they are now two taps away (picture, Settings); the rail's avatar still opens them on a computer. (2) The home has "Switch profile" right under the profile row while there is more than one profile (with one other: its name and picture, as 0.1.11 and White Noise's `SettingsView.swift` have it), so the home has nine rows then (ten on a computer). After a switch from either place the chosen profile's chat list shows (#518). "Other profiles" stays on Advanced.
- **Update 2026-12-12 (#530), Brian's decision, overriding U13 for Advanced:** "It makes no sense to have advanced under privacy." Advanced is now the home's last row, after Help, with its hint "Most people never need to change these." (also beside the pane on a computer, where the home's other rows have one line). Privacy no longer has it. Advanced's rows, their order and their pages are unchanged. Back from Advanced leads to the home, and so does everything that opens one of its pages from elsewhere: the backup page, Developer tools from the Calls section (#508) and Delete my profile's "Back up first" each lead back to Advanced, then to the home.
- **Built:** "Chats and storage" (design's row holding White Noise's Data Usage and Manage Storage), "Notifications", "Relays", "Diagnostics & Improvements", "Developer Tools" as top-level rows; Desktop (computers), Quarantined, Blocked as own pages. Privacy is phone-only (app lock).
- **White Noise:** Notifications, Data Usage, Manage Storage, Relays, Developer Tools top level; Diagnostics under Privacy & Security.
- **Design:** Account, Linked devices, Appearance, Chats and storage, Notifications, Privacy (with "Relays and servers" inside), Help, Invite friends (`m-settings`, `m-privacy`).
- **Question for Brian:** keep this set and order?
- **Where:** #248 `manage-storage-desktop-light.png`; #251; #233; #244.

### 98. Notifications page
- **Built:** White Noise's Local Notifications, preview mode and Mentions in Muted Chats, without Native Push; hint says "on this device". No permission row. On Android only, one switch "Keep connected in the background" with White Noise's text.
- **White Noise:** also Native Push and developer push rows; Android has a "Delivery & battery" screen with Push / Local.
- **Design:** "Notify me about messages", "Show in notifications", "Mentions in muted chats", calls, radio range, message sound (`m-notifications`).
- **Question for Brian:** keep White Noise's rows, and the Android-only background switch?
- **Where:** #248 `notifications-phone-light.png`; #253 `keep-connected-on-phone-light.png`; #256 (question 2).

### 99. Chats and storage, and Relays
- **Built:** White Noise's Manage Storage, Auto-Download and Remote Media; White Noise's relays page (two lists, Add Relay, Published Relay Lists) without connection state. Removing a relay is disabled while a list is published (White Noise queues it). Keep Media is a radio list.
- **White Noise:** as built.
- **Design:** link previews, keep muted chats archived, backup, recovery words, "Keep messages" (`m-storage`); relays with "Run by … Connected / Not reachable" and "Other servers" (`m-relays`).
- **Question for Brian:** keep, and do we want relay connection state as the design shows?
- **Relays since #1003:** built to the revised boards 5.4.12 to 5.4.14 (`s-m-relays*`): "Relays and servers" reads the two
  lists ("Profile relays", "Inbox relays") by host with "Connected" or "Not reachable" from MDK's relay liveness; one card
  with "Publish again" only while a list is not published; adding and removing behind Edit. No "Run by", no "Other servers".
- **Where:** #248, `storage-phone-light.png`; #1003 `relays-*`, `relays-warning-*`, `relays-edit-*`.

### 100. Swipe gestures as buttons
- **Built:** swipe-to-delete (relays, key packages, attachments) and pull-to-refresh are buttons: a trash button, Delete, Remove, Refresh. Applies across the app (chat list, people, devices, media library).
- **White Noise:** swipes and pull-to-refresh.
- **Design:** no gestures drawn.
- **Question for Brian:** keep buttons, or add gestures on phones?
- **Where:** #248, #228, #241, #246.

### 101. Diagnostics and "What's shared"
- **Built:** "with peoples.chat"; the sentences about uploads and "our servers", "Data retention", "Group diagnostic logs" and the privacy-policy link are left out. The page says this build cannot share.
- **White Noise:** describes its own servers and policy.
- **Design:** not drawn.
- **Question for Brian:** what should "What's shared" say about retention and the privacy policy, if the app ever gets a destination?
- **Where:** #248 (question), `diagnostics-details-phone-light.png`.

### 102. Appearance
- **Built:** theme "System", Light, Dark; density; no chat colour or text size.
- **White Noise:** "System"; density.
- **Design:** "Same as the phone"; five chat colours; text-size slider (`m-appearance`).
- **Question for Brian:** "System" or "Same as the phone" (wrong on a computer), and do we want chat colours and text size?
- **Where:** #206 `components-*`; #247 `appearance-*`.
- **Update 2026-12-06 (#1053):** the design's page is built: the theme reads "Same as the phone" or "Same as the computer", the five chat colours colour the own bubble, and a five-step text size multiplies the system's size (White Noise Android's 0.85, 1, 1.15 and 1.3, plus 0.92). Only Moss and the swatches are drawn: the text colours of the other four sets and the steps are ours, for the designer to confirm. `evidence/1053/`.

### 103. Languages
- **Built:** ten languages are registered, but only 18 of 173 texts are translated. People whose system is in one of them see mixed English and their language. A reviewer marked this "needs a decision".
- **White Noise:** 11 complete languages.
- **Design:** "App language English".
- **Update 2026-12-02 08:10:** #249 is running now and imports White Noise's full catalogue, so this should mostly resolve. Texts White Noise has no translation for stay English.
- **Question for Brian:** for those remaining texts, ship partial translations (as now), or English only until a language is complete?
- **Where:** #249, `chats-empty-de-desktop-light.png`.

### 104. Privacy page and app lock
- **Built:** the design's page, heading, rows and icons, with White Noise's wording and defaults: "Hide Sensitive Content" off, the lock row named after the phone ("Require Face ID"), Auto-Lock. Phones only. The lock follows iOS on both systems: a launch is always locked; turning it off or lengthening the grace needs the owner.
- **White Noise:** as built on iOS; Android keeps the last unlock over a restart.
- **Design:** "App lock", "Hide screen in the app switcher" on by default, no Auto-Lock (`m-privacy`).
- **Question for Brian:** should "Hide screen in the app switcher" be on by default (design) or off (White Noise)?
- **Where:** #257, `settings-on-phone-light.png`, `settings-auto-lock-*`.
- **Update 2026-12-04 (#1005), after Brian's "follow the design" of 2026-12-02:** the rows are "App lock" with the design's line ("Ask for Face ID or passcode to open") and "Hide screen in the app switcher", on by default, with White Noise's line under it. Auto-Lock stays (White Noise). Privacy shows on a computer with Blocked and link previews; app lock there is P27. `evidence/1005/privacy-*`.

### 105. Lock screen, app-switcher cover, QR scanner, chat links
- **Built:** lock screen, cover, scanner and its failures, and the account chooser for a chat link, made from the design's parts. The iOS cover is the plain white or black launch screen, with no logo. The scanner is a sheet, opened from New chat and the own code. Links wait while the app is locked. Three chat-link notices and the chooser's title are the worker's own words ("This chat link isn't valid." and others).
- **White Noise:** iOS has a Share/Connect switch and pushes the profile; Android has its own link texts (not read).
- **Design:** not drawn.
- **Question for Brian:** keep, and should the chat-link texts be replaced with White Noise's exact words?
- **Where:** #257, `lock-phone-light.png`, `scan-hint-phone-light.png`, `scan-denied-phone-light.png`, `link-accounts-phone-light.png`, `cover-*`.

### 114. Help, About & licenses, and what is left out of White Noise's help
- **Built:** the design's "Help" row, before Developer Tools. Inside, White Noise Android's Help: "Report a bug" (its page and words, opening `github.com/peoples-chat/client/issues/new`) and "About & licenses" with Version, MDK, the app's License (AGPL-3.0), Notices (NOTICE.md), Open source licenses (every crate and npm package the build ships, with its own licence files) and Source code (`github.com/peoples-chat/client`). LICENSE and NOTICE.md are also files in every bundle.
- **White Noise:** Android's "Help & support" holds Learn White Noise (an interactive guide), Help (Report a bug; About & licenses with Version, Build, MarmotKit, Open source licenses, Privacy policy; seven taps on Version turn on developer mode), Chat with support, Donate and Developer Tools. iOS has "Chat with support", "AI Agents" and "Donate" rows and no About. Map 3.21.
- **Left out:** Chat with support (needs a support account and its group), AI Agents (MDK's agent connector, not in this app), Donate, Learn (the guide), Privacy policy (this app has none), the seven-tap developer unlock (Developer Tools is a row already, #97), and a separate Build row (the build number is the version).
- **Design:** a "Help" row only (`m-settings`, `d-settings`); its page is not drawn.
- **Question for Brian:** is `github.com/peoples-chat/client` the public source and issue tracker? Do we want support chat, a guide or a privacy policy later?
- **Where:** #946, `help-*`, `about-*`, `licenses-*`.

### 118. Settings in sentence case, one icon per page
- **Built:** the settings, devices, lock and quarantined pages use sentence case ("Sign out", "Manage storage", "Hide sensitive content"); sentences that name a button quote it. The rows use the design's icons where it draws them (Devices a computer, Chats and storage a message, Privacy a lock, Relays a globe); Diagnostics, Developer tools and Desktop have glyphs of their own in the design's style; every switch row has an icon. The texts named in items 96, 98, 104 and others above are now written this way.
- **White Noise:** Title Case ("Sign Out", "Manage Storage").
- **Design:** sentence case, a 22 px icon on every settings row (INVENTORY 5, `m-settings`, `m-privacy`).
- **Question for Brian:** none; the rest of the app (chats, groups, onboarding) still has White Noise's Title Case.
- **Where:** #930, `settings-home-*`, `settings-notifications-*`.

## 16. Notifications

### 106. Asking for notification permission
- **Built:** the app never asks. On iOS and Android 13+ local notifications can never appear unless the user allowed them some other way. Only the push plugin asked, and push is off (#909). A reviewer marked #254 "needs a decision".
- **White Noise:** asks after an account is created and when local notifications are turned on (`NotificationCoordinator.swift:440`, `:539`).
- **Design:** not drawn.
- **Decided by the foreman (2026-12-02 07:44):** (a). #254 was accepted, and #920 asks for permission where White Noise does. Say if you want it otherwise.
- **Where:** #254 (reviewer), #909.

### 107. Text of notifications
- **Built:** notifications on phones are in English only. Times inside previews show as `2026-12-02 14:05 UTC`, whatever the user's time zone. Senders are named by the account's nickname for them, else by profile name or short npub.
- **White Noise:** iOS uses the device's language, locale and time zone.
- **Design:** not drawn.
- **Question for Brian:** acceptable for now?
- **Where:** #250, #254.

### 108. Notifications on Android
- **Built:** one notification per chat, replaced, as on iOS. Channel names drop " · Default for all chats".
- **White Noise:** Android keeps one conversation card per chat with its history, and a group summary.
- **Design:** not drawn.
- **Question for Brian:** keep the iOS model on Android?
- **Where:** #254.

### 113. A chat's "All messages / Only mentions / Nothing"
- **Built:** White Noise's picker in a sheet titled "Notifications", with "Notify me about", its three choices and its footer. It is opened from a "Notifications" row: in a group's details below Disappearing messages, showing On, Mentions or Muted (White Noise's summary), and in a person's profile when there is a chat of two with them. "Nothing" is the chat list's mute, so the bell in the list and the row agree.
- **White Noise:** the same row in a group's details (`GroupDetailsView.swift` settings section). For a chat of two it is an item in the Mute menu of that chat's details (`contactIdentitySection`); this app has no details for a chat of two (only the profile).
- **Design:** `m-contact` draws a "Notifications (On)" row in a contact's details; `m-group-details` has a Mute button and no Notifications row.
- **Question for Brian:** keep the row in the profile for a chat of two, and add it to the groups' rows as White Noise has it?
- **Where:** #939 `evidence/939/group-notifications-*.png`, `profile-notifications-*.png`.

## 17. Desktop

### 109. Clicking a notification, and a second launch
- **Built:** a click opens the chat on its account, on Mac, Windows and Linux. A second launch brings the running app to the front and gives it the link.
- **White Noise:** the Mac does this; Linux handles no click and its second launch exits.
- **Design:** not drawn.
- **Question for Brian:** keep?
- **Where:** #251.

### 110. Where downloads go
- **Built:** a download folder, Downloads by default, with a switch "Ask where to save each file".
- **White Noise:** the Mac as built; Linux asks every time.
- **Design:** not drawn.
- **Question for Brian:** keep, and should "ask" be on or off by default (the source does not say which default was chosen)?
- **Where:** #251, `desktop-settings-desktop-light.png`.

### 111. Badge, keyboard shortcuts and the Desktop page
- **Built:** on Windows and Linux the unread count is in the window title, "(3) peoples.chat"; Dock badge on Mac. Windows and Linux get the Mac's keys with Ctrl (Ctrl+N, Ctrl+,). A Desktop settings page with White Noise Linux's "Launch at login", "Close to tray", "Start minimized to tray", placed after Quarantined, with Developer last.
- **White Noise:** Linux uses the title; Linux has Ctrl+K and Ctrl+P instead.
- **Design:** not drawn.
- **Question for Brian:** keep?
- **Where:** #251, `desktop-settings-*`.

### 112. Linux and Windows packages, and keys on Linux
- **Built:** Windows: NSIS installer and a portable zip. Linux: deb, rpm and AppImage; no Flatpak. Linux keys are in the Secret Service; deb and rpm only recommend a keyring.
- **White Noise:** Velopack on Windows; AppImage, Flatpak and tarball on Linux; Linux keeps keys in its own password vault.
- **Design:** not drawn.
- **Question for Brian:** on Linux without a Secret Service, require one or build a vault? Is Flatpak needed?
- **Where:** #212 (question 2).

## 18. Left out from White Noise

These came from the messaging review of 2026-12-02 (F10, F12, F13). #964 checked each against the code; none was in this
file before.

### 115. Downloads per message, emoji reaction pictures, transcript export, default timer
- **Built:** none of the four.
  - A message's downloads: no progress, Cancel, Remove or "Download again" for one message. `controlAttachment` is used only by the storage page, and `attachmentTransferSnapshot` by nothing.
  - A reaction with a custom emoji shows its `:shortcode:`, cut to 8 characters (`reactionEmoji`, `messages/sanitize.ts`); `reactionAttachment` has no caller.
  - No export of a chat's messages.
  - A new chat of two (`useDirectChat.ts`) and a new group (`createGroup.ts`, `emptyDraft`) start with no timer: there is no default for new chats.
- **White Noise:** a Downloads section in message info (`whitenoise-ios/Conversation/AttachmentTransfersView.swift`); the reaction's picture (`ConversationViewModel.swift`, `reactionAttachment`); transcript export (`whitenoise-ios/Core/ConversationTranscriptExport.swift`, also on the Mac); a default disappearing timer for new chats on Android (`ui/settings/DevicePrivacyScreen.kt`) and Linux (map 3.6).
- **Design:** not drawn.
- **Question for Brian:** which of the four should become tasks? The reviewer expects the Downloads section in message info to be missed first; it would go with #988.
- **Where:** #964; review F10.

### 116. Uploading while typing, and loading media ahead of the scroll
- **Built:** attachments upload when Send is pressed (`src/backend/uploads.ts`), as on the Mac. A picture or film downloads by itself only when its tile comes into view (`src/features/media/useAttachment.ts`).
- **White Noise:** iOS uploads a draft's attachments while the user types and uses them at Send if the group's epoch has not changed (`whitenoise-ios/Conversation/ComposerModel.swift`). It loads media 12 rows either side of what is shown, two at a time (`ConversationMediaPrefetcher.swift`, `reach = 12`, `concurrentLoads = 2`). The Mac does neither.
- **Design:** not drawn.
- **Question for Brian:** keep the Mac's behaviour everywhere, or follow iOS on phones? Loading ahead is the cheaper of the two; on phones Send and scrolling feel slower than on iOS without them.
- **Where:** #964; review F12.

### 117. Back-end commands no screen uses
- **Built:** `src/backend/contract.test.ts` fails when the back end has a command or event that nothing in the app uses, unless it is in a short allowlist with its reason. Most entries name a task (#914 remote signer, #909 push, #1003 relay state) or item 115. The rest are here:
  - **(a) White Noise calls it; no screen here does yet:** reordering pinned chats (`setPinnedChatOrder`, iOS `ChatsListView.swift`); checking a selection again before acting on several chats (`revalidateChatListIds`, Mac and Android); reading a chat's mute (`chatNotificationSettings`, Mac, Android); forgetting a group so that only a new invitation brings it back (`forgetGroupLocal`, Android `GroupLocalRemoval.kt`); opening an existing chat of two before starting one (`existingDirectConversation`, iOS `NewChatFlowViewModel.swift`); the account's download limits (`attachmentDownloadPolicy`, `setAttachmentDownloadPolicy`, iOS `AttachmentPolicyBridge.swift`); onboarding's run and proposals (`runOnboarding`, `proposeOnboardingRecommendedRelays`, `proposeOnboardingProfile`, `proposeOnboardingFollows`, iOS `AccountSetupModel.swift`); the people the account follows (`accountFollows`, iOS, Mac, Android new chat; here they come in `contacts`).
  - **(b) Done with another command, as White Noise iOS does:** `unreactFromMessage` for `unreactFromMessageMatching`, `rotateKeyPackage` for `republishKeyPackage`, the followed block list for `isUserBlocked`, `openRecoveryStatus` for `accountRecoveryStatus`, `fetchStickerPack` for `stickerPack`.
  - **(c) No White Noise app calls it:** `groupPendingCommit`, `pendingWelcomeDeliveries`, `attachmentHandoffProgress`, `cancelAttachmentHandoff`, `retiredRelayHosts`, `defaultRelayLists`, `setUserSearchFollowStatus`, `searchCachedUsers`, the four `followAvailability` commands, `reportDismissals`, `attachmentRemovals`.
- **White Noise:** as listed.
- **Design:** not drawn.
- **Question for Brian:** which of (a) should become tasks? (b) and (c) stay in the back end unused unless you say otherwise.
- **Where:** #964; review F13.

### 118. Retry of a failed send without catching up first
- **Built:** Retry on a failed message re-drives it at once, after the back end reports it is running. Delete on a message that has been delivered meanwhile deletes it for the user only, as iOS does.
- **White Noise:** iOS first pumps the account workers (`durableRetryOperations.catchUp`, `ConversationViewModel.swift`), because a retry usually follows a network change.
- **Design:** not drawn.
- **Question for Brian:** none yet: the back end has no catch-up command. When #933 adds one, `retrySend` and the composer's retry call it first.
- **Where:** #962, `src/features/conversation/composer/failedSend.ts`.

## 19. Calls and radio

White Noise has neither calls nor radio, so these items differ from the design only. The calls follow the app's own call stack (`docs/calls.md`); the radio was ported from the earlier client, as Brian allowed on 2026-12-03 (`docs/radio.md`). The design audit of 2026-12-06 (`calls-radio.md`, P1) asked for this list.

### 119. No "Create a call link"
- **Built:** the call log (1.7.1, 2.1.6) without the "Create a call link" row.
- **Why:** a call is signalled over MLS, so it needs a group. A call link would have to be an invite link that makes a temporary group for the call, and invite links are on Brian's "later" list. `docs/calls.md` says the same.
- **White Noise:** no calls.
- **Design:** "Create a call link" at the top of `m-calls` and `d-calls`.
- **Question for Brian:** keep call links? If so, they come after invite links (audit P13). If not, the row leaves the boards.
- **Where:** #999, `evidence/999/`.

### 120. "Switch camera" added
- **Built:** a 36 px round button at the top right of the You tile, with a new icon in the design's line style (`camera-switch`). It shows only where the device has two cameras, and switches between the front camera and the one at the back.
- **Why:** on a phone, a video call that can't turn to the back camera can't show what the user sees. The boards have no control for it.
- **White Noise:** no calls.
- **Design:** not drawn on `m-call-voice`, `m-call-group` or `d-call`.
- **Question for Brian:** keep it, and is the You tile the right place?
- **Where:** #998, `evidence/998/switch-camera-phone-light.png`.

### 121. Call tones generated in code
- **Built:** `src/features/calls/sounds.ts` plays two tones with the Web Audio API, so the app ships no sound files. The ringtone is 440 Hz and 480 Hz together, 1.5 s on and 2.5 s off. The ringback is the European tone, 425 Hz, 1 s on and 4 s off. On a phone the system's call screen rings an incoming call (#1000), so the app plays only the ringback there.
- **Why:** neither White Noise nor the design has call sounds, and a sound file would need a source and a licence.
- **White Noise:** no calls.
- **Design:** no sounds.
- **Question for Brian:** keep the plain tones, or should someone make a ringtone for the app?
- **Where:** #995, #1000; `docs/calls.md`, "Sounds".

### 122. The radio notice is a pill, not a line in the timeline
- **Built:** "Internet is down. Messages now go by radio." is a pill above the composer, for as long as the chat goes by radio. When the chat can't go by radio, the pill says so and why ("Internet is down. … Messages wait until it is back."). A tap opens "Radio and privacy".
- **Why:** the pill shows how things are now and gives the reason. A line in the timeline would be a dated event, but the app keeps no record of when the internet went: MDK's timeline has no such row. The earlier client used the pill too (`ChatScreen.tsx`).
- **White Noise:** no radio.
- **Design:** a line in the timeline at the moment the internet went (`m-chat-radio`, 1.5.2).
- **Question for Brian:** keep the pill, or add the timeline line? A timeline line would need the moment to be stored.
- **Where:** #1032, `evidence/1032/chat-radio-*.png`, `chat-unreachable-*.png`.

### 123. The radio banner, not inside a chat
- **Built:** (UI spec U23, #427) while the internet is down and a radio is connected, the honey banner "No internet. Radio is on." sits over the chat list, under its search field: the list screen on a phone, the list column on a computer. An open chat has only its pill (item 122), and no band spans the window meanwhile; the neutral offline band (item 7) shows only without a radio. Until #427 the banner took the band's place over the whole window, in a chat too.
- **Why:** a person is told once that messages go by radio.
- **White Noise:** no radio. The Mac's offline band shows over the content column, also in a chat.
- **Design:** the banner over the chat list (`m-chats-radio`, 1.4.2), but not over the chat (`m-chat-radio`, 1.5.2).
- **Question for Brian:** settled by the UI spec (U23, card #427): the band over the list, the pill in the chat.
- **Where:** #1032; #427, `evidence/427/list-band-*.png`, `chat-pill-*.png`.

### 124. "Message waits for internet" without a count
- **Built:** a chat-list row says "Message waits for internet" when the chat's last message is the user's own and is waiting.
- **Why:** the chat list knows only each chat's last message, not how many are waiting. A count would need a new back-end query for each row.
- **White Noise:** no radio.
- **Design:** "1 message waits for internet" (`m-chats-radio`, 1.4.2).
- **Question for Brian:** is the line without a count enough?
- **Where:** #1032, `evidence/1032/list-radio-*.png`.

### 125. "Forget this radio" on the Radio page
- **Built:** a "Forget this radio" row that asks first, then closes the link and forgets the pairing, also across a restart. With it come a line on what the app never changes on the radio, and the warning about a different preset.
- **Why:** without the row, a radio can't be unpaired. All three come from the earlier client (`RadioSettings.tsx`). The audit's P16 would move Forget onto a "This radio" page behind the card's chevron.
- **White Noise:** no radio.
- **Design:** no Forget row (`m-radio`, `d-radio`, 1.8.5).
- **Question for Brian:** keep it here, or move it behind the chevron (P16)?
- **Where:** #1031, `evidence/1031/forget-*.png`, `radio-other-preset-phone-light.png`.

### 126. No hops in "Heard recently"
- **Built:** "5 minutes ago".
- **Why:** when the work was done, the radio's contact list was read only for whether a route was known, not how long it was. MeshCore's `path_len` gives the hops (-1 unknown or flood, 0 direct, n hops); reading it is audit P15.
- **White Noise:** no radio.
- **Design:** "5 minutes ago, 2 hops" and "direct" (`m-radio`, 1.8.5).
- **Question for Brian:** none; P15 adds them.
- **Where:** #1031, `evidence/1031/radio-paired-phone-light.png`.

### 127. No radio for groups
- **Built:** radio records exist only in chats of two. A group never goes by radio: its messages wait for the internet, and its details have no "Radio for this group" row.
- **Why:** a radio record holds a key that each member writes into the chat's state. With two members, each one's record and confirmation are clear. A group would need a shared channel, with no confirmation and shared airtime. This decision comes from the earlier client.
- **White Noise:** no radio.
- **Design:** "Radio for this group" (`m-group-details`, 1.6.7) and a group on radio in 1.4.2 ("Familien"). The simplified board 5.3.y drops the row "until built".
- **Question for Brian:** drop it from the boards (the audit's recommendation, P21), or ask for a proposal?
- **Where:** #1028, #1032; `docs/radio.md`, "The design carried over".

### 128. No "Add people" in a call of two
- **Built:** "Add people" (the person-with-a-plus button at the end of the header) only in a group call, where it opens a sheet with the members who are not in the call, **Ring again**, and for an admin **Add members**. The call screen of a call of two (board 1.7.3) has no such button.
- **Why:** a call is between the members of one chat, and its signals travel in that chat (`docs/calls.md`). A chat of two has nobody else to ring, and adding a third person would make a new group, which is a call link's question (item 119). The design audit of 2026-12-06 (`calls-radio.md`, P6) asked for exactly this, and for the record here.
- **White Noise:** no calls.
- **Design:** "Add people" on the group boards (`m-call-group` 1.7.4, `d-call` 2.1.5); the voice call board (`m-call-voice` 1.7.3) has none either.
- **Question for Brian:** none, unless a call of two should grow into a group call; that would come with call links (P13).
- **Where:** #1067, `src/features/calls/machine.ts` (`actionsOf`), `tests/browser/call-add-people.spec.ts`, `evidence/1067/`.

## 20. UI spec cards

### 129. Chats open after the sign-in checks without a press
- **Built:** after the key, the checklist shows its progress, and when every check passed with nobody asked anything, the chats open by themselves (UI spec U28, #433). When MDK reports a list to fix, a check has no clear result, a check failed or the checks stopped, the step shows as before, and after it the person presses **Open Chats**. The checklist row for the relays says "Your connection" (U9); the relay screens keep their words.
- **Why:** the card: "after the key, a person goes straight to their chats unless the app needs an answer". Nothing is published unasked: what MDK does in `advanceOnboarding` without the person is unchanged (`docs/account-setup.md`).
- **White Noise:** the checklist always ends with **Open Chats** (`AccountSetupView.swift`, iOS and Mac); the row is "Relays".
- **Design:** board 7.3.5 (`u-m-profile-key`): the key, then the chats.
- **Question for Brian:** none; items 18, 20 and 21 stay open for the screens that still show.
- **Where:** #433, `src/features/onboarding/setup/AccountSetupScreen.tsx`, `SignIn.test.tsx` ("the checklist when nothing needs the person"), `evidence/433/`.

### 130. Every link ends in a summary, and one page says what waits
- **Built:** (UI spec U35, #424) on the new device a link ends in "Bringing your chats over" with MDK's count (`chatProgress`), then "What came over": how many came, and how many aren't ready for linked devices yet. A link by code shows it over the chats once they open (Link to another device, which showed it in its last step, is gone since item 131). Linked devices has one "Sync status" row, with what still waits in a line, in place of the chat counts under Advanced. The page lists the chats waiting for a device, with how many of the account's devices are in each, the chats that can't add them with what each waits for, the devices still being added, history still coming, and every "History may be incomplete" notice with its Dismiss. Check now asks the relays (`checkLinkedDeviceChats`). The chat list's notice card (#409) opens the page.
- **Why:** the card: "every link ends in a summary, and one page says what each device has and what still waits", showing only what the back end reports.
- **White Noise:** the new Mac shows a dismissible notice over the chats (`PostLinkChatsNoticeView.swift`, wording in `DeviceLinkPresentation.swift`); the closed chats are a section of Devices settings (`DevicesSettingsView.swift`, `ClosedChatsViewModel.swift`; iOS `ClosedLinkedDeviceChatsView.swift`), with an optional "Turn On Now" for an admin. Neither has a page for waiting chats or the notices.
- **Left out:** MDK says how many of the account's devices are in a chat, not which nor why one is missing (`docs/devices.md`), so no chat names a device, and a waiting chat has no reason. "Turn On Now" is not offered: the back end has no `enableAccountDevices` yet.
- **Design:** boards 7.3.4 (`u-m-bringing-chats`), 7.3.8 (`u-m-link-result`), 7.9.4 (`u-m-devices`) and 7.9.15 (`u-m-sync-status`).
- **Where:** #424, `src/features/devices/SyncStatusPage.tsx`, `LinkSummary.tsx`, `syncStatus.ts`, `tests/browser/sync-status.spec.ts`, `evidence/424/`.

### 131. Devices are linked by QR code only, in both directions
- **Brian's decision, 10 December 2026:** devices are linked by QR code only, in both directions; a device needs a camera on one side to link. No linking by typed code or number, and no "Do they match? Yes / No" screen anywhere. Direction B keeps the pick-a-row step: "A, keep the pick-a-row step".
- **Built:** (#473) the two flows of `docs/device-linking-protocol.md`. **A**, the new device shows its code and the old device scans it; **B**, the old device shows its code, the new device scans it and shows three pictures, and the old device shows three rows and "None of these". Both entry points offer both directions where there is a camera: "Link a new device" on a phone opens the camera with "No camera here? Show a code instead", and its code screen has "Scan a code instead"; "I have my other device here" on a phone shows its code with "No camera on your other device? Scan its code instead", and its camera has "Show a code instead". A device without a camera (a computer, 6.13) only shows its code; the new one also offers "Import my key instead" (Brian, 3 December 2026), which signs in and does not link.
- **Taken out:** every screen that linked by comparing MDK's emoji: Link to another device (Linked devices → Advanced) and its sheet with "They match" / "They don't match", the old device's "They match. Link it", Add a new device's instructions to sign in with the key and compare, "Signed in on another device?" after a sign-in with the key, the banner "Linking this device", and "Link this device…" on a sign-in. A request of a device that signed in with its key still comes to the old device, with no emoji and no way to link: it says "Link new devices with a code." and offers "This was not me" and "Not now". "Yes, it was me" on a new sign-in puts the card away (MDK's "not now"). When the two devices of a link by code cannot check MDK's emoji with each other, the link ends `notVerified`, or `answeredElsewhere` after three tries (protocol 6.15, #483); a new device that the key signed in then offers its chats, as after `linkFailed`. No typed or six-digit code was built (section 10 of the protocol, now not planned).
- **Why:** Brian's decision. A comparison the user confirms with "Yes" is too weak for a key that cannot be rotated (protocol 4.2, "Forms of the check").
- **White Noise:** links only by MDK's emoji comparison after a sign-in with the key (`NewDeviceLinkView.swift`, `DeviceLinkApprovalView.swift`, `AddDeviceView.swift`, `LinkedDevicesView.swift`).
- **Design:** scan a QR code on the other device (`m-device-link`, `d-link`), as built.
- **Left for later:** a device that signed in with its key, or whose link ended `linkFailed`, has no way to be linked until it can join by a scan (spike #474, `docs/device-linking-protocol.md` 6.15); nor has a White Noise device.
- **Update 2026-12-11 (#484, spike #474 card 3):** a device that signed in with the profile key now joins by a scan. "Signed in on another device?" is back after its setup (White Noise's offer), and "Link to another device" is on Linked devices while the device is not linked (White Noise's, which is under Advanced); both open "Link this phone" / "Link this computer", which shows the device's code (`showJoinCode`) and, on a phone, "Scan its code instead" (`scanJoinCode`, with the three pictures). No key moves and nobody compares anything; a join ends in its own words ("signed in to different profiles", "an older version of peoples.chat", "Another of your devices answered", "couldn't verify each other"). A request from outside a link by code (White Noise, or an older peoples.chat, after a sign-in with the key) is a sign-in to review (question 1 of the spike, answered by Brian's decision of 10 December: no Yes/No comparison anywhere): the sheet is titled "New sign-in", says "A device signed in with your profile key … To link it, scan its code.", and offers "Scan its code" (Link a new device), "This was not me" and "Not now"; it is listed under "Sign-ins to review" and on the chat list as "New sign-in". The last emoji strings went: "The emoji didn't match" (MDK's `codesDiffer` is "The devices couldn't verify each other") and "The emoji appear in a moment". White Noise: `NewDeviceLinkView.swift` and `DeviceLinkApprovalView.swift` compare MDK's emoji, `LinkedDevicesView.swift` has Link to Another Device under Advanced. Where: `src/features/devices/JoinLinkSheet.tsx`, `NewDeviceOffer.tsx`, `ApprovalSheet.tsx`, `DevicesPage.tsx`, `tests/browser/join-link.spec.ts`, `evidence/484/`.
- **Where:** #473, `src/features/devices/CodeLinkSheet.tsx`, `ApprovalSheet.tsx`, `src/features/onboarding/link/LinkThisDevice.tsx`, `tests/browser/linking.spec.ts`, `evidence/473/`.

### 132. Overlap means group: a group's avatar is two circles
- **Brian's decision, 11 December 2026:** board 7.4.8, option A "Overlap means group" (`u-x-group-rows`). "Only A, not D." Why: "today a group with a photo looks like a person in the chat list unless the filters are used, and a group without a photo shows a generic icon." The rule: "one circle is one person; two overlapping circles are a group."
- **Built:** (#505) one `ChatAvatar` wherever a chat's avatar is drawn: the chat list on phone and computer, the chat header, search, the forward and share pickers, calls. A person is one circle, as before. A group with its own picture shows it as a circle of 44 of the 52 px box at the bottom left, in front of a plain 44 px circle at the top right (`--color-group-back`, the board's `#C9D6C8` in light; `#34463A` in dark, as the dark board was not at hand). A group without a picture shows two member faces of 32 px, top right and bottom left, the front one with a ring in the colour of the row behind it; a face is the member's picture, else their initials in their colour. The faces are the first two members other than the account, in the order MDK lists them; with one other member, that member and the account; the note to self keeps its bookmark, and a group with nobody else its icon. The same proportions at 40 px in the header and 28 px in search.
- **Join order:** MDK records no join time. It lists a group's accounts by their first MLS leaf (`marmot-app` `groups::member_accounts`), which is the order they joined, except that a newcomer may take the empty leaf of somebody who left. Who wrote last plays no part, so the faces stay the same.
- **White Noise:** one circle for every chat: the group's picture, else the group's icon (`WNAvatarPreview.swift`).
- **Design:** the chat lists (`m-chats`, `d-chats`) draw a group in one circle; search (`m-search`) draws 48 px avatars, where the board has 28.
- **Question for Brian:** none.
- **Where:** #505, `src/features/chats/ChatAvatar.tsx`, `groupFaces.ts`, `ChatAvatar.test.tsx`, `evidence/505/`.

### 133. After a key sign-in: a screen that says where the chats are, then a card
- **Built:** (#422, UI spec U34) on the device whose setup just finished after a sign-in with the key, while the profile has an earlier device it can link to, a screen takes the chats' place: "Your chats are on your other device", with "Link this phone" (or "Link this computer") and "I no longer have that device". "Link this phone" opens Link this phone / Link this computer, a join by code (item 131), where the other device approves; it does not hand over the key, which this device already holds. "I no longer have that device" goes on to the chat list; it does not start fresh ("No, start fresh" stays on Linked devices). The screen comes once, after the setup, and not at a later start. Afterwards, while the device is not linked and has that earlier device to link to, the chat list's card "Bring your chats over" (last in #409's order) offers "Link this device" and "Not now", which puts it away until the next start.
- **White Noise:** an alert over the chat list, "Signed in on another device?" with "Link This iPhone" and "Not Now", once after the setup (`ChatsListView.swift`, `LinkThisDeviceCopy.swift`); its link compares MDK's emoji. No card afterwards.
- **Design:** boards 7.3.7 (`u-m-link-after-key`) and 7.3.6 (`u-m-chats-after-key`). The boards were not at hand while building (a claude.ai artifact): layout and wording come from the card's text.
- **Question for Brian:** question 8 of the review, whether the screen should come back at the next start if skipped. Built as the card says: no; the card and Linked devices are the way back.
- **Where:** #422, `src/features/devices/NewDeviceOffer.tsx`, `store.ts` (`bringChatsDue`), `src/features/chats/ChatList.tsx`, `tests/browser/after-key.spec.ts`, `evidence/422/`.
