# Presence protocol: typing, "here now", and read and delivered receipts

Research and a protocol description for review (task #1014, 2026-12-03). No code. The first part is in plain language; the precise protocol follows. Anything marked **unverified** was not confirmed from a primary source or by a test and must be checked before it is relied on.

## Summary

- **Receipts** (read and delivered) go in the chat as a new Marmot inner kind, as Brian directed. They are durable, authenticated by MLS, and say "read up to X" so one event covers many messages.
- **Receipts are not safe to send to today's Marmot apps.** An unknown inner kind is stored for good and shown as an "Unsupported" card (peoples.chat, White Noise iOS, macOS, Linux) or probably as raw text (White Noise Android). The kind must be registered and hidden by clients first, and sent only to members known to support it.
- **Typing and "here now": I recommend Nostr ephemeral events, not iroh, for the first version.** This differs from Brian's direction of 2026-12-03, so it is his call. The reasons:
  - A peer-to-peer layer still needs a rendezvous channel, and ephemeral Nostr events are the only one the app has that leaves no stored trace. So the ephemeral kind is needed either way.
  - Once the ephemeral kind exists, iroh would only carry a few 500-byte events per message.
  - iroh is not lightweight in the sense that matters here: it needs relays we would have to run or pay for, it shows IP addresses to chat partners unless a relay-only mode is used (not yet documented as shipped), its gossip crate is still 0.x, and no independent audit was found.
- **The payload is the same on any transport.** If iroh is wanted later, it can carry the same messages; the design for that is in "Carriage B".
- **No global "online" or "last seen".** "Here now" means "has this chat open", and only people who have the same chat open receive it.
- **WebRTC data channels** are worth using only inside a live call, where the connection already exists.

| Signal | Recommended transport | Why |
|---|---|---|
| Read receipt | New Marmot inner kind in the chat (kind 445 wrapper) | Must survive the other person being offline |
| Delivered receipt | Same kind, same event | Same |
| Typing | Nostr ephemeral event (new outer kind in 20000–29999) | No new stack, no IP exposure, invisible to old clients, nothing stored |
| "Here now" | Same ephemeral kind | Same; only between people with the chat open |
| Global online / last seen | Not offered | Needs constant heartbeats to every contact; Signal has none |

## What exists today

**MDK v0.19.0 and the Marmot spec**
- There is no typing, receipt or presence feature. The spec's account-sync document says "There are no receipts" (`marmot/features/account-sync.md:648`).
- Read state syncs only between one's own devices, inside the device group, as a "small state" item (kinds 475/476). A read position is `{"epoch":e,"at":t,"id":"<64 hex>"}` and "only moves forward" (`account-sync.md:59-85`; `marmot-app/src/small_state.rs:264`).
- `client/read_state.rs` is an internal snapshot of query answers, not a wire format.
- `TimelineUpdateTrigger::ReceiptChanged` exists in MDK (`storage-sqlite/src/app/timeline.rs:529`), and White Noise iOS issue #667 mentions consuming it. I found no peer-receipt wire format behind it. **Unverified** what it carries; confirm with the MDK maintainers before proposing a kind.

**Custom kinds (`send_custom_event`, `runtime/mod.rs:3453`)**
- The event is an unsigned inner event, sent as an MLS application message inside kind 445.
- It is stored on every device and projected as a timeline row.
- It does not count as unread, does not notify and does not trigger a push (`chat_list.rs:1191-1208`, `client/push.rs:1235-1268`).
- Reserved kinds are refused. Kinds 20000–29999 are not reserved.
- The app cannot set the outer `expiration` tag; it comes only from the group's retention setting.

**Unknown inner kinds in other apps**
- The spec says the kind registry "is not an allowlist" and a client "MAY ignore or decline to render" unknown kinds (`foundation/application-messages.md:81-86`).

| App | What an unknown inner kind looks like |
|---|---|
| peoples.chat | "Unsupported" card (`src/features/conversation/messages/rules.ts:65`) and chat-list preview |
| White Noise iOS | Card (`MessageSemantics.swift:109`) |
| White Noise macOS | Card with kind and JSON (`UnsupportedEvent.swift`) |
| White Noise Linux | "Unsupported event" card |
| White Noise Android | Probably the raw content as a bubble (`MessageProjector.kt:171-187`; read from code, not run) |
| Pika | Dropped from the chat view (`pika-marmot-runtime/src/message.rs:53-71`) |

**Keys an app can derive**
- Outer kind 445 encryption uses `MLS-Exporter("marmot", "group-event", 32)` with ChaCha20-Poly1305. The spec says this label "MUST NOT be reused for app payloads" (`transports/nostr.md:119`).
- `exporter_secret` in MDK returns only the cached labels (group-event, encrypted-media). Other labels fail.
- `safe_export_secret` works only for an app component the group requires.
- So v0.19.0 offers no clean way to derive a presence key. See "Keys".

**Upstream opinion**
- MDK issue #224 (closed): the maintainer called receipts and heartbeats sent as group events "an anti-pattern", because every member must decrypt each one twice. He said receipts and online indicators would "probably get their own MIP", possibly over "channels over quic".
- MDK issue #860 (open) proposes typing as "an ephemeral relay-only event".
- Upstream has not decided. This proposal should go to them early.

## How others do it

| System | Typing | Read receipts | Delivered | Presence | Settings |
|---|---|---|---|---|---|
| Signal | `TypingMessage` STARTED/STOPPED, sent "online only": not queued, no push. Refresh 10 s, pause 3 s, receiver timeout 15 s | `ReceiptMessage` READ with a list of timestamps | DELIVERY, same message | None | Read and typing toggles are reciprocal |
| WhatsApp | "typing…"; reported as not switchable (**unverified** on the official FAQ) | Blue ticks; off is reciprocal in 1:1; always on in groups | Grey ticks | Last seen and online, with audience options; reciprocal | As listed |
| Matrix | `m.typing`, ephemeral, via the homeserver, not end-to-end encrypted | `m.read` on an event covers everything up to it; `m.read.private` stays on the server | None | `m.presence`; costly enough that servers switch it off (**unverified** for matrix.org) | Private receipts |
| XMPP | XEP-0085 chat states, not stored offline | XEP-0333 "displayed" covers all earlier messages | XEP-0184; not recommended in group chats | Core presence | Client-specific |
| Pika (Marmot) | Inner kind 20067 inside kind 445, content `"typing"`, tag `["d","pika"]`, inner expiry 10 s, sent at most every 5 s | None | None | None | None found |
| White Noise | None | None | None | None | Not applicable |
| Nostr NIP-17 | None; a NIP author called typing "particularly intrusive" | Proposals closed or open, none merged (PRs #1761, #2000) | Same | NIP-38 statuses are not presence | Not applicable |
| Delta Chat | Not applicable | Read receipts by email | Not applicable | Realtime channels over iroh-gossip; new iroh key each start; relay on the chatmail server; IPs visible to chat partners | Can be switched off (**unverified**) |
| Telegram | Yes | Per-member lists only in small groups (about 100), kept 7 days | Not applicable | Last seen | Audience options |
| SimpleX | None | Called an "anti-feature" (secondary source) | Since v5.2, opt-out per contact, because it shows the recipient is online | None | Per contact |

Three lessons carry over:
- **Cumulative receipts.** Matrix, XMPP and Marmot's own read position all use "up to X". Per-message lists grow without bound.
- **Typing is never queued.** Signal drops it if the recipient is not connected. Pika's method stores each typing event on relays and in every member's database.
- **Delivered receipts leak.** "Careless Whisper" (Gegenhuber et al., RAID 2025) used silent delivery receipts to track a target's online state, screen state and device count, and to drain battery. Its advice: send receipts only in real conversations, check referenced ids, add timing noise, rate-limit, and send one receipt per user, not per device.

## Options for typing and presence

### Head to head

| Question | Ephemeral Nostr event | iroh | WebRTC data channel (libwebrtc) |
|---|---|---|---|
| New networking stack | None | Yes: iroh 1.6.0, about 40 direct dependencies, its own QUIC fork (noq). Binary size not published; **unverified** | None once calls ship (#992); otherwise 4–7 MB per architecture |
| Outside service | None beyond the group's Nostr relays | Relays. n0's public relays are "for development and hobby use only". Self-host `iroh-relay` (two regions advised) or pay from $19/month | STUN and TURN servers, which calls need anyway |
| Rendezvous | The relay subscription the app already has | Needs each peer's endpoint id and relay URL, exchanged some other way | Needs an SDP offer and answer plus ICE candidates, exchanged some other way |
| Time to first signal | One relay hop | Relay first, direct path later; no published figure | Several round trips; about 80% of sessions set up within 5 s in old public data |
| IP address shown to chat partner | No | Yes, unless relay-only. `clear_ip_transports()` exists, but the docs still list relay-only as "upcoming"; **unverified** | Yes, unless forced through TURN |
| What the middle box sees | Relay: an event of the ephemeral kind, a topic tag, time, size, sender IP | iroh relay: both endpoint ids, both IPs, times, volume | TURN: both IPs, volume |
| Works when both are online | If both are connected to a common group relay | n0 claims about 9 in 10 connections go direct; the rest use the relay | Comparable; about 1 in 5 need TURN in old data |
| Groups | Free: one event reaches every subscriber | Full mesh, or iroh-gossip (0.103, not 1.0, not in iroh-ffi, no access control) | Full mesh only |
| Battery while the chat is open | Nothing extra | Ping every 5 s per path, relay ping every 15 s | ICE keep-alives of the same order |
| Background | Nothing to hold | Must close; iOS suspends sockets | Must close |
| Maturity | NIP-01 since the start; every relay handles the range | 1.0 in June 2026; minor release every 2–4 weeks; three security fixes in 1.1.0; no independent audit found | Mature |
| Adoption by other Marmot apps | A filter and an event kind | A new dependency and relay infrastructure for each app | Only apps that ship libwebrtc |
| Seen by old clients | No: they never subscribe to the kind | No | No |

### Why ephemeral events first

- **A peer-to-peer layer does not remove the relay step.** Two peers must exchange an endpoint id and relay URL, or an SDP offer, before they can connect. The app's only channels for that are:
  - a stored MLS message, which is permanent, shows as a card in old clients, and costs one event per session, or
  - an ephemeral Nostr event.
- **So the ephemeral kind is needed in every design.** After it exists, typing costs two or three more such events per message. A second stack to carry those is hard to justify.
- **Ephemeral kinds are the class relays provide for this.** NIP-01: "they are not expected to be stored by relays." NIP-59 added an ephemeral gift wrap (kind 21059) for "live chat or real-time gaming". The load is bounded by the rate limits below and reaches only clients that have the chat open.
- **The upstream objection does not apply to this shape.** MDK #224 objected to every member decrypting each heartbeat twice and storing it. Here there is one cheap symmetric decryption, no MLS ratchet step, nothing stored, and no delivery to members who are not looking at the chat.
- **No IP exposure and no new party.** With iroh, either chat partners learn each other's IP addresses or a relay we run sees which endpoints talk to which.

### What would change the recommendation

- Relays the app depends on refuse or throttle the kind. This is **unverified** and the first thing to test (see "Open questions").
- Marmot upstream standardises QUIC channels. Then follow upstream.
- A measured release build shows iroh adds little size, relay-only mode ships and is documented, and iroh-gossip reaches 1.0 with FFI support.
- A second use appears that needs a real stream, such as live location or large realtime data.

## Design 1: receipts as a Marmot inner kind

### In plain language

- When your device receives messages in a chat, it tells the chat "delivered up to here". When you look at them, it says "read up to here".
- Each is one small message covering everything before it.
- In a one-to-one chat you see sent, delivered and read marks on your own messages.
- In a small group you see "Read by 3", with names on request.
- In large groups there are no receipts.
- If you switch read receipts off, you send none and see none.

### The event

One new inner kind, written **kind R** here. The number should be assigned in the Marmot registry (`foundation/registries.md`); a free regular-range number near 1210 is suggested.

```json
{
  "kind": R,
  "pubkey": "<sender's account key; must match the MLS sender>",
  "created_at": 1796256000,
  "tags": [],
  "content": "{\"v\":1,\"delivered\":{\"epoch\":12,\"at\":1796255990,\"id\":\"<64 hex>\"},\"read\":{\"epoch\":12,\"at\":1796255990,\"id\":\"<64 hex>\"}}"
}
```

- `delivered` and `read` are both optional. An event with neither is ignored.
- A position is the triple account sync already uses: MLS epoch, `created_at` and id of a chat message. Positions are ordered as in `account-sync.md`.
- A position covers every message at or before it that the receipt's sender did not write.
- Positions only move forward. A receiver ignores a position behind the one it holds for that member.
- `read` implies `delivered` at the same position.
- If the receiver does not have the message named by `id`, it still orders the position by epoch and time.

### Sending rules

- **Where.** Only in chats the user has accepted, never in a pending invite. Only for chat-visible messages (kind 9, polls), never for reactions, edits, deletes or other receipts. This closes the silent-probe route from "Careless Whisper".
- **Read.** Sent when the user has seen the newest message, after a 2–5 s wait so one event covers a burst.
- **Delivered.** Sent after a random 1–10 s delay. It is skipped if a read receipt is about to cover the same position.
- **One per account.** A device does not send a position its account has already announced. It sees its other devices' receipts in the group, and the random delay makes this work.
- **Rate limit.** At most one receipt event per chat every 3 s.
- **Optional saving.** A client about to send a chat message may drop its pending read receipt. Receivers may treat a message from a member who has sent receipts in this chat as "read up to the message before it". Reviewers should say whether this inference is acceptable.

### Groups

On the wire, receipts are always per member, because MLS authenticates the sender. "Counts or names" is a display choice. Cost is the limit: in a group of N, one burst of messages produces up to N−1 receipts, and each is decrypted and stored by N−1 members.

| Chat size | Delivered | Read | Display |
|---|---|---|---|
| One-to-one | Yes | Yes | Sent, delivered, read marks |
| Group of up to 20 | No | Yes | "Read by n"; names in message info |
| Larger group | No | No | Sent mark only |

The limit of 20 is a proposal. Telegram cuts off at about 100 with a server doing the work; here every member pays.

### Privacy settings

- **Read receipts**: on or off, reciprocal. Off means none are sent, and received ones are discarded and not shown.
- **Delivered receipts**: a separate switch, also reciprocal. They reveal when a device is online, and the random delay does not hide that.
- Others' receipts still arrive in the group when your setting is off. The client hides them; it cannot stop them being sent.
- Defaults are for Brian to decide. My suggestion is both on, as Signal and WhatsApp users expect, with the explanation next to the switch.

### What other Marmot apps see, and how to make it safe

If peoples.chat sent kind R today, White Noise users would get a card or raw JSON for every receipt, kept for good. It would not count as unread, notify or push. So sending needs two things.

1. **Hide the kind.**
   - Register kind R with the rule "clients MUST NOT render it as a message and MUST NOT count it as unread".
   - Ask MDK not to project it as a timeline row, as it already does for the push kinds 447–449 (`client/mod.rs:5158`).
   - peoples.chat must add kind R to its own known kinds before any client sends it.
2. **Send only to members who support it.** Candidate signals, none verified:
   - a Marmot app component or leaf capability that members advertise (the natural home, if MDK exposes members' capabilities);
   - a tag on ordinary chat messages announcing support (whether unknown tags on kind 9 are tolerated everywhere is **unverified**);
   - a minimum MDK version, if one is visible to peers.

Until one of these exists, receipts can only be shown between peoples.chat users, and the client still needs a way to tell who those are.

### Costs

- **Size.** A receipt is roughly 1 kB as a kind 445 event (estimate, not measured). Relays store it for as long as the group's retention says.
- **MLS.** Each receipt uses one generation of the sender's ratchet. RFC 9420 allows this, and the rate limit keeps bursts small.
- **Relays.** They see one more 445 event with a fresh key and the group's `h` tag. The small size and the timing after a message make receipts recognisable. Padding would help; whether MDK pads is **unverified**.

## Design 2: typing and "here now"

### In plain language

- While you have a chat open and are typing, your app sends a small encrypted note every 10 seconds to the chat's relays.
- Relays pass it to whoever is listening right now and keep nothing.
- Only people who have that chat open are listening.
- If the note does not arrive, nothing is shown. A missing indicator is the only way this fails.
- "Here now" works the same way and says "I have this chat open".

### Keys

A presence key and a topic are derived per group and per MLS epoch:

```
presence_secret = MLS-Exporter("marmot", "presence", 32)      (proposed registry row)
presence_key    = HKDF-Expand(presence_secret, "key",   32)
topic           = hex(HKDF-Expand(presence_secret, "topic", 32))
```

- Only current members can compute them. A removed member loses them at the next epoch.
- Receivers accept the current and the previous epoch, to cover the moment of a commit.
- The topic is not the group's `nostr_group_id`. Relays cannot match it to the group by value, and outsiders who know the group id cannot address events to it.
- **This needs something from upstream.** MDK v0.19.0 will not export a new label. Options:
  - a new exporter context in the registry and an MDK release that serves it (preferred);
  - an app component with `safe_export_secret`, which needs the group to require the component;
  - as a stopgap, HKDF from the group-event key with a distinct label, which goes against the spirit of `nostr.md:119` and should not be published as a standard.
- Reviewers should say whether a new exporter context counts as "no protocol change beyond new kinds".

### The event

One new outer Nostr kind in the ephemeral range, written **kind E** here; 20445 is suggested, subject to a collision check.

```json
{
  "kind": E,
  "pubkey": "<fresh key for this event, as for kind 445>",
  "created_at": <now>,
  "tags": [["h", "<topic>"]],
  "content": "<base64(nonce || ChaCha20-Poly1305(presence_key, nonce, padded_payload))>"
}
```

Payload, padded to a fixed 128 bytes so all types look alike:

```json
{"v":1,"t":"typing","from":"<account key hex>","dev":"<8 hex, random per app start>","ts":1796256000}
```

- `t` is one of `typing`, `stopped`, `here`, `gone`.
- A receiver drops the event if any of these holds:
  - decryption fails;
  - `from` is not a current member;
  - `ts` is more than 30 s from its own clock;
  - `from` is itself.
- Nothing is stored, and no state survives a restart.

### Timing

| Signal | Sender | Receiver |
|---|---|---|
| `typing` | On the first keystroke, then every 10 s while keystrokes continue | Shows the indicator for 15 s from `ts` |
| `stopped` | After 3 s without a keystroke with text still in the box, or when the box is emptied | Clears the indicator |
| A chat message arrives | No signal needed | Clears that sender's indicator |
| `here` | When the chat comes to the foreground, then every 60 s, with jitter | Shows "here" for 150 s from `ts` |
| `gone` | When the chat is left or the app goes to the background | Clears "here" |

The typing numbers are Signal's. Pika uses 5 s and 10 s, which sends twice as many events.

### Lifecycle

- **Subscribe** to `{"kinds":[E],"#h":[topic]}` on the group's relays only while the chat is open in the foreground. Close the subscription on leaving. Re-subscribe when the epoch changes.
- **Send** only while the chat is open, to the group's relays. Nothing is retried.
- **Nothing runs in the background.** No socket, timer or wake-up is added.
- **Chat-list indicators** would need a subscription for many chats at once. They are left out of the first version.

### Groups

- One event reaches all listeners, so typing works in any group size. A cap of 50 members is suggested to bound noise.
- "Here now" is limited to one-to-one chats and groups of up to 20.
- The UI shows at most a few names ("Ana and 2 others are typing").

### Settings

- **Typing indicators**: on or off, reciprocal, as in Signal.
- **"Here now"**: on or off, reciprocal, off by default. It should ship after typing.
- There is no last seen and no global online status.

### Authentication, and its limit

- An event proves "a current member of this group sent this". It does not prove which member, because the key is shared.
- A member could therefore make another member appear to be typing or here. The harm is small, and the attacker is already inside the group.
- **Upgrade path.** Each device makes an Ed25519 presence key and announces its public half in an authenticated chat event (a field on kind R, or a sibling kind). Ephemeral events then carry a signature by that key. This is also the binding an iroh carriage needs, since an iroh endpoint id is an Ed25519 public key.
- Signing with the Nostr account key is not suitable: remote-signer accounts would need a round trip per event.

### Costs

- **Size.** About 550 bytes per event as JSON (estimate).
- **Count.** Composing one message sends two or three events per relay. "Here now" sends one a minute per open chat.
- **Relay.** One signature check and a fan-out to current subscribers. Storage varies by relay:
  - nostr-rs-relay, khatru and nostream do not write ephemeral events to the database;
  - strfry keeps them for 300 s by default.
- **Relay policy.** Rate limits, kind allowlists, AUTH and payment rules apply to ephemeral events like any others.
- **Battery and data.** No new connections. The radio is already active while the chat is on screen.

### Pika's typing events

Pika sends typing as inner kind 20067 inside kind 445. If Pika and peoples.chat users share a group, peoples.chat would show a card for each. Suggestion: hide inner kind 20067, and optionally show it as typing when it is under 10 s old. peoples.chat should not send it.

## Carriage B: the same signals over iroh

This is the design if Brian keeps the peer-to-peer direction, or for later. The payloads and timings above do not change.

**Finding and authenticating peers**
- Each device creates a fresh iroh endpoint key on each app start, as Delta Chat does, so sessions cannot be linked.
- It announces `{endpoint id, relay URL}` to the group with a kind E event of type `p2p`.
- With the upgrade path above, the endpoint key is the announced presence key, so the QUIC handshake itself proves which member is on the other end. Without it, each side proves group membership by sending an AEAD under `presence_key` over both endpoint ids, which gives group-level authentication only.
- No iroh discovery service is used: no n0 DNS, no DHT. Addresses come only from the announcement (`Builder::empty()` or `clear_address_lookup()`).

**Connection lifecycle**
- Opens when the chat is in the foreground and a peer's announcement is seen. The lower endpoint id dials. ALPN `marmot/presence/1`.
- A live connection means "here". Typing is a datagram or a short stream.
- Closes on leaving the chat, on backgrounding, or after 60 s idle.
- Any failure means no indicator.

**Groups**
- Full mesh up to about 8 members.
- Above that, either no peer-to-peer signals or iroh-gossip with a topic id from the exporter and every message sealed under `presence_key`. iroh-gossip has no access control of its own and is still 0.x.

**IP addresses**
- Default to relay-only, so a peer never learns the user's address. This depends on `clear_ip_transports()` behaving as relay-only, which is **unverified**.
- Direct connections could be allowed for contacts, as Signal does for calls.
- The relay always sees both IPs and both endpoint ids.

**Relays**
- n0's public relays do not permit production use.
- Self-host `iroh-relay` on two small servers (ports 80 and 443, UDP 7824), with access limited by token.
- Capacity per server is not documented; **unverified**.
- Other Marmot apps would need their own relays or ours, which is a new shared service to operate.

## Design 3: relation to calls and libwebrtc

- **Media stays in libwebrtc.** It has the codecs, jitter buffers and congestion control, tied to its own ICE and DTLS. Moving media to iroh or QUIC would mean rebuilding these. Pika's MoQ-over-QUIC calls use a media relay (`moq.logos.surf`), not iroh. Revisit only if the #992 spike fails.
- **Call set-up stays in the chat.** Invite, accept, reject and end must reach an offline device and be authenticated per member.
- **A point for #993.** MDK never triggers a push for a custom kind (`client/push.rs:1235-1268`), so a call invite sent as a custom kind will not wake a phone. That needs its own answer.
- **Kind E can carry the short-lived parts of signalling.** Trickled ICE candidates are numerous and worthless a minute later. Sending them as kind E keeps them out of stored history. This is safe if the DTLS fingerprint travels in the authenticated invite, because a forged candidate can then only cause a failed connection.
- **During a call**, a libwebrtc data channel can carry typing and in-call state such as mute between participants at no extra cost. This is the one place WebRTC data channels fit.
- **Do not build iroh in for calls.** libwebrtc brings its own NAT traversal, so calls give iroh nothing to do.

## Threat and privacy model

| Who | What they learn or can do | Limit |
|---|---|---|
| Relay, from receipts | A small 445 event in a group shortly after a message: someone received or read | Fresh key per event; random delay; padding if available |
| Relay, from kind E | Someone with this topic is typing or has the chat open, when, and from which IP | Topic not linkable to the group id by value; fixed size hides the type. The same connection carries both, so a relay can still link them |
| Relay | Drop or delay events | Result is a missing indicator or a late receipt |
| Outsider | Send junk to a topic | Needs the topic; junk fails decryption at once |
| Group member | Forge another member's typing or "here" | Accepted in v1; removed by the signed upgrade |
| Group member | Forge a receipt | Not possible; MLS authenticates the sender |
| Group member | Learn when others read, are online or have the chat open | Reciprocal settings; size caps; no receipts in pending invites |
| Stranger | Probe online state with silent messages | Receipts only in accepted chats and only for visible messages |
| Removed member | Read later typing events | Key changes with the epoch |
| Chat partner, iroh only | The user's IP address | Relay-only mode |
| iroh relay operator, iroh only | Which endpoints talk, their IPs, volume | Fresh endpoint key per start; self-hosting |

Three limits no setting removes:
- A receipt is evidence, held on other people's devices, that you read something.
- Typing events tell relays that a message was started and never sent.
- "Here now" tells the other person you are looking at their chat without replying.

## Proposal outline for other Marmot apps

1. **Receipt kind (inner).** Registry row for kind R; content and ordering as above; "MUST NOT render, MUST NOT count as unread, MUST NOT trigger push"; sending rules; group-size limits as recommendations.
2. **Capability signal.** How a member shows it understands kind R, so others may send it.
3. **Presence exporter context.** `("marmot", "presence")`, with the key and topic derivation.
4. **Ephemeral group signal kind (outer).** Kind E: tag, encryption, padded payload, types, timings, the rule that nothing is stored and failure is silent.
5. **Optional signed mode.** Presence key announcement and signature field.
6. **Optional peer-to-peer carriage.** The `p2p` announcement and ALPN, for apps that want iroh.
7. **Privacy requirements.** Reciprocal settings; no receipts in pending invites; no global presence.

## What a reviewer should check

- Is the cumulative position (epoch, time, id) sound when messages arrive out of order or across an epoch change?
- Are the receipt rules enough against the "Careless Whisper" attacks, including the multi-device rule?
- Is a new exporter context acceptable to Marmot, or must the key come from an app component?
- Is a per-epoch topic better than reusing `nostr_group_id`, given that a relay can link them by connection anyway?
- Is group-level authentication of typing acceptable for a first version?
- Do the default relays (`relay.us.whitenoise.chat`, `relay.eu.whitenoise.chat`, `relay.peoples.chat`, `nos.lol`, `relay.primal.net`) accept and forward an unknown ephemeral kind, and at what rate?
- Does the fixed 128-byte padding hide the signal type, and should receipts be padded too?
- Are the group-size limits (20 for read, 50 for typing) reasonable?
- Would upstream prefer one "signals" kind for receipts and the key announcement, or two?

## Open questions

1. **Capability signal.** No verified way exists to know that a member's app hides kind R. This blocks sending receipts to anyone.
2. **`ReceiptChanged` in MDK.** Does upstream already have a receipt design in progress?
3. **Relay acceptance of kind E.** Not tested on any relay.
4. **Defaults.** Read and delivered receipts on or off by default; whether delivered should exist at all outside one-to-one chats.
5. **Kind numbers.** R and E need registry assignment and a collision check.
6. **Unknown tags on kind 9.** Tolerated by all clients, if that is used as the capability signal?
7. **MDK padding and ratchet limits.** Whether MLS messages are padded, and how many skipped generations a receiver tolerates.
8. **iroh measurements**, if Carriage B is pursued:
   - added binary size per platform;
   - behaviour of `clear_ip_transports()`;
   - relay capacity;
   - battery cost of an open connection.
9. **Brian's direction.** This document recommends ephemeral events over the peer-to-peer layer for typing and presence. If the direction stands, Carriage B is the design, and kind E is still needed for its rendezvous.

## Sources

**Local code and spec**
- MDK v0.19.0 (`~/.cargo/git/checkouts/mdk-*/3fce954/crates`):
  - `marmot-app/src/runtime/mod.rs:3444-3453`, `:1726`, `:2466`
  - `marmot-app/src/messages/intents.rs:803-885`
  - `marmot-app/src/small_state.rs:24-47`, `:264`
  - `marmot-app/src/client/push.rs:1235-1268`, `client/mod.rs:5158`
  - `storage-sqlite/src/app/chat_list.rs:1191-1208`, `timeline.rs:529`, `:2460`
  - `transport-nostr-peeler/src/peeler.rs:151-215`
- Marmot spec (`~/factory/repos/marmot-protocol/marmot`):
  - `foundation/application-messages.md:23-86`
  - `foundation/registries.md:109-215`
  - `transports/nostr.md:96-120`
  - `features/account-sync.md:59-85`, `:648`
  - `features/push-notifications.md`
- White Noise:
  - `whitenoise-ios/.../MessageSemantics.swift:58-110`
  - `whitenoise-mac/Core/UnsupportedEvent.swift`
  - `whitenoise-android/.../MessageProjector.kt:171-187`
  - `whitenoise-linux/app/event_data.odin:15`
- Pika (`~/factory/repos/pika`):
  - `crates/pika-marmot-runtime/src/message.rs:4-71`, `outbound.rs:225-240`, `call.rs:24-110`
  - `rust/src/core/mod.rs:4973-4998`
  - `crates/pika-media/Cargo.toml`
- This app:
  - `src/features/conversation/messages/rules.ts:37-66`
  - `src-tauri/src/runtime/deployment.rs:8-32`
  - `docs/plan.md:324-345`

**Marmot and Nostr**
- MDK issue #224: https://github.com/marmot-protocol/mdk/issues/224
- MDK issue #860: https://github.com/marmot-protocol/mdk/issues/860
- Marmot issue #248: https://github.com/marmot-protocol/marmot/issues/248
- White Noise iOS issue #667: https://github.com/marmot-protocol/whitenoise-ios/issues/667
- NIP-01: https://github.com/nostr-protocol/nips/blob/master/01.md
- NIP-17, NIP-40, NIP-59: https://github.com/nostr-protocol/nips
- NIP PRs #2000 and #1761: https://github.com/nostr-protocol/nips/pull/2000, https://github.com/nostr-protocol/nips/pull/1761
- Relay behaviour:
  - https://raw.githubusercontent.com/hoytech/strfry/master/strfry.conf
  - https://raw.githubusercontent.com/scsibug/nostr-rs-relay/master/src/db.rs
  - https://raw.githubusercontent.com/fiatjaf/khatru/master/ephemeral.go
  - https://raw.githubusercontent.com/Cameri/nostream/main/src/handlers/event-strategies/ephemeral-event-strategy.ts
- RFC 9420 (MLS) §6.3, §9: https://www.rfc-editor.org/rfc/rfc9420.html
- RFC 9750 §8.1: https://www.rfc-editor.org/rfc/rfc9750

**Other messengers**
- Signal protobufs: https://raw.githubusercontent.com/signalapp/Signal-Desktop/main/protos/SignalService.proto
- Signal typing timers: `TypingStatusSender.java`, `TypingStatusRepository.java`, `TypingSendJob.kt` in https://github.com/signalapp/Signal-Android
- Signal server, ephemeral delivery: `MessageSender.java` in https://github.com/signalapp/Signal-Server
- Signal read receipts: https://signal.org/blog/read-receipts/
- Signal support pages (via search snippets): https://support.signal.org/hc/articles/360020798451-Typing-Indicators
- Careless Whisper: https://arxiv.org/abs/2411.11194
- WhatsApp help (via search snippets): https://faq.whatsapp.com/665923838265756/
- Matrix typing, receipts, presence: `content/client-server-api/modules/` in https://github.com/matrix-org/matrix-spec
- XEP-0085, XEP-0184, XEP-0333: https://xmpp.org/extensions/
- SimpleX delivery receipts: the v5.2 post in https://github.com/simplex-chat/simplex-chat (`blog/20230722-…`)
- Telegram read receipts: https://www.telegram.org/blog/chat-themes-interactive-emoji-read-receipts
- Delta Chat realtime channels: https://webxdc.org/docs/spec/joinRealtimeChannel.html, https://raw.githubusercontent.com/chatmail/core/main/src/peer_channels.rs, https://delta.chat/en/help

**iroh and WebRTC**
- iroh 1.0: https://iroh.computer/blog/v1
- Releases: https://github.com/n0-computer/iroh/releases
- Security fixes in 1.1.0: https://iroh.computer/blog/iroh-1-1-0
- FAQ and direct-connection claim: https://docs.iroh.computer/about/faq
- Security and privacy (relay-only "upcoming"): https://docs.iroh.computer/concepts/security-privacy
- Public relays and terms: https://docs.iroh.computer/iroh-services/relays/public
- Self-hosting: https://docs.iroh.computer/iroh-services/relays/self-hosted
- Pricing: https://www.iroh.computer/pricing
- noq: https://iroh.computer/blog/noq-announcement
- Gossip: https://docs.iroh.computer/connecting/gossip, https://docs.rs/iroh-gossip
- Languages and FFI: https://docs.iroh.computer/languages, https://github.com/n0-computer/iroh-ffi
- Keep-alive timers: `socket.rs` at https://docs.rs/iroh/latest/src/iroh/socket.rs.html
- rustls audit: https://cure53.de/pentest-report_rustls.pdf
- libwebrtc size: https://groups.google.com/g/discuss-webrtc/c/s8dcK-Tf0iI/m/Fd0x8AskrJsJ
- WebRTC set-up statistics: https://webrtchacks.com/usage-stats/
- Relay-only ICE: https://developer.mozilla.org/en-US/docs/Web/API/RTCPeerConnection/RTCPeerConnection
- Signal call relaying: https://signal.org/blog/signal-video-calls/
- Android radio guidance: https://developer.android.com/training/connectivity/network-access-optimization