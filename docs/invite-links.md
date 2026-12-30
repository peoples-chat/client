# Invite links on `on.peoples.chat`: decisions, what is built, what is open (#1111)

The plan for sharing a person by link and QR code on `https://on.peoples.chat/`, brought into this repository and
updated to the app as it is on 8 December 2026, and to Brian's answers of 9 December 2026 (#390). It is a plan: nothing
here is built by this document. How a one-time invite link works is in [invite-protocol.md](invite-protocol.md).

**In short**

- **Decided (Brian, 28 November 2026):** links and one QR code on `https://on.peoples.chat/npub1…`. With the app, the
  link opens the person's profile with "Add to contacts" and "Message". Without it, a web page with the photo, name and
  key, "Get peoples.chat", "Open in White Noise" and "Open in Nostr". No server that holds identities, no short links,
  no handles issued by the project, and White Noise's relays so that White Noise finds our users.
- **Decided (Brian, 9 December 2026):** the page lives in a repository of its own. Two links: the profile link, which
  leads to a request, and a one-time invite link, the same with `#<token>`, which is the only link that skips the request
  ([invite-protocol.md](invite-protocol.md)). A handle in the link is a spike. The code need not scan in White Noise:
  the page's "Open in White Noise" button is enough.
- **Built in the app:** it reads `on.peoples.chat` links, `marmot://`, `peopleschat://` and `nostr:` links, scanned
  codes and pasted keys; opens a person's profile from them; adds contacts without a chat; resolves `name@domain`; and
  uses White Noise's relays with `relay.peoples.chat` added.
- **Shared since #1114:** the app's QR code, Share and Copy carry the web link `https://on.peoples.chat/<npub>`, as
  decision 3 asks, and no longer White Noise's `marmot://profile/<npub>`.
- **Not built:** anything on `on.peoples.chat` itself. Until the domain serves the page, the web link reaches nothing
  for someone without the app. The page, app and universal links, and the privacy note wait for it.
- **Where the page lives:** a repository of its own (Brian, 9 December 2026), no longer the website repository
  (`peoples-chat-www`) that spike #177 recommended. Where it runs is the 28 November order: a standalone Bunny edge
  script once a ten-minute test on Bunny passes, otherwise a Hetzner VPS. Brian provides the repository, the DNS record
  and the Bunny account.

## Sources

| What | Where |
| --- | --- |
| The research and Brian's decisions | `docs/spikes/155-invite-links.md` at commit `8a3379f6` ("Record the invite-link decisions in the #155 spike (#162) (#170)"), in the old app's history. Brian's answers are the comments on GitHub issue #162 of 28 November 2026, linked from that file |
| The Bunny spike | `docs/spikes/177-bunny-page.md` and the proof script `docs/spikes/177-bunny-page/profile-page.ts`, at commit `c37572e0` ("Spike #177: can a Bunny script render the profile page? (#180)") |
| The task list | The parent card, GitHub issue #178 (https://github.com/peoples-chat/client/issues/178) |
| The website | `peoples-chat-www` at `8e1ea4c7f71dbb28bbca31ca5c6f78c1917492ec` (24 November 2026), the commit both spikes read. It has one edge script, `ops/edge/signup.ts`, and no profile page or `.well-known` files |
| The app | This repository at `5bbc94ec` (8 December 2026). Paths below are relative to it |
| White Noise | `~/factory/repos/marmot-protocol/whitenoise-*`, as named in each translated file's header |

Read the old spikes with `git show 8a3379f6:docs/spikes/155-invite-links.md` and
`git show c37572e0:docs/spikes/177-bunny-page.md` in a checkout that has the old history. The research in #155 was
written before the decisions and describes a links service with short links and handles, which was not chosen: where it
differs from the decisions, the decisions win.

## Brian's decisions

Copied word for word from the "Decisions" section of `docs/spikes/155-invite-links.md` at `8a3379f6`. Text in
quotation marks is Brian's own wording; the rest is that spike's record of Brian's answer.

Brian answered the ten questions on 28 November 2026 in
[#162](https://github.com/peoples-chat/client/issues/162). Some points stayed open, and Brian then asked for
[suggestions](https://github.com/peoples-chat/client/issues/162#issuecomment-7244630920).

- **Brian** marks what Brian answered.
- **Recommendation** marks a point Brian left unanswered, which the issue says means "take the recommendation".
- **Suggested** marks a proposal made while writing this section. Brian has not said it. Merging this document accepts
  it; to change one, say so on the pull request.

| Question | Decision | Comment (28 November 2026) |
| --- | --- | --- |
| **1. Domain** | **Brian:** `on.peoples.chat` | [answer 1](https://github.com/peoples-chat/client/issues/162#issuecomment-7238983481) |
| **2. A service that holds identities** | **Brian:** no. "We should not rely on persistent servers beyond relays", and interoperate with White Noise and other Marmot apps as closely as possible. So there is no links service and no registry, and "who runs it" falls away | [answers 2 and 4](https://github.com/peoples-chat/client/issues/162#issuecomment-7238979292) |
| **3. QR code** | **Brian:** one code, the web link `https://on.peoples.chat/npub1…`, and no second code for White Noise. With the app, the link opens the person's profile with "Add to contacts" and "Message". Without it, the browser shows the profile page with a button to get peoples.chat, "Open in White Noise" and an easy copy of the identifier | [answer 3](https://github.com/peoples-chat/client/issues/162#issuecomment-7236811512) |
| **4. Short links** | **Brian:** "Short keys are probably a bad idea". None are made | [answers 2 and 4](https://github.com/peoples-chat/client/issues/162#issuecomment-7238979292) |
| **5. Handles** | **Brian:** no handles that the project issues. A profile has its name and public key, and may have a verified Nostr address and a free-form short name of at least 4 characters. The short name is not validated, unless it is an email address: then it is validated by a link sent to it. These are meant for looking people up. Brian doubted that a 90-day wait or taking a name back can be enforced: **Suggested:** drop both, since short names are not unique | [answers 2 and 4](https://github.com/peoples-chat/client/issues/162#issuecomment-7238979292), [answer 5](https://github.com/peoples-chat/client/issues/162#issuecomment-7239025896) |
| **6. The page** | **Brian:** a page nice enough to want to identify with, ideally customisable, with no persistent servers besides relays. It has the photo, name, npub, "Open in Nostr" with room for more apps, and a button to get peoples.chat. **Recommendation:** also the about text, and search engines don't index it | [answer 6](https://github.com/peoples-chat/client/issues/162#issuecomment-7239143589) |
| **7. Group links** | **Brian:** the page shows nothing that isn't public, so not a group's name or picture. **Recommendation:** the admin's app adds the person by itself | [answer 7](https://github.com/peoples-chat/client/issues/162#issuecomment-7239150858) |
| **8. White Noise** | **Brian:** the same relays as White Noise, and the same account relays and inbox relays, so that White Noise finds our users. Said for [#90](https://github.com/peoples-chat/client/issues/90#issuecomment-7211680932) on 27 November too: with our own relay added to the lists, and the interface explaining the difference. This settles the choice in #76. **Recommendation:** ask White Noise to read profile links on our host | [answer 8](https://github.com/peoples-chat/client/issues/162#issuecomment-7239168211) |
| **9. Where the code lives** | **Brian:** ideally Bunny scripting, in the website repository. Otherwise a repository of its own, TypeScript and React, on a Hetzner VPS | [answer 9](https://github.com/peoples-chat/client/issues/162#issuecomment-7239202985) |
| **10. Legal review** | **Brian:** Brian reviews | [answer 10](https://github.com/peoples-chat/client/issues/162#issuecomment-7239206911) |

### The suggestions for the open points

Also copied word for word from that section, without its links to the spike's own headings. Brian has not answered
them; they were accepted when the spike merged.

- **Where the page runs.** A Bunny script, if task 22 shows that it can read relays. Otherwise Brian's second choice,
  the Hetzner VPS. Either way it renders pages, keeps them in memory for some minutes and stores nothing, so it is not a
  server that anyone's data depends on. Key links and QR codes keep working in the app when it is down.
- **Email short names.** One more Bunny script with a mail provider, and no database. The link in the email carries
  what it needs, signed by the script. On the click, the script signs a statement that this key controls this address,
  and publishes it to relays. The app and the page show an email short name only with that statement. The app says
  before sending that the address becomes public. The script and the mail provider see the address in passing. This is
  untested, and other apps won't read the statement: task 23 settles the format.
- **Finding people by name or short name.** First by link, QR code, npub and verified Nostr address (`name@domain`).
  Then a spike on searching relays (NIP-50), which no source read here confirms for our relays (task 24).
- **Customising the page.** The user's choices as a signed event on relays and the images on a Blossom server, which
  the page reads. No server of ours stores them. Untested, and after the first page (task 26).
- **"Add to contacts" and "Message".** "Add to contacts" saves the person on the device without starting a chat, and
  publishes no list. "Message" opens the chat, or starts it. The app has no contact without a chat today (task 27).
- **Group links.** `https://on.peoples.chat/npub1…#<token>` with the admin's key, so that no record is needed. The page
  shows the admin's public profile, and the token never reaches it (task 19).

The task numbers are those of the follow-up table in the #155 spike; GitHub issue #178 (https://github.com/peoples-chat/client/issues/178) lists them.

### Brian's answers of 9 December 2026

Brian answered again on 9 December 2026, for the UI spec's first cards (parent #389, this card #390). Where an answer
differs from a decision of 28 November above, the newer answer wins; the older text stays as it was written.

| Point | Answer (9 December 2026) | What it changes |
| --- | --- | --- |
| **The page's code** | The page lives in a repository of its own | Decision 9's "in the website repository" and spike #177's recommendation. The host is not part of the answer, so decision 9's order still says where it runs: a Bunny script, otherwise the Hetzner VPS |
| **Which link skips the request** | Only a one-time link skips the request | The profile link `https://on.peoples.chat/<npub>` never ends, anyone can use it, and it leads to a request. The invite link is the same with `#<token>`: one person, once, 7 days, can be turned off, and it skips the request. The token and how it travels are in [invite-protocol.md](invite-protocol.md). The personal invitations of the old app's #95 come back in that form |
| **A handle in the link** | A spike | `https://on.peoples.chat/<handle>` is not built until a spike says how a handle is found without a server that holds identities (decision 2) |
| **White Noise and the code** | The code need not scan in White Noise; the page's button is enough | White Noise's scanner reads only its own forms. Someone with White Noise opens the link in a browser and taps "Open in White Noise" on the page. Asking White Noise to read our links (decision 8's recommendation, task 18) is no longer needed |

## What the app does today

The app was rebuilt from White Noise after the spikes, so the old app's work on #173 to #176 and #186 to #189 does not
carry over as code. This is what the current app has, by part of the plan.

### Links it reads: `src/features/lock/links.ts`

- `parseLink` takes a link, a scanned code or a pasted text, all untrusted, of at most 4096 bytes, and returns a
  profile, a chat, a malformed chat or nothing.
- **Read:** `https://on.peoples.chat/npub1…` and `/nprofile1…` with nothing after the key; `marmot://profile/<key>`,
  `marmot://<key>` and `marmot://chat/<group id hex>` (White Noise's forms); the same with `peopleschat://`;
  `nostr:npub1…` and `nostr:nprofile1…`; a bare key. An `nprofile`'s relay hints are dropped: the app looks the person
  up on its own relays.
- **The invite's token (#392):** an `on.peoples.chat` link whose `#` part is exactly 22 characters of base64url carries
  it as `token`; anything else after the `#` is ignored, and the link is the profile's. Only the web link carries one.
  An opened link's invite is read with `inviteOf` (#398; see [Invitations](#invitations)).
- Tests: `src/features/lock/links.test.ts`, after White Noise's `ChatLinkTest.kt` and `DeepLinkTests.swift`.

### Links that open the app

- **Phones:** the schemes `peopleschat`, `marmot` and `nostr` (`src-tauri/gen/android/app/src/main/AndroidManifest.xml`,
  `src-tauri/gen/apple/peoples-chat_iOS/Info.plist`). Android also has a verified `https` App Link filter for
  `on.peoples.chat` (`android:autoVerify="true"`, paths `/npub1…` and `/nprofile1…`, added in #257), which only
  verifies once `assetlinks.json` is served from the domain. iOS has the `applinks:on.peoples.chat` entitlement
  (`src-tauri/gen/apple/project.yml`, #371), which needs the `apple-app-site-association` file on the domain and a
  build signed with the team of the app id that file names. Either way the system hands the whole link, the part
  after `#` included, to `RunEvent::Opened`, also at a cold start; `link_of` in `src-tauri/src/plugins/phone.rs` keeps
  it for the page.
- **Computers:** the schemes `peopleschat` and `marmot` (`src-tauri/tauri.conf.json`, `core/crates/rules/src/links.rs`),
  through the deep-link and single-instance plugins.
- **What a link opens:** `src/features/lock/OpenedLinks.tsx`, after White Noise's `InboundLinkEffect.kt` and
  `AppState+Routing.swift`. It waits until someone is signed in and the app is unlocked. A link with an invite starts
  the chat with its person, sends the token there and opens the chat (`src/features/people/joinInvite.ts`, #392); when
  the chat cannot be started, or the invite is the account's own, the profile opens. A profile link opens the
  person's profile sheet (`src/features/profile/ProfileSheet.tsx`) with Message and Follow, which the chat's details
  call "Add to contacts". A chat link opens the chat on the account that has it, or asks which account.

### Sharing: `src/features/profile/`

- `profileLink` in `rules.ts` makes `https://on.peoples.chat/<npub>` (#1114), the web link of decision 3, where White
  Noise's `ShareAndConnectView.swift` makes `marmot://profile/<npub>`.
- "Add someone who is here" (`AddSomeoneHere.tsx`, #392) has the tabs "My code" and "Scan" (the second on a phone).
  Opened from the first steps that sign-up ends on and from New chat, its code holds a one-time invite link, renewed as
  soon as someone joined with it, with "Turn off link" under it. As "Your code", on the profile and in the settings, it
  holds the profile link, which is kept and passed on, as does the picture of the code. `share.ts` sends a link and that
  picture to the system's share sheet, or the clipboard. `ShareContact.tsx` does the same for someone else's profile
  (#1007).
- New chat offers "Share my invite link" on a phone and "Copy my invite link" on a computer, and "Invite to
  peoples.chat" sends "Let's chat on peoples.chat — private, secure messaging. Get it and share your profile QR with
  me." (`src/features/people/NewChat.tsx`, `src/i18n/en/people.ts`; `docs/ui-decisions.md` 48 and 49).
- **So everything shares `https://on.peoples.chat/…`.** Until the domain answers, the link reaches nothing for someone
  without the app, and White Noise's scanner does not read it. Brian accepts that (9 December 2026): the page's "Open in
  White Noise" button is enough.

### Scanning: `src/features/lock/scanner/`

- `Scanner.tsx` and `reader.ts`, after White Noise's `ShareAndConnectView.swift` (Connect) and `QRScannerView.swift`,
  take any code that `scannedPerson` reads as a person: the web link, White Noise's link, `nostr:` and a bare key.
  Chat codes are refused. The profile opens over the camera; a code with an invite starts the chat and opens it (#392).
- So the app scans the code it shows.

### Invitations

- The app has no personal invitation links (the old `…#<token>` of #95 and #188) and no group links. "Invitations" in
  the app are MLS welcomes to a group (`src/features/groups/requests/Invitation.tsx`), as in White Noise.
- One-time invite links are written down in `docs/invite-protocol.md` (#390), before any code, after Brian's answer of
  9 December 2026. The cards after #390 under #389 build them.
- **Opening one** (#398): with a profile, the link opens the chat with the inviter at once and sends the token there
  (`src/features/lock/OpenedLinks.tsx`, `src/features/invites/invited.ts`). Before there is a profile it is kept in the
  sign-up draft, and onboarding opens at the inviter's welcome (`src/features/onboarding/InvitedHeader.tsx`) in place of
  Welcome; after the name, the chat.
- Group links are proposed by the group-link spike (task 19, #418) in
  [spikes/418-group-links.md](spikes/418-group-links.md) and [invite-protocol.md](invite-protocol.md), section 11, and
  wait for Brian's answers there. Not built.

### Contacts without a chat

- "Contacts" are the people the account follows, as in White Noise: the core's `contacts`
  (`core/crates/domain/src/chats/people/directory.rs`) lists followed people with no chat too; `FollowRow` in `src/features/profile/ProfileSheet.tsx` adds and removes them.
- **This differs from the suggestion above.** The suggestion says "Add to contacts" publishes no list. White Noise's
  follows are a published list, and the app says so under the row: "Others can see your contacts."
  (`src/i18n/en/chatDetails.ts`). The app follows White Noise here.

### Names and relays

- `name@domain` (NIP-05) of any domain: the search field of New chat finds a person by it
  (`src/features/people/usePeople.ts`), and a profile shows a verified address (`src/features/profile/useProfile.ts`).
  The own profile can set one (`OwnProfilePage.tsx`). Task 1 is covered; the free-form short name of task 13 is not.
- White Noise's account relays and inbox relays with `wss://relay.peoples.chat` added, as decision 8 asks:
  `ACCOUNT_RELAYS` and `INBOX_RELAYS` in `core/crates/marmot/src/runtime/deployment.rs`.

## What is still open

| Part | State | Needs |
| --- | --- | --- |
| **Hosting for `on.peoples.chat`** (task 2) | Nothing. The website has no `/i`, no profile page and no `.well-known` files | The test on Bunny, then a standalone script with its pull zone, the hostname, access log off, and a deploy script. Brian: the DNS record and the Bunny account |
| **The profile page** (task 3) | A proof script only, never run on Bunny (#177) | `/npub1…` and `/nprofile1…`: photo (served from the same host), name, about text, npub with Copy; Open Graph tags; `noindex`; plain-text profile fields; signature checks; "Open in peoples.chat", "Get peoples.chat", "Open in White Noise" (`marmot://profile/<npub>`), "Open in Nostr" with room for more apps |
| **The QR code and shared link with the web link** (task 7) | Done in #1114: `profileLink` in `src/features/profile/rules.ts` makes `https://on.peoples.chat/<npub>`, and the app reads it back | Nothing in the app. A camera without the app reaches the profile once the page is live. This departs from White Noise, whose scanner reads only its own forms |
| **App and universal links** (tasks 5 and 14) | Android: the `https` intent filter for `on.peoples.chat` with `autoVerify` exists (`src-tauri/gen/android/app/src/main/AndroidManifest.xml`), unverified until the domain serves `assetlinks.json`. iOS: the `applinks:on.peoples.chat` entitlement (#371). Both `.well-known` files are live on the domain (Brian, 9 December 2026) | Android: a build signed with the certificate that `assetlinks.json` names. iOS: the App ID with Associated Domains, and a build signed with a provisioning profile that has it. Then a check on a phone that a link opens the app and the part after `#` arrives |
| **The privacy note** (task 16) | None for the page | What the page sees: the visitor's network address and which key was looked at, in passing; it stores nothing. Who to contact for a report. Brian reviews (decision 10) |
| **The spec's services list** (task 17) | | The profile page added as a service that holds no identities |
| **One-time invite links** (#389) | Written down in `docs/invite-protocol.md` (#390). Built: the back end (#391), sharing (#393), somebody joining (#394), opening a link and the invited person's first launch (#398) | The other cards under #389 |
| **A handle in the link** | Not started | A spike (Brian, 9 December 2026) |
| **Later** | | Names on the profile (13), email short names (23, 25), search by name (24), customising the page (26), group links (19), links that survive an install on Android (20), the macOS app and universal links (15). Writing to White Noise about our links (18) is dropped: the page's button is enough (Brian, 9 December 2026) |

## Where the page's code should live

**In a repository of its own** (Brian, 9 December 2026), not the website repository, `peoples-chat-www`, where
decision 9 and spike #177 first put it beside the sign-up script (`ops/edge/signup.ts`, `ops/bin/signup-deploy`). The
new repository holds the page's script and its deploy script, after the sign-up script's pattern. Its name is Brian's
to choose.

**Where it runs** is not part of the 9 December answer, so decision 9's order stands: first a
standalone Bunny edge script, as spike #177 found:

- A standalone script is the origin of its own pull zone, so a page is rendered once per point of presence and cache
  period, and the pull zone takes the custom hostname `on.peoples.chat`.
- Its limits (30 s of CPU, 128 MB, 50 subrequests) are far from what a page needs: 5 to 8 relay connections and one
  photo. The proof took 0.4 to 0.5 s for an uncached page from Denmark. The cost is Bunny's $0.22 monthly minimum.
- The same script answers `/.well-known/assetlinks.json` and `/.well-known/apple-app-site-association`.
- **The one thing not known:** whether a Bunny script can open a WebSocket out to a relay. Bunny documents only
  WebSockets into a script; it documents outbound `node:tls`, over which a small WebSocket client works. The test on
  Bunny settles it in one request: paste the proof script into a new standalone script and open
  `https://<zone>.b-cdn.net/npub1…`.
- **If that fails both ways:** Brian's second choice, TypeScript and React on a Hetzner VPS, from the same repository
  of its own. The proof's `handle(req: Request): Promise<Response>` runs under Deno or Node there almost unchanged.

**Not this repository.** The page is a web page on another host, deployed from its own repository with Bunny
credentials, and none of it runs in the app. The page never sees an invite link's token: it is after the `#`, which
browsers don't send ([invite-protocol.md](invite-protocol.md)). What this repository changes is the app's side:
`profileLink`, the iOS `applinks:` entitlement, and tests for them. The Android `https` filter is already in place.

## What Brian must provide

1. **The Bunny account** for the test on Bunny and the script: access to create a standalone script and its pull zone,
   and a deploy key if deploying from GitHub.
2. **DNS:** a `CNAME` from `on.peoples.chat` to the pull zone's `b-cdn.net` name.
3. **The Android signing certificate's SHA-256** (`ANDROID_CERT_SHA256`), from the Play Console once the app uses Play
   App Signing.
4. **The Apple team ID** (`APPLE_TEAM_ID`) and the associated-domains capability on the app's identifier (#61).
5. **The privacy note's review** (decision 10).
6. **The page's repository** (9 December 2026): its name and where it is hosted, with access for the deploy.

Leave to write to White Noise about reading our links (task 18) is no longer needed: the page's button is enough
(Brian, 9 December 2026).
