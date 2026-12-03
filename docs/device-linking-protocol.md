# Keyless device linking: research and protocol description

Status: proposal for security review, 2026-12-03 (task #1011). Nothing here is built, and the kind number, labels and limits are proposals.

## 1. Summary

**What the user does.** On the new device they choose "Link to my other device". Then one of two things happens:

- **Scan.** The new device shows a QR code. The old device scans it, the user approves, and the new device is signed in and linked.
- **Number and emoji.** When the old device cannot scan, the new device shows a six-digit number. The user types it on the old device, both screens show seven emoji, and the user taps the matching row on the old device.

In neither case does the user see, type, copy or choose a key or a password.

**What happens underneath.** There are two stages.

1. **Handover.** The two devices build an encrypted channel over the relays and the old device sends the identity key through it. This stage is new.
2. **Link.** The new device, now signed in, joins the account's device group through MDK's existing emoji pairing, unchanged. The two devices can compare MDK's emoji for the user over the handover channel, so the user does one check instead of two.

**The rule the design rests on.** The old device releases the identity key only to a public key that it either scanned itself or that the user confirmed by comparing emoji. Nothing the user reads, types or says aloud is a secret that lets someone else take the key.

**The main choices.**

| Choice | Decision | Why |
| --- | --- | --- |
| Camera path | The new device shows the QR code, the old device scans | Works for a laptop without a camera. Someone who photographs the code cannot get the key. |
| No-camera path | A short public number plus an emoji comparison (SAS), not a typed secret code with a PAKE | A PAKE code is a bearer secret: whoever sees or hears it first gets the key. The emoji construction is the one MDK already ships. CPace is not yet an RFC and has no audited, current Rust crate. |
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
| **Magic Wormhole** | A short code (`7-crossover-clockwork`): the number picks a mailbox on a rendezvous server, the words are a SPAKE2 password. First encrypted message confirms the key. | Type the code. 16 bits by default; a wrong guess burns the code. | In use since 2016. No audit report found. | Python: MIT. Rust port: EUPL-1.2. | The model for "short code plus PAKE". The code is a bearer secret (section 4.2). |
| **Matrix QR login** (MSC4108, MSC4388) | QR carries an X25519 key and a rendezvous id; either device may show it. HPKE channel (X25519, HKDF-SHA256, ChaCha20-Poly1305). | Scan, then a two-digit check code shown on the scanner and typed on the other device. | MSC4388 merged 2026-11-18. MSC4108 in final approval. Not in a released spec. | Apache-2.0 (proposals) | Close model for the scan path. Needs a homeserver rendezvous; relays replace it. |
| **Matrix SAS** (`m.sas.v1`) | Commit, X25519, reveal, HKDF. Seven emoji from 64 (42 bits) or three numbers. HMAC confirmation. | Compare emoji on both screens. | In the spec since 2019, fixed once in 2020 (MSC2630: keys were missing from the HKDF info). Follows ZRTP (RFC 6189) and Vaudenay 2005. No dedicated formal model found. | Apache-2.0 | Chosen for the no-camera path. Already in MDK. |
| **Signal** | New device shows a QR with a provisioning address and a Curve25519 key. The phone encrypts identity keys and more to it (ECDH, HKDF, AES-CBC, HMAC). | Scan. | Long deployed. In 2025 Google reported state-backed phishing with malicious linking QR codes. | AGPL-3.0 (from memory) | Same shape as the scan path, and the main warning for it. |
| **WhatsApp** | Each device has its own identity key, signed by the phone. Link by QR, or by an 8-character code shown on the new device and typed on the phone. | Scan or type. | Deployed at scale. "GhostPairing" (Dec 2025) phishes the typed code. | Closed | Shows that a code the victim types in is phishable at scale. |
| **Bitwarden "log in with device"** | New device posts a public key. An approved device compares a fingerprint phrase and encrypts the user key to it. | Compare a phrase, approve. Request expires in 15 minutes. | Deployed. | Server AGPL-3.0, clients GPL-3.0 (from memory) | Same idea as the SAS path, with words instead of emoji. |
| **Apple** | Watch pairing: an animated pattern read by the camera, or a 6-digit PIN through SPAKE2+. Keychain: a sponsor device signs the new one in. Escrow: SRP to hardware with ten tries. | Scan, PIN or approve. | Documented in the Platform Security guide. | Closed | Short PINs are safe there because hardware counts the tries. No such counter exists on relays. |
| **FIDO hybrid** (CTAP 2.2) | QR carries a P-256 key and a secret. The phone must also be heard over Bluetooth. Noise handshake through a tunnel. | Scan, plus proximity. | Standardised and widely deployed for passkeys. | Spec | The only design here that defeats remote QR phishing. Bluetooth is an open question (section 10). |
| **Threema** | QR carries a 32-byte key. X25519 handshake, then the devices "map the path hash to emojis" for the user to compare. | Scan and compare emoji. | Whitepaper, version of 2026-06-26. | Apps AGPL-3.0 | Precedent for QR and emoji together. |
| **NIP-46** | Remote signing over kind 24133, started by a `nostrconnect://` QR or a `bunker://` link. The key stays on the signer. | Scan or paste. | Widely used in Nostr. | Public domain | Not a transfer. Considered as an alternative (section 4.4). |

One paper bears directly on this design. Rahaman and Saxena (ACM WiSec 2025) show that deployed QR linking can be attacked by anyone who captures the code, in the browser or by looking at the screen. They propose a compared short string as the defence, because overhearing it helps nobody. This design follows that reasoning.

### 3.2 PAKEs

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

No PAKE crate is both audited and current. The chosen design needs no new cryptographic dependency.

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

### 4.1 Scan: the new device shows, the old device scans

The QR code carries the new device's fresh public key. The old device encrypts to exactly that key, so a person or camera that captures the code learns nothing that opens the key. This is Signal's and WhatsApp's shape. It works when the new device is a laptop without a camera.

The code also carries a 16-byte secret, used only so the new device can tell that the sender saw its screen.

### 4.2 No camera: a number and emoji, not a secret code

Two designs were compared for the case where the old device cannot scan.

| | Secret code with a PAKE (Magic Wormhole style) | Public number plus emoji (SAS) |
| --- | --- | --- |
| What the user handles | A code of about 12 digits, typed | 6 digits typed, then pick a row of emoji |
| If someone sees or hears it | They can race the user and receive the key | Nothing: the number and emoji are not secrets |
| "Read me your code" | Reading the code gives the key away | Reading it gives nothing away |
| A relay that interferes | Gets one guess per run (about 10^-8 with 8 secret digits) | Succeeds with probability 2^-42 if the user compares |
| A user who does not look | Still safe: the code must be typed | Unsafe unless the check forces looking (section 6.4) |
| New cryptography | CPace or SPAKE2, no audited current crate | None: the construction MDK already uses |
| Reuse for guardians (#1009) | Bad: a helper on a phone call must hear the code | Good: emoji can be compared aloud |

The SAS path is chosen. Its one weakness, a user who taps "yes" without looking, is reduced by making the user pick the matching row among three.

The PAKE path stays documented as the alternative. If reviewers prefer it, CPace with ristretto255 and SHA-512 per draft -21 is the recommendation, with explicit key confirmation, three decimal digits to find the session, eight secret digits and a check digit, and one failed run ending the session.

### 4.3 Throwaway keys on the existing relays

The new device has no identity yet, so MDK's "gift wrap to the account itself" cannot carry the handover. Each side makes a one-time Nostr key and uses one new ephemeral kind. The inner messages carry their own encryption, bound to this protocol, so the security does not depend on NIP-44 or on the relays.

Ephemeral gift wraps (kind 21059) would hide the kind from the relay. They were not chosen: the number path has nothing secret from which to derive a recipient key, and two transports are worse than one.

### 4.4 Alternatives not chosen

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
| **Someone nearby** | See or photograph either screen, including the QR code, number and emoji. Overhear. | Touch an unlocked device. |
| **Holder of a lost phone** | Anything the app allows without unlocking; everything if the phone is unlocked. | Pass the system's device authentication. |
| **Phisher** | Talk to the user by phone or chat, send pictures and links, run their own copy of the app. | See the user's screen, unless the user shares it. |
| **Holder of the stolen account key** | Read and send MDK pairing messages. | Pass the emoji check. |

Out of scope: malware on either device, a malicious build of the app, and breaks of the primitives. Combined attackers are considered where they matter (section 8).

### 5.3 Goals

- G1. The key reaches only a device whose public key the old device scanned or the user confirmed.
- G2. The new device accepts a key only from the device that saw its QR code or showed the same emoji.
- G3. A relay learns nothing about the account, the key or the emoji.
- G4. Failures are closed: on doubt the session ends and no key moves.
- G5. Every session ends by itself.

Not goals: forward secrecy of the identity key after handover (the key itself is long-term), hiding that a link is happening, and availability against a relay that drops events.

### 5.4 Phishing

In every flow below, the attacker runs the new-device side and the victim holds the old device.

- **"Scan this code."** The attacker sends a picture of their QR code and talks the victim into scanning it from the link screen. This is the 2025 Signal attack.
- **"Type this number."** The attacker reads out their six digits, then tells the victim which row to tap. This is the WhatsApp GhostPairing pattern, with one more step.
- **"Read me your code."** With this design the victim has nothing to read out that helps. The number and emoji are public values. This is the main reason for the choice in 4.2.

No cryptography distinguishes a coached victim from a real link. The mitigations are in section 6.6.

## 6. The protocol

Terms: **Source** is the old device, which holds the key. **Target** is the new device. Labels are ASCII strings beginning `peoples.chat/handover/v1/`. `purpose` is `link` here and would be `recover` for #1009.

### 6.1 Transport

- **Kind.** One ephemeral kind, proposed `24910`. It is not registered; check the NIP table and Marmot's kinds before use.
- **Keys.** Each side generates a fresh Nostr key per session and signs its events with it. These keys authenticate nothing; they exist so relays accept the events.
- **Tags.** `["x", <rid hex>]` on the first message of a session, `["p", <peer's one-time key>]` after that, and `["expiration", <time>]` on all.
- **Content.** Base64 of `version (1) ‖ type (1) ‖ body`. After the handshake, bodies are sealed frames (6.5).
- **Relays.** The app's built-in default relays, at least two. The QR code may add up to two more. Each message goes to all of them and duplicates are dropped by event id.
- **Liveness.** Ephemeral events reach only live subscribers. The Target subscribes before it shows anything, and the Source speaks first.

### 6.2 Scan path

**QR content.** Plain text, not a link, so the system camera and other apps do nothing with it:

```
PCL1:<base32 of: flags (1) ‖ Te_pub (32) ‖ qr_secret (16) ‖ optional relay hints>
```

- `Te_pub` is the Target's fresh X25519 public key.
- `qr_secret` is 16 random bytes.
- `rid = SHA-256(label "rid" ‖ qr_secret)`, truncated to 16 bytes.

The Target shows a new code, with a new key and secret, every two minutes.

**Messages.**

| # | From | Body | Checks |
| --- | --- | --- | --- |
| Q1 | Source | `Se_pub (32) ‖ source_nonce (16) ‖ tag_s` | Target recomputes `tag_s`. A wrong tag is ignored; after eight the session ends. Two different valid Q1s end the session. |
| Q2 | Target | `tag_t` | Source recomputes `tag_t`. |

**Keys.**

```
shared   = X25519(se, Te_pub) = X25519(te, Se_pub)        reject all-zero output
transcript = purpose ‖ "scan" ‖ rid ‖ Te_pub ‖ Se_pub ‖ source_nonce
             ‖ target_nostr_pk ‖ source_nostr_pk
prk      = HKDF-Extract(salt = qr_secret, ikm = shared)
k_x      = HKDF-Expand(prk, label x ‖ SHA-256(transcript), 32)
           for x in: confirm_s, confirm_t, seal_s2t, seal_t2s, bind
tag_s    = HMAC-SHA256(k_confirm_s, transcript)
tag_t    = HMAC-SHA256(k_confirm_t, transcript)
```

**What each side knows afterwards.** The Source knows that only the device whose screen it scanned can read the channel. The Target knows the peer saw its screen. There is no emoji step in the handover.

### 6.3 Number path

**The number.** Six random decimal digits, shown by the Target, valid for five minutes. It is not a secret. `rid = SHA-256(label "rid" ‖ digits)`, truncated to 16 bytes.

**Messages.** The exchange is `m.sas.v1` again, with the Target in the role MDK gives its new device: it commits first and reveals last.

| # | From | Body | Checks |
| --- | --- | --- | --- |
| N0 | Source | `source_nonce (16)` (a knock) | The Target ends the session if it sees two knocks from different keys. |
| N1 | Target | `session_id (32) ‖ commitment (32)` | The Source ends the session if it sees two N1s from different keys. |
| N2 | Source | `Se_pub (32)` | |
| N3 | Target | `Te_pub (32)` | The Source checks the commitment. |

```
commitment = SHA-256(label "commit" ‖ Te_pub ‖ session_id ‖ digits ‖ target_nostr_pk)
shared     = X25519, as above
transcript = purpose ‖ "number" ‖ digits ‖ session_id ‖ source_nonce
             ‖ Te_pub ‖ Se_pub ‖ target_nostr_pk ‖ source_nostr_pk
sas        = HKDF-SHA256(salt none, ikm = shared, info = label "sas" ‖ transcript, 6 bytes)
```

The first 42 bits of `sas` give seven emoji from Matrix's table, as in `marmot-pairing/src/code.rs`. The other keys are derived as in 6.2, with an empty salt.

**After the user confirms on the Source** (6.4), the Source sends `tag_s`, and the Target answers with `tag_t`. The Source sends nothing sealed before the user has confirmed.

**Why this is safe.** The commitment fixes the Target's key before the Source's key is known, so an attacker in the middle cannot search for keys that give equal emoji on both sides. The chance of a match is 2^-42 per attempt, and each attempt needs the user to start a session.

**Variant.** If the Target has a camera and the Source does not, the Source may show its number as a QR code for the Target to scan, to save typing. The emoji step stays, because the Source has scanned nothing.

### 6.4 The human check

- **Scan path.** The scan is the check. The approval screen follows (6.6).
- **Number path.** The Target shows its seven emoji with their names. The Source shows three rows: its own and two random decoys, in random order, plus "None of these". The user taps the row that matches the new device.
  - The right row continues.
  - Any other row or "None of these" ends the session, and the Source tells the user to cancel on the new device too.
- **On the Target, in both paths.** After the key arrives the Target shows the account's name and picture and asks "Sign in as …?" before it stores anything. A name can be copied, so this guards against mistakes, not against a determined attacker (section 8).

### 6.5 Sealed frames and the key

Frames use ChaCha20-Poly1305 with the direction's key and a 96-bit counter nonce starting at zero. The associated data is `version ‖ type ‖ SHA-256(transcript)`. Every frame is padded to 1024 bytes.

| # | From | Content |
| --- | --- | --- |
| S1 | Target | Hello: app version, platform, a suggested device name. All are display-only claims. |
| S2 | Source | Identity: account public key, **the identity key (32 bytes)**, the account's relay list, display name and picture address, the Source's device slot. Sent only after approval (6.6). |
| S3 | Target | Installed: sent after the Target derived the public key from the secret, found it equal to the one named, and stored the secret in the system's secret store. |
| S4 | Either | Link check (6.7), optional. |
| S5 | Either | Abort, with a reason code. |

Rules:

- The back end does all of this. The key never enters the web view, a log, the clipboard or the screen.
- Both sides erase the session keys when the session ends. The Source erases its copy of the frame after S3 or on timeout.
- An account that signs with a remote signer has no key to send. The Source offers the existing remote-signer pairing instead.

### 6.6 Approval on the old device

Before S2, the Source:

1. Shows what is about to happen, in the words of section 9, with the name of the account being linked.
2. Requires the system's device authentication (biometrics or the device passcode) where the platform has it, and the app lock where it is set.
3. Accepts a QR code only from the live camera, inside Settings → Devices → Link a new device. There is no picture import, no paste, and no link or file type that opens this screen.

After a link, every other linked device shows that a device was added. This is MDK's `devicesChanged` and sign-in review, already built.

### 6.7 The device-group step

1. The Target signs in with the key, exactly as the pasted-key path does today.
2. The Target calls `startDeviceLink`. MDK publishes a KeyPackage and a pairing Request.
3. The Source sees the request. Both sides now hold MDK's seven emoji for it.
4. **Compared by the devices.** Each side sends S4 over the handover channel:
   `HMAC-SHA256(k_bind, role ‖ MDK's seven emoji indexes ‖ the new device's KeyPackage reference)`.
   If both tags verify, the Target calls `confirmDeviceLinkMatch` and the Source calls `linkDevice`, without asking the user again.
5. **Compared by the user.** If the tags do not arrive or do not match, or a different linked device answered the request first, both screens fall back to MDK's emoji comparison as it is today.

Step 4 changes no MDK code and no Marmot message. It replaces the user's eyes with a channel the user has just authenticated, which is what a comparison is. It differs from White Noise, which always asks the user; list it under `## Differences` when built. A first version may ship step 5 only, at the cost of a second emoji comparison on the number path.

The handover channel closes when the link completes, is cancelled, or MDK's pairing times out.

### 6.8 Timeouts and limits

| Limit | Value | Reason |
| --- | --- | --- |
| QR code lifetime | 2 minutes, then a new one | MDK's exploration baseline; limits the use of a photographed code. |
| Number lifetime | 5 minutes | Time to find and unlock the other device and type. |
| Handshake to approval | 10 minutes | As MDK's pairing. |
| Live sessions per device | 1 | A second start ends the first. |
| Sessions a Source starts | 10 an hour | As MDK's answers per hour. |
| Wrong Q1 tags tolerated | 8 | Junk must not end a session; a flood must. |
| Event `expiration` | Session end | Courtesy to relays, not a security measure. |

### 6.9 What the relays see

| They see | They do not see |
| --- | --- |
| That two addresses ran a device link at this time, on this kind | Which account, or any long-term key |
| Two one-time public keys and the `rid` | The QR secret or the identity key |
| In the number path, enough to recover the six digits by trying all million | The emoji, which need the X25519 secret |
| Message sizes (fixed) and timing | Names, device names, relay lists |
| Later, the same addresses connecting as the account | |

The last row means a relay can connect the link to the account by address and timing. That is true of signing in by any method. The app's proxy setting applies to these connections as to all others.

## 7. Failure cases

| Case | What happens |
| --- | --- |
| A relay drops everything | Both sides time out. Nothing was sent. |
| The Target's screen is photographed (scan path) | The thief lacks the Target's private key and cannot read S2. They can send their own Q1; if the real one also arrives, the Target sees two and ends the session. |
| The emoji differ | The user taps "None of these". No key moves. |
| Wrong number typed | No Target answers. The Source says so after a short wait. |
| Two people use the same number at once | Each side sees two peers and ends the session. Both get a new number. |
| The new device is closed mid-way | The Source times out and erases the frame. If S2 was already delivered, the Target has the key; the Source shows the device under sign-ins to review. |
| The Source is closed after S2 | The Target is signed in but not linked. It offers linking again, by MDK's existing "Signed in on another device?" offer. |
| Both devices chose "new device" | Neither knocks. Both time out with a hint to open Settings on the old one. |
| The device group is full, or MDK refuses | MDK's refusal text, as today. The key has moved; the device is signed in and unlinked. |

## 8. Abuse cases and what is left

| Attack | Result |
| --- | --- |
| A relay acts as man in the middle, scan path | Fails: it cannot compute `tag_s` or `tag_t` without the QR secret. |
| A relay acts as man in the middle, number path | The emoji differ, except with probability 2^-42. Succeeds if the user picks the right row without it matching, which the three rows make unlikely. |
| A relay floods knocks for all numbers | Linking by number fails for everyone while it lasts. Denial of service only. Proof of work on N0 is an open question. |
| Someone nearby reads the number and emoji | Nothing gained. |
| Someone nearby captures the QR code **and** controls a relay | They suppress the real Q1 and send their own. The Target signs in to the attacker's account under a copied name. The old device reports failure and no link appears on it. The user's key is safe; anything typed into the new device goes to the attacker until the user notices. |
| A phisher gets the victim to scan or type and approve | **Succeeds.** The attacker holds the identity key for good and a linked device until it is removed. Mitigations: 6.6, the wording in section 9, and the notices on other devices. |
| A stolen, unlocked phone | The thief can link their own device. Device authentication before S2 is the barrier. |
| A lost device, later | Removing it from the device group ends its access to chats. It still holds the identity key. MDK's compromise warning exists for this; the user cannot be told the thief has been stopped. |
| The holder of a stolen account key interferes with MDK's pairing | Fails as today: the emoji differ, whether a person or step 6.7.4 compares them. |

## 9. Wording

English first; every string goes through the translation layer. The main path never says "key", "relay", "QR" or "encryption".

**New device**

| Step | Text |
| --- | --- |
| Welcome | **I already use peoples.chat** → **Link to my other device** |
| Scan screen | **Scan this with your other device.** On your other device, open Settings → Devices → Link a new device. |
| Under the code | **Can't scan?** Use a number instead |
| Number screen | **Type this number on your other device.** `482 915` · On your other device, open Settings → Devices → Link a new device → Use a number. |
| Emoji | **Find these on your other device and tap them there.** (seven emoji with names) |
| Waiting | **Waiting for your other device…** |
| Confirm | **Sign in as Anna?** · Yes, that's me · No, stop |
| Done | **You're in.** Your chats are on their way. |
| Timeout | **That took too long.** Nothing was shared. Try again |
| Failure | **Something got in the way.** Nothing was shared. Try again |

**Old device**

| Step | Text |
| --- | --- |
| Entry | Settings → Devices → **Link a new device** |
| Before the camera | **Only link a device that is in front of you.** Nobody from peoples.chat, and no group or contact, will ever ask you to do this. |
| Scanner | **Point at the code on your new device.** · Use a number |
| Number entry | **Type the number your new device shows.** |
| Emoji pick | **Which row does your new device show?** (three rows) · None of these |
| Wrong row | **Stopped.** The devices did not match, so nothing was shared. Tap Cancel on your new device too. |
| Approval | **Link this device to Anna's account?** It will be able to read and send your messages as you. Only continue if you are holding it. · Link · Cancel |
| Done | **Linked.** You can remove it at any time in Settings → Devices. |
| Other devices | **A new device was linked to your account.** Not you? Open Devices |

The details view may name the technical terms for people who want them.

## 10. For reviewers

### What to check

1. **The rule in section 1.** Is "scanned or confirmed by emoji" sufficient for releasing an identity key that cannot be rotated?
2. **Scan path keying (6.2).** One ephemeral-ephemeral X25519, with the QR secret as HKDF salt. Is the Target's authentication of the Source (knowledge of the QR secret) enough, given the residual case in section 8? Would HPKE in PSK mode, already present through OpenMLS, be preferable to this hand-built schedule?
3. **Number path (6.3).** Is the transcription of `m.sas.v1` faithful: commitment contents, roles, both keys and both one-time Nostr keys in the info? Is 42 bits enough when the prize is permanent?
4. **One-sided confirmation (6.4).** Only the Source's user picks a row. Is that enough, or must the Target's user confirm too, as in Matrix?
5. **The three rows.** Do decoys help, or do they train users to pick whatever is asked?
6. **Automatic comparison of MDK's emoji (6.7.4).** Is authenticating a 42-bit SAS over this channel equivalent to the user's comparison? Does binding the KeyPackage reference suffice?
7. **Sealed frames (6.5).** Counter nonces, associated data, fixed padding, and erasing.
8. **Fail-closed rules.** Two peers end a session. Is the denial of service acceptable, and are there cases that should fail closed and do not?
9. **Phishing (5.4, 6.6).** Is the scan path acceptable without a proximity proof, given Signal's and WhatsApp's 2025 experience?
10. **The choice against a PAKE (4.2).** Does the reviewer agree that a bearer code is worse here than a compared string?

### Open questions

- **Proximity.** FIDO hybrid proves nearness over Bluetooth. Should the scan path require it where both devices have Bluetooth? It needs new platform code on five systems.
- **A check in the other direction on the scan path.** For example a number shown on the old device and tapped on the new one, as Matrix does. One more step for every user; one more thing a phisher must ask for.
- **Which device answers MDK's request.** MDK takes the first Answer from any linked device. Step 6.7.4 only works when the Source answers. Can the app make the Source answer first, or must it fall back?
- **Default relays as rendezvous.** A user who removed the defaults still connects to them for the minutes of a link. Acceptable?
- **Proof of work on N0**, to make flooding numbers costly.
- **The phone as a signer for the laptop** (4.4), so the key never leaves the phone. Worth a later study?
- **A delay before a new device gets history**, so a wrongly linked device can be removed first.
- **The kind number**, and whether to propose the handover as a NIP or a Marmot note so other apps can link with this one.
- **Remote-signer accounts**: is offering the existing pairing enough?

## 11. What guardian recovery (#1009) can share

| Part | Reusable as is | What differs |
| --- | --- | --- |
| Transport (6.1) | Yes | |
| Scan and number handshakes (6.2, 6.3) | Yes, with `purpose = recover` | The purpose is in every transcript, so a recovery session can never be completed as a link, nor the reverse. |
| Emoji table and the three-row check (6.4) | Yes | The guardian is another person, often far away. Emoji can be read aloud on a call with a known voice, because they are not secret. This is a reason to prefer the number path over a secret code. |
| Sealed frames (6.5) | Yes | The payload is a guardian's share, not the key. |
| "Sign in as …?" and installing the key | Yes | The key is rebuilt from shares on the new device. |
| Timeouts and limits (6.8) | Yes | A guardian may need longer than ten minutes. |
| Device-group step (6.7) | No | There is no old device. The recovered device uses MDK's `startFresh`. |

The wording must keep the two apart. Linking says "only a device in front of you". Recovery is by nature help given to someone who is not there. Separate entry points and separate screens, so that one can never be mistaken for the other.

## 12. Sources

**Read in this repository and MDK v0.19.0**

- `docs/devices.md`, `docs/account-setup.md`, `docs/remote-signer.md`, `docs/ui-decisions.md` (items 17 and 95), `docs/plan.md`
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