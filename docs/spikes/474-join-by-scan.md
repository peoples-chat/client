# Spike #474: after a key sign-in, join the device group by a scan

How does a device that signed in with the profile key join the profile's device group by scanning a QR code, with no
"Do they match? Yes / No" screen? Brian decided on 10 December 2026 that linking is by QR code only. No app code ships
from this card. It extends [`docs/device-linking-protocol.md`](../device-linking-protocol.md); section numbers below
("6.7", "section 8") are that document's.

**In short**

- **Yes, the key sign-in path can reuse flows A and B.** The two devices open the same scanned channel, and MDK's seven
  emoji are compared over it exactly as in 6.7 step 4. That code exists and is tested; what is new is a session in
  which the new device says "I already have the key" and the old device sends none.
- **The old device then releases nothing secret.** It sends the profile's public key and its own device slot, so the
  new device can tell a different profile from a failure, and its side of the comparison. The profile key is not
  read, so the profile is not marked as having had its key revealed, and a profile that signs with a remote signer can
  link this way too.
- **Nothing in MDK has to change for two devices.** With three or more there is one real gap: every linked device
  answers a request by itself, the new device takes the first answer, and only the device that scanned can compare.
  Today the app falls back to the emoji screen there; without that screen it has to ask again, and can fail. The clean
  fix is a small host option in MDK (below).
- **A QR code that carries MDK's pairing values instead does not work.** One scan authenticates one direction only,
  MDK's own confirmations cannot carry the result back past someone who holds the key, and marmot-app shows the app
  none of the values but the emoji and the new device's slot.
- **What the scan adds:** a request can no longer be approved by a tap. Today anyone who holds the profile key can
  put "They match. Link it" in front of the user at any time. After this, the old device links only inside a session
  the user started by pointing a camera at a screen.
- **Recommendation:** build it as four cards (sizes at the end), and ask upstream for the host option.

## Sources

| What | Where |
| --- | --- |
| The card | `.factory/issue.md` (#474) |
| The handover and its device-group step | [`docs/device-linking-protocol.md`](../device-linking-protocol.md) 6.1 to 6.7, 6.10 to 6.12, sections 5 and 8 |
| The step as built | `src-tauri/src/linking/device.rs`: `target_link` (961-1030), `source_link` (1290-1381), `emoji_numbers` (1088-1100); the tag in `core/crates/linking/src/schedule.rs` (`bind_tag`, 213) |
| The emoji screens today | `src/features/devices/NewDeviceLinkSheet.tsx`, `ApprovalSheet.tsx`, `NewDeviceOffer.tsx` (from White Noise iOS `Devices/NewDeviceLinkView.swift`, `Devices/DeviceLinkApprovalView.swift`, `Chats/ChatsListView.swift`) |
| MDK's pairing | MDK v0.22.0 (tag `v0.22.0`, `6ef5a34`, the version in `src-tauri/Cargo.lock`): `crates/marmot-pairing/` (`README.md`, `src/sas.rs`, `src/new_device.rs`, `src/existing_device.rs`, `src/session.rs`, `src/code.rs`, `src/message.rs`) |
| What the app sees of it | MDK v0.22.0 `crates/marmot-app/src/client/device_pairing.rs` and `device_pairing/live.rs` |
| Its transport | MDK v0.22.0 `crates/transport-nostr-adapter/src/pairing.rs` |
| The spec | `marmot/features/device-pairing.md` at marmot `487afcd` (9 December 2026) |
| Upstream's own QR sketch | MDK v0.22.0 `docs/explorations-of-multi-device.md:72-79`, "exploratory and non-normative" |

All MDK line numbers are in the v0.22.0 checkout. `~/factory/repos/marmot-protocol/mdk` is at `37f31a67`
(`0.23.0-dev`) and was not used for them.

## 1. What MDK's pairing is, and what the app can reach

**The exchange** (`marmot-pairing/README.md:22-31`): the new device sends a Request that names its KeyPackage and
commits to a fresh X25519 key; an old device sends an Answer with its own key; the new device sends a Reveal; both
derive seven emoji; the old device confirms first, the new device second.

- The emoji are six HKDF bytes over the X25519 secret. Their input names the session, the account, the new device's
  `KeyPackageRef`, both keys and the answering device's slot (`sas.rs:249-263`); the first 42 bits are seven indexes
  into Matrix's table (`code.rs:31-37`).
- The commitment fixes the new device's key before any answer (`sas.rs:223-232`), and the old device checks the
  revealed key against it (`existing_device.rs:381-383`).
- Both confirmations are HMACs under keys from the same X25519 secret (`sas.rs:187-205`, `281-291`). The old
  device's covers the device group's id and its own leaf's signature key; the new device's covers its `KeyPackageRef`.
- The new device joins only by a Welcome into that group from that leaf (`session.rs:33-36`, `56-62`).

**Who can take part.** The messages are gift wraps from the account to itself. "Every device of the account can open
it; nobody else can… Holding the account key proves only that a message came from the account. It never authenticates
a device" (`transport-nostr-adapter/src/pairing.rs:6-10`). So whoever holds the profile key can send a Request or an
Answer. The spec says the same and names the gap this card is about: "Nothing catches a user who confirms without
comparing" (`device-pairing.md:345`, at `487afcd`).

**What the app is shown and can do.** This limits every design below.

| | In marmot-app v0.22.0 |
| --- | --- |
| The new device sees | `WaitingForAnswer`, `Comparing { code }`, `WaitingForOtherDevice`, `Joining`, `Linked`, `Ended` (`client/device_pairing.rs:40-59`). A code is seven `{ emoji, description }` (`:31-36`): no numbers, no bytes |
| An old device sees | Per request: an opaque `prompt_id` ("Never a pairing session id"), the **new device's** slot, the time, and a state with the same emoji (`:88-98`, `live.rs:2302-2314`) |
| Not shown to the app | The session id, the commitment, both X25519 keys, the `KeyPackageRef`, which device answered, the device group's id and the leaf's signature key. They are in private fields of `live.rs` |
| When an old device answers | By itself, as soon as it has found and checked the KeyPackage: `check_prompts` answers "the requests this device has not answered" on every delivery and tick (`live.rs:972-998`, `1169-1179`). The app cannot hold an answer back or choose who answers |
| Which answer counts | The first: the new device "takes the first valid answer" (`new_device.rs:23`, `261-289`), and every other device ends its session as `AnsweredElsewhere` (`existing_device.rs:374-376`) |
| What the app decides | `DeviceLinkOp::ConfirmMatch` on the new device and `DeviceLinkOp::Link { prompt_id, choices }` on the old one (`client/device_pairing.rs:266-284`). MDK cannot know whether anyone compared anything: the app may call them for the user, as 6.7 step 4 does |

## 2. Question 1: can the key sign-in path reuse flow A or B?

Yes. The handover has two halves, and only the first needs a key to move:

1. the scanned channel (6.1 to 6.4), which tells each device who is at the other end;
2. what is sent through it: the key (6.5, S2), then the comparison of MDK's emoji (6.7, S4).

A device that already holds the key needs the channel and the comparison, not S2.

### The session ("join")

Roles as in section 6: the **Target** is the new device, signed in with the key and set up, not in the device group.
The **Source** is a linked device, or the profile's only other device.

| Step | Flow A (the new device shows) | Flow B (the old device shows) |
| --- | --- | --- |
| Code, scan, handshake | 6.2 unchanged: A1, A2 | 6.3 unchanged: B1 to B5, then the three emoji and the rows of 6.4 |
| Hello | The Target sends **S6** in place of S1: S1's fields, and the public key of the profile it is signed in to | The same |
| Same profile? | The Source compares that key with its open profile. Different: S5 "other profile", and both screens say so | The same |
| Approval | 6.6 unchanged: "Link this device to Anna's profile?", Link or Cancel, the device's authentication | 6.4 and 6.6 unchanged: the right row, then the device's authentication |
| Go | The Source sends **S7** in place of S2: the profile's public key and its own slot. **No key** | The same |
| Request | The Target checks the key in S7 against its own, then calls `startDeviceLink` | The same |
| Comparison | 6.7 step 4 unchanged: S4 from the Target, the Source finds the request whose emoji and slot it vouches for, S4 back, `linkDevice` on the Source, `confirmDeviceLinkMatch` on the Target | The same |
| End | Linked, or one of the ends below. Never the emoji screen | The same |

Points of the design:

- **No new purpose, no change to the code or the handshake.** The frame's type is in the associated data of every
  sealed frame (6.5), so S6 cannot be read as S1 nor S7 as S2. Sending less through a channel that passed the same
  checks needs no separation. A purpose of its own would have to be known before the handshake (a flag in flow A's
  code, a second type of B1 in flow B), for no gain. Proposed types: S6 `0x26`, S7 `0x27`; S5 reasons 8 "other
  profile" and 9 "answered elsewhere".
- **The request is made after the approval.** Today a device that signed in with the key asks at once and the request
  waits ten minutes for someone to answer (`session.rs:9`). In a join the Target asks only once the Source said go, so
  no request is live outside a session the user started on both devices. A request the Target still has from before is
  cancelled first.
- **The same-profile check is for the words, not for safety.** MDK's emoji already name the account
  (`sas.rs:257`), and a device of another profile cannot read the request at all.
- **Remote-signer profiles.** Nothing is read from the key store, so both devices may sign elsewhere. Flow B today
  shows no code for such a profile (6.12); it would show one, and refuse only a Target that sends S1 and so asks for
  the key.
- **An older version** of the app on the Source does not know S6 (`frame.rs:394` refuses an unknown type), so no
  link is made with it. Card 1 has to test how that session ends on both sides, and the words for that end should say
  to update the other device.

### What the old device releases

| Sent by the Source | Secret? |
| --- | --- |
| S7: the profile's public key, the Source's slot | No. The Target has the first; the second is in the Source's published KeyPackage |
| S4: `HMAC(k_bind, role ‖ seven emoji numbers ‖ the new device's slot)` | No. A tag under a key of this session |
| By MDK, as in every link: its Confirm (the device group's id, its leaf's signature key), then the Welcome, the chats and, if chosen, the history | This is what the link is for. It goes only to the `KeyPackageRef` the compared emoji cover |

The profile key is never read (`reveal_nsec`, 6.11), so nothing is logged as a reveal and the key is not marked as
handled insecurely.

### The ends, with no emoji screen

6.7 step 5 falls back to the user's comparison when the devices could not compare. With Brian's decision that step is
gone, for a join and for flows A and B alike. What replaces it:

| What happened | How it shows | What the devices do |
| --- | --- | --- |
| Another linked device answered first | On the Source, the request for that slot ends `AnsweredElsewhere` or `AddedElsewhere` (`client/device_pairing.rs:74-75`, `131-136`) | The Source sends S5 "answered elsewhere". The Target cancels its request and asks again, at most three times in one session; the channel stays open. Then: "Another of your devices answered. Close peoples.chat on your other devices and try again." Each answered request counts towards the ten an hour of the device that answered (`session.rs:19-24`) |
| The emoji differ, or no request for that slot within thirty seconds | No request verifies the Target's S4 | S5 "not matched". The Target cancels its request. Both say the devices could not be checked and nothing was linked; if it repeats, someone else may hold the profile key (today's `end-verification-failed`) |
| Two requests live at once | `CompetingRequests` on the Source | The same end. MDK links none while two are live (`existing_device.rs:37-39`) |
| MDK refuses (20 devices, the device cannot join) | The request's state | MDK's reason, as today |

## 3. Question 2: could the code carry MDK's pairing values instead?

The card asks what the code would have to carry if the channel could not be reused. It can be reused, but the answer
matters for why: nothing the code can carry makes one scan enough, and the app cannot reach the values anyway.

A scan is a one-way channel: the scanner learns something authentic about the screen in front of it; the screen learns
nothing about the scanner (4.2). The attacker to keep in mind holds the profile key, so they can read and send every
pairing message, answer first, and compute the confirmations of any session they are in.

| The code carries | Who shows, who scans | What the scan proves | Where it fails |
| --- | --- | --- | --- |
| The seven emoji (the SAS) | New shows, old scans | To the old device: its emoji are those of the device in front of it. It may confirm | The new device must then confirm on the old device's Confirm alone. Someone with the key who answered first sends a Confirm that verifies (they share that session's secret, `new_device.rs:305-313`) and names their own group. The new device joins it |
| The seven emoji | Old shows, new scans | To the new device: the same | The old device must confirm first (`existing_device.rs:413-419`) without knowing whether the scanner matched. Someone with the key who made the request sends the second Confirm, and the old device adds their KeyPackage. This is the worst case |
| The request's commitment, or the `KeyPackageRef` | New shows, old scans | To the old device: which request, and which KeyPackage, belong to the device in front of it. That is all it needs: it adds exactly that `KeyPackageRef` (`session.rs:33-36`), and the revealed key is checked against the commitment | The app is shown neither value. And the new device still knows nothing about who answered |
| The device group's id and the old leaf's signature key | Old shows, new scans | To the new device: which Confirm and Welcome to accept | The app is shown neither, and has no way to tell MDK what to expect. The old device knows nothing about the scanner |

So without changing MDK:

- **One scan of pairing values protects one side.** Both sides would need two scans (rows 3 and 4 together) and two
  values MDK does not show the app.
- **MDK's confirmations cannot carry "the scan matched" back.** They are keyed by the session's X25519 secret, which
  an attacker in the session holds. And the app can put nothing into a pairing message: keys and contents are made
  inside `marmot-pairing` (`new_device.rs:99-108`, `existing_device.rs:294-301`).
- **The result has to come back over a channel the scan itself keyed.** That is a fresh public key and a secret in the
  code, and messages of the app's own: the handover channel of 6.1. The code of 6.1 already carries exactly what is
  needed, and the seven emoji, which the app can read, are compared through it.

Upstream's sketch reaches the same shape from the other end: a code with an ephemeral X25519 key, a scan, "a
transcript-bound encrypted channel", and "A separate visual short-authentication string is not required for the first
version" (`docs/explorations-of-multi-device.md:72-79`). It is not what v0.22.0 implements.

## 4. The attacker model

Attackers as in 5.2. The join adds no key release, so the prize is the device group: the chats and, if chosen, the
history, which the key alone does not give.

### What the scan defends against that Yes / No did not

| Attack on the emoji screens | Today | With the join |
| --- | --- | --- |
| **An unasked request.** Someone with the profile key sends a Request at any time. The old device answers by itself and presents "A device signed in to your profile wants to link" with "They match. Link it", wherever the user is | One tap from habit, or one coached tap ("press They match"), puts the attacker's device in the device group. The spec accepts this: "succeed if the user confirms a code they did not compare" (`device-pairing.md:43`) | There is no button. The old device links only a request that a channel it scanned (flow A), or whose rows the user picked (flow B), vouches for. The attacker has to get the user to scan the attacker's screen, which is section 5.4's phishing and no longer needs the key |
| **A code on one screen only.** The attacker answers first, posing as an old device; the new device shows emoji, the real devices show none (`device-pairing.md:347-348`) | The user taps "They match" on the new device alone; the attacker's Confirm verifies and the new device joins the attacker's group | The new device confirms only on an S4 from the channel. In flow B that is the device whose screen it scanned. In flow A it is a device that saw its screen (below) |
| **From far away.** The emoji are not secrets, so "tell me what you see" and "press Yes" work on a call | Works with the key and a coached user | A screen has to be in front of a camera, or a picture of it sent. Flow B's code must not be sent, as now (5.4) |
| **Someone with the key in the middle** of both devices | Fails if the user compares: 2^-42 a try | Fails the same way: the tags cover all 42 bits, and neither side can steer them (the commitment, `sas.rs:223-232`). A person no longer has to look |
| **A flood of requests** to wear the user down | Prompts, limited to ten answers an hour for each device | No prompts. Two live requests still stop every link (`existing_device.rs:37-39`): denial of service, as the spec accepts |

### What it does not defend against, and where it is weaker

| Case | Result |
| --- | --- |
| **Flow A: the attacker holds the key, sees the new device's code, and controls a relay.** They keep the real A1 back, send their own, answer the request first and send a matching S4 | The new device joins the attacker's device group. The old device reports failure. The emoji comparison would have caught this, because seeing a screen does not help against it. This is section 8's flow A case, and here it also needs the key. Without the relay both A1s arrive and the session ends (6.2). What the attacker gains over holding the key is small: the new device shows their group's devices and state, not the user's chats |
| **Flow B: the attacker holds the key, captures the old device's code and gets the user to tap their row** | The attacker's device joins the device group. One chance in three for a blind tap, as in flow B today (4.2). 6.7's point about 18 bits against MDK's 42 still holds: only someone who already holds the key can profit |
| **A coached user** scans the attacker's code and approves (5.4) | Succeeds, as in flows A and B. With a join the attacker must also hold the key; without it they ask for the key instead, which is the existing flow |
| **A stolen, unlocked old device** | The thief can link. The device's authentication before S7 is the barrier, as before S2 (6.6) |
| **Malware, a changed build** | Out of scope, as in 5.2 |

Two properties stay exactly MDK's: the old device adds only the `KeyPackageRef` the emoji cover, and the new device
joins only the group and leaf the verified Confirm named. The app decides when to call `Link` and `ConfirmMatch`;
it changes nothing in what those calls check (`live.rs:1199-1278`, `new_device.rs:326-339`).

## 5. What changes in the app

**Back end** (`src-tauri/src/linking/`, `src-tauri/src/commands/linking.rs`)

- Two sealed frames, S6 and S7, and two S5 reasons (`frame.rs`), with pinned vectors.
- `device.rs`: a Target that is already signed in (no `sign_in`, no "Sign in as …?"; S6, wait for S7, then
  `target_link`), and a Source that answers S6 (the same-profile check, the approval, S7, then `source_link`; no
  `identity()`). Asking again after "answered elsewhere". `CompareCodes` goes: its places become the ends of section 2.
- Commands for the new device, with the scope's id: show a join code, scan one. The old device's commands stay: it
  learns from S1 or S6 which kind of session it is in, and the approval's state says so.
- Flow B shows a code for a remote-signer profile and refuses only S1.

**Screens** (`src/features/devices/`, `src/features/onboarding/link/`)

- "Signed in on another device?" → Link This Device, and Linked devices on a device that is not linked, open the code
  or the camera (the parts of `CodeLinkSheet` and `LinkThisDevice`), not `NewDeviceLinkSheet`'s emoji.
- The old device's Link a new device is unchanged. The approval sheet's comparison (`ApprovalSheet.tsx`) goes; see the
  first question below for what a request from outside a session becomes.
- Words for "other profile", "answered elsewhere" and "update your other device"; the emoji strings go with their
  screens (`src/i18n/en/devices.ts`: `they-match`, `they-dont-match`, `match-link-it`, `compare-message`,
  `end-codes-differ` and their neighbours).
- This departs from White Noise, which always shows the emoji (`NewDeviceLinkView.swift`,
  `DeviceLinkApprovalView.swift`): a `## Differences` entry when built, as 6.7 already says for step 4.

**Documents.** 6.7 step 5 and the last row of the table in section 1 ("sign in with the key, then MDK's pairing")
change when the cards land; `docs/devices.md` loses `confirmDeviceLinkMatch` and `linkDevice` as things a screen calls.

## 6. What MDK must provide

**For two devices: nothing.** Every call the join makes exists in v0.22.0 and is used by 6.7 step 4 today.

**For three or more: one host option, without a change on the wire.**

| Ask | Why | Cost upstream |
| --- | --- | --- |
| **Answer only when the host says so.** A setting that stops the automatic answer, and an op to answer one request (`DeviceLinkOp::Answer { prompt_id }`) | Only the device that scanned can compare, so only it should answer. Without this, a second linked device that is open somewhere wins the race about half the time, and the app can only ask again. It also means a device answers no request its user did not start: no unasked sessions, and the ten answers an hour cannot be used up from outside | Small. The spec does not require an answer at once (`device-pairing.md:256-261`), and the Request and Answer are unchanged. Devices running other apps on the same profile would still answer by themselves |
| The emoji's numbers, or the six bytes, in `Comparing` | The app reads the numbers back from the emoji through `marmot_pairing::SAS_EMOJI` (6.11). Works, but is a detour | Trivial |
| Which slot answered, on the new device | To tell "another of your devices answered" from "someone else answered" on the new device too. Today only the Source can tell | Trivial |
| Later: pairing by a scanned code in MDK itself, as its exploration sketches | Then the app's S4 step and this whole section go | Upstream's roadmap |

The first row is the one to file. Until it lands, the three tries of section 2 are the fallback, and a user with two
old devices open may have to close one.

## 7. Open questions for Brian

1. **A request from outside a session.** White Noise on the same profile, or an older peoples.chat, still sends a
   bare Request after a key sign-in, and MDK answers it by itself. With no emoji screen this app can show it only as a
   sign-in to review ("This was not me" stays), with "To link it, scan its code". Is that right, or should such a
   request keep the comparison? Recommended: no comparison, since it is the tap this card removes.
2. **Flow B's rows stay.** Picking the row is flow B's check that the scanner is the device in the user's hands
   (4.2), not the Yes / No this card removes. This note assumes the card that builds the two directions keeps it. If
   it should go for a device that already holds the key: the cost is the second row of "where it is weaker", without
   the one-in-three.
3. **Three tries, then "close your other devices"** until MDK has the option: acceptable for the first release?

## 8. Proposed build cards

| # | Card | Size | Depends on |
| --- | --- | --- | --- |
| 1 | **Core: a join session on the handover.** S6, S7 and the two S5 reasons with vectors; the Target and Source paths in `device.rs`; commands; no key read; remote-signer profiles in flow B; tests in `flow_a_tests.rs`, `flow_b_tests.rs` and `command_tests.rs` (a join in both directions, another profile, an attacker with the key who answers first, an old Source) | M | The card that builds the two directions |
| 2 | **Core: no fall-back to the emoji.** `CompareCodes` goes for flows A, B and the join; "answered elsewhere" with three tries; the ends of section 2; a test with three installations where the wrong one answers first | M | 1 |
| 3 | **Screens: Link This Device by code after a key sign-in.** The new device's entry points, the removal of the emoji screens and strings, the request from outside a session (question 1), the fake back end, screenshots at both widths, light and dark; the `## Differences` entry | M | 1, 2, question 1 |
| 4 | **End to end.** `tests/e2e/linking.spec.ts`: sign in with the key, then join in both directions; a third device; nothing of the session in the logs. Update 6.7, section 1 and `docs/devices.md` | S | 3 |
| 5 | **Upstream: answer only when asked.** The text of the request for MDK, from section 6; once a release has it, turn it on and drop the three tries | S, then S | Brian files it; a new MDK release |

## 9. Not done here

- No code and no test: the card says so. The comparison over the channel is proved by the existing
  `linking/command_tests.rs`; the join itself is not built.
- Nothing was tried against real relays or a second app. The race between two old devices ("about half the time") is
  an estimate from reading `live.rs`, not a measurement.
- This note's analysis is its own reasoning, like 4.2's: not checked by a tool or a formal model. MDK has a formal
  model of its pairing (`formal/pairing/`); it was not read.
