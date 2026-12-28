# Decisions

What the project owner decided about peoples.chat, and why, from 22 November to 14 December 2026. Compiled on
2026-12-22 from the original product spec, the build agents' notes and task cards, and the owner's messages to them.
Decisions are paraphrased. "Agent" marks a rule an agent set and reported, which the owner did not object to.

How to use it: a later decision replaces an earlier one. Decisions already recorded in another document are linked, and
that document has the detail. Do not reopen a decision here without a new reason; bring genuinely new trade-offs to the
owner. This is a record of what was decided, not of what is built: the code shows that.

## Purpose and principles

From the original spec, v0.2 of 22 November. It is not in the current tree; read it with
`git show 700d481a^1:docs/spec.md`. Its technical plan is partly replaced by the decisions below. Its reasons still hold
unless a later decision says otherwise.

- **Core values:** resilience and sovereignty. Every design choice is tested against them.
- **Internet first, radio as a quiet fallback.** People only keep an app they use daily, and radio contacts only build up
  through daily use.
- **Use what exists:** the Marmot spec, MDK and stock radio firmware before custom parts.
- **Be honest on radio:** show who is reachable and what will not send. Never imply internet-grade security or delivery.
- **Be a good guest:** community meshes are shared, so the app never floods them.
- **Propose upstream:** chat over radio and guardian recovery should become shared Marmot features.
- **One identity for life:** a Nostr key cannot be replaced or revoked. Recovery returns the same key, never a new one, and
  no provider ever holds a whole key.
- **Not goals:** feature parity on radio, a new protocol or relay network, custodial identity.
- The radio message format and guardian recovery both need an independent security review before public release.

## Direction

| Date | Decision | Why |
| --- | --- | --- |
| 1 Dec | Build a new, full-featured messenger by translating the White Noise apps to React, TypeScript and Rust in Tauri, on five platforms, and add radio afterwards. This replaced the proof of concept | Most people will use it as a White Noise alternative; radio is the fallback. The radio libraries were already proven in Tauri |
| 1 Dec | The new app is licensed AGPL-3.0 | White Noise's apps are, and a translation is most likely a derived work. **Open:** an App Store exception from White Noise's owners was suggested and is not recorded as asked for |
| 2 Dec | The app should be as simple as Signal or WhatsApp for ordinary people. White Noise's complexity came along for compatibility and should be hidden or removed | The original design was simple; the inherited functions were not |
| 5 Dec | The new app became `main` (#260) | The proof of concept is only in git history |
| 10 Dec | Radio is a priority, no longer "later" | Replaces the scope answer of 2 December |

### When White Noise and the design disagree

This rule changed twice. `CLAUDE.md` has the current version since 2026-12-22.

1. **1 Dec:** do what White Noise does, and log the difference.
2. **2 Dec (agent):** follow the design, unless White Noise's behaviour is needed to stay compatible with other Marmot
   apps; say why when keeping White Noise's way.
3. **9 Dec:** follow the UI review of 8 December, its design and its wording, unless it contradicts
   [invite-links.md](../invite-links.md), which wins.

The 133 single choices are in [ui-decisions.md](../ui-decisions.md); entries marked "decided" are settled.

## Identity, devices and recovery

| Date | Decision | Why, or where |
| --- | --- | --- |
| 2 Dec | The app never says "account", because an account is something you have with a third party. It says "profile" and "profile key" | Replaces White Noise's "account" in the interface (#411) |
| 2 Dec | Linking a device must work without handling keys, for people who are not technical | |
| 3 Dec | Two-way QR linking, plus importing the key for devices without a camera | [Protocol](../device-linking-protocol.md) |
| 10 Dec | Link by QR code only. No typed codes and no "Do they match?" screen. When the old device shows the code, the pick-a-row picture step stays, as the defence against a photographed code | A Yes/No screen invites habit (#473) |
| 2 Dec | Guardian recovery: study existing open source first, else design our own, written for security reviewers. Recovery over radio matters, but comes after guardians | [Proposal](../recovery-protocol.md), waiting for review (#354) |
| 2 Dec | Verifying a contact in person is dropped for now | |
| 12 Dec | Switching profile must be very easy: the picture on the chat list and a row on the Settings home. Advanced does not belong under Privacy | Overrides the UI review (#529, #530) |

## Chats, groups and media

| Date | Decision | Why, or where |
| --- | --- | --- |
| 2 Dec | No new Marmot protocol features. New event kinds are allowed where needed, such as call signals | |
| 2 Dec | No group permissions: as simple as possible | |
| 2 Dec | Deleting a chat of two removes it from this device only | |
| 2 Dec | Sharing a location only makes sense with maps: open the phone's default maps app, or Google Maps in the browser on a computer | |
| 2 Dec | No GIPHY for now | |
| 6 Dec | No chat folders: they confuse most people. A filter for direct, groups and archived instead | |
| 6 Dec | Sending media feels instant: the message goes to the chat at once with its progress there, the composer is free, and a failure is shown later | [uploads.md](../uploads.md) |
| 6 Dec | Delivery time and radio hops belong in message details, not in the bubble | Not urgent |
| 7 Dec | Shrink videos to 720p at about 2.5 Mbit/s before sending, and refuse those still over 100 MB when they are picked | [uploads.md](../uploads.md) |
| 9 Dec | Note to self is in scope, even where an older MDK does not carry it to linked devices | #389 |
| 11 Dec | One circle is a person, two overlapping circles are a group. Without a group photo, show the first two members other than you, in joining order | #505 |
| 3 Dec | Usage and diagnostics sharing is hidden | The app has nowhere to send it |

## Invite links

Decided on 28 November and 9 December, and recorded in full in [invite-links.md](../invite-links.md) and
[invite-protocol.md](../invite-protocol.md). In short: no server that holds identities, no short links, no handles issued
by the project; the profile link leads to a request, and only a one-time link skips it.

- **9 Dec:** on an iPhone, the person opens the link a second time after installing the app.
- **9 Dec:** the profile page's privacy note says that nothing is logged, and names the Alexandra Institute as operator.
- **2 Dec:** group links come together with invite links. **Open:** whether to bring them into scope now, and five more
  questions in [spike 418](../spikes/418-group-links.md) (#419).

## Radio

| Date | Decision | Why |
| --- | --- | --- |
| 27 Nov | Radio keys are random per member and chat, not derived from the chat's group keys | Decided on #128 |
| 27 Nov | One record holds the mesh type, name, address, radio settings and the app's radio key. The data model supports both MeshCore and Meshtastic | One record is simpler than two message kinds |
| 27 Nov | The record lives in the direct chat's state, not in a message. Each of the two people writes a component of their own | One shared component would lose a record when both write at once. White Noise would show an unknown message kind, and no new kind has to be proposed |
| 27 Nov | Radio details go only to direct contacts, never to groups, even when a member is also a contact. This is a rule, not a first-version limit | Privacy: a radio address can be tied to a person and a place |
| 10 Dec | When pairing, check the radio's settings and offer to change them, using the country's rules first, then what most contacts use, then the community's preset | Settings decide who can hear each other. Nothing changes without a tap. [Presets](../radio-presets.md) |
| 10 Dec | Transmit power is never copied from a contact or a community | Legal limits (agent) |
| 11 Dec | Public radio channels get their own filter, shown only while a radio is connected and never part of All. The app does not change the radio's channels | Replaces "not for now" of 2 December. Channels are public, and say so |

The app sends nothing on the air that the user did not cause: no presence, no receipts, no probing (spec, "Mesh
etiquette"; #52). **Left for later or waiting:** radio in groups, Meshtastic, leaving one contact out of address sharing, and
registering the record with Marmot (#349).

## Calls

The architecture of 3 December and its reasons are in [calls.md](../calls.md).

- **3 Dec:** one-to-one and up to four people in a mesh first. TURN, an "always relay calls" setting and larger groups come
  later.
- **11 Dec:** calls are off by default behind a switch in Settings → Developer, because they are the least tested feature.
  Incoming calls still ring, so a call is not silently lost (#508).

## Notifications and presence

- **1 Dec:** push stays out of the app until there is a push server, so that unused code cannot crash it.
- **7 Dec:** notifications should work as White Noise's do. [push-plan.md](../push-plan.md) is the plan.
- **Open (#357):** are Apple's and Google's push services acceptable as the only outside services? May the MDK
  maintainers be asked for a way to wake a phone for a call? A Firebase project, a host and an Apple entitlement are also
  waiting (#358, #359, #360).
- **Open:** typing, "here now" and receipts. The owner leaned towards iroh and asked for a study of the options; the
  [study](../presence-protocol.md) recommends Nostr's ephemeral events instead. Not decided.

## Outside services

- **2 Dec:** none for now: no push server, TURN, or keyed providers.
- **11 Dec:** GitHub Releases is accepted as the source of desktop updates.
- **Open (#328):** who runs the relays, media server and push server in the long run.

## The core library

The plan, with what was measured and each work package, is [core-split/README.md](../core-split/README.md).

- **28 Dec:** all business logic lives in a Rust library that gets its own repository and that people review. The front
  end holds none: it shows what Rust sends and sends what the user means. Agents work freely there. A reviewed core
  makes fast front-end work safe, and a release that changes only the front end need not wait for the Rust tests.
- **28 Dec:** the split is made inside this repository first, as a Cargo workspace under `core/` with crates named
  `pc-…`. The library moves to `peoples-chat/core` when its interface has stopped changing: until then each move of
  logic out of TypeScript would be two pull requests.
- **28 Dec:** the TypeScript fake back end is replaced by a dev host, the real core behind a WebSocket. The fake copies
  the back end's rules by hand, and every browser test trusts it.
- **28 Dec:** the shell (`src-tauri/`, `plugins/`) is reviewed as the core is, and its rules move into the core.
- **28 Dec:** a person merges every pull request, and reads all of one that changes `core/`, `src-tauri/` or `plugins/`.
  This is kept by hand: no CODEOWNERS file and no rule in GitHub. The factory bot is being retired.
- **28 Dec:** the end-to-end bridge through the app's hidden web view is removed when its scenarios pass on the dev host.
  It would then test only the generated Tauri adapter, which two small tests cover.

## Releases and platforms

- **1 Dec:** npm and node only, no other package manager or runtime.
- **1 Dec:** debug builds on a computer keep secrets in files and never use the keychain, which asked for a password after
  every rebuild. [development.md](../development.md)
- **4 Dec:** Danish is one of the app's languages. The app id is `dk.alexandra.peoples.chat` on every platform.
- **9 Dec:** every build that reaches a tester gets a new version number.
- **9 Dec:** after the move to MDK 0.22, testers' data cannot go back to an older build. Accepted.
- **11 Dec:** full builds run only for version tags or by hand, not on every push.
- **27 Dec:** a pull request that only releases (the version as `npm run version` writes it, the release notes and the
  changelog) gets the short verify, as a root document does: waiting an hour for the build held up every release.
- **11 Dec:** updates: eight answers in [updates-plan.md](../updates-plan.md), section 11. Desktop checks are on by default
  with a switch, Windows stays unsigned for now, and an old version is warned but never blocked from sending.
- **Open:** the updater and release-announcement keys (#511) and the certificate for the macOS download (#512).

## Other open decisions

- Keep the profile key and the backup words as one file or two things. The agents recommend two, because Marmot forbids
  storing the words (#434).
- Whether message backups are in scope, and where they are stored. [backups-plan.md](../backups-plan.md)
- Which missing pieces to ask the Marmot and MDK maintainers for (#407, #345).
- Four limits of one-time invites. [invite-protocol.md](../invite-protocol.md), section 8.
- Which video codecs and which STUN server calls use. [calls.md](../calls.md), "Open questions for Brian".

## Not in this repository

The UI review of 8 December and its plan, which the cards cite as `docs/ui-review/`, and the design canvas.
