# Keyless device linking: research and protocol description

Status: proposal for security review, revised 2026-12-03 (task #1015; first version task #1011). The kind number, labels and limits are proposals. The shared base (sections 6.1, 6.5, 6.8, 6.9) is built in `src-tauri/src/linking/` (task #1016); the encodings it had to fix where this document left them open are in section 6.10. Flow A with the device-group step (6.2, 6.6, 6.7) is built too (task #1017); where it had to deviate or fill a gap is in section 6.11. Flow B with its rows (6.3, 6.4) is built (task #1018); its deviations and gaps are in section 6.12. The screens are built (task #1019), with the import of the key for a device without a camera; their deviations and gaps are in section 6.13. The two apps are tested end to end over a local relay (task #1020); what that found is in section 6.14.

**Brian's decision, 10 December 2026 (#473).** "Devices are linked by QR code only, in both directions; a device needs a camera on one side to link. No linking by typed code or number, and no 'Do they match? Yes / No' screen anywhere." Direction B (flow B) keeps the pick-a-row step: "A, keep the pick-a-row step". So:

- Both entry points offer both flows wherever there is a camera: "Link a new device" on the old device (scan the new device's code, or show a code) and "I have my other device here" on the new one (show a code, or scan the old device's). A device without a camera only shows its code.
- The optional extension for two devices without cameras (section 10) is **not planned**.
- The app has no screen that links by MDK's emoji comparison any more, so 6.7 step 5 (the user compares MDK's emoji when the devices could not) is gone too: such a link ends (`notVerified`, or `answeredElsewhere` after three tries, #483), with the new device signed in and not linked. See 6.16. A device that signed in with the key joins by a scan, in either flow, with no key sent (6.15, spike #474, built in #482 to #485).

**Changes in this revision** (after Brian's review, 2026-12-03):

- The main protocol is now two QR flows. **Flow A**, the new device shows and the old device scans, is unchanged. **Flow B**, the old device shows and the new device scans, is new (sections 4.2, 6.3).
- Flow B can be made safe, but only with a check: the new device shows three emoji and the user finds them on the old device before anything is released. A plain "Link?" button is not enough (section 4.2).
- The six-digit number with the seven-emoji comparison is now an **optional extension** for two devices without cameras. It is described in full in section 10 and is not part of the first implementation.
- The old variant "the old device shows its number as a QR code" is gone; flow B replaces it.
- The QR code gains a role bit, so one format serves both directions and a device can tell when it scans the wrong kind of code.
- The summary, threat model, failure and abuse cases, wording, reviewer checklist and open questions follow the new shape.
- Section 6.7 now says, flow by flow, whether MDK's emoji pairing can run without a second check for the user. It can in all three.
- Section 12 now reads against `docs/recovery-protocol.md`, which exists, and lists what the two documents must still agree on.

## 1. Summary

**What the user does.** On the new device they choose "Link to my other device". One of the two devices shows a code and the other scans it:

- **Flow A: the old device scans.** The new device shows a QR code. The old device scans it, the user approves, and the new device is signed in and linked. This is the default whenever the old device has a camera.
- **Flow B: the new device scans.** For an old device without a camera, typically a desktop computer. The old device shows a QR code and the new device scans it. The new device then shows three emoji, and the user taps the same row on the old device to approve.

In neither flow does the user see, type, copy or choose a key or a password. At least one camera is needed. On two devices without cameras the new one can sign in with the key, but they cannot be linked: the optional extension (section 10) is not planned.

| Old device has a camera | New device has a camera | Flow |
| --- | --- | --- |
| Yes | Yes or no | A |
| No | Yes | B |
| No | No | None. The extension (section 10) is not planned (#473): the new device can sign in with the key, and is linked by neither. |

**A device that already has the key** (the user signed in on it with the key) is linked the same way, by flow A or B, from "Signed in on another device?" or Linked devices → Link this device. This is a *join* (6.15): the old device checks that the new one is signed in to the same profile, the user approves (flow A) or taps the row (flow B), and the old device sends no key. Then the two devices check MDK's pairing with each other as in stage 2 below. White Noise instead has both users compare MDK's emoji; this app shows them to nobody (Brian, 10 December 2026, #473).

**What happens underneath.** There are two stages.

1. **Handover.** The two devices build an encrypted channel over the relays and the old device sends the identity key through it. This stage is new. In a join the new device already has the key, and the old device sends only the profile's public key and its own slot (6.15).
2. **Link.** The new device, now signed in, joins the account's device group through MDK's existing emoji pairing, unchanged. The two devices compare MDK's emoji for the user over the handover channel, so the user is not asked to check again (section 6.7).

**The rule the design rests on.** The old device releases the identity key only to a public key that it scanned itself (flow A), or that the user confirmed by finding on the old device the emoji the new device shows (flow B and the extension). Nothing the user reads, types or says aloud is a secret that lets someone else take the key.

**Is flow B safe?** Yes, with the check, and not without it.

- A code on the old device's screen is a ticket anyone can use who sees it, in a photograph or a screen share. Scanning it proves only "I saw that screen".
- The three-emoji check ties the release to the device in the user's hands. An attacker who captured the code cannot make the user's new device show the emoji of the attacker's session.
- The check must make the user look: the old device asks the user to pick the matching row, not to press "yes".
- What is left is a user who taps a row without looking at the new device (one chance in three), and a user who is coached through the steps. The second is no worse than in flow A. Section 8 has the cases.

**The main choices.**

| Choice | Decision | Why |
| --- | --- | --- |
| Default direction | The new device shows, the old device scans (flow A) | Someone who photographs the code cannot get the key, and no check is needed. |
| Other direction | The old device shows, the new device scans, then three emoji picked on the old device (flow B) | Covers an old device without a camera. The check closes the photographed-code and race cases. |
| No camera at all | Optional extension: a short public number plus seven emoji (SAS) | Rare. Kept on paper so it can be added without redesign. |
| Transport | One new ephemeral Nostr event kind, signed with throwaway keys, on the relays the app already uses | No new service and no Marmot change. The relays learn that a link is happening and nothing else. |
| Device-group step | MDK's pairing as it is | No new Marmot protocol features. |

**The largest remaining risk** is social, not cryptographic: a person who is talked into linking an attacker's device (section 5.4). A Nostr identity key cannot be rotated, so a wrongly linked device is a permanent compromise of the identity. Reviewers should weigh that first.

## 2. What exists today

All of this was read from the app's sources and from MDK v0.19.0 (`3fce954`).

- **Sign-in.** The new device takes the identity key as pasted text (`beginOnboarding(nsec)`, `docs/account-setup.md`). #976 and #1010 add the key encrypted with a password (NIP-49, `ncryptsec1…`) as a QR code. MDK's export uses scrypt with `log_n = 18` (`marmot-account/src/nip49_export.rs`).
- **Linking.** `marmot-pairing` links a device that already holds the account key. Its README states the limit this study fills: "Holding the account key never authenticates a device… Only the compared code does."
- **The pairing exchange.** It is Matrix's `m.sas.v1` in Marmot encodings (`marmot-pairing/src/sas.rs`):
  1. The new device sends a Request that names its KeyPackage and commits (SHA-256) to a fresh X25519 key.
  2. An existing device sends an Answer with its own fresh key.
  3. The new device sends a Reveal.
  4. Both derive six bytes with HKDF-SHA256 and show seven emoji from Matrix's table of 64.
  5. Each side confirms with HMAC-SHA256. The existing device's confirmation covers the device group's id and its MLS signature key there.
- **Pairing transport.** Messages are rumors of kinds 452 to 456, gift-wrapped (NIP-59) from the account to itself (`transport-nostr-adapter/src/pairing.rs`).
- **Pairing limits.** Ten minutes for a request, ten more after the answer, at most ten answers an hour per device, and no link while two requests are live (`session.rs`).
- **App commands.** `startDeviceLink`, `confirmDeviceLinkMatch`, `linkDevice`, `cancelDeviceLink`, `unrecognizedSignIns`, `compromiseWarning` (`docs/devices.md`).
- **Remote signer.** The app is already a NIP-46 client (`docs/remote-signer.md`). Those accounts hold no key on the device.
- **Upstream plans.** Marmot's multi-device note and `account-devices-v1` say the new device signs in "with her nsec or a signer" and do not define key transfer. MDK's own exploration (`docs/explorations-of-multi-device.md`) sketches a QR pairing descriptor with a two-minute lifetime, but assumes the new device already holds the account key.

The missing piece is therefore only the handover: getting the identity key onto the new device.

## 3. Options found

### 3.1 Products and protocols

| System | How it works | Human check | Maturity and review | Licence | Fit here |
| --- | --- | --- | --- | --- | --- |
| **Magic Wormhole** | A short code (`7-crossover-clockwork`): the number picks a mailbox on a rendezvous server, the words are a SPAKE2 password. First encrypted message confirms the key. | Type the code. 16 bits by default; a wrong guess burns the code. | In use since 2016. No audit report found. | Python: MIT. Rust port: EUPL-1.2. | The model for "short code plus PAKE". The code is a bearer secret (section 10.2). |
| **Matrix QR login** (MSC4108, MSC4388) | QR carries an X25519 key and a rendezvous id; either device may show it. HPKE channel (X25519, HKDF-SHA256, ChaCha20-Poly1305). | Scan, then a two-digit check code shown on the scanner and typed on the other device. | MSC4388 merged 2026-11-18. MSC4108 in final approval. Not in a released spec. | Apache-2.0 (proposals) | The closest model for both flows, and the precedent for flow B's check. Needs a homeserver rendezvous; relays replace it. |
| **Matrix SAS** (`m.sas.v1`) | Commit, X25519, reveal, HKDF. Seven emoji from 64 (42 bits) or three numbers. HMAC confirmation. | Compare emoji on both screens. | In the spec since 2019, fixed once in 2020 (MSC2630: keys were missing from the HKDF info). Follows ZRTP (RFC 6189) and Vaudenay 2005. No dedicated formal model found. | Apache-2.0 | Already in MDK. Its commit-and-reveal order is reused for flow B's check and for the extension. |
| **Signal** | New device shows a QR with a provisioning address and a Curve25519 key. The phone encrypts identity keys and more to it (ECDH, HKDF, AES-CBC, HMAC). | Scan. | Long deployed. In 2025 Google reported state-backed phishing with malicious linking QR codes. | AGPL-3.0 (from memory) | Same shape as flow A, and the main warning for it. |
| **WhatsApp** | Each device has its own identity key, signed by the phone. Link by QR, or by an 8-character code shown on the new device and typed on the phone. | Scan or type. | Deployed at scale. "GhostPairing" (Dec 2025) phishes the typed code. | Closed | Shows that a code the victim types in is phishable at scale. |
| **Bitwarden "log in with device"** | New device posts a public key. An approved device compares a fingerprint phrase and encrypts the user key to it. | Compare a phrase, approve. Request expires in 15 minutes. | Deployed. | Server AGPL-3.0, clients GPL-3.0 (from memory) | Same idea as the extension, with words instead of emoji. |
| **Apple** | Watch pairing: an animated pattern read by the camera, or a 6-digit PIN through SPAKE2+. Keychain: a sponsor device signs the new one in. Escrow: SRP to hardware with ten tries. | Scan, PIN or approve. | Documented in the Platform Security guide. | Closed | Short PINs are safe there because hardware counts the tries. No such counter exists on relays. |
| **FIDO hybrid** (CTAP 2.2) | QR carries a P-256 key and a secret. The phone must also be heard over Bluetooth. Noise handshake through a tunnel. | Scan, plus proximity. | Standardised and widely deployed for passkeys. | Spec | The only design here that defeats remote QR phishing. Bluetooth is an open question (section 11). |
| **Threema** | QR carries a 32-byte key. X25519 handshake, then the devices "map the path hash to emojis" for the user to compare. | Scan and compare emoji. | Whitepaper, version of 2026-06-26. | Apps AGPL-3.0 | Precedent for QR and emoji together, as in flow B. |
| **NIP-46** | Remote signing over kind 24133, started by a `nostrconnect://` QR or a `bunker://` link. The key stays on the signer. | Scan or paste. | Widely used in Nostr. | Public domain | Not a transfer. Considered as an alternative (section 4.5). |

One paper bears directly on this design. Rahaman and Saxena (ACM WiSec 2025) show that deployed QR linking can be attacked by anyone who captures the code, in the browser or by looking at the screen. They propose a compared short string as the defence, because overhearing it helps nobody. Flow A avoids the problem by its direction. Flow B has the problem and uses that defence.

### 3.2 PAKEs

No PAKE is used in the main protocol. This table matters for the alternative in section 10.2 and for guardian recovery (#1009), which proposes one.

| PAKE | Status | Notes |
| --- | --- | --- |
| **SPAKE2** | RFC 9382 (2023, informational) | Fixed constants M and N; whoever knew their discrete logs could attack offline. Key confirmation is mandatory. Used by Magic Wormhole. |
| **SPAKE2+** | RFC 9383 (2023) | Augmented: one side stores a verifier. Used by Matter with a 27-bit passcode and by Apple Watch pairing. |
| **CPace** | `draft-irtf-cfrg-cpace-21` (2026-04-22), in the RFC Editor queue, no RFC number yet | CFRG's chosen balanced PAKE (2020). No fixed constants. Suites for X25519, ristretto255 and P-256. Proofs by Abdalla, Haase and Hesse. |
| **OPAQUE** | RFC 9807 (2025) | For logging in to a server that stores a record. No fit for a one-time code between two devices. |
| SRP, J-PAKE, Dragonfly | RFC 5054, 8236, 7664 | Older. No reason to prefer them. |

A balanced PAKE gives an active attacker one guess per run. With an n-bit code and k allowed runs, the attacker succeeds with probability about k·2^-n. The endpoints must enforce the limit themselves; a relay cannot be trusted to.

### 3.3 Rust libraries

| Crate | Version | Licence | Review | Notes |
| --- | --- | --- | --- | --- |
| `spake2` (RustCrypto) | 0.4.0 (2023) | MIT/Apache-2.0 | None. Docs: "never received an independent third party audit… probably not constant-time". | Ed25519 group only. |
| `opaque-ke` (Meta) | 4.0.1 (2025) | MIT/Apache-2.0 | NCC Group, 2021 | Wrong tool (see OPAQUE). |
| 1Password `cpace` | Tracks draft -06 (2022) | MIT/Apache-2.0 | Cure53, about 2022 | ristretto255. Several drafts behind. |
| `pake-cpace` (jedisct1) | 0.1.7 (2023) | ISC | None stated | Port of a libsodium CPace from an earlier draft. |
| `pakery-cpace` | 0.6.2 (2026) | MIT/Apache-2.0 | None found | New, one maintainer. Says it passes the draft's test vectors. |
| `hpke-rs` | 0.8.1 | MPL-2.0 | None stated | Already in the app's lockfile through OpenMLS. |
| `x25519-dalek`, `hkdf`, `hmac`, `sha2`, `chacha20poly1305` | In the lockfile | MIT/Apache-2.0 or BSD | Widely used | Everything the chosen design needs. |

No PAKE crate is both audited and current. The chosen design, in both flows and in the extension, needs no new cryptographic dependency.

### 3.4 Nostr building blocks

- **Ephemeral kinds** (NIP-01): kinds 20000 to 29999 "are not expected to be stored by relays". They reach only clients that are subscribed at that moment.
- **NIP-44 v2**: secp256k1 ECDH, HKDF, ChaCha20, HMAC-SHA256, padding. Audited by Cure53 (December 2023). No forward secrecy.
- **NIP-59**: rumor, seal (kind 13), gift wrap (kind 1059). Kind 21059 is an ephemeral gift wrap. A relay sees a one-time sender key and the recipient's `p` tag.
- **NIP-49**: the key under scrypt and XChaCha20-Poly1305. The NIP warns against publishing such keys.
- **NIP-40** expiration: relays should drop expired events, and "don't consider expiring messages as a security feature".
- **NIP-13** proof of work: spam deterrence only.
- **Existing proposals**: no merged NIP covers moving a key between devices. NIP-41 (key migration, PR #829) and "Linked Keys" (issue #1810) are open and solve other problems.
- **Kinds in use nearby**: 21059, 22242, 23194/23195, 24133, 24242, 27235, 28934 to 28936. The table calls itself not exhaustive.

## 4. The choice and why

### 4.1 Flow A: the new device shows, the old device scans

The QR code carries the new device's fresh public key. The old device encrypts to exactly that key, so a person or camera that captures the code learns nothing that opens the key. This is Signal's and WhatsApp's shape. It works when the new device is a laptop without a camera.

The code also carries a 16-byte secret, used only so the new device can tell that the sender saw its screen.

Flow A stays the default whenever the old device has a camera, because the scan itself is the whole check.

### 4.2 Flow B: the old device shows, the new device scans

**What a scan proves.** Scanning tells the scanner which key belongs to the screen in front of it. It tells the device that showed the code only that some device saw the code.

| | Flow A | Flow B |
| --- | --- | --- |
| Who is sure of the other's key after the scan | The old device, which releases the key | The new device, which receives it |
| What the other side knows | The new device knows only "the sender saw my screen" | The old device knows only "the scanner saw my screen" |
| What a captured code is worth | Nothing towards the key | Without a further check, the key |

So in flow B the scan protects the wrong direction for the release, and the old device needs a second piece of evidence.

**Is the check needed? Yes.** Without it, three things go wrong:

- **Race.** Someone who sees the code in a screen share or a photograph scans it before the user does. The old device shows "Link MacBook?", the user has just pointed their own device at the code, and they approve. The device name is whatever the attacker's device claims.
- **Capture plus a relay.** If the attacker also controls a relay, the user's own scan can be held back, so the old device never sees two scanners.
- **Phishing.** "Open Link a new device and send me a picture of the code, then press Link." Nothing in that asks the victim to find anything.

Ending the session when two devices answer the same code helps against the first case only.

**What the check is.** After the scan the two devices run a short commit-and-reveal exchange and both derive three emoji (18 bits) from the keys of that session. The new device shows its three. The old device shows "Link <new device name>?" with three rows, its own and two decoys, and the user taps the row the new device shows.

**Why it is sufficient.**

- The emoji come from the session's keys. An attacker who scanned the code has a session of their own with the old device, and the old device shows that session's emoji.
- The user's new device shows emoji only after the holder of the scanned key has proved itself (message B4 in 6.3). The attacker cannot make it show anything.
- So in every race or capture case, the user's new device shows either nothing or its own session's emoji, and the old device offers the attacker's. The rows do not match and the user stops.
- The commit-and-reveal order means neither side can choose its values after seeing the other's, so an attacker in the middle of two sessions cannot steer both to the same emoji. Their chance is 2^-18 per attempt, and each attempt needs the user to scan a code the attacker supplied (section 8).

**What it does not cover.**

- A user who taps a row without looking at the new device: one chance in three per attempt, and a wrong row ends the session.
- A user who is told by the attacker which row to tap. No check distinguishes that from a real link; it is flow A's phishing risk in another form (section 5.4).

**Forms of the check that were compared.**

| Form | Blind tap succeeds | Verdict |
| --- | --- | --- |
| No check, only "Link MacBook?" | Always | Not safe. |
| Same emoji on both screens, "Do they match?" Yes / No | Whenever the user presses Yes from habit | Too weak for a key that cannot be rotated. |
| New device shows three emoji; old device shows three rows and "None of these" | 1 in 3 | **Chosen.** No keyboard, same table and same interaction as the extension and MDK. |
| New device shows two digits; the user types them on the old device (Matrix's form) | 1 in 100 | Stronger against a blind tap. The old device in flow B is usually a computer with a keyboard. Put to reviewers (section 11, item 4). |

**Three more protections around the check.**

1. The code is one-time. The first device that answers uses it up, and two answers end the session.
2. The code lives two minutes, and the old device hides it from screenshots and screen sharing where the platform allows.
3. Flow B is offered first only on an old device without a camera. On a device with a camera it sits behind "No camera here?".

### 4.3 No camera on either device

This was the first version's second path: a six-digit public number and a seven-emoji comparison. Brian's review moved it to an optional extension, because at least one of two devices nearly always has a camera. Section 10 keeps the full design and the reasons it uses a compared string and not a typed secret code with a PAKE.

### 4.4 Throwaway keys on the existing relays

The new device has no identity yet, so MDK's "gift wrap to the account itself" cannot carry the handover. Each side makes a one-time Nostr key and uses one new ephemeral kind. The inner messages carry their own encryption, bound to this protocol, so the security does not depend on NIP-44 or on the relays.

Ephemeral gift wraps (kind 21059) would hide the kind from the relay. They were not chosen: the extension has nothing secret from which to derive a recipient key, and two transports are worse than one.

### 4.5 Alternatives not chosen

- **The password-protected key as a QR code** (#976, #1010). It stays as the backup path. It makes the user choose a password, and a photo of the code can be attacked offline for ever.
- **The phone as a remote signer for the laptop** (NIP-46). The key would never leave the phone, which is the strongest answer to the irrevocable-key problem. But the laptop would need the phone online for every signature MDK makes, and the app would have to become a signer. Recorded as an open question.
- **One identity key per device.** Requires new Marmot protocol features. Out of bounds.

## 5. Threat model

### 5.1 What is protected

1. The identity key (a secp256k1 secret, 32 bytes). Whoever holds it can sign as the user, publish KeyPackages, read gift wraps sent to the account (including Welcomes to KeyPackages they published) and start a device link. It cannot be rotated.
2. Membership of the device group, which brings chats and, if chosen, history.
3. That the new device ends up in the user's account and not someone else's.

### 5.2 Who attacks

| Attacker | Can do | Cannot do |
| --- | --- | --- |
| **Relay or network** | Read, drop, delay, reorder, replay and inject every event. See addresses and timing. | Break X25519, SHA-256, HMAC or ChaCha20-Poly1305. |
| **Someone nearby** | See or photograph either screen, including the QR code and the emoji. Overhear. | Touch an unlocked device. |
| **Remote viewer** | See the old device's screen through a screen share, a video call or a picture the user sent, and act on it within a second. | See the new device's screen, unless the user shows that too. |
| **Holder of a lost phone** | Anything the app allows without unlocking; everything if the phone is unlocked. | Pass the system's device authentication. |
| **Phisher** | Talk to the user by phone or chat, send pictures and links, run their own copy of the app. | See the user's screen, unless the user shares it. |
| **Holder of the stolen account key** | Read and send MDK pairing messages. | Pass the emoji check. |

Out of scope: malware on either device, a malicious build of the app, and breaks of the primitives. Combined attackers are considered where they matter (section 8).

### 5.3 Goals

- G1. The key reaches only a device whose public key the old device scanned, or whose emoji the user found on the old device.
- G2. The new device accepts a key only from the device that saw its QR code (flow A), whose QR code it scanned (flow B), or that showed the same emoji (extension).
- G3. A relay learns nothing about the account, the key or the emoji.
- G4. Failures are closed: on doubt the session ends and no key moves.
- G5. Every session ends by itself.

Not goals: forward secrecy of the identity key after handover (the key itself is long-term), hiding that a link is happening, and availability against a relay that drops events.

### 5.4 Phishing

In every case below, the attacker runs the new-device side and the victim holds the old device.

- **"Scan this code."** Flow A. The attacker sends a picture of their QR code and talks the victim into scanning it from the link screen. This is the 2025 Signal attack.
- **"Send me the code on your screen."** Flow B. The victim opens the link screen and sends a screenshot or shares the screen. The attacker scans it and then tells the victim which row to tap. Two requests, and the second is an odd one: "tap the row with the dog, the key and the moon".
- **"Read me what your screen says."** The emoji and the rows are not secrets, so reading them out gives nothing away. The code in flow B must not be sent; the wording says so.
- **"Type this number."** Extension only (section 10). This is the WhatsApp GhostPairing pattern, with one more step.

No cryptography distinguishes a coached victim from a real link. The mitigations are in section 6.6.

Flow B changes the phishing surface in one way: the victim needs no camera and no picture from the attacker, only to show their own screen. That is why flow B is the second choice on a device with a camera.

## 6. The protocol

Terms: **Source** is the old device, which holds the key. **Target** is the new device. Labels are ASCII strings beginning `peoples.chat/handover/v1/`. `purpose` is `link` here and would be `recover` for #1009.

### 6.1 Transport

- **Kind.** One ephemeral kind, proposed `24910`. It is not registered; check the NIP table and Marmot's kinds before use.
- **Keys.** Each side generates a fresh Nostr key per session and signs its events with it. These keys authenticate nothing; they exist so relays accept the events.
- **Tags.** `["x", <rid hex>]` on the first message of a session, `["p", <peer's one-time key>]` after that, and `["expiration", <time>]` on all.
- **Content.** Base64 of `version (1) ‖ type (1) ‖ body`. After the handshake, bodies are sealed frames (6.5).
- **Relays.** The app's built-in default relays, at least two. The QR code may add up to two more. Each message goes to all of them and duplicates are dropped by event id. *As built (#463):* the rendezvous relays known to carry the kind come first, then the app's defaults, then the account's relays on the old device; the device that shows a code names its rendezvous relays in it. See 6.14, "Real relays".
- **Liveness.** Ephemeral events reach only live subscribers. The device that shows the code subscribes before it shows anything, and the device that scans speaks first.

**QR content, both flows.** Plain text, not a link, so the system camera and other apps do nothing with it:

```
PCL1:<base32 of: flags (1) ‖ shower_pub (32) ‖ qr_secret (16) ‖ optional relay hints>
```

- `flags` bit 0 is the role of the device that shows the code: `0` for a Target (flow A), `1` for a Source (flow B).
- `shower_pub` is that device's fresh X25519 public key: `Te_pub` in flow A, `Se_pub` in flow B.
- `qr_secret` is 16 random bytes.
- `rid = SHA-256(label "rid" ‖ qr_secret)`, truncated to 16 bytes.

A scanner that reads a code of its own role stops and explains: two new devices, or two old ones.

**Key schedule, both flows.** Only the transcript differs.

```
shared   = X25519(se, Te_pub) = X25519(te, Se_pub)        reject all-zero output
prk      = HKDF-Extract(salt = qr_secret, ikm = shared)
k_x      = HKDF-Expand(prk, label x ‖ SHA-256(transcript), 32)
           for x in: confirm_s, confirm_t, seal_s2t, seal_t2s, bind
tag_s    = HMAC-SHA256(k_confirm_s, transcript)
tag_t    = HMAC-SHA256(k_confirm_t, transcript)
```

### 6.2 Flow A: the new device shows, the old device scans

The Target shows a new code, with a new key and secret, every two minutes.

| # | From | Body | Checks |
| --- | --- | --- | --- |
| A1 | Source | `Se_pub (32) ‖ source_nonce (16) ‖ tag_s` | Target recomputes `tag_s`. A wrong tag is ignored; after eight the session ends. Two different valid A1s end the session. |
| A2 | Target | `tag_t` | Source recomputes `tag_t`. |

```
transcript = purpose ‖ "scan" ‖ rid ‖ Te_pub ‖ Se_pub ‖ source_nonce ‖ source_nostr_pk
```

The first version also named `target_nostr_pk` here. The Source cannot know it: it sends `tag_s` in A1, to the rid, before the Target has said anything, and the Target's one-time key is not in the QR code. It is left out (6.11).

**What each side knows afterwards.** The Source knows that only the device whose screen it scanned can read the channel. The Target knows the peer saw its screen. There is no emoji step in the handover.

### 6.3 Flow B: the old device shows, the new device scans

The Source shows a new code, with a new key and secret, every two minutes. It accepts answers only to the code on screen. A code is used up by the first valid B1, whatever happens next.

| # | From | Body | Checks |
| --- | --- | --- | --- |
| B1 | Target | `commitment (32) ‖ knock_tag (32)` | Source recomputes `knock_tag`. A wrong tag is ignored; after eight the session ends. The Source takes the code off the screen. Two valid B1s from different one-time keys, at any time before S2, end the session. |
| B2 | Source | `source_nonce (16)` | Fresh, chosen after B1 arrived. |
| B3 | Target | `Te_pub (32)` | Source checks the commitment. A wrong one ends the session. |
| B4 | Source | `tag_s` | Target recomputes `tag_s`. Only now does the Target show its three emoji. |
| B5 | Target | `tag_t` | Source recomputes `tag_t`. Only now does the Source show the rows. |

```
knock_key  = HKDF-SHA256(salt none, ikm = qr_secret, info = label "knock", 32)
commitment = SHA-256(label "commit" ‖ Te_pub ‖ rid ‖ target_nostr_pk)
knock_tag  = HMAC-SHA256(knock_key, commitment ‖ target_nostr_pk)
transcript = purpose ‖ "shown" ‖ rid ‖ Se_pub ‖ commitment ‖ source_nonce
             ‖ Te_pub ‖ target_nostr_pk ‖ source_nostr_pk
check      = HKDF-Expand(prk, label "check" ‖ SHA-256(transcript), 3 bytes)
```

The first 18 bits of `check` give three emoji from Matrix's table of 64, the table `marmot-pairing/src/code.rs` uses.

After B5 the Target sends S1 (6.5) with its suggested device name, and the Source shows the check (6.4).

**Why each part is there.**

- **`knock_tag`.** Only a device that saw the code can open a session, so a relay cannot use up codes or trigger the two-answer rule with junk.
- **The commitment and the fresh nonce.** The Target fixes its key before it knows the Source's nonce, and the Source chooses the nonce before it knows the Target's key. Neither can search for values that give chosen emoji. Without the commitment, an attacker in the middle of two sessions could match them with a few hundred thousand tries (section 8).
- **`tag_s` before the emoji appear.** The Target shows emoji only for a session with the holder of the key it scanned. An attacker who knows `qr_secret` can send a false B2, but cannot make `tag_s`, so the Target shows nothing and times out.
- **`check` from `prk`.** Someone who saw the code and watches the relay still cannot compute the emoji of a session they are not in.

**What each side knows afterwards.** The Target knows that only the device whose screen it scanned can be on the channel. The Source knows the peer saw its screen and, after the user's pick, that the peer is the device whose emoji the user was looking at.

### 6.4 The human check

- **Flow A.** The scan is the check. The approval screen follows (6.6).
- **Flow B.** The Target shows its three emoji with their names. The Source shows "Link <new device name>?" and three rows of three emoji: its own and two random decoys, in random order, plus "None of these". The user taps the row that matches the new device.
  - The right row continues to device authentication (6.6) and then S2.
  - Any other row or "None of these" ends the session, and the Source tells the user to cancel on the new device too.
  - The decoys never repeat an emoji of the real row, so one glance separates them.
  - The device name comes from the peer and proves nothing. The emoji are the evidence.
- **On the Target, in both flows.** After the key arrives the Target shows the account's name and picture and asks "Sign in as …?" before it stores anything. A name can be copied, so this guards against mistakes, not against a determined attacker (section 8).

### 6.5 Sealed frames and the key

Frames use ChaCha20-Poly1305 with the direction's key and a 96-bit counter nonce starting at zero. The associated data is `version ‖ type ‖ SHA-256(transcript)`. Every frame is padded to 1024 bytes.

| # | From | Content |
| --- | --- | --- |
| S1 | Target | Hello: app version, platform, a suggested device name. All are display-only claims. |
| S2 | Source | Identity: account public key, **the identity key (32 bytes)**, the account's relay list, display name and picture address, the Source's device slot. Sent only after approval (6.6). |
| S3 | Target | Installed: sent after the Target derived the public key from the secret, found it equal to the one named, and stored the secret in the system's secret store. |
| S4 | Either | Link check (6.7), optional. |
| S5 | Either | Abort, with a reason code. |
| S6 | Target | Join (6.15): S1's fields and the public key of the profile the Target already signed in to. Asks for no key. |
| S7 | Source | Go (6.15): the profile's public key and the Source's device slot, in place of S2 after the approval. **No key.** |
| S8 | Source | Join heard (6.15): empty, sent at once after an S6 for this profile, before the user is asked. |

Rules:

- The back end does all of this. The key never enters the web view, a log, the clipboard or the screen.
- Both sides erase the session keys when the session ends. The Source erases its copy of the frame after S3 or on timeout.
- An account that signs with a remote signer has no key to send. The Source offers the existing remote-signer pairing instead.

### 6.6 Approval on the old device

Before S2, the Source:

1. Shows what is about to happen, in the words of section 9, with the name of the account being linked. In flow B this is the screen with the rows.
2. Requires the system's device authentication (biometrics or the device passcode) where the platform has it, and the app lock where it is set.
3. In flow A, accepts a QR code only from the live camera, inside Settings → Devices → Link a new device. There is no picture import, no paste, and no link or file type that opens this screen.
4. In flow B, shows its code only on that same screen, never as something to copy, save or share. Where the platform allows, the window is kept out of screenshots and screen sharing, and the code is hidden while the screen is being recorded. This lowers the remote-viewer risk and does not remove it: a second camera can always photograph a screen.

After a link, every other linked device shows that a device was added. This is MDK's `devicesChanged` and sign-in review, already built.

### 6.7 The device-group step

1. The Target signs in with the key, exactly as the pasted-key path does today. In a join (6.15) it is signed in already, and waits for the Source's go (S7) instead of the key.
2. The Target calls `startDeviceLink`. MDK publishes a KeyPackage and a pairing Request. In a join the Target first cancels a request it still has, so no request is live outside the session.
3. The Source sees the request. Both sides now hold MDK's seven emoji for it.
4. **Compared by the devices.** Each side sends S4 over the handover channel:
   `HMAC-SHA256(k_bind, role ‖ MDK's seven emoji indexes ‖ the new device's slot)`. (The first version bound the
   KeyPackage reference, which MDK v0.19.0 does not show the existing device; see 6.11.)
   If both tags verify, the Target calls `confirmDeviceLinkMatch` and the Source calls `linkDevice`, without asking the user again.
5. ~~**Compared by the user.** If the tags do not arrive or do not match, or a different linked device answered the request first, both screens fall back to MDK's emoji comparison as it is today.~~ *Removed by Brian's decision of 10 December 2026 (#473): nobody is shown MDK's emoji, in flows A and B or in a join. Instead, when a different linked device answered first, the Target asks again, at most three times, then both end `answeredElsewhere`; when the tags do not arrive or do not match within thirty seconds, both end `notVerified` (6.15, #483).*

In every flow and in a join, then, the old device links only a request that the channel of a session the user started vouches for, and the new device confirms only on the Source's tag. `tests/e2e/linking.spec.ts` runs this end to end between installations of the app: flows A and B with a key, a join in both directions, and a third device that joins while two linked devices race to answer its request (6.15, #485).

Step 4 changes no MDK code and no Marmot message. It replaces the user's eyes with a channel the user has just authenticated, which is what a comparison is.

**Can step 4 stand in for the user in each flow? Yes, in all three.**

| Flow | What the Source knows about the channel's other end | What the Target knows | Second check for the user |
| --- | --- | --- | --- |
| A | It is the device whose key the Source scanned. | It is a device that saw the Target's screen and whose identity key the Target has just accepted. | None. |
| B | It is the device whose three emoji the user found (18 bits and a pick). | It is the device whose key the Target scanned. | None. |
| Extension | It is the device whose seven emoji the user found (42 bits and a pick). | The same session, confirmed by `tag_s`. | None. |

Two points for reviewers:

- **Flow B rests on 18 bits where MDK's own comparison has 42.** The argument that this loses nothing: the same check has already released the identity key, which is the larger prize, so whoever the Source would link by step 4 already holds the key. The cost of a failed check does grow, from "holds the key" to "holds the key and is in the device group with the chats". A cautious first version can use step 5 in flow B and step 4 in flow A.
- **The weak side of flow A does not matter here.** If the Target's peer is an impostor (the capture-plus-relay case in section 8), the Target is in the impostor's account, and the user's device group is not involved.

Step 4 differs from White Noise, which always asks the user; list it under `## Differences` when built. A first version may ship step 5 only, at the cost of one emoji comparison after the handover in every flow.

The handover channel closes when the link completes, is cancelled, or MDK's pairing times out.

### 6.8 Timeouts and limits

| Limit | Value | Reason |
| --- | --- | --- |
| QR code lifetime, both flows | 2 minutes, then a new one | MDK's exploration baseline; limits the use of a captured code. |
| A new device's codes without a scan (flow A) | 10 minutes, then "Show a new code" (#413) | Each code keeps a session open on a relay; nobody may be there to scan. |
| Uses of a flow B code | 1 | The first valid B1 uses it up. |
| B1 to B5 | 30 seconds | The devices do this without the user. A stall means interference. |
| Handshake to approval | 10 minutes | As MDK's pairing. |
| Live sessions per device | 1 | A second start ends the first. |
| Sessions a Source starts or answers | 10 an hour | As MDK's answers per hour. |
| Wrong A1 or B1 tags | Seven are ignored; the eighth ends the session | Junk must not end a session; a flood must. |
| An answer after a scan (section 7) | 10 seconds, then the camera again | The code may have changed while the device was scanning. |
| Event `expiration` | Session end | Courtesy to relays, not a security measure. |

### 6.9 What the relays see

| They see | They do not see |
| --- | --- |
| That two addresses ran a device link at this time, on this kind | Which account, or any long-term key |
| Two one-time public keys and the `rid` | The QR secret or the identity key |
| In flow B, the commitment, the nonce and the Target's X25519 key | The Source's X25519 key, which is only in the QR code, and so the emoji |
| Message sizes (fixed) and timing | Names, device names, relay lists |
| Later, the same addresses connecting as the account | |

The last row means a relay can connect the link to the account by address and timing. That is true of signing in by any method. The app's proxy setting applies to these connections as to all others.

### 6.10 Encodings, as built (#1016)

This document named the fields but left their byte layout open. The crate `pc-linking` (`core/crates/linking/src/`) fixes it as follows; the pinned vectors are in `core/crates/linking/src/tests.rs`.

- **QR code.** The base32 is RFC 4648's alphabet, upper case, without `=` padding, so `PCL1:` and the rest fit a QR code's alphanumeric mode. Each relay hint is `length (1) ‖ address (UTF-8)`, at most two, each a `wss://` address with a host. Flag bits other than bit 0 are refused, as are trailing bytes, a hint of length zero and a third hint. Surrounding white space is ignored. Whether the app may contact a hint is decided where it is used, as for every relay.
- **Message types.** `version = 1`. A1 `0x01`, A2 `0x02`; B1 to B5 `0x11` to `0x15`; S1 to S5 `0x21` to `0x25`; S6 to S8 `0x26` to `0x28` (6.15). Every type has one body length (A1 80, A2 32, B1 64, B2 16, B3 to B5 32, every S frame 1040), and a message of another length is dropped.
- **Events.** Exactly the tags of 6.1, in the order address then `expiration`, and nothing else; an event with any other tag, two addresses or two expirations is dropped. `expiration` is the end of the session's current stage (6.8). A device that scanned never reads messages addressed to a rid. Once a session has a peer, messages to its key from any other key are dropped; first messages to a shown code are still read, so that the flow can end the session on two answers.
- **Transport.** MDK's relay plane cannot send events signed by another key, so each session has its own relay client, built as MDK's NIP-46 sessions build theirs (`network_proxy::nostr_builder`), so the app's proxy setting applies. A device that shows a code returns from opening its session only once at least one relay has confirmed both subscriptions (`EOSE`).
- **Sealed frames.** The nonce is the counter as a 96-bit big-endian number, per direction, from zero. A receiver opens only the next number: a replayed, reordered or forged frame does not open and is ignored. The 1024 padded bytes are `length (2, big endian) ‖ content ‖ zeros`; non-zero padding is refused.
- **Frame contents.** Strings are `length (1) ‖ UTF-8` unless noted; nothing may follow the last field.
  - S1 Hello: app version (at most 32 bytes), platform (at most 32), device name (at most 64, as MDK's device labels).
  - S2 Identity: account public key (32, x-only), the identity key (32), number of relays (1, at most 10) and each relay, display name, picture address (two-byte length), the Source's device slot as hex (empty if none). A frame that does not fit the padding is not sent; the Source must send fewer relays.
  - S3 Installed: empty. S4 Link check: the bind tag (32). S5 Abort: one reason byte: 1 cancelled, 2 timed out, 3 not matched (wrong row or "None of these"), 4 two answers, 5 declined ("No, stop"), 6 remote signer (no key to send), 7 failed, 8 other profile, 9 answered elsewhere (both 6.15). Unknown codes are still an abort.
  - S6 Join: S1's three fields, then the profile's public key (32, x-only). S7 Go: the profile's public key (32), the Source's device slot as hex (empty if none). S8 Join heard: empty.
- **Bind tag (6.7).** The role is one byte, as the QR flag: 0 Target, 1 Source.
- **Checks before S3.** The Target derives the public key from the secret and refuses a secret that is not a valid key or whose public key differs from the one named.

**Gap found while building (#1016).** The White Noise relays among the app's defaults accept only the event kinds White Noise needs (`core/crates/marmot/src/runtime/deployment.rs`), so they may refuse kind 24910. Then only `relay.peoples.chat` of the three defaults would carry a link, and "at least two" (6.1) would not hold. This must be checked against the real relays before release (task #1020 could not: it publishes nothing to public relays, see 6.14); until then a session succeeds when at least one relay takes each message. *Checked on 10 December 2026: all three defaults refuse it. The rule that followed is in 6.14, "Real relays" (#463).*

### 6.11 Flow A, as built (#1017)

`core/crates/linking/src/flow_a.rs` is the protocol; `core/crates/domain/src/identity/linking/device.rs` drives it on both devices with MDK's pairing; `core/crates/domain/src/api/linking.rs` offers it to the screens (`showLinkCode`, `scanLinkCode`, `approveCodeLink`, `answerLinkSignIn`, `cancelCodeLink`, `codeLinkState`, and the event `codeLinkChanged`). The tests are `linking/flow_a_tests.rs` (the protocol over a relay that hands everything to everybody) and `core/crates/domain/src/api/linking_tests.rs` (two installations of the app and a relay in the process).

Deviations and gaps, each a decision of this implementation for reviewers:

- **Flow A's transcript has no Target Nostr key** (6.2). Nothing is lost: the Target's one-time key only carries events, and what reaches the Target is bound by `Te_pub`, which only the QR code carries, and by `tag_t`, which only the holder of `te` can make. The pinned vectors of `core/crates/linking/src/tests.rs` changed with it.
- **The bind tag names the new device's slot, not its KeyPackage reference** (6.7 step 4). MDK v0.19.0 shows the existing device only the slot of a request (`DeviceLinkPrompt.slot_id_hex`); the new device reads its own from MDK's key-package record (`stable_slot_id`). MDK derives the slot from the KeyPackage the request names, and its seven emoji already bind the KeyPackage reference (`marmot-pairing/src/sas.rs`, `SessionBinding`), so equal emoji for one slot are what the user would have compared.
- **Which prompt the Source links.** The Source waits for the Target's S4, then links the one prompt in `comparing` whose emoji and slot that tag verifies, and only then sends its own S4. No prompt within 30 seconds (another device answered, the emoji differ): the Source sends S5 "not matched" and both end (no step 5 since #483; another device's answer is asked again, 6.15). The Target ends after 60 seconds without a matching S4, which is longer than the Source looks.
- **The seven emoji's numbers** are read from MDK's emoji by Matrix's table (`marmot_pairing::SAS_EMOJI`); MDK's snapshot shows the emoji, not their numbers.
- **The account's setup.** MDK links only a set-up account. After "Sign in as …? Yes", the Target runs the setup as far as it goes without the user (the app's `advanceOnboarding` with the single-device notice acknowledged). When a step needs the user (no published profile, a relay list to repair), the key stays installed, the Target ends with `setupNeeded` and the Source with `linkFailed`; the user finishes the setup and links from the devices page by MDK's emoji comparison.
- **Device authentication** (6.6 item 2) is asked by `approveCodeLink` itself where the phone can authenticate its owner; a computer has no such prompt in this app. The app lock is the front end's.
- **Live camera only** (6.6 item 3) is for the screens: the back end cannot tell where a text came from.
- **Revealing the key on the Source** uses MDK's `reveal_nsec`, which audit-logs it and marks the key as handled insecurely for good, as an export does.
- **S2's relay list** is the account's NIP-65 list (at most ten). The Target does not use it yet: MDK's setup reads the published lists.
- **Timeouts.** After A2 the Source waits 30 seconds (as flow B's handshake) for S1; the Target's code renews every two minutes until A1 arrives; S2 and the device-group step each have the ten minutes of the approval and of MDK's pairing.

### 6.12 Flow B, as built (#1018)

`core/crates/linking/src/flow_b.rs` is the protocol (6.3, the rows of 6.4); `core/crates/domain/src/identity/linking/device.rs` drives it on both devices, and from the approval on, both flows share their steps (S2, "Sign in as …?", 6.7). The commands are `showSourceLinkCode` (old device), `scanSourceLinkCode` (new device) and `pickLinkRow` (old device), with the states `checkEmoji` (new device) and `pickRow` (old device) and the end reason `notMatched`. The tests are `linking/flow_b_tests.rs` (the protocol over a relay that hands everything to everybody, with a scripted attacker for each case of sections 7 and 8) and `core/crates/domain/src/api/linking_tests.rs` (two installations of the app and a relay in the process). The pinned values of `knock_key`, the commitment and `knock_tag` are in `flow_b_tests.rs`.

Deviations and gaps, each a decision of this implementation for reviewers:

- **A forged B2 (gap in 6.3).** B2 carries only a nonce, and anybody who saw B1 on a relay (the relay itself included) can send one to the Target's one-time key; the document assumed only a holder of `qr_secret` would. If the Target took the first B2 as its peer, a relay could stop every flow B link. So the Target answers B3 to each different one-time key that sends a B2, at most eight (`limits::B2_SENDERS`, as the wrong-tag limit), and takes as its peer the first whose B4 verifies, which only the holder of `se` can make. Revealing `Te_pub` to a stranger costs nothing: the relays see it anyway (6.9), and the commitment was fixed before any nonce.
- **The emoji's bits.** `check` is three bytes; its first 18 bits, most significant first, are three 6-bit numbers into Matrix's table, as MDK's `SasCode::emoji_numbers` reads its 42 (`marmot-pairing/src/code.rs`).
- **A wrong B5 from the peer ends the session.** Flow A ignores a wrong A2 because anybody can send one to the Source's key before it has a peer. In flow B the peer is fixed by B1 and only its key's messages are read, so a wrong `tag_t` can only come from the device that knocked: fail closed (G4).
- **A Target that cannot verify B4 sends nothing more.** It never sends B5, so the Source ends by the thirty seconds of the handshake, not by a wrong tag.
- **The decoys.** Each decoy is three emoji drawn from the 61 that are not in the real row (repeats inside a decoy allowed, as in a real row), and the two decoys differ; the right row's place is uniform among three. The rows go to the screen without saying which is right; the back end keeps that.
- **The order of the pick and the authentication.** `pickLinkRow` checks the row first. A wrong row or "None of these" ends both devices at once (`notMatched`), without asking for the device's authentication. The right row then asks for it (6.6 item 2) and only then sends S2; if the owner is not proven, the rows stay.
- **Remote-signer accounts.** The old device shows no code for an account that signs elsewhere: the link ends `remoteSigner` before anything is on the screen, so no new device waits for a key that will not come. *Since #482 it shows one, for a join (6.15), and ends `remoteSigner` when the new device's S1 asks for the key, before any row.*
- **Two answers.** A valid B1 from a second one-time key ends the session during the handshake, the rows and the approval, and the old device tells the new one (S5 "two answers") once the channel is up. After S2 the watch stops, as 6.3 says ("before S2"). A device that scans an already used code hears no B2 and reports `noAnswer` after ten seconds (section 7); its B1 still ends the first session if it arrives before S2.
- **Ten an hour.** Each `showSourceLinkCode` counts once towards the Source's ten sessions an hour, however often its code renews; a flow A scan counts against the same limit.
- **The device-group step** is 6.7 step 4 in flow B too, as the table in 6.7 allows. The cautious alternative (step 5 in flow B) is one line in `device.rs` if reviewers prefer it.
- **Screen-capture protection** (6.6 item 4) and showing the code only on the devices page are for the screens (#1019).

### 6.13 The screens, as built (#1019)

The new device's side is `src/features/onboarding/link/LinkThisDevice.tsx`: Welcome → I already have a profile → I have my other device here (board 1.1.2, then 1.1.4 on a phone and 2.1.10 on a computer). The old device's side is `src/features/devices/CodeLinkSheet.tsx`: Settings → Linked devices → Link a new device (board 1.9.2). What the screens make of the states is `src/features/devices/codeLink.ts`. Brian added one decision on 2026-12-03: wherever a device has no camera, it offers **Import my key instead**, which opens the import of the key (paste, a saved file, or a scan of the key's code, #1010). Section 10 is not built.

Deviations and gaps, each a decision of this implementation for reviewers:

- **Which device has a camera.** The app scans on phones only (`phoneSystem`); a computer counts as having no camera. So a new computer shows its code and offers Import my key instead; a new phone shows its code and offers "Scan its code instead"; an old computer shows its code at once (flow B); an old phone opens the camera and offers "No camera here? Show a code instead" (4.2 protection 3). Section 11's open question on a computer's camera stays open.
- **The words of section 9, as the app says them.** The app says "profile" where section 9 says "account" (#1002), and its page is Settings → Linked devices, not Settings → Devices. "No camera on either: Neither device can scan? Sign in with your account key instead" is Brian's "Import my key instead". Words section 9 does not have were added for the other ends of section 7 and for the old device's "code of its own role": "That code is from a device that already has your profile. On the new device, choose I already have a profile → I have my other device here." Since #414 (UI spec U17) the Welcome back titles are "I have my other device here" for section 9's "Link to my other device" and "Use my profile key" for the key.
- **Before the camera or the code** (6.6 item 1, section 9). The warning is a step of its own with Continue; nothing is scanned or shown before it.
- **Live camera only** (6.6 item 3). The old device scans with the app's own scanner on that screen; there is no picture import or paste. The scanner passes on only a text that begins `PCL1:` and says "This is not a code for linking a device." for any other.
- **Screen-capture protection** (6.6 item 4). While flow B's code is on a phone's screen, the app keeps the screen out of recordings and the app switcher as its "Hide screen" setting does (Android's secure flag; iOS covers the app while the screen is captured), without changing the setting. A computer has no such protection yet: it needs a window permission or a command of its own, and section 11 item 7 asks whether it is worth that.
- **The app lock** (6.6 item 2). The approval asks for the system's authentication through `approveCodeLink` and `pickLinkRow`; the app lock asks for the same owner, so it does not ask again. A computer has neither.
- **Requests during a link.** The link's own MDK pairing request waits behind the sheet while the link runs (6.7 step 4). When the devices could not compare, the link ends (6.15; before #483 both fell back to 6.7 step 5). With no link running, a request of a device that signed in with its key takes the sheet's place.
- **A computer opens a session when asked** (#413, UI spec U11). On a computer (a desktop build, at any window width) the Welcome's "I already have a profile" opens this screen: it shows the code at once, with "I am new here" and "Use my profile key" as the quiet ways. That opens a flow A session on a relay with a throwaway key, renewed every two minutes (6.8, 6.11). It was the first screen itself before, so that every new person opened one too. The session ends the moment the person picks another way (leaving the screen, below), and after ten minutes without a scan the code stops renewing and the screen offers "Show a new code". The Welcome opens nothing on a relay; on a phone, I have my other device here stays behind the second.
- **Leaving a screen** ends a handover that has not moved the key yet (`cancelCodeLink`). Once the key moved, the new device cannot go back: its way on is into the chats.
- **After the key arrived but no link** (`linkFailed`, section 7): the new device opens its chats and MDK's "Signed in on another device?" offer follows. `setupNeeded` goes on to the setup of the sign-in.
- **Not built here.** The extension of section 10; a remote-signer pairing offered from the old device (6.5): it says "There is no key to send" and to use the signer app on the new device; a notice on the other devices beyond MDK's (6.6).

### 6.14 End to end, as tested (#1020)

`tests/e2e/linking.spec.ts` runs flows A and B between two or three installations of the app (each its own process, data and keys) over the tests' relay on this machine, through the screens of 6.13; `docs/e2e.md` lists the scenarios. They cover, besides both flows to the end: two answers to one flow B code, a decoy row, "None of these", Cancel on the old device's approval, "No, stop" on the new device, a code of the wrong role in both directions, a code that expired (both flows), and the import of the key on a device without a camera. After each link, neither the key nor the code is in the relay's or the apps' logs. The checks of each message (wrong tags, the commitment, `tag_s` before the emoji, sealed frames, the limits) stay where they can be forced: `flow_a_tests.rs`, `flow_b_tests.rs` and `command_tests.rs`.

Gaps and deviations found by these tests, for reviewers:

- **The scan.** The tested apps are computers, which have no camera in this app (6.13), so the tests hand the code the other screen draws to the command the camera hands it to (`scanLinkCode`, `scanSourceLinkCode`). The camera's own refusal of a text that is not a code is tested in the screens' unit tests.
- **The words of a declined link.** After "No, stop" on the new device (S5 "declined"), the old device says the link was stopped on the other device (`cancelledElsewhere`), not "declined"; the new device says "declined". Both are right for their side; section 9 has no line for either.
- **S1's platform was empty from a new computer.** Its screen showed the first code before it knew its own system; it now waits for it (fixed in `LinkThisDevice.tsx`). The platform remains a claim, only shown (6.4).
- **A code of the wrong role** is refused by the scanner before anything starts, so nothing reaches the other device and the screen that shows its code goes on, as section 7 asks.
- **Real relays (gap of 6.10) not checked.** Whether the White Noise relays among the defaults take kind 24910 still has to be tried against them before release. The factory publishes nothing to public relays, so these tests use the local relay only, which takes every kind. *Checked since, see below.*

**Real relays (#463).** Release 0.1.9 could not link: an iPhone linking a Mac ended with "Couldn't reach the network. Nothing was shared." (#403). A link session used the runtime's relays only (`lease.relays`, which are the inbox relays of `runtime/deployment.rs`: relay.us.whitenoise.chat, relay.eu.whitenoise.chat, relay.peoples.chat), for a new account and a signed-in one alike, and the code named no hints, so nos.lol and relay.primal.net were never in it. All three refuse kind 24910. A subscription was still taken, so the device that showed a code went on showing it; the first message of the device that scanned came back `OK false` from every relay, and a publish that no relay took was reported as `Unreachable`, whatever the relays had said.

The foreman's publish test on 10 December 2026 (a throwaway key, one ephemeral event of each kind per relay, approved by Brian):

| Relay | kind 24910 (linking) | kind 24133 (NIP-46, control) |
| --- | --- | --- |
| relay.us.whitenoise.chat | refused: "blocked: kind 24910 is not accepted by this relay" | accepted |
| relay.eu.whitenoise.chat | refused: same | accepted |
| whitenoise.nostrdev.com | refused: "event kind blocked by relay" | refused |
| nos.lol | accepted | accepted |
| relay.primal.net | accepted | accepted |
| relay.peoples.chat | refused: "blocked: this relay only carries Marmot messaging events" | refused |

The rule from now on:

- **Which relays.** A session uses, in this order and without repeats: the *rendezvous relays* (`RENDEZVOUS_RELAYS` in `core/crates/marmot/src/runtime/deployment.rs`, today nos.lol and relay.primal.net, with the date of this test), the runtime's relays, on the old device the account's NIP-65 relays, and the code's hints. The rendezvous relays are part of the runtime's configuration (`RuntimeConfig::rendezvous_relays`): the released app has them, development builds and tests have none, so they contact no public relay.
- **The code carries them.** The device that shows a code names its first two rendezvous relays as the code's two hints (6.1), so a device with another list, such as another version, listens and speaks on the same ones. This makes the code longer by the two addresses.
- **At least one relay.** A subscription is live once one relay confirmed it (`EOSE`); a message is sent once one relay took it (`OK true`). Relays that refuse are passed over.
- **A refusal is not an outage.** A relay's `OK false` (its message begins with a NIP-01 prefix such as `blocked:`) and a `CLOSED` subscription are refusals. When no relay took a message or a subscription and at least one refused it, the session ends `Refused`, and the screens say "The link couldn't get through" (`relaysRefused`). Only when no relay answered at all (none connected, none answered in time) is it `Unreachable`, "Couldn't reach the network".
- **Tests.** `core/crates/linking/src/tests.rs` runs sessions over relays in the test process that refuse the kind with `blocked:`, beside one that takes it, all refusing, and none listening; `core/crates/domain/src/api/linking_tests.rs` links two installations of the app whose own relay refuses the kind and whose rendezvous relay takes it, and ends with `relaysRefused` when there is none.
- **Recovery** (`docs/recovery-protocol.md`, kind 24470) has no code yet. When it is built on this base, it takes the same rule; its kind must be tried against the relays as 24910 was.

### 6.15 After a key sign-in: joining by a scan (spike #474)

Built: the core in #482 and #483, the screens in #484, end to end in #485 (below). Brian decided on 10 December 2026 that linking is by QR code only, with no "Do they match? Yes / No" screen. A device that signed in with the profile key therefore joins the device group through the same scanned channel, and the study is in [`docs/spikes/474-join-by-scan.md`](spikes/474-join-by-scan.md). Its result:

- **The session.** Flow A or B as it is, up to the approval. The new device sends S6 (S1's fields and its profile's public key) in place of S1; the old device, after the approval, sends S7 (the profile's public key and its slot) in place of S2. **No key is sent or read.** The new device then asks MDK to be linked, and 6.7 step 4 runs unchanged.
- **No step 5.** Where the devices cannot compare, the link ends and says why; nobody is shown the emoji. When another linked device answered MDK's request first, the new device asks again, at most three times.
- **Why not pairing values in the code.** A scan authenticates one direction, MDK's confirmations are keyed by a secret that an attacker in the session holds, and marmot-app shows the app only the emoji and the new device's slot. The result of the scan has to come back over a channel the scan keyed, which is 6.1's.
- **What it adds.** Whoever holds the profile key can no longer get a device linked by one tap on a request they sent: the old device links only inside a session the user started with a camera.
- **MDK.** Nothing is needed for two devices. For three or more, a host option to answer a request only when asked would remove the race of the open question in section 11 ("Which device answers MDK's request").

**The core, as built (#482, the spike's card 1).** `core/crates/linking/src/frame.rs` has S6 to S8 and the reasons 8 and 9 (pinned contents in `core/crates/linking/src/tests.rs`); `flow_a.rs` and `flow_b.rs` let the Target open with S1 or S6 and the Source read either; `device.rs` runs the join on both devices. The commands are `showJoinCode` and `scanJoinCode` (new device, with the scope's id); the old device's are unchanged and its `approve` and `pickRow` states say `join`. The tests are in `linking/flow_a_tests.rs`, `linking/flow_b_tests.rs` and `core/crates/domain/src/api/linking_tests.rs`. Decisions of this implementation, for reviewers:

- **S8, Join heard, is new: the spike has no such frame.** An older Source drops S6 unread (its wire refuses the type) and waits for an S1 that never comes; it ends `timedOut` after thirty seconds and sends nothing. Without a word from the Source the Target could not tell that from a user who takes minutes to approve. So a Source that knows joins sends S8 at once after an S6 for its own profile, and a Target that hears nothing in thirty seconds ends `otherDeviceOutdated` ("Your other device has an older version of peoples.chat. Update it and try again.").
- **The same-profile check is before the user is asked.** S6 for another profile ends both devices `otherProfile` before the approval or the rows. A go (S7) that names another profile than the Target's ends it `failed`.
- **No key is read.** The Source never calls `reveal_nsec` in a join, so nothing is audit-logged and the key is not marked as handled insecurely; `CodeLinks::key_reads` counts the reads and the command tests check it is zero after a join. A remote-signer profile shows a flow B code now, and links a join in either flow; only a Target that sends S1 (asks for the key) is refused, `remoteSigner`.
- **The request is made after the go.** The Target cancels a request it still has (`cancelDeviceLink`), then calls `startDeviceLink`, so no request is live outside the session.
- **The ends of 6.7 step 4 in a join.** When a prompt asked in this session ended "answered elsewhere" or "added elsewhere" on the Source, both end `answeredElsewhere`; when no prompt verifies the Target's tag within thirty seconds, both end `notVerified` (the words of `end-verification-failed`). The Target cancels its request in both.
- **Not in this card** (the spike's cards 2 and 3): asking again after "answered elsewhere", removing step 5 from flows A and B, and the screens that start a join. The words of the four new ends are there so the screens can tell them.

**No step 5, as built (#483, the spike's card 2).** `compareCodes` is gone from the back end: flows A and B with a key, and the join, end the same ways when the devices cannot check each other. In `device.rs`:

- **Answered elsewhere, three tries.** When a prompt asked in this session ended "answered elsewhere" or "added elsewhere" on the Source, the Source sends S5 "answered elsewhere" (reason 9) and keeps the channel open; the Target cancels its request and asks MDK again, and sends its S4 for the new emoji. A prompt the Source counted once is not counted again. Both count the tries (`LINK_TRIES`, three); after the third S5 both end `answeredElsewhere`, and the Target cancels its request. Each answer counts towards the ten an hour of the device that gave it.
- **Not matched.** No prompt verifies the Target's tag within thirty seconds (the emoji differ, no request for that slot came, or two requests are live, so MDK answers neither): the Source sends S5 "not matched", both end `notVerified`, and the Target cancels its request. A Target that receives an S4 that does not verify does the same. Two live requests (`competingRequests`) are not told apart from the others: MDK links none while they last, so the thirty seconds run out.
- **MDK refuses** (`startDeviceLink` fails, the request ends, the link does not complete): `linkFailed`, as before. After a key moved, the new device stays signed in in every end of this step.
- **The step's MDK calls** go through `LinkStep` (`MdkStep` on the app's runtime), so that a test can say which device answers a request first: MDK answers by itself, and a paused device catches up on gift wraps in random order (their times are randomised), so real installations cannot be made to lose a race on purpose.
- **Tests.** `linking/link_step_tests.rs` runs the step on both devices over a real channel, with MDK scripted for three devices of one profile: the third answers first and the second request links; the third request is the last and still links; the third answers first three times, so both end `answeredElsewhere`, nothing is confirmed or linked and the last request is cancelled; other emoji end both `notVerified` without asking again; MDK refusing ends both `linkFailed`. `core/crates/domain/src/api/linking_tests.rs` runs three real installations where an attacker with the key answers first and links whatever asks: the new device never joins the attacker's group, and is linked to the user's or ends with nothing linked and no request live.

**End to end, as tested (#485, the spike's card 4).** `tests/e2e/linking.spec.ts` runs the join between installations of the app over the tests' relay (`docs/e2e.md`): a computer signs in with the key, is offered "Signed in on another device?", and joins by flow A (the old device scans its code; the approval says `join`) and, from Linked devices → Link this device, by flow B (it scans the old device's code; the rows say `join`). In both, neither device shows "Sign in as …?" or an emoji comparison, the new device keeps its one profile, both list each other, and neither the key (`nsec1…` and hex) nor the code is in the relay's or the apps' logs. A third computer then joins through the device that joined first, while the first device, linked too, answers MDK's request by itself; when that answer wins three times the third device says `answeredElsewhere` and the test tries again, at most three sessions. Found by these tests, for reviewers:

- **The race of the spike's section 6 did not end a session in these runs.** In the runs of the third device on 11 December 2026 no session ended `answeredElsewhere` (no screenshot of that end was taken, and a scenario took 14 to 18 s); once the other linked device's app showed the request it had answered, ended ("Already linked: Third laptop was added by Computer"). Whether a device in no session presents that request depends on timing, so the test checks it whenever it shows: no Link, no emoji.
- **A device that signed in with the key reads the profile's pairing messages too.** Before it is linked, the third device was once shown the laptop's earlier request as "New sign-in: a device signed in with your profile key", and "Signed in on another device?" waited behind that sheet. Both are true (another device does hold the key), so nothing was changed; it is noted for the screens' next revision.

### 6.16 QR code only, the screens (#473)

Brian's decision of 10 December 2026 (top of this document) as the screens build it. `docs/ui-decisions.md` item 131 has the list.

- **Both directions where there is a camera.** On a phone, "Link a new device" opens the camera (flow A) with "No camera here? Show a code instead" (flow B), and flow B's screen has "Scan a code instead"; "I have my other device here" shows its code (flow A) with "Scan its code instead" (flow B), and its camera has "Show a code instead". A computer has no camera in this app (6.13): the old one shows its code at once, the new one shows its code and offers "Import my key instead", which signs in and does not link.
- **No emoji comparison for the user.** The screens that linked by MDK's emoji comparison are gone: Link to another device and its "They match", the old device's "They match. Link it", Add a new device, "Signed in on another device?", the banner "Linking this device", and "Link this device…" on a sign-in. A request of a device that signed in with its key still reaches the old device, which shows no emoji and no way to link it: "Link new devices with a code.", with "This was not me" and "Not now".
- **6.7 step 5.** Gone from the back end too (#483, 6.15): where the devices could not check MDK's emoji over the channel, both end `notVerified`, or `answeredElsewhere` after three tries, and the new device's request is cancelled. The new device, signed in by the key, tells these ends with a way into its chats, as after `linkFailed`.
- **The words of the errors**, in English and Danish: a wrong row or "None of these" says "You didn't tap the row your new device shows, so nothing was shared"; a scan with no answer says "A code changes every two minutes, so that one may have expired"; the relays keep "The link couldn't get through" and "Couldn't reach the network" (6.14).
- **A device that signed in with its key**, or whose link ended `linkFailed`, is linked by a join (6.15, #484): "Signed in on another device?" or Linked devices → Link this device. A White Noise device cannot join: it asks by a bare request, which this app shows as a sign-in to review.

## 7. Failure cases

| Case | What happens |
| --- | --- |
| A relay drops everything | Both sides time out. Nothing was sent. |
| Flow A: the Target's screen is photographed | The thief lacks the Target's private key and cannot read S2. They can send their own A1; if the real one also arrives, the Target sees two and ends the session. |
| Flow B: someone else scans the code first, and the user's device scans too | The Source sees two valid B1s and ends the session. It says two devices answered and asks the user to make sure nobody else can see the screen. |
| Flow B: someone else scans the code and the user's device does not get through | The Source shows rows. The new device shows no emoji, or is still on the camera. The user taps "None of these". No key moves. |
| Flow B: the emoji differ | The user taps "None of these". No key moves. |
| Flow B: the code changed while the new device was scanning | No answer within ten seconds. The new device opens the camera again. |
| A device scans a code of its own role | It stops and says which screen to open on the other device. |
| The new device is closed mid-way | The Source times out and erases the frame. If S2 was already delivered, the Target has the key; the Source shows the device under sign-ins to review. |
| The Source is closed after S2 | The Target is signed in but not linked. It offers linking again, by MDK's existing "Signed in on another device?" offer. |
| Both devices show a code and neither scans | Both codes keep renewing. Each screen has the button to scan instead. |
| Neither device has a camera | The new device offers sign-in with the key. The extension would cover this case. |
| The device group is full, or MDK refuses | MDK's refusal text, as today. The key has moved; the device is signed in and unlinked. |

## 8. Abuse cases and what is left

| Attack | Result |
| --- | --- |
| A relay acts as man in the middle, either flow | Fails: it has neither the QR secret nor the key that is only in the QR code, so it cannot compute any tag. |
| Someone nearby reads the emoji or the rows | Nothing gained. They are not secrets. |
| Flow A: someone captures the Target's code **and** controls a relay | They suppress the real A1 and send their own. The Target signs in to the attacker's account under a copied name. The old device reports failure and no link appears on it. The user's key is safe; anything typed into the new device goes to the attacker until the user notices. |
| Flow B: someone captures the Source's code, with or without a relay | They get a session and the Source shows its rows. The user's new device shows nothing that matches. The key moves only if the user taps the attacker's row anyway: one chance in three for a blind tap. |
| Flow B: the mirror of the flow A case | Does not exist. The Target scanned the Source's key, so nobody else can sign it in. |
| Flow B: man in the middle with two codes. The attacker scans the Source's code and gets the user's new device to scan the attacker's code. | The attacker needs both sessions to give the same three emoji. With commit and reveal they cannot steer either, so 2^-18 per attempt. If the emoji differ the user stops. If the attacker does not relay, the new device asks "Sign in as …?" for the attacker's account. |
| Flow B: a live screen share, attacker scans every new code | Linking fails each time (two answers) for as long as the share runs. Denial of service only. The message tells the user why. |
| A phisher gets the victim to scan and approve (flow A), or to show the code and tap the named row (flow B) | **Succeeds.** The attacker holds the identity key for good and a linked device until it is removed. Mitigations: 6.6, the wording in section 9, and the notices on other devices. |
| A stolen, unlocked phone | The thief can link their own device. Device authentication before S2 is the barrier. |
| A lost device, later | Removing it from the device group ends its access to chats. It still holds the identity key. MDK's compromise warning exists for this; the user cannot be told the thief has been stopped. |
| The holder of a stolen account key interferes with MDK's pairing | Fails as today: the emoji differ, whether a person or step 6.7.4 compares them. |

## 9. Wording

English first; every string goes through the translation layer. The main path never says "key", "relay", "QR" or "encryption".

**New device**

| Step | Text |
| --- | --- |
| Welcome | **I already use peoples.chat** → **Link to my other device** |
| Code screen (flow A) | **Scan this with your other device.** On your other device, open Settings → Devices → Link a new device. |
| Under the code | **No camera on your other device?** Scan its code instead |
| Scanner (flow B) | **Point at the code on your other device.** On your other device, open Settings → Devices → Link a new device. |
| Emoji (flow B) | **Tap these on your other device.** (three emoji with names) |
| Waiting | **Waiting for your other device…** |
| Confirm | **Sign in as Anna?** · Yes, that's me · No, stop |
| Done | **You're in.** Your chats are on their way. |
| Wrong code | **That code is from another new device.** Open Settings → Devices → Link a new device on the device you already use. |
| No camera on either | **Neither device can scan?** Sign in with your account key instead |
| Timeout | **That took too long.** Nothing was shared. Try again |
| Failure | **Something got in the way.** Nothing was shared. Try again |

**Old device**

| Step | Text |
| --- | --- |
| Entry | Settings → Devices → **Link a new device** |
| Before the camera or the code | **Only link a device that is in front of you.** Nobody from peoples.chat, and no group or contact, will ever ask you to do this. |
| Scanner (flow A) | **Point at the code on your new device.** · No camera here? Show a code instead |
| Code screen (flow B) | **Scan this with your new device.** Keep this code to yourself. Don't send it to anyone and don't show it on a call. |
| Rows (flow B) | **Link "Anna's phone"?** Your new device shows three pictures. Tap the same row here. (three rows) · None of these |
| Wrong row | **Stopped.** The devices did not match, so nothing was shared. Tap Cancel on your new device too. |
| Two answers (flow B) | **Stopped.** Two devices scanned this code. Make sure nobody else can see your screen, then try again. |
| Approval (flow A) | **Link this device to Anna's account?** It will be able to read and send your messages as you. Only continue if you are holding it. · Link · Cancel |
| Done | **Linked.** You can remove it at any time in Settings → Devices. |
| Other devices | **A new device was linked to your account.** Not you? Open Devices |

The rows screen in flow B is also the approval: the line "It will be able to read and send your messages as you" sits under the rows. The details view may name the technical terms for people who want them. The extension's strings are in section 10.5.

## 10. Optional extension: no camera on either device

**Status: not planned** (Brian, 10 December 2026: "No linking by typed code or number"; #473). Kept as a record of the design. Nothing in the main protocol depends on it. It reuses the transport, key schedule, sealed frames, approval and device-group step above, so adding it later changes no message of flows A and B.

### 10.1 What the user does

The new device shows a six-digit number. The user types it on the old device. Both screens then deal with seven emoji: the new device shows them, and the user taps the matching row on the old device.

### 10.2 Why a number and emoji, not a secret code

Two designs were compared.

| | Secret code with a PAKE (Magic Wormhole style) | Public number plus emoji (SAS) |
| --- | --- | --- |
| What the user handles | A code of about 12 digits, typed | 6 digits typed, then pick a row of emoji |
| If someone sees or hears it | They can race the user and receive the key | Nothing: the number and emoji are not secrets |
| "Read me your code" | Reading the code gives the key away | Reading it gives nothing away |
| A relay that interferes | Gets one guess per run (about 10^-8 with 8 secret digits) | Succeeds with probability 2^-42 if the user compares |
| A user who does not look | Still safe: the code must be typed | Unsafe unless the check forces looking (10.4) |
| New cryptography | CPace or SPAKE2, no audited current crate | None: the construction MDK already uses |

The SAS design is chosen. Its one weakness, a user who taps "yes" without looking, is reduced by making the user pick the matching row among three.

The PAKE design stays documented as the alternative. If reviewers prefer it, CPace with ristretto255 and SHA-512 per draft -21 is the recommendation, with explicit key confirmation, three decimal digits to find the session, eight secret digits and a check digit, and one failed run ending the session. Guardian recovery (#1009) proposes a PAKE for its remote case, so a PAKE may be in the app by then (section 12).

### 10.3 Messages

**The number.** Six random decimal digits, shown by the Target, valid for five minutes. It is not a secret. `rid = SHA-256(label "rid" ‖ digits)`, truncated to 16 bytes.

The exchange is `m.sas.v1` again, with the Target in the role MDK gives its new device: it commits first and reveals last.

| # | From | Body | Checks |
| --- | --- | --- | --- |
| N0 | Source | `source_nonce (16)` (a knock) | The Target ends the session if it sees two knocks from different keys. |
| N1 | Target | `session_id (32) ‖ commitment (32)` | The Source ends the session if it sees two N1s from different keys. |
| N2 | Source | `Se_pub (32)` | |
| N3 | Target | `Te_pub (32)` | The Source checks the commitment. |

```
commitment = SHA-256(label "commit" ‖ Te_pub ‖ session_id ‖ digits ‖ target_nostr_pk)
shared     = X25519, as in 6.1
transcript = purpose ‖ "number" ‖ digits ‖ session_id ‖ source_nonce
             ‖ Te_pub ‖ Se_pub ‖ target_nostr_pk ‖ source_nostr_pk
sas        = HKDF-SHA256(salt none, ikm = shared, info = label "sas" ‖ transcript, 6 bytes)
```

The first 42 bits of `sas` give seven emoji from Matrix's table, as in `marmot-pairing/src/code.rs`. The other keys are derived as in 6.1, with an empty salt.

After the user confirms on the Source, the Source sends `tag_s` and the Target answers with `tag_t`. The Source sends nothing sealed before the user has confirmed.

**Why this is safe.** The commitment fixes the Target's key before the Source's key is known, so an attacker in the middle cannot search for keys that give equal emoji on both sides. The chance of a match is 2^-42 per attempt, and each attempt needs the user to start a session.

### 10.4 The check, limits and cases

- **The check.** The Target shows its seven emoji with their names. The Source shows three rows, its own and two random decoys, plus "None of these". The right row continues; anything else ends the session.
- **Limits.** The number lives five minutes. The other limits are those of 6.8.
- **What the relays see.** Enough to recover the six digits by trying all million, and both X25519 public keys. They do not see the emoji, which need an X25519 secret.

| Case | What happens |
| --- | --- |
| Wrong number typed | No Target answers. The Source says so after a short wait. |
| Two people use the same number at once | Each side sees two peers and ends the session. Both get a new number. |
| A relay acts as man in the middle | The emoji differ, except with probability 2^-42. Succeeds if the user picks the right row without it matching, which the three rows make unlikely. |
| A relay floods knocks for all numbers | Linking by number fails for everyone while it lasts. Denial of service only. Proof of work on N0 is an open question. |
| "Type this number", then "tap this row" | Succeeds against a coached victim, as in 5.4. |

### 10.5 Wording

| Device | Step | Text |
| --- | --- | --- |
| New | Entry, under the code | **Neither device can scan?** Use a number instead |
| New | Number screen | **Type this number on your other device.** `482 915` · On your other device, open Settings → Devices → Link a new device → Use a number. |
| New | Emoji | **Find these on your other device and tap them there.** (seven emoji with names) |
| Old | Number entry | **Type the number your new device shows.** |
| Old | Emoji pick | **Which row does your new device show?** (three rows) · None of these |

## 11. For reviewers

### What to check

1. **The rule in section 1.** Is "scanned, or found by emoji on the old device" sufficient for releasing an identity key that cannot be rotated?
2. **Flow A keying (6.2).** One ephemeral-ephemeral X25519, with the QR secret as HKDF salt. Is the Target's authentication of the Source (knowledge of the QR secret) enough, given the residual case in section 8? Would HPKE in PSK mode, already present through OpenMLS, be preferable to this hand-built schedule?
3. **Flow B's claim (4.2).** That a check is necessary, and that this one is sufficient against capture, race and two-code man in the middle. In particular: the emoji appear on the Target only after `tag_s`; the commitment precedes the Source's nonce; `check` is derived from `prk`.
4. **The form of flow B's check.** Three emoji picked from three rows gives a blind tap one chance in three. Matrix types two digits (one in a hundred). Is the pick strong enough, should there be more rows, or should the old device ask for typed digits?
5. **18 bits.** Enough for flow B when each attempt needs the user to scan an attacker's code? Enough to carry MDK's 42-bit comparison in step 6.7.4, or should flow B fall back to the user's comparison?
6. **Where flow B is offered.** Behind "No camera here?" on devices with a camera, or only on devices without one?
7. **Screen-capture protection (6.6).** Is it worth its platform code, given that it cannot stop a second camera?
8. **Automatic comparison of MDK's emoji (6.7).** Is authenticating the SAS over this channel equivalent to the user's comparison in flow A? Does binding the KeyPackage reference suffice?
9. **Sealed frames (6.5).** Counter nonces, associated data, fixed padding, and erasing.
10. **Fail-closed rules.** Two peers end a session. Is the denial of service acceptable, and are there cases that should fail closed and do not?
11. **Phishing (5.4, 6.6).** Is flow A acceptable without a proximity proof, given Signal's and WhatsApp's 2025 experience? Does flow B add a remote route that outweighs its use?
12. **The extension (section 10), when it is taken up.** Is the transcription of `m.sas.v1` faithful? Is one-sided confirmation enough? Does the reviewer agree that a bearer code is worse here than a compared string?

### Open questions

- **Proximity.** FIDO hybrid proves nearness over Bluetooth. Should the flows require it where both devices have Bluetooth? It needs new platform code on five systems, and it would close most of the remote-viewer and phishing cases of flow B.
- **A check in the other direction in flow A.** For example the same three emoji, shown on the old device and found on the new one. One more step for every user; one more thing a phisher must ask for; and both flows would then look alike.
- **Scanning with a computer's camera.** Flow B with a laptop as the new device means holding a phone screen up to a webcam. Not tested in this app's desktop build.
- **Which device answers MDK's request.** MDK takes the first Answer from any linked device. Step 6.7.4 only works when the Source answers. Can the app make the Source answer first, or must it fall back?
- **Default relays as rendezvous.** A user who removed the defaults still connects to them for the minutes of a link. Acceptable? Since #463 the same holds for the rendezvous relays (nos.lol, relay.primal.net, 6.14).
- **One kind and one label prefix with guardian recovery.** `docs/recovery-protocol.md` proposes kind `24470` and labels under `peoples.chat/session/v1/`; this document proposes `24910` and `peoples.chat/handover/v1/`. One of each should be chosen before either is built.
- **The phone as a signer for the laptop** (4.5), so the key never leaves the phone. Worth a later study?
- **A delay before a new device gets history**, so a wrongly linked device can be removed first.
- **The kind number**, and whether to propose the handover as a NIP or a Marmot note so other apps can link with this one.
- **Remote-signer accounts**: is offering the existing pairing enough?
- **Proof of work on N0**, extension only, to make flooding numbers costly.

## 12. What guardian recovery (#1009) can share

`docs/recovery-protocol.md` has two ways for a guardian to release a share: in person by QR code, and at a distance by a six-digit code read out on a call.

| Part | Reusable as is | What differs |
| --- | --- | --- |
| Transport (6.1) | Yes | Recovery names its own kind and labels; see the open question above. |
| Flow A handshake (6.2) | Yes, with `purpose = recover` | This is recovery's in-person path: the new phone shows the code and the guardian's phone scans. The purpose is in every transcript, so a recovery session can never be completed as a link, nor the reverse. |
| Flow B handshake (6.3) | Possible, not needed | A guardian's phone has a camera. If it were used, the guardian would pick the row. |
| QR format with the role bit | Yes | A third role value keeps a recovery code from being read as a linking code. |
| Sealed frames (6.5) | Yes | The payload is a guardian's share, not the key. |
| The account bundle | Yes | Recovery proposes one format for the box's payload and linking's final message. S2 should be that format. |
| "Sign in as …?" and installing the key | Yes | The key is rebuilt from shares on the new device. |
| Timeouts and limits (6.8) | Yes | A guardian may need longer than ten minutes. |
| The extension (section 10) | Not as it stands | For the remote case recovery proposes a typed secret code with a PAKE, because the guardian's device and the new phone share nothing beforehand. Section 10.2 argues for a compared string, whose emoji could be read aloud on a call. Reviewers should settle this once for both documents. |
| Device-group step (6.7) | No | There is no old device. The recovered device uses MDK's `start_fresh`. |

The wording must keep the two apart. Linking says "only a device in front of you". Recovery is by nature help given to someone who is not there. Separate entry points and separate screens, so that one can never be mistaken for the other.

## 13. Sources

**Read in this repository and MDK v0.19.0**

- `docs/devices.md`, `docs/account-setup.md`, `docs/remote-signer.md`, `docs/ui-decisions.md` (items 17 and 95)
- `docs/recovery-protocol.md` (sections 6.7, 6.8 and 7), for this revision
- MDK `crates/marmot-pairing/` (`README.md`, `src/lib.rs`, `src/sas.rs`, `src/session.rs`, `src/message.rs`)
- MDK `crates/transport-nostr-adapter/src/pairing.rs`
- MDK `crates/marmot-account/src/nip49_export.rs`
- MDK `crates/marmot-uniffi/README.md` (unrecognized sign-ins, compromise warning)
- MDK `docs/explorations-of-multi-device.md`

**Linking in other systems**

- Magic Wormhole: https://magic-wormhole.readthedocs.io/en/latest/welcome.html · https://github.com/magic-wormhole/magic-wormhole-protocols/blob/main/client-protocol.md · https://github.com/magic-wormhole/magic-wormhole-protocols/blob/main/server-protocol.md · https://github.com/magic-wormhole/magic-wormhole.rs
- Matrix MSC4388: https://github.com/matrix-org/matrix-spec-proposals/pull/4388 · MSC4108: https://github.com/matrix-org/matrix-spec-proposals/pull/4108
- Matrix SAS, in the end-to-end encryption module: https://spec.matrix.org/latest/client-server-api/ · MSC2630: https://github.com/matrix-org/matrix-spec-proposals/pull/2630
- ZRTP, RFC 6189: https://www.rfc-editor.org/rfc/rfc6189.html
- Vaudenay, "Secure Communications over Insecure Channels Based on Short Authenticated Strings", CRYPTO 2005: https://doi.org/10.1007/11535218_19
- Rahaman and Saxena, "On the Security of E2EE Device Linking Protocols", WiSec 2025: https://spies.engr.tamu.edu/wp-content/uploads/sites/239/2025/04/On-the-Security-of-E2EE-Device-Linking-Protocols.pdf
- Albrecht, Celi, Dowling, Jones, "Practically-exploitable Cryptographic Vulnerabilities in Matrix", IEEE S&P 2023: https://eprint.iacr.org/2023/485
- Signal: https://signal.org/blog/a-synchronized-start-for-linked-devices/ · https://github.com/signalapp/Signal-Android (`Provisioning.proto`)
- Google Threat Intelligence Group, 2025-02-19: https://cloud.google.com/blog/topics/threat-intelligence/russia-targeting-signal-messenger
- WhatsApp: https://engineering.fb.com/2021/07/14/security/whatsapp-multi-device/ · https://www.whatsapp.com/security/WhatsApp-Security-Whitepaper.pdf · https://blog.whatsapp.com/one-whatsapp-account-now-across-multiple-phones
- GhostPairing, Gen Digital, 2025-12-15: https://www.gendigital.com/blog/insights/research/ghostpairing-whatsapp-attack
- Bitwarden: https://bitwarden.com/help/log-in-with-device/
- Apple Platform Security: https://support.apple.com/guide/security/secc7d85209d/web (Watch pairing) · https://support.apple.com/guide/security/sec0a319b35f/web (Keychain) · https://support.apple.com/guide/security/sec3e341e75d/web (escrow)
- FIDO CTAP 2.2, hybrid transports: https://fidoalliance.org/specs/fido-v2.2-rd-20241003/fido-client-to-authenticator-protocol-v2.2-rd-20241003.html
- Threema cryptography whitepaper: https://threema.com/assets/documents/threema-cryptography-whitepaper.pdf

**PAKEs and libraries**

- RFC 9382 (SPAKE2): https://www.rfc-editor.org/rfc/rfc9382.html · RFC 9383 (SPAKE2+): https://www.rfc-editor.org/rfc/rfc9383.html · RFC 9807 (OPAQUE): https://www.rfc-editor.org/rfc/rfc9807.html
- CPace: https://datatracker.ietf.org/doc/draft-irtf-cfrg-cpace/ · CFRG selection: https://github.com/cfrg/pake-selection
- Eaton and Stebila, "The quantum annoying property of password-authenticated key exchange protocols": https://eprint.iacr.org/2021/696
- Matter passcode attempts: https://eprint.iacr.org/2025/1268
- Crates: https://docs.rs/spake2 · https://github.com/RustCrypto/PAKEs · https://github.com/facebook/opaque-ke · https://github.com/1Password/cpace · https://github.com/jedisct1/rust-cpace · https://crates.io/crates/pakery-cpace · https://crates.io/crates/hpke-rs
- NCC Group review of `opaque-ke`: https://research.nccgroup.com/2021/12/13/public-report-whatsapp-opaque-ke-cryptographic-implementation-review/

**Nostr and Marmot**

- NIPs 01, 13, 40, 42, 44, 46, 49, 55, 59 and the kinds table: https://github.com/nostr-protocol/nips
- NIP-44 audit, Cure53, December 2023: https://cure53.de/audit-report_nip44-implementations.pdf
- NIP-41 proposal: https://github.com/nostr-protocol/nips/pull/829 · Linked keys: https://github.com/nostr-protocol/nips/issues/1810
- Marmot multi-device note: https://github.com/marmot-protocol/marmot/blob/master/ideas/multi-device.md · `account-devices-v1`: https://github.com/marmot-protocol/marmot/blob/master/app-components/account-devices-v1.md
- Least Authority, Marmot protocol review summary, April 2026 (not read): https://leastauthority.com/wp-content/uploads/2026/04/Least-Authority-White-Noise-Marmot-Protocol-Review-Summary-Report.pdf

**Not verified**

- The exact change Signal made to linking after February 2025; press reports describe a warning and a confirmation.
- WhatsApp's own description of the typed-code cryptography. The table relies on its announcement and on a third-party reimplementation.
- The 2^-k bound as stated in Vaudenay's paper, quoted here from the Matrix spec and RFC 6189.
- Whether Magic Wormhole or its ports have had an independent audit; none was found.
- Signal's and Bitwarden's licences, given from memory.
- The Google report page did not load; its content is taken from summaries.
- Whether kind 24910 is free.
- For this revision, no new public sources were fetched. Flow B's analysis is this document's own reasoning and has not been checked by a tool or a formal model.
- The direction of Matrix's two-digit check (shown on the scanner, typed on the device that showed the code) is carried over from the first version's reading of MSC4108 and was not re-read.
- Screen-capture protection per platform (6.6) is from memory and was not tried in this app: a secure-window flag on Android, content protection for windows on macOS and Windows, capture detection only on iOS, nothing dependable on Linux.