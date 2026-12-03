# Radio

The radio fallback: plain text in a direct chat goes over a LoRa mesh radio when no relay can be reached, and its relay
copy follows once one can. It comes from the earlier peoples.chat client (`origin/main`: `core/src/radio/`,
`core/src/app/radio.rs`, `docs/radio.md`, `docs/radio-format-v0.md`), which Brian allowed to bring over (2026-12-03). White
Noise has no radio. MeshCore first, over USB first. Nothing here changes a radio's firmware, frequency, preset or power.

This file starts with the spike of #1025: does the earlier format still hold on MDK v0.19.0? The transport, the packet,
the records and the screens follow in their own tasks (P13 to P20 of the design audit's plan).

## The spike on MDK v0.19.0 (#1025)

`src-tauri/tests/radio_spike.rs`: two clients and a relay on this machine ([two-client-tests.md](two-client-tests.md)), and
a fake radio in memory that carries what a v0 packet carries (the send time and the text) from one app to the other. No
hardware. The relay can go offline (`TestRelay::set_offline`): it cuts every connection, refuses new ones and keeps what it
stored; its information document stays readable (below).

| Question | Answer | Test |
| --- | --- | --- |
| Can each member of a direct chat write a radio record into the chat's state, and does the other read it? | Yes, both ways | `each_side_reads_the_radio_record_the_other_wrote` |
| Has a text sent without internet a known id at once? | Yes: `submit_text` answers with it before any relay is reached | `a_text_sent_offline_keeps_the_id_the_radio_rebuilds` |
| Is that id `canonical_event_id` of sender, time and text, so a receiver can rebuild it from a packet? | Yes, for a text without mentions | the same |
| Does the relay copy that arrives later carry that id? | Yes; the receiver stores the message once, with the sender's time | the same |
| And a text with a mention? | MDK adds a `p` tag, so a packet cannot rebuild the id: it waits for the internet | `a_mention_changes_the_id_so_the_text_waits_for_the_internet` |

**What it found.**

- **The records.** `update_app_component(account, group, id, bytes)` writes, `group_app_component(account, group, id)` reads
  this device's copy. Ids from `0xf000` up are the apps' (`APP_OWNED_APP_COMPONENT_ID_START`), at most 4,096 bytes
  (`APP_COMPONENT_DATA_MAX_LEN`). A write is a commit that only an admin may make; MDK makes both members of a direct chat
  (`start_direct_conversation_with_options`) admins, so each writes its own. A v1 MeshCore record is about 250 bytes.
- **No removal.** A component can only be replaced; empty bytes are stored and read as `Some([])`, which counts as no
  record. As on MDK v0.18.0.
- **The id.** MDK v0.19.0 builds a text as a kind-9 event at `unix_now_seconds()`, whose tags are only the `p` tags of the
  people it mentions (`marmot-app/src/messages/intents.rs`), and its id is `cgka_traits::app_event::canonical_event_id`
  of `[0, sender, created_at, 9, tags, text]`. The record's `recorded_at` is that `created_at`, in seconds: it fits the
  packet's 4-byte send time.
- **Sending offline.** `submit_text` (the app's send, `src-tauri/src/commands/messages.rs`) stores the message and answers
  at once. Without a relay its status becomes `Completed` with `published: 0` and `accept_disposition:
  CompletionUnknown`: MDK keeps the exact event and publishes it later, so the relay copy has the same id.
- **Later is when the app says so.** After the outage MDK published nothing by itself within a minute, and messages sent
  meanwhile did not arrive either. Once each app called `notify_connectivity_restored` and `catch_up_accounts`, as
  `src-tauri/src/connectivity/` does on the network's return (after White Noise), the queued text arrived about 4
  seconds later. Radio needs no extra step for it, but a relay that comes back without the system seeing a network
  change (a relay outage, not the phone's) is left to MDK's own reconnect.
- **The relay's information document matters.** In a first version of the test the outage also refused the relay's
  information document (NIP-11). Then, in about half the runs, neither side received anything for over a minute after
  the recovery, also with recoveries repeated every two seconds, although both published: MDK holds a group's live input
  while it cannot read that document ([two-client-tests.md](two-client-tests.md)). The test now keeps the document
  readable during the outage, and is steady. A real outage cuts the document too, so the relay copy, and every other
  message, may come late after one; P16 and #933 should look at it.

**Not checked here,** and left to the tasks that build it: a record written while offline (on MDK v0.18.0 it waited and
went by itself), what the conversation window shows for a send in `CompletionUnknown`, and the encryption, counters and
replay window of the packet (P14).

## The design carried over

From the earlier client's decisions (#128 there), unchanged:

- **The record, version 1**, canonical JSON in the direct chat's state as an MLS app component: the account whose key (hex)
  sorts first writes `0xf910`, the other `0xf911`, each only its own, so two writes at once lose nothing. The ids are
  provisional until registered with Marmot. Fields: `v`, `mesh`, `name`, `addr`, `freq`, `bw`, `sf`, `cr`, `rk` (the
  app's random radio key for this chat and mesh), `rkn` (its number) and `at`. Direct chats only, never a group.
- **The packet, format v0**: an 8-byte header (version and type, key hint, low 16 bits of the counter, send time in
  seconds), the text sealed with ChaCha20-Poly1305 under the sender's radio key, and a 16-byte tag. In a MeshCore text
  message it travels as base64, which leaves 96 bytes for the text.
- **The id**: the receiver rebuilds MDK's id from the sender's account key, the packet's send time and the text. The
  sender checks before it sends that MDK's id is the rebuilt one; a text with mentions waits for the internet.
- **Airtime**: at most 36 seconds an hour, one retry; a tick means only "confirmed by the other radio".
- A security review of the format is due before a public release.

## The overlay

`marmot-app` cannot store a message that did not come over MLS, so radio messages live beside it, in the back end, and
are laid over MDK's rows by id.

- **The sender** needs no overlay for the text: `submit_text` has stored the message, with the id the packet's receiver
  will rebuild. The radio store keeps only what MDK does not: that it went by radio, the confirmation codes, and
  `confirmed` or `timedOut`. Those become radio fields on the row MDK has.
- **The receiver** keeps an opened packet in the radio store (account folder, encrypted like the rest): chat, rebuilt id,
  sender, send time, text. The conversation window and the chat list merge these into MDK's rows, ordered by send time,
  as rows marked `radio`.
- **The relay copy replaces it.** When MDK's window has a row with the same id, that row is shown and the overlay row
  dropped; the store drops the text and keeps the id, so a replayed packet is still refused and the row keeps its "by
  radio" mark. The spike shows the two ids are the same and that MDK stores the copy once.
- **Deleted, edited or expired** messages follow MDK's row once it is there. Before, a received radio message follows the
  chat's disappearing timer from the sender's time.

The packet, the store and the inbox are P14; the records in the chat's state P15; reach, sending and confirmation P16;
the merge into the window and the chat list P17.
