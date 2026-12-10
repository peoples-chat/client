# Guardian recovery: research and protocol description

Status: proposal for security review. Nothing here is built. Written 2026-12-03 for task #1009.

Audience: Brian, and the security reviewers he takes this to. Each section starts in plain language and gets precise after.

Words used here: the **owner** is the person whose account is protected. A **guardian** is a person the owner chose. The **new phone** is the device the owner recovers on. The **account key** is the Nostr secret key (`nsec`) that is the account. **MDK** is the Marmot library the app is built on (`marmot-app` v0.19.0).

---

## 1. Summary

**What the design asks for.** A person picks five people they trust and writes down six words. If they lose every device, any three of the five, plus the six words, bring the account back. Neither the guardians alone nor the words alone can open it.

**What we found.**

- Nothing open source can be used as it stands. Dark Crystal is the closest design, but it is dormant and its Rust code depends on a library with an unfixed flaw. SLIP-39 is a format for paper shares. FROST projects in the Nostr world solve signing, not recovery, and call themselves alpha. Nostr has no accepted way to rotate or recover a key.
- MDK v0.19.0 has encrypted history backups with 12 recovery words. They protect chat history only, never the account key. They cannot be the six guardian words (section 5).
- MDK already has device linking with a human check (seven emoji on both screens). It needs the account key on the new device first. Guardian recovery is what puts the key there when no other device is left.

**What we propose.** Our own small protocol, built from standard parts and borrowing Dark Crystal's structure:

1. The account key is encrypted in a small **box**. The box key is made from two halves: a random **guardian key** and a key derived from the **six words**.
2. The guardian key is split with Shamir's secret sharing, three of five. Each guardian gets one share and a copy of the box, signed by the owner.
3. Shares travel in the existing one-to-one chat with each guardian, as a new message kind, sealed again so that chat history and backups never hold a usable share.
4. To recover, the new phone shows a six-digit code. The owner calls a guardian. The guardian checks it really is the owner, types the code, and their phone sends the share over a channel keyed by that code. After three shares, the owner types the six words and the phone opens the box.
5. The new phone then signs in with the key, exactly as "Enter my account key" does today, and continues on MDK's existing path for a device with no siblings.

**What comes back:** the identity (same account, name, contacts). **What does not:** membership of chats (people add the owner again) and history (only through MDK's separate backup words).

**The four things we most want reviewed** (section 11): how the new phone and a guardian find each other with only six digits; the strength of six words against three colluding guardians; one code per guardian; and whether a waiting period is needed.

---

## 2. What the design draws

Files are in `~/factory/design/project/`; numbers are from `boards.md`.

| Board | File | What it says |
| --- | --- | --- |
| 1.3.1 Recovery passphrase | `m-passphrase` | Six numbered words. "These six words unlock your account if you lose every device… Nobody can reset them." "The words only work together with three of your guardians, so neither can open your account alone." Buttons: "I wrote them down", "Choose my own words". |
| 1.3.2 Choose guardians | `m-guardians-choose` | "Pick five people you trust. Any three of them can help you get your account back. They cannot open it without your passphrase." "Send shares", "Do this later". |
| 1.3.3 Recover account | `m-recover` | "Ask three guardians to open Settings, Recovery, Help someone recover. Then give them this code." A six-digit code. A list "Shares received" with times, one "Received by radio". "No internet? Guardians can approve face to face or over radio." "Show as QR code", "Continue". |
| 1.9.3 Recovery, 2.1.9 on desktop | `m-recovery`, `d-recovery` | "Recovery is set up." Passphrase "Last checked 12 days ago", "Check now". Each guardian "Holds a share, checked 2 days ago" or "Unreachable for 61 days" with "Replace". "Print recovery sheet", "Help someone recover". |
| 1.9.4 Guardian request | `m-guardian-request` | "Help Astrid recover." "Only release it if you are sure this is Astrid. Call her or meet her first. Never trust a message alone." "Code from her new phone", a tick "I have spoken to Astrid myself", "Release share", "This is not Astrid". |

Related: "Recover with guardians" on Welcome back (1.1.2) and on Link this computer (2.1.10). Guardian replacement and the printed sheet are named but not drawn. Feedback on 1.3.3 says the face-to-face and radio line is unclear, so radio is planned out for now.

---

## 3. What exists already

### 3.1 MDK v0.19.0 and Marmot

Read from the MDK checkout at tag v0.19.0 (`3fce954`) and the Marmot specification (`~/factory/repos/marmot-protocol/marmot`, commit `03f0cff`, 2026-11-30).

**The account is one key.** A Marmot account is a secp256k1 Nostr key. Every device holds that key, or reaches a remote signer that does. Each device has its own MLS state and its own leaf in every chat; MLS state is never copied between devices (`foundation/identity.md`).

**A lost key cannot be replaced.** The specification "supplies no universal account-key revocation/rotation recovery flow" (`security-considerations.md`, SC-020), and its multi-device notes say that for a stolen key "the only complete fix is a new account". Nostr itself has no accepted rotation or recovery standard (section 3.2).

**History backups with recovery words** (`features/account-sync.md`, "Backups"; MDK `begin_recovery_words`, `confirm_recovery_words`, `begin_backup_restore` and others in `marmot-app/src/runtime/mod.rs`):

- The recovery key is 12 words from the BIP-39 English list, 128 bits, made by the device. "The user never chooses it: a password the user chose would be too weak to protect a backup that anyone can download and attack offline."
- The words derive an X25519 key pair. Devices keep only the public half. A device "MUST NOT write the words, the entropy or the private half to persistent storage of any kind, and MUST NOT send them anywhere."
- A backup is encrypted blobs on the media (Blossom) servers, listed by a pointer event (kind 30078) on the account's relays. One device writes about once a day.
- Inside: chat messages and attachment keys. Not inside: the account key, MLS group state, or media files.
- Restore "imports history only for a chat the restoring device currently belongs to through its own MLS leaf". "A backup never grants membership, creates an MLS group, joins a chat, re-adds a device." "This flow does not restore a whole account from nothing."
- The app does not call any of this yet (it is P20 in `~/factory/local/design-audit/start.md`).

**Device linking** (`features/device-pairing.md`, `features/device-group.md`; MDK crate `marmot-pairing`):

- A new device that already holds the account key asks to be linked. Both screens show seven emoji; the user compares them. The exchange is Matrix's SAS verification in Marmot's encodings, with a Tamarin model in `formal/pairing/`.
- "Holding the account key never authenticates a device. Only the code compared on both screens does."
- Sessions last ten minutes; an answering device answers at most ten requests an hour; nothing links while two requests are live.
- The linked device joins the account's hidden device group and is added to chats by the device that approved it, with history if the user wants.

**When every device is lost** (`ideas/multi-device.md` Scene 3, `ideas/account-sync.md` Scene 8): the new device signs in with the key and "starts fresh" (`start_fresh`). It is "only in chats she is invited to from now on". "Disaster recovery is backups plus re-invites." An "ask to be added back" message is planned in Marmot but not specified.

**Sending our own message kinds.** `send_custom_event(account, group, kind, tags, content)` sends any kind MDK does not reserve inside an existing chat. The specification says "the registry is not an allowlist of inner event kinds" (`foundation/application-messages.md`). Such events appear to the app as timeline rows, do not change the chat-list preview and raise no push. Marmot reserves kinds 444 to 489 and a few others (`foundation/registries.md`).

**Getting the key out.** `reveal_nsec` returns the raw key and marks it for good as handled insecurely. `export_encrypted_secret_key` gives a password-protected copy (NIP-49). There is no API that hands the key to the app without that mark.

**Remote signers.** Accounts whose key lives in a signer app (NIP-46) are supported. The device never holds the key, so there is nothing to split.

**Radio.** MDK has a transport trait, but only Nostr implementations, and the app cannot plug in its own. The pairing crate is transport-neutral by design.

### 3.2 Options found

Facts below were fetched on 2026-12-03. "Not verified" means we saw only a second-hand statement or could not read the document.

| Option | What it is | Licence | Maturity | Audits | Fit |
| --- | --- | --- | --- | --- | --- |
| **Dark Crystal** | Social key backup for Scuttlebutt, later Briar. A random key encrypts the secret; that key is split with Shamir (dsprenkels/sss); each shard is signed by the owner and sealed to one custodian with an ephemeral-key box. Has a threat model and usability reports. | LGPL-3.0 (Java, per site); Rust crate GPL-3.0-or-later (per lib.rs) | Dormant. Java work ended 2022. Rust crate `dark-crystal-key-backup-rust` 0.2.3 is from July 2022 and describes itself as work in progress. Briar's backup feature was user-tested but never shipped. | Include Security reviewed the protocol and Java code in 2021 for OTF. Report not read (PDF). | **Best design match; code not usable.** Ed25519 identities, not Nostr keys. The Rust crate builds on `sharks`, which has an open advisory. No passphrase factor, no recovery session for a device with no identity. We take the structure. |
| **SLIP-39** | Trezor's standard for Shamir shares as word lists. GF(256), groups of shares, a digest to detect bad sets, a passphrase applied without verification (a wrong one gives a different secret). 20 or 33 words per share. | Reference `python-shamir-mnemonic`: MIT. Rust `sssmc39`: Apache-2.0. | Spec final. Default backup on Trezor Safe devices since 2024. Python reference says it "should not be used for handling sensitive secrets". Rust crate is 0.0.3 from 2020. | None found for the implementations. | **Partial.** Right maths, wrong shape: it encodes shares for people to write down, and our guardians' phones hold shares. Its passphrase cannot be checked, and the design has "Check now". Useful later for a paper guardian. |
| **Shamir libraries in Rust** | `vsss-rs` (Shamir, Feldman, Pedersen; byte mode), `blahaj` (fixed fork of `sharks`), `shamirsecretsharing` (bindings to dsprenkels/sss, constant-time, 32-byte key shares) | `vsss-rs` Apache-2.0 or MIT; `blahaj` MIT; `shamirsecretsharing` MIT | `vsss-rs` 6.0.1, active. `blahaj` 0.7.0, October 2026. `shamirsecretsharing` 0.1.7, 2025. | `vsss-rs` README says audits were funded; auditor and report not verified. Others: none found. `sharks` itself: RUSTSEC-2024-0398, coefficients never zero, unfixed. | **Use one for the split.** Do not write the field arithmetic ourselves. |
| **FROST on Nostr** (FROSTR, Bifrost, Igloo; promenade) | Split the key so that several devices or servers sign together without rebuilding it. | Bifrost TS: MIT, deprecated. `bifrost-rs`: no licence file. promenade: Unlicense. | FROSTR's own page calls it alpha and says not to use real keys. | None. ZcashFoundation `frost` was audited by NCC in 2023, but not its Taproot/secp256k1-tr variant. | **No.** It needs signers online for every signature, and MLS devices must sign on their own. It solves a different problem. |
| **Nostr standards** | NIP-46 remote signing, NIP-49 password-protected key, NIP-44 encryption (Cure53, 2023), NIP-59 gift wrap. Rotation proposals: PR #1056 and PR #2114, both open. | Public domain | NIP-49 and NIP-44 are in MDK already. | NIP-44: Cure53. | **Building blocks only.** No accepted NIP for recovery or rotation. |
| **Bitkey Recovery Contacts** (Block) | A wallet's contacts help decrypt a key backup. A short code, shared out of band, pairs owner and contact; a separate "delay and notify" path lets the owner cancel a recovery for seven days. | MIT with the Commons Clause, per the repository README (one source said plain MIT; check before reuse) | Shipping product. Depends on Block's server. | None found. A weak-random-number bug in the enrolment code was reported fixed in 2026 (vendor blog, not verified by us). | **Ideas, not code.** Closest shipped design: short code plus PAKE, and a cancel window. Server-centred, so not reusable. |
| **Apple recovery contact** | Up to five contacts; the contact's device shows a six-digit code that the user types. | Closed | Shipping | Protocol not published in detail | **UX reference.** Shows that a six-digit spoken code works for ordinary people. |
| **Wallet social recovery** (Argent, Safe modules; Buterin 2021) | Guardians approve replacing the key on chain, after a delay in which the owner can cancel. | GPL-3.0 / LGPL-3.0 | Mature | Several | **No.** It relies on replacing the key, which Nostr cannot do. The delay idea carries over. |
| **Messenger backups** (Signal SVR and Secure Backups, WhatsApp vault, Matrix SSSS, Threema Safe, Session) | A PIN, phrase or long key protects a backup held by the operator, often with secure hardware to limit guesses. | Mixed | Mature | Several (NCC on WhatsApp) | **No.** They need an operator with secure hardware, or put everything on one phrase. None uses people. |
| **Magic Wormhole / Magic Crystal** | A short spoken code ("7-crossover-clockwork") plus SPAKE2 opens a secure channel; the number is a public meeting point, the words are the secret. Least Authority specified sending Dark Crystal shards this way. | MIT | Mature | Reviews of the PAKE use | **Pattern for the recovery channel.** Needs its own mailbox server, so we carry the same idea over Nostr relays. |

Research worth the reviewers' time: Schechter, Egelman and Reeder (CHI 2009) on trustees who vouch by phone, including people close to the owner fooling trustees; Gong and Wang (2014) on attacks that spread through trustee recovery; the Briar/Dark Crystal user tests (people could not find "Help recover account", wanted proof that shards arrived, wanted to change custodians, and one wrong contact choice made recovery impossible); and Apollo (2026) on hiding who the trustees are.

### 3.3 What we take

| From | We take |
| --- | --- |
| Dark Crystal | Encrypt the secret with a random key and split the key; sign every share; seal each share to one guardian with an ephemeral-key box; revocation only by re-splitting; its threat model as a checklist |
| SLIP-39 | The field (GF(256), byte by byte) and the idea of a set identifier so shares from different sets cannot be mixed |
| The `sharks` advisory | Random coefficients must be drawn from the whole field; never re-split the same secret with a biased generator; depend on a maintained library |
| Magic Wormhole, Bitkey | A short code and a PAKE for the recovery channel; one online guess per attempt |
| Bitkey, wallets | Tell the owner's other devices when a share is released; consider a cancel window |
| MDK pairing | Ten-minute sessions, one live session, rate limits, cancel; and the end state of a device that holds the key |
| Briar user tests | Show delivery per guardian; make "Help someone recover" easy to find; let people change guardians; refuse mixed sets with a clear message |

---

## 4. The choice, and why

**We design our own protocol, as a thin composition of reviewed primitives, following Dark Crystal's structure.**

Reasons:

1. **Nothing fits whole.** The only complete open design (Dark Crystal) is unmaintained, uses other identity keys, has no passphrase factor, and assumes the recovering person can already be reached as an identity. Ours starts with a phone that has no identity at all.
2. **The design fixes the shape.** Six words, five guardians, three needed, a six-digit code, a health check. That is two factors (people and words) and a short-code channel. No library offers that combination.
3. **The constraint rules out threshold signing.** "No new Marmot protocol features" means devices keep signing alone with the account key. So the key must be rebuilt on the new phone, and schemes that never rebuild it (FROST) do not apply.
4. **Every part is standard.** Shamir over GF(256); Argon2id; HKDF; XChaCha20-Poly1305; HPKE; BIP-340 signatures; a balanced PAKE. The new part is how they are put together and how the session runs, which is what the review should concentrate on.

What stays outside Marmot: guardians' messages are a new inner kind in existing one-to-one chats. The recovery session itself cannot run in an MLS chat, because the new phone has no account and so no chat. It uses short-lived Nostr events between throwaway keys. That is a new Nostr event kind, not a Marmot feature; we flag it because it is the one place the brief's "at most new event kinds over existing MLS chats" cannot hold literally.

---

## 5. What is recovered, and how the two sets of words relate

| | After guardian recovery | How |
| --- | --- | --- |
| The account key (identity) | **Yes** | Opened from the box |
| Name, picture, contacts, relay lists, username | Yes | They are public Nostr events signed by the key; the new phone reads them from relays |
| The list of guardians | Yes | Kept inside the box |
| Membership of chats and groups | **No** | The new phone is a new MLS member. Someone in each chat adds the owner again. One-to-one chats start again. |
| Chat history | **No**, unless MDK backups were on and the owner has the 12 recovery words | MDK restore, after rejoining each chat, and only into chats rejoined |
| Messages sent between the loss and being added back | No | MLS: a new member cannot read earlier messages |
| Read positions, pins, mutes | No | MDK's restore does not apply them in this version |
| Media | Only what the media servers still hold, for restored messages | Backups carry keys, not files |
| The old devices' sessions | Not removed automatically | A lost device's leaf stays in old chats until an admin or inactivity rules remove it |
| Safety if the lost device was unlocked and stolen | **No** | The thief has the same key. Nostr cannot rotate it. Recovery gives the owner access back; it does not take the thief's away. |

**The six words and the twelve words are different things, and should stay different in this version.**

| | Guardian "recovery passphrase" | MDK "recovery words" |
| --- | --- | --- |
| Count | 6 (as drawn) | 12 (fixed by Marmot) |
| Protects | The account key, together with three guardians | Chat history backups |
| Who can attack it offline | Only three guardians acting together (they hold the box) | Anyone (the backup is downloadable) |
| May the user choose them | The design says yes | The specification says never |
| Kept by the device | A check value only | Nothing but the public half |

They cannot be the same six words: MDK makes its own twelve, refuses chosen ones, and needs 128 bits because its ciphertext is public. They also should not be stored inside the guardian box: the specification forbids a device from storing the twelve words or sending them anywhere, and we are asked not to change Marmot.

An option for Brian (open question 1): use MDK's twelve words as the guardian passphrase too, so the owner keeps one sheet. The app sees the words once, when it shows them, and could derive the guardian half-key at that moment without storing them. The costs: twelve words where the design draws six, no "Choose my own words", and replacing backup words would force a new guardian set. We recommend keeping them apart for now and naming them apart everywhere: "Recovery passphrase" (guardians) and "Backup words" (history).

---

## 6. The protocol

### 6.1 Threat model

**What we protect:** the account key. Second: knowledge of who someone's guardians are.

**Who we defend against:**

| Attacker | Can do | Must not succeed in |
| --- | --- | --- |
| Relays, media servers, the network | Read, drop, delay, replay and inject every event; see timing and addresses | Learning shares, the box contents, the code, or who guards whom |
| One or two dishonest or hacked guardians | Use their shares and box; lie; refuse; send wrong data | Learning anything about the key; breaking recovery for the owner when three honest guardians remain |
| Three or more guardians together | Rebuild the guardian key | Opening the box without the six words (they can guess words offline; see 6.3) |
| Someone who finds the six words | Read the paper | Anything, without three shares |
| An impostor who contacts guardians | Phone, message, imitate a voice, hurry people | Getting three shares; and even then, opening the box without the words |
| A guardian who learns a recovery code | Race the owner's new phone | Collecting other guardians' shares with it (6.7, one code per guardian) |
| A thief with the owner's unlocked phone | Use the app | Silently replacing guardians (needs the words); see limits below |
| Someone with a guardian's backup or chat history | Read stored messages | Getting a usable share (shares are sealed to a key that never enters the chat) |

**What we do not defend against:**

- Malware on the owner's phone, a guardian's phone while it handles a share, or the new phone. It sees what the app sees.
- Three guardians plus the six words. That is the defined way in.
- Compromise of the account key itself. Recovery cannot undo it.
- Coercion of the owner.
- Blocking. Relays or a flooding attacker can stop a recovery from completing. They cannot make it succeed for the wrong person.
- Quantum attackers. X25519, secp256k1 and the PAKE are not post-quantum. The Shamir split is unconditional; the rest is not.

**Trust in people.** The human check is a guardian recognising the owner by voice or in person. Voice imitation is now cheap. The protocol therefore never rests on one guardian or on guardians alone: three must be fooled, and the words must be had as well.

### 6.2 Roles

| Role | Holds | Does |
| --- | --- | --- |
| Owner's device (set-up device) | The account key; the recovery record (guardian list, set identifier, per-guardian check keys, shares, word check value), protected like the account key | Makes words, splits, sends shares, checks them, replaces guardians |
| Owner's other linked devices | The account key; the chat messages | Show status; any of them can run set-up again |
| Guardian's device | One share record per owner, in a store protected by the device keystore; a box key pair | Accepts or declines; answers checks; releases the share after its user says so |
| New phone | Nothing at the start; throwaway keys for the session | Shows codes, collects shares, asks for the words, opens the box |
| Relays | Nothing secret | Carry events |

Guardians are not told who the other guardians are. The owner needs to remember them; the printed sheet lists them.

### 6.3 Key material

In plain words: the phone makes a random guardian key and splits it. It turns the six words into a second key with a deliberately slow calculation. Both keys together lock a small box that holds the account key. Each guardian gets one piece of the first key and a copy of the locked box.

Precisely (lengths in bytes; `‖` is concatenation; labels are ASCII):

| Name | Value | Notes |
| --- | --- | --- |
| `a`, `A` | Account secret key (32) and its x-only public key (32) | secp256k1, as Nostr |
| `set_id` | 16 random | Names one split. A new split gets a new one. |
| `W` | The six words, lower case, NFKD, single spaces | |
| `salt` | 16 random | |
| `K_w` | `Argon2id(W, salt, m, t, p)` → 32 | RFC 9106. Start from m = 64 MiB, t = 3, p = 1; parameters travel in the header so they can rise. |
| `K_g` | 32 random | The guardian key. This is what is split. |
| `K_box` | `HKDF-SHA256(salt = set_id, ikm = K_g ‖ K_w, info = "peoples.chat/recovery/v1/box")` → 32 | Needs both halves |
| `header` | version, `set_id`, `A`, threshold `t`, count `n`, Argon2 parameters, `salt`, creation time | Public to guardians; bound into everything below |
| `payload` | version, `a`, the guardians' account public keys, creation time | |
| `box` | `XChaCha20-Poly1305(K_box, random 24-byte nonce, payload, aad = header)` | About 250 bytes with five guardians |
| `share_i` | Shamir share of `K_g` for guardian `i` (33: index and 32) | 6.4 |
| `record_i` | `header ‖ share_i ‖ box` | |
| `sig_i` | BIP-340 signature by `a` over `SHA-256("peoples.chat/recovery/v1/share" ‖ record_i)` | Lets anyone holding `A` reject a wrong or mixed share |
| `ck_i` | `HKDF-SHA256(salt = set_id, ikm = share_i, info = "peoples.chat/recovery/v1/check")` → 32 | Check key; cannot be turned back into the share |
| `pv` | `HKDF-SHA256(ikm = K_w, info = "peoples.chat/recovery/v1/words-check")` → 32 | Lets the device test the words at "Check now" |

**The words.** Six random words from a 7,776-word list give 77.5 bits; from the 2,048-word BIP-39 list, 66 bits. Either is far beyond guessing when each guess costs an Argon2id run. The only people who can guess offline are three guardians together, because only they can form `K_g`. Fewer than three learn nothing whatever the words are.

"Choose my own words" removes that margin. A chosen phrase may have 20 to 40 bits, which three colluding guardians with rented hardware can search. We recommend one of: drop the option; or keep it with a strength floor (for instance six or more words not from common phrase lists) and plain text that it is weaker. See open question 2.

**Why a threshold password protocol is not used.** Schemes that force each password guess through the guardians (threshold OPRF, as in Signal's SVR3) protect against an outsider who steals stored data. Here the only parties who can guess are three guardians, and three guardians could run such a protocol among themselves. It would add machinery and no protection.

**What the owner's device keeps.** The record of the set, including the shares and check keys, stored with the same protection as the account key. This adds no risk: whoever can read it can read the account key beside it. It lets the device send the same share again when a guardian changes phone. It does not keep the words or `K_w`, only `pv`.

### 6.4 Splitting and threshold

In plain words: the guardian key becomes five pieces. Any three rebuild it. Two tell you nothing at all.

Precisely:

- Shamir's scheme over GF(2^8), applied to each of the 32 bytes, threshold `t = 3`, shares `n = 5`, share indexes 1 to 5.
- Coefficients come from the operating system's secure random source and are uniform over the whole field, zero included.
- Fixed at 3 of 5 in the first version, as drawn. The header carries `t` and `n`, so 2 of 3 can be allowed later for people with few contacts (open question 6).
- Integrity does not come from the split. It comes from `sig_i` on each record and from the box's authentication tag. After opening, the phone also checks that `a` produces `A`.
- We do not use verifiable secret sharing (Feldman or Pedersen). The dealer is the owner, who has no reason to cheat themself, and the signature already lets the new phone reject a bad share and name the guardian it came from.
- Library: a maintained one from section 3.2. `shamirsecretsharing` splits exactly a 32-byte key and is constant-time; `vsss-rs` is the alternative. The choice needs its reason in the PR.

### 6.5 Sending and storing shares

In plain words: the owner's phone asks each chosen person. Their phone answers with a lock that only it can open. The owner's phone puts the share in that lock and sends it in their chat. The guardian's phone opens it, files it away safely and says "got it". The chat itself only ever contains the locked parcel.

**Carrier.** The existing one-to-one chat between owner and guardian, which is a Marmot group. Messages are one new inner event kind, sent with `send_custom_event`. If no chat exists yet, the app starts one the ordinary way first.

**Kind number.** One inner kind, provisionally `4470`, with a `type` field in the content. It must be checked against the Nostr and Marmot registries before use, and it is not in Marmot's reserved range (444 to 489).

**Messages** (content is canonical CBOR, base64 in the event's `content`; every message carries `v`, `type`, `set_id` where it applies):

| `type` | From → to | Carries | Effect |
| --- | --- | --- | --- |
| `ask` | Owner → guardian | A short explanation shown to the guardian | Guardian sees "Emil asks you to be a guardian" with what it means |
| `accept` | Guardian → owner | A fresh X25519 public key from this device, `GK` | Sent by each of the guardian's devices; sent again by a newly linked one |
| `decline` | Guardian → owner | Nothing | Owner's status shows it |
| `deposit` | Owner → guardian | For each `GK`: `HPKE-Seal(GK, info = set_id ‖ A ‖ guardian key, record_i ‖ sig_i)` | The share, sealed |
| `held` | Guardian → owner | `HMAC-SHA256(ck_i, "held" ‖ set_id)` | Owner shows "Holds a share" |
| `activate` | Owner → guardian | `set_id` | Guardian deletes any older set from this owner |
| `ping` | Owner → guardian | 16 random bytes | 6.6 |
| `pong` | Guardian → owner | `set_id` held, `HMAC-SHA256(ck_i, nonce)` | 6.6 |
| `revoke` | Owner → guardian | `set_id`, or all | Guardian deletes and answers `gone` |
| `gone` | Guardian → owner | `set_id` | Also sent when a guardian resigns |
| `released` | Guardian → owner | Time of release | A warning for any device the owner still has (6.7) |

**The seal.** HPKE (RFC 9180) base mode with DHKEM(X25519, HKDF-SHA256) and ChaCha20-Poly1305, the suite MDK already uses for backups. The sender key is ephemeral, so the owner's own copy of the message cannot be opened either. `GK`'s private half lives in the guardian device's keystore and never enters a chat.

Why seal inside a chat that is already end-to-end encrypted: chat messages are kept in each side's history, copied to newly linked devices, and written into MDK history backups. Without the seal, the owner's own backup would hold all five shares and the box, and the twelve backup words plus the six words would open the account with no guardian involved.

**Rules on the guardian's device.**

- Act on these messages only when the MLS sender is the account `A` they concern, and the chat has exactly those two accounts.
- Verify `sig_i` against `A` before storing. Refuse a record whose header names another account.
- On opening a `deposit`, move the record to the guardian store at once. The store is separate from chat history and is not subject to disappearing-message timers.
- Keep at most two sets per owner: the active one and one awaiting `activate`.
- These messages are never shown as chat bubbles.

**Capability.** A guardian must run a client that understands the kind. White Noise and other Marmot clients will ignore it. The owner's status shows "Waiting for Astrid" until an `accept` arrives; no `accept` means no deposit.

**Consent.** The design sends shares straight after the choice. We add the guardian's acceptance because the seal needs their key and because Dark Crystal's and Briar's studies found that guardians must understand the role. Acceptance can be one tap.

### 6.6 Checking

**The words ("Check now").** The user types the six words. The device runs Argon2id and compares against `pv`. Nothing leaves the device.

**The guardians ("Holds a share, checked 2 days ago").** About weekly, at a random time, the owner's device sends `ping`. The guardian's app answers by itself with `pong`. A correct `pong` proves the device can still derive `ck_i`, so it still holds the share, and tells the owner which set it holds.

- No answer for a long time shows "Unreachable for N days" and offers "Replace".
- A `pong` for an old set triggers a fresh `deposit`.
- A new `accept` from a guardian's newly linked device triggers a `deposit` sealed to it, with the same share.

Custom events raise no push, so a guardian who never opens the app looks unreachable. That is the honest reading: they could not help either.

### 6.7 Recovery, step by step

In plain words: the new phone shows a code. The owner calls a guardian and reads it out. The guardian makes sure it is really the owner, opens "Help someone recover", picks the owner, types the code and presses "Release share". The two phones use the code to build a private channel that nobody in between can enter, and the share crosses it. The new phone then shows a new code for the next guardian. After three, the owner types the six words.

**Session events.** Short-lived Nostr events between throwaway keys, provisionally kind `24470` (the ephemeral range, which relays pass on but do not store). They go to the app's built-in relays. They carry no account identifiers in the clear. *The app's built-in relays refuse the linking kind 24910 (docs/device-linking-protocol.md 6.14, 10 December 2026), and may refuse this kind too: recovery sessions use the same rendezvous relays and the same rule (a refusal is not an outage), and the kind must be tried against the relays before release.*

**The exchange.** A balanced PAKE keyed by the code. We propose CPace (draft-irtf-cfrg-cpace, with the RFC Editor as of 2026) with SPAKE2 (RFC 9382) as the alternative; see reviewer item 5.

| Step | Who | What happens |
| --- | --- | --- |
| 1 | New phone `N` | User chooses "Recover with guardians". `N` makes a throwaway Nostr key `e_N` and a random six-digit code `c` from the secure random source. It shows `c` and listens for offers. |
| 2 | People | The owner reaches a guardian by phone or in person and reads out `c`. |
| 3 | Guardian's device `G` | Its user opens Settings, Recovery, Help someone recover, and picks the owner from the people they guard. The screen says to release only if sure, and shows when the owner's account was last active ("Emil's account sent a message 10 minutes ago" is a warning sign). The user types `c`, ticks "I have spoken to Emil myself", and presses "Release share". |
| 4 | `G` → relays | **Offer.** `G` makes a throwaway key `e_G`, a 16-byte session id `sid`, and its PAKE message `Y_G` from `c`. It publishes `{sid, Y_G}` signed by `e_G`. |
| 5 | `N` → `G` | **Answer.** For each offer seen while `c` is showing, `N` computes its PAKE message `Y_N` and the session keys, and sends `{sid, Y_N, confirm_N}` addressed to `e_G`. `confirm_N` is a MAC over the whole transcript, so only a phone that knows `c` can make it. |
| 6 | `G` | Verifies `confirm_N`. If wrong, counts it and waits for another; after 5 wrong answers or 10 minutes it stops and says "The code did not match. Ask for a new one." |
| 7 | `G` → owner's chat | Sends `released` in the one-to-one chat (6.5). If the owner still has a working device, it shows "Astrid released your recovery share to a new device. Was this you?" |
| 8 | `G` → `N` | **Release.** `{sid, confirm_G, AEAD(K_session, record_i ‖ sig_i ‖ guardian's account key ‖ guardian's signature over the transcript)}`. |
| 9 | `N` | Verifies `confirm_G`, opens the message, verifies `sig_i` against the `A` in the header. The first valid share fixes `A` and `set_id`; later shares must match them. Shows "Astrid Holm, received at 21:52". Retires `c` and shows a new code. |
| 10 | Repeat | Steps 2 to 9 with two more guardians. |
| 11 | `N` | "Continue": the user types the six words. `N` computes `K_w`, rebuilds `K_g` from three shares, derives `K_box`, opens the box, and checks that the key inside produces `A`. Wrong words fail the box's tag; the user may try again. |
| 12 | `N` | Wipes shares, `K_g`, `K_w` and the session keys. Continues as 6.8. |

**Keys.** From the PAKE output `ISK`: `K_confirm` and `K_session` by HKDF-SHA256 with distinct labels; the transcript is `sid ‖ e_G ‖ e_N ‖ Y_G ‖ Y_N`. The PAKE's channel identifier includes `sid` and both throwaway keys.

**Why these choices.**

- **The guardian starts, never a message.** A guardian's phone never shows a recovery request pushed from outside. The only way in is the guardian opening the screen themself after speaking to the owner. This follows the board's "Never trust a message alone" and removes request spam and phishing prompts.
- **A code typed, not compared.** The code is secret input to the PAKE. Someone in the middle of the network gets one guess in a million per attempt, and the guardian's device notices a wrong one.
- **One code per guardian.** The board shows one code for all three. If one code served all, a guardian who has just been told it could answer the next guardian's offer faster than the real phone, and collect a second and third share. A fresh code after each share closes that. The screen still shows one code at a time. This is a difference from the design (section 10).
- **Why the guardian offers and the new phone answers.** Six digits cannot be both a public meeting point and a secret. If the meeting point were derived from the code, anyone watching the relay could work the code out. So the guardian's offer carries no hint, and the new phone tries its code against each recent offer. Offers from unrelated recoveries elsewhere fail quietly. The new phone answers at most 20 offers per code; a guardian accepts at most 5 wrong answers per attempt. Each cap bounds an attacker's chance to a few in a million per attempt. This is the least conventional part of the design; alternatives are in open question 3.
- **The share is still not the key.** Everything above protects shares. Even three stolen shares open nothing without the words.

**Limits on the guardian's device.** At most three release attempts per owner in 24 hours. "This is not Astrid" ends the attempt, sends `released`-style notice of a refused attempt to the owner's chat, and blocks further attempts for that owner for 24 hours.

**The new phone keeps partial progress.** Shares received are stored in the device keystore for up to seven days so the owner can reach the third guardian tomorrow. They are useless without the words.

**In person ("Show as QR code").** The QR holds `e_N`'s public key, a 16-byte random secret and relay hints. The guardian's phone scans it and runs the same exchange with that secret in place of the six digits, with the offer addressed to `e_N` directly. Nothing is spoken or typed.

### 6.8 After recovery: the same end as linking

The new phone now holds the account key. From here it follows paths that exist:

1. It signs in with the key, as "Enter my account key" does (`beginOnboarding`), and publishes its key packages.
2. MDK finds the earlier sign-ins of the lost devices. With no device left to approve a link, the user chooses to start fresh (`start_fresh`). If an old device turns up later, it sees the new phone as a new sign-in and can link it, which brings the old chats.
3. Any device that still exists shows MDK's "New sign-in… Was this you?" This is a second alarm for a recovery the owner did not start, beside the guardians' `released` notices.
4. The app offers "Restore history" with the twelve backup words, if the owner has them. History arrives for each chat once the owner is back in it.
5. People add the owner back to chats. Guardians are the natural first helpers: the app can prompt a guardian who has just released a share to start the chat again.
6. **A new guardian set.** The old shares have been exposed to a rebuild, and the old box was opened. As soon as chats with the guardians exist again, the phone makes a new set (new `K_g`, new `set_id`, same words unless the user changes them) and deposits it. The guardian list comes from the box.

### 6.9 Replacement, revocation, changing the words

**Replacing a guardian** always makes a whole new set. Handing the old guardian's share to a new person would leave the old guardian with a live share.

1. The user types the six words (the device needs `K_w` to lock the new box, and this stops someone with the unlocked phone from quietly changing guardians).
2. New `K_g`, new `set_id`, new box, five new records.
3. `ask` and `deposit` to all five; wait for `held`.
4. When at least three have answered `held`, send `activate` to all. Each guardian's device deletes the older set.
5. Send `revoke` to the guardian who was removed.

Until step 4 the old set stays whole, so there is always one complete set.

**What revocation can promise.** A phone that has been told to delete a share cannot be made to. An old set dies when enough of its holders delete it that fewer than three old shares remain. With honest apps that is immediate. A removed guardian who kept their share needs two others who also kept theirs, and the words.

**Changing the words** is a new set with a new `salt` and `K_w`. If the user fears the old words are known, old boxes still open with old words and three old shares; the same deletion argument applies.

**Turning recovery off:** `revoke` all to every guardian.

**A guardian resigns:** their app deletes the share and sends `gone`.

**If the account key is thought stolen:** no guardian action helps. The key cannot be changed. The app should say so plainly and point to MDK's compromise warning and device removal.

### 6.10 Failure and abuse cases

| Case | What happens |
| --- | --- |
| The owner forgets the words | The account cannot be recovered. "Nobody can reset them" is true. "Check now" reminders are the mitigation. |
| Fewer than three guardians can be reached | No recovery. The health check and "Replace" exist to prevent this. Two may be lost before it bites. |
| The owner forgets who the guardians are | The printed sheet lists them. Any guardian's app also lists whom they guard. |
| A guardian sends a wrong or altered share | The signature fails. The new phone names that guardian and asks for another. |
| Shares from two different sets arrive | The new phone groups them by `set_id`, says "Astrid's share is from an older set-up", and needs three from one set. |
| A guardian lost their phone and linked a new one | The new device sends `accept`; the owner's device deposits again. Until then that guardian shows as not holding a share. |
| A guardian recovered their own account through their guardians | Their share is gone (it lived on the lost device). They show as not holding one after the next check. |
| The code is mistyped | Wrong confirmation; the guardian is told to ask again. No harm. |
| An attacker floods offers or answers | Recovery stalls; the caps stop guessing. Fall back to QR in person or other relays. |
| Someone overhears the call and the code | They must also beat the real phone to the relay, three times, with different codes, and still lack the words. A guardian's device that sees two correct answers to one offer aborts. |
| An impostor convinces a guardian | That guardian's share is lost to the impostor. The owner's live devices, if any, get `released`. The impostor needs two more guardians and the words. |
| An impostor has the words (found the paper) and fools three guardians | The account is taken. This is the residual risk of the design. A waiting period would narrow it (open question 4). |
| Three guardians collude | They can try words offline. Random six words hold. Weak chosen words do not. |
| A thief has the unlocked phone | They have the key already. They cannot change guardians without the words. The app should ask for the device unlock before showing the Recovery page. |
| A false recovery succeeds | The attacker can act as the owner in new chats and receive new invitations. They cannot read existing chats: their device is in none of them. The owner's devices see the new sign-in and can reject it, but cannot take the key back. |
| Relay sees traffic | It sees encrypted group messages in five chats at set-up, and throwaway-key events at recovery. It does not see who guards whom. Set-up messages are spread over time to blur the pattern. |
| Account uses a remote signer | Guardian recovery is not offered. The key is not on the device. The signer's own backup is the way back. |
| A guardian uses another Marmot client | They never `accept`. The owner is told to pick someone else. |

---

## 7. Fit with keyless device linking (#1011)

#1011's document was not in `docs/` when this was written (its research was running in parallel on 2026-12-03). These are the parts the two should share.

**Same end state.** Both finish with a device that did not have the account key now holding it, and then hand over to MDK: sign in, publish key packages, and either pair with an existing device (linking) or start fresh (recovery). Neither replaces MDK's emoji pairing, which authenticates the device to its siblings and stays as it is.

**Same session skeleton.**

| Part | Linking (#1011) | Recovery (this document) |
| --- | --- | --- |
| Who gives | One existing device | Three guardians, one session each |
| What crosses | The account key | A signed share record |
| Throwaway keys on both sides | Yes | Yes |
| Key agreement | Authenticated by a human-checked value | The same |
| Human check | Scan a QR, or compare symbols | Type a six-digit code, or scan a QR |
| Transcript-bound confirmations in a fixed order, giver last | Yes | Yes |
| One AEAD message carries the secret | Yes | Yes |
| Ten-minute window, one live session, cancel from either side | Yes | Yes |

**Proposed shared pieces**, so that one review covers both:

1. One session module: throwaway keys, the PAKE, the key schedule (`HKDF` labels under `peoples.chat/session/v1/…`), the confirmations, and the sealed final message. Linking by QR and recovery by QR are the same exchange with a different final message.
2. One "account bundle" format: version, account key, creation time, optional extras. It is the recovery box's payload and the linking session's final message.
3. One set of limits and words for the human check, so "They match", "The code did not match" and timeouts read the same.
4. One session event kind on relays, with a `purpose` inside the encrypted part.

Where they must differ: linking can use a compared code (both devices are in the user's hands and already share an account channel once the key has moved), while recovery needs a typed secret code, because the guardian's device and the new phone share nothing beforehand.

---

## 8. Radio, later

Not designed here. For recovery over radio to be added without redoing the protocol, the first version needs only this:

1. **Session messages are plain byte strings** with their own framing. The Nostr event is an envelope. Nothing inside depends on Nostr signatures, event ids or relay timestamps.
2. **Small and splittable.** Offer and answer are under 100 bytes. The release is about 450 bytes with five guardians; it must tolerate being cut into numbered fragments.
3. **Three flights, no more,** and timers that are parameters, since a mesh may take minutes per hop.
4. **Meeting without a directory.** The code-keyed exchange already needs no account lookup, which is what a radio link lacks.
5. **The receipt records how a share arrived,** so the list can say "Received by radio".
6. **The QR exchange is the same messages,** so face to face works with no network at all.

Share deposit and health checks ride on chats, so they follow whatever transport chats get.

---

## 9. What the app and MDK need (no protocol changes)

| Need | Today | Note |
| --- | --- | --- |
| The raw account key at set-up, to put in the box | Only `reveal_nsec`, which marks the key as handled insecurely for good | Either accept the mark, or ask MDK for an in-process export for this purpose |
| A signature by the account key over our tagged hash | Not exposed; possible in the app once it has the key | |
| Sending and receiving a custom inner kind | `send_custom_event`; rows arrive in the timeline | The app must keep kind `4470` out of the conversation view and out of search |
| Signing in with a recovered key | `beginOnboarding(nsec)` | Exists |
| Starting with no siblings | `start_fresh` | Exists |
| A store for guardian records and the owner's recovery record | None | New, in the keystore-backed storage, excluded from operating-system backups like the rest |
| Session events between throwaway keys | The app depends on `nostr` directly | New small relay client path, outside MDK accounts |
| New dependencies | Shamir library, Argon2id, a PAKE, HPKE | Each needs its reason in the PR |

---

## 10. Differences from the design

| Board | Drawn | Proposed | Why |
| --- | --- | --- | --- |
| 1.3.3 | One code for all three guardians | A new code after each share | A guardian who knows the code could otherwise collect others' shares (6.7) |
| 1.3.2 | "Send shares" finishes set-up | Each guardian accepts first; status "Waiting for …" until then | The share is sealed to a key from their device; guardians should know their role |
| 1.9.4 | Reads like an incoming request ("Astrid asks for her share") | Reached only from "Help someone recover"; nothing is pushed | Requests from outside are how impostors start |
| 1.9.4 | — | Shows when the owner's account was last active | A cheap warning against false requests |
| 1.3.1 | "Choose my own words" | Drop it, or keep it with a floor and a warning | Weak words fall to three colluding guardians |
| 1.3.3 | "over radio", "Received by radio" | Left out for now | Per the feedback and the brief |
| 1.9.3 | "Replace" one guardian | Replacing re-sends to all five and asks for the words | Only a new split revokes |
| Not drawn | Printed sheet | Lists guardians, the date and the steps; has a blank for the words rather than printing them | Words and guardian list on one printed page help a finder |
| Not drawn | — | After recovery: a notice that chats must be rejoined and history needs the backup words | It is what actually happens |

---

## 11. What a reviewer should check

1. **The rendezvous.** The guardian broadcasts an offer with no hint of the code; the new phone answers every recent offer; caps of 20 and 5. Is the guessing bound right in both directions? Does answering strangers' offers leak anything about the code beyond one guess each? Is there a cleaner construction with six digits?
2. **One code per guardian.** Is rotation enough against a guardian who learns a code? Should the guardian's device also abort when it sees two correct answers?
3. **The two-factor box.** `K_box = HKDF(K_g ‖ K_w)`. Is the combination sound? Is it acceptable that three guardians get an offline test for the words through the box's tag?
4. **Six words.** 77.5 or 66 bits with Argon2id at 64 MiB. Are the parameters right for old phones and for the attacker? Should chosen words be allowed at all?
5. **The PAKE.** CPace (draft, with the RFC Editor) or SPAKE2 (RFC 9382). Which, over which group, and which Rust implementation has had review? The channel identifier, transcript and confirmation order as specified in 6.7.
6. **Guardian speaks first in confirmation?** As written, the new phone confirms first, so a wrong guess is visible to the guardian's device. Check that the reverse leak (a false offer learning one guess from the new phone) is bounded as claimed.
7. **Signed shares.** Is a BIP-340 signature by the account key over a tagged hash safe beside the key's other uses (Nostr events, Marmot identity proofs)? Does a publicly verifiable share create a harm if leaked?
8. **The seal in the chat.** HPKE to a per-device guardian key, so history and backups hold only sealed records. Is anything usable left in either side's chat history or MDK backup?
9. **The owner's device keeps the shares.** We argue this adds nothing to holding the account key. Is that right under app-lock, keystore and backup conditions on each platform?
10. **Health check.** Does `HMAC(ck_i, nonce)` prove enough? Could a guardian's device answer without the share by keeping only `ck_i`? (An honest app does not; a dishonest one can lie anyway.)
11. **Replacement and deletion.** The two-phase `deposit` / `activate`; the claim that an old set dies when three holders delete.
12. **No waiting period.** Shares are released at once, with notices to the owner's devices. Is a cancel window needed, and can it be made not to hurt the person who truly lost everything?
13. **After a false recovery.** Our claim that the attacker gains the identity for new chats but not the content of existing ones, and what the owner can still do.
14. **Session events on public relays.** Throwaway keys, ephemeral kind, no account identifiers. What does a relay learn? Is flooding the only attack?
15. **The Shamir library** chosen, its randomness, and constant-time behaviour.
16. **Privacy of the guardian set.** Timing of five deposits; weekly pings; whether chaff to non-guardians (as Apollo does) is worth it.

---

## 12. Open questions

For Brian unless marked.

1. **One set of words or two?** Keep the six-word passphrase apart from MDK's twelve backup words (recommended, as drawn), or use the twelve for both and drop "Choose my own words".
2. **"Choose my own words":** drop, or keep with a floor and a warning.
3. **The code.** Stay with six secret digits and the broadcast-offer rendezvous, or change the board: (a) eight or nine digits, of which the first two or three are a public channel number, as Magic Wormhole does; or (b) the owner first types their username on the new phone, and the meeting point derives from the account. Both are simpler to reason about; both change a drawn screen.
4. **A waiting period.** None (as drawn); or a short one only when the owner's account was active recently; or always, with cancel from any living device. (Reviewers.)
5. **Word list.** A 7,776-word list (EFF's long list; licence to confirm) or BIP-39's 2,048, which MDK already ships and which exists in several languages but not Danish. Sharing a list with the backup words invites typing the wrong set.
6. **Fewer than five contacts.** Allow 2 of 3, or wait until the person has five, as the first-day banner says.
7. **Guardians knowing each other.** Hidden from each other now. Telling them would let guardians coordinate a rescue and also a collusion.
8. **A paper guardian.** A printed share (SLIP-39 words) kept in a safe as one of the five. Not in this version.
9. **Kind numbers** `4470` and `24470` are placeholders. Should the inner kind be proposed to Marmot's registry later? (Brian, with the Marmot maintainers.)
10. **`reveal_nsec`'s permanent mark.** Accept it at guardian set-up, or ask MDK for another way. (With MDK.)
11. **Asking to be added back.** Marmot plans a message for this. Until it exists, do guardians' apps prompt them to re-add the owner?
12. **Who reviews,** and whether the session module shared with #1011 is reviewed once for both.
13. **Boards needed** from the designer: guardian acceptance, "Waiting for …", replacement, the printed sheet, the per-guardian code, and the after-recovery notice.

---

## 13. Sources

### Local

- Design boards: `~/factory/design/project/` (`m-passphrase`, `m-guardians-choose`, `m-recover`, `m-recovery`, `m-guardian-request`, `d-recovery`, `m-welcome-back`, `d-link`, `m-device-link`); `~/factory/design/INVENTORY.md`; `~/factory/local/ux-feedback/input/boards.md`.
- Audit: `~/factory/local/design-audit/start.md`, P17, P18, P20 to P25 and "Blocked on Brian".
- App: `docs/devices.md`, `docs/accounts.md`, `docs/account-setup.md`, `docs/remote-signer.md`; tasks #1009 and #1011.
- Marmot specification, `~/factory/repos/marmot-protocol/marmot` at `03f0cff`: `features/account-sync.md` (Backups, Restoring history from backups), `features/device-pairing.md`, `features/device-group.md`, `foundation/identity.md`, `foundation/application-messages.md`, `foundation/registries.md`, `security-considerations.md`, `transports/nostr.md`, `ideas/multi-device.md`, `ideas/account-sync.md`.
- MDK v0.19.0 (`~/.cargo/git/checkouts/mdk-7d5a3a2420b194f5/3fce954`): `crates/marmot-app/src/runtime/mod.rs` (`begin_recovery_words`, `confirm_recovery_words`, `begin_backup_restore`, `start_fresh`, `send_custom_event`, `reveal_nsec`, `export_encrypted_secret_key`), `crates/marmot-app/src/runtime/commands.rs` (`exporter_secret`), `crates/marmot-pairing/README.md`, `formal/pairing/README.md`, `docs/external-signer-accounts.md`.

### Public

Secret sharing and social backup

- Dark Crystal: https://darkcrystal.pw/ ; protocol specification https://darkcrystal.pw/protocol-specification/ ; threat model https://darkcrystal.pw/threat-model/ ; audit report (not read) https://darkcrystal.pw/assets/2021_Q3_OTF_and_Magma_Collective_-_Dark_Crystal_Protocol_-_Report.pdf
- Dark Crystal Rust crate: https://docs.rs/crate/dark-crystal-key-backup-rust/latest ; https://lib.rs/crates/dark-crystal-key-backup-rust
- Briar and Dark Crystal: https://dark-crystal-java.gitlab.io/blog/briar-dc-meetup.html ; user testing https://gitlab.com/dark-crystal-java/briar-features-user-testing-report/-/raw/master/report.md ; Briar maintenance note (second-hand) https://briarproject.org/news/2026-maintenance-mode/
- Magic Crystal (Least Authority): https://leastauthority.com/blog/dark-crystal-social-backup-using-magic-wormhole/
- SLIP-39: https://github.com/satoshilabs/slips/blob/master/slip-0039.md ; reference https://github.com/trezor/python-shamir-mnemonic
- `sharks` advisory: https://rustsec.org/advisories/RUSTSEC-2024-0398.html ; `blahaj` https://crates.io/crates/blahaj ; `vsss-rs` https://github.com/mikelodder7/vsss-rs ; dsprenkels/sss https://github.com/dsprenkels/sss and https://crates.io/crates/shamirsecretsharing
- Shamir, "How to share a secret", CACM 1979. Feldman, FOCS 1987. Pedersen, CRYPTO 1991. Herzberg, Jarecki, Krawczyk, Yung, "Proactive secret sharing", CRYPTO 1995, https://www.doi.org/10.1007/3-540-44750-4_27

Nostr, Marmot, MLS

- NIPs index: https://github.com/nostr-protocol/nips/blob/master/README.md ; NIP-44 https://github.com/nostr-protocol/nips/blob/master/44.md ; NIP-46 https://github.com/nostr-protocol/nips/blob/master/46.md ; NIP-49 https://github.com/nostr-protocol/nips/blob/master/49.md ; NIP-59 https://github.com/nostr-protocol/nips/blob/master/59.md
- Rotation proposals: https://github.com/nostr-protocol/nips/pull/1056 ; https://github.com/nostr-protocol/nips/pull/2114
- FROSTR: https://github.com/FROSTR-ORG ; promenade https://pkg.go.dev/fiatjaf.com/promenade ; ZcashFoundation FROST https://github.com/ZcashFoundation/frost and NCC report https://www.nccgroup.com/research/public-report-zcash-frost-security-assessment/
- Marmot: https://github.com/marmot-protocol/marmot ; MDK: https://github.com/marmot-protocol/mdk
- MLS: RFC 9420, https://www.rfc-editor.org/rfc/rfc9420.html ; HPKE: RFC 9180, https://www.rfc-editor.org/rfc/rfc9180
- Matrix SAS verification: https://spec.matrix.org/latest/client-server-api/#short-authentication-string-sas-verification

Key agreement and human checks

- CPace: https://datatracker.ietf.org/doc/draft-irtf-cfrg-cpace/ ; SPAKE2: RFC 9382, https://datatracker.ietf.org/doc/rfc9382/ ; OPAQUE: RFC 9807, https://datatracker.ietf.org/doc/rfc9807/
- Magic Wormhole: https://github.com/magic-wormhole/magic-wormhole ; https://magic-wormhole.readthedocs.io/en/latest/welcome.html
- Vaudenay, "Secure communications over insecure channels based on short authenticated strings", CRYPTO 2005, https://iacr.org/archive/crypto2005/36210303/36210303.pdf
- Argon2: RFC 9106, https://www.rfc-editor.org/rfc/rfc9106 ; BIP-340: https://github.com/bitcoin/bips/blob/master/bip-0340.mediawiki ; BIP-39: https://github.com/bitcoin/bips/blob/master/bip-0039.mediawiki

Products

- Bitkey: https://github.com/proto-at-block/bitkey ; https://bitkey.world/blog/sharing-our-recovery-design ; https://bitkey.world/blog/losing-your-keys-without-losing-your-coins ; enrolment bug (vendor blog, second-hand) https://bitkey.world/blog/relationship-enrollment-bug-in-bitkey
- Apple recovery contact: https://support.apple.com/en-us/102641 ; https://support.apple.com/102608
- Signal: https://signal.org/blog/introducing-secure-backups/ ; SVR3, https://www.usenix.org/conference/osdi24/presentation/connell
- WhatsApp backups, NCC report: https://research.nccgroup.com/2021/10/27/public-report-whatsapp-end-to-end-encrypted-backups-security-assessment/
- Buterin, "Why we need wide adoption of social recovery wallets", 2021: https://vitalik.eth.limo/general/2021/01/11/recovery.html ; Argent: https://github.com/argentlabs/argent-contracts

Research on trustees

- Schechter, Egelman, Reeder, "It's not what you know, but who you know", CHI 2009: https://www.microsoft.com/en-us/research/?p=157006
- Gong and Wang, "On the security of trustee-based social authentications", 2014: https://arxiv.org/abs/1402.2699
- Mishra et al., "Apollo", 2026: https://arxiv.org/abs/2507.19484

### Not verified

We could not read the Dark Crystal audit report or final report (PDF), so their findings are not reflected. The `vsss-rs` audit, the Bitkey licence wording and bug report, and Briar's maintenance status come from single sources. Apple's and Bitkey's cryptographic details are not published in a form we could check. The EFF word list's licence was not fetched. No independent audit of any Rust CPace or SPAKE2 implementation was looked for; that is part of reviewer item 5.