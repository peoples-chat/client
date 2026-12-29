# Radio

The radio fallback: plain text in a direct chat goes over a LoRa mesh radio when no relay can be reached, and its relay
copy follows once one can. It comes from the earlier peoples.chat client (`origin/main`: `core/src/radio/`,
`core/src/app/radio.rs`, `docs/radio.md`, `docs/radio-format-v0.md`), which Brian allowed to bring over (2026-12-03). White
Noise has no radio. MeshCore first, over USB first. Nothing here changes a radio's firmware, frequency, preset or power.

This file starts with the spike of #1025: does the earlier format still hold on MDK v0.19.0? The transport, the packet,
the records and the screens follow in their own tasks (P13 to P20 of the design audit's plan).

## The spike on MDK v0.19.0 (#1025)

`core/crates/domain/tests/radio_spike.rs`: two clients and a relay on this machine ([two-client-tests.md](two-client-tests.md)), and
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
- **Sending offline.** `submit_text` (the app's send, `core/crates/domain/src/api/messages.rs`) stores the message and answers
  at once. Without a relay its status becomes `Completed` with `published: 0` and `accept_disposition:
  CompletionUnknown`: MDK keeps the exact event and publishes it later, so the relay copy has the same id.
- **Later is when the app says so.** After the outage MDK published nothing by itself within a minute, and messages sent
  meanwhile did not arrive either. Once each app called `notify_connectivity_restored` and `catch_up_accounts`, as
  `core/crates/domain/src/network/connectivity/` does on the network's return (after White Noise), the queued text arrived about 4
  seconds later. Radio needs no extra step for it. A relay that comes back without the system seeing a network change
  (a relay outage, not the phone's) is noticed by the radio path since #1042 ([below](#the-relays-return-1042)).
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

The packet, the store and the inbox are P14 ([below](#packets-the-radio-store-and-the-inbox-1027)); the records in the
chat's state P15 ([below](#the-records-in-the-chats-state-1028)); reach, sending and confirmation P16
([below](#reach-path-and-confirmation-1029)); the merge into the window and the chat list P17.

## The transport (#1026)

The crate `pc-meshcore` (`core/crates/meshcore/src/`), carried over from the earlier client
(`core/src/radio/{mod,meshcore,mock,ports}.rs`) with its behaviour unchanged. It is the radio without an account: the
transports, the packet format, the keys, the record, reach, the settings and the log. `core/crates/domain/src/radio/` joins it to an
account's chats (the store, the records in a chat's state, the path a message takes) and names everything of the crate
as `radio::…` too. No command, event or screen uses it yet: pairing (#1031) and sending (#1029) will.

`Radio` (`core/crates/meshcore/src/lib.rs`), one implementation per mesh, held as `Arc<dyn Radio>` (`async-trait`):

| Method | What it does |
| --- | --- |
| `mesh()` | Which mesh the radio runs |
| `info()` | Public key, name, LoRa settings (frequency, bandwidth, spreading factor, coding rate, power), firmware and model |
| `contacts()` | The contacts the radio holds: public key, name, kind (person, repeater, room, sensor), when last heard, whether a route is known |
| `set_contact(key, name)` | Adds a person's radio to the radio's contacts, without a route, or renames one it holds and keeps its route |
| `remove_contact(key)` | Takes a contact off the radio, if it holds it |
| `send_text(to, text)` | Sends text to a contact. Returns the code the delivery confirmation will carry, and how long it may take |
| `events()` | Text received, delivered, contact heard, disconnected. Messages that waited on the radio go to the first listener |
| `disconnect()` | Ends the link |

- **Keys** are hex strings. **Text** is at most 160 bytes of UTF-8 without a NUL (`MAX_TEXT_BYTES`); `send_text`
  refuses anything else before it reaches the radio. The packet's 96 bytes (P14) are a limit above this one.
- **A contact's name** is cut to 31 bytes between two characters, without control characters (`contact_name`).
- **Nothing writes a setting by itself.** The app reads firmware, frequency, preset and power, and writes contacts. It
  changes the frequency, preset and power only when the person asks
  ([below](#checking-the-radios-settings-486)), never the firmware.

**Implementations:**

- **`MeshCoreRadio`** (`core/crates/meshcore/src/meshcore.rs`), over `meshcore-rs`:
  - `connect_serial(port)` (computers) over USB serial at 115,200 baud. A radio that doesn't answer its greeting, or
    that is dropped, lets go of the port, so that it can be opened again.
  - `connect_tcp(host, port)` (computers) over TCP, for the radio lab's Bluetooth bridge and the fake radios; it
    watches the link from the start.
  - `over(commands, dispatcher)` over meshcore-rs's command handler and event dispatcher: for a link the app runs
    itself, and for tests. `over_link` also holds that link, and closes it on `disconnect`: Bluetooth on Android
    ([below](#radio-over-bluetooth-on-android-1043)).
  - `watch_link(every)`: a link that ends silently (Bluetooth) is checked by asking for the battery level (command
    20), which changes nothing and sends nothing on the air. Two checks in a row without an answer count as a lost
    link, and `Disconnected` follows. `connect_tcp` checks every 10 seconds. The answer's voltage becomes a `Battery`
    event with the first answer and whenever meshcore-rs's per cent estimate moves; the path keeps it on the link and
    `radioState` shows it, with the model and firmware the device query read, on This radio (#1071). USB serial links
    aren't checked, so a radio on a cable shows no battery.
  - `advertise()` has the radio announce itself to the radios in direct range. It changes no setting.
- **`MockMesh` and `MockRadio`** (`core/crates/meshcore/src/mock.rs`): radios on a mesh in memory, for tests and for interface work
  without hardware. They hold each other as contacts, hear each other, confirm delivery, can be taken out of range, and
  a mock radio can say it runs Meshtastic. `MockPorts` plugs them into mock USB ports; a port with another device on
  it times out, and unplugging drops the link.
- **`RadioPorts`** (`core/crates/meshcore/src/ports.rs`): `SerialPorts` lists the computer's USB serial ports (a Mac's `cu.` twin of each
  `tty.` port only; Linux ports without udev by their names; Bluetooth ports and consoles left out) and opens a
  `MeshCoreRadio` on one. `BluetoothPorts` (`core/crates/meshcore/src/ble.rs`) lists the radios an Android phone's scan finds as ports.

### meshcore-rs

- **0.2.0, pinned exactly**, MIT, a port of MeshCore's Python client. On computers with its `serial` and `tcp`
  features; on phones with none (the protocol code only: the link comes through `over`).
- **Its licences.** All MIT, Apache or BSD, except `serialport` (MPL-2.0), which comes with USB serial, and
  `unescaper` (MIT OR GPL-3.0-only, taken as MIT), which `serialport` uses on some systems. MPL-2.0 applies per file: our code keeps its licence, and changes to
  `serialport`'s own files would have to stay open. `tokio-serial` (MIT), which meshcore-rs uses too, lists the ports.
- **What the adapter works around,** from the earlier client's notes:
  - The radio's errors mostly arrive as timeouts. The adapter checks the text and that the radio holds the contact
    before it sends, and that it holds a contact before it removes one. A full radio's refusal of a new contact still
    arrives as a timeout.
  - A contact's route is read only up to its first zero byte. The adapter doesn't write back a route it can't read
    whole: it forgets it, and the next message floods.
  - `ADVERT` is parsed in an old layout, with only the key's first six bytes right. The adapter finds the contact by
    that prefix, reading the contacts again for one the radio has just added.
  - Replies are matched by event type only, and listened for after the command is written: a radio that answers
    instantly can be missed. Real links are slow enough; the fake radio waits 20 ms.
  - A dropped `MeshCore` keeps its tasks and the serial port, so the adapter disconnects it when dropped.
- **The radio keeps 16 messages** for its app and drops new ones when full, so the adapter collects them as soon as the
  radio says some wait and someone listens. Collecting takes them off the radio.
- **Collecting until none wait (#488).** The radio says that messages wait (`MESSAGES_WAITING`) only when a new one
  arrives. So a collection (`collect_waiting`, one at a time, beside the loop that passes the radio's events on) goes on
  until the radio answers that none wait: a `SYNC_NEXT_MESSAGE` without an answer, or with an error, is tried again after
  0.5 s, 1 s, 2 s and then every 10 s (`COLLECT_RETRY`), and each failure is logged with its cause (never the message).
  It stops early only when nobody listens (listening starts it again), when the link ends (the next link starts with a
  collection), or while a link check is unanswered: a message taken off the radio while the link is going could be lost
  with it, so it waits, and the next answered link check goes on with it. Each early stop leaves the collection marked
  unfinished (`uncollected`), also when it stops between two messages, so the listener or link check that goes on with
  it knows that some may still wait. An answer that comes after meshcore-rs gave up
  waiting still brings its message, once: every message the radio sends is passed on, whichever command waited for it.
  Before #488 a failed try waited for the next new message, and the ones before it stayed on the radio until then.

### The fake companion radio

`core/crates/fake-radio/` (`peoples-chat-fake-radio`), a dev-dependency only: a MeshCore companion radio in software that speaks
firmware v1.18.0's frames over TCP on 127.0.0.1, on a free port, so tests run side by side. meshcore-rs reaches it with
`MeshCore::tcp`, and `MeshCoreRadio::connect_tcp` or `over` works on that link.

- **Commands:** app start, device query, reading, writing and removing contacts, sending a direct message and
  collecting received ones (with the message-waiting and send-confirmed pushes), reading and setting the clock (never
  backwards), sending an advert, and the battery level. Anything else gets "unsupported".
- **Pairs:** `pair` starts two radios that hear each other and hold each other; `link` does so for two running ones;
  `put_in_range` makes two hear each other without holding each other (each adds the other when it hears its advert).
  `contacts` and `route` read back what a radio holds.
- **Knobs** (`Config`, per radio): `loss`, `duplication` and `delay` of what it puts on the air, `max_contacts`, a
  `seed` that repeats what is lost, `reply_latency` (20 ms), `frequency_khz`. Also `lose_next_messages`, `set_clock`,
  and `go_quiet`, which makes the link stop answering without closing, as a lost Bluetooth link does.
- **Fixtures** (`core/crates/fake-radio/fixtures/`, `FIXTURES`): captured frames, one per line, `app` or `radio` and the payload
  in hex. `FakeRadio::replay` answers with them. `receive-and-send.frames` is built by hand; `lab-r1` and `lab-r2` are
  the earlier client's captures from two real radios.
- **Channels** (#509): every fake radio starts with MeshCore's "Public" (its well-known key) in slot 0 of
  `max_channels` slots (40, as `DEVICE_INFO` tells). `GET_CHANNEL` reads a slot (`NOT_FOUND` past the last),
  `SEND_CHANNEL_TXT_MSG` puts `Name: text` on the air for every radio in range with the same key, which receives it on
  its own slot for that key; `SET_CHANNEL` is refused, so a test sees if the app ever sends it. `set_channel` and
  `channels` set up and read the slots, as another app would.
- **What it isn't:** one hop, no routing, no airtime. The signal strength is always 7.25 dB.

### Tests

`core/crates/domain/tests/radio_transport/` (no hardware):

- `mock.rs`: mock radios exchange text and confirm it, lose it out of range, hear adverts, refuse what doesn't fit, and
  stop when disconnected; Meshtastic mock radios and other presets; mock ports list, open, time out and unplug.
- `meshcore.rs`: `MeshCoreRadio` against a radio in memory that answers in firmware v1.18.0's layouts (identity and
  settings with their units, firmware, contacts, sending with its ACK code, confirmation, receiving with SNR, adverts,
  refusals, disconnecting, messages kept for the first listener), and against fake radios over TCP (a message each way
  with confirmation, a lost message never confirmed, adding, renaming and removing contacts with their routes, a full
  radio, a link that goes quiet, a new link, a port that doesn't answer).
- `fake_radio.rs`: meshcore-rs, unchanged, against the fake: each command, a pair, each knob, the replay, the lab
  captures and adverts.
- `core/crates/meshcore/src/`: the contact name, the text check, mesh names, and the USB port listing.

## Packets, the radio store and the inbox (#1027)

`core/crates/meshcore/src/{format,keys}.rs` and `core/crates/domain/src/radio/{inbox,store}.rs`, carried over from the earlier client (`core/src/radio/{format,keys,inbox}.rs`,
`core/src/radio_store.rs`, `core/src/vault.rs`, `core/fuzz/`, `scripts/radio_vectors.py`). The format, its rules and its test
vectors are unchanged: [radio-format-v0.md](radio-format-v0.md). No command, event or screen uses them yet: the records
(P15) fill the keys, sending (P16) takes counters, and the window (P17) shows the messages.

**The packet** (`format.rs`): an 8-byte header (version and type, key hint, the counter's low 16 bits, the send time in
seconds), the text sealed with ChaCha20-Poly1305 under the sender's radio key with the header as associated data, and the
16-byte tag. It travels in a MeshCore text message as unpadded base64: 96 bytes of text make 160 characters. The receiver
rebuilds MDK's message id from the sender, the time and the text.

**The radio store** (`store.rs`), one per account, in `radio.store` in the account's folder (`accounts/<label>/` in the
storage root, where MDK keeps the account's record):

| What | Kept |
| --- | --- |
| This device's key for each chat and mesh | Its number, when it was made, whether the chat's state has had it, and the next counter. The counter is written before it is handed out, so no nonce repeats |
| The contact's keys for each chat and mesh | The current one, and up to three it replaced; a replaced one opens what was sent before the newer one for 10 minutes. A key of this device's own is never taken as the contact's |
| Every message that travelled by radio | Chat, MDK's id, sender, send time, key number and counter; a received one's text until the relay copy comes, the sender deletes it, or it expires. The id and counter stay |

- **Encrypted like the rest.** MDK keeps the account's databases with SQLCipher under keys derived with HKDF-SHA256 from
  the account's secret and a random salt per database (`marmot-app/src/sqlcipher.rs`). The radio store's key is derived
  the same way from the same secret: the signing key, or for an account with an external signer the database secret MDK
  keeps for it. The salt is in the file's header, and the whole file is sealed with ChaCha20-Poly1305 and a fresh nonce on
  every write. So no secret of its own lies anywhere, and an account that can't sign has no store.
- **Written whole**, synced and moved into place, readable by its owner only. A file that doesn't open is put aside as
  `radio.store.damaged`, and its keys and counters are lost: the device makes new keys.
- **Goes with the account**: removing the account removes its folder, and erasing the app's data its storage folder.
- The earlier client kept one `radio.json` per installation, with the keys in the clear and only message text sealed,
  under a random key in the key store. This app has a store per account, sealed whole, with no new key-store entry.

**The inbox** (`inbox.rs`), for every packet that arrives:

1. **Authentic:** it opens with one of the contact's kept keys whose number matches the key hint, in the chat of the
   sending radio, or in any direct chat when the radio is unknown. A changed byte, a stranger's key or the device's own
   packet reflected back doesn't open. A replaced key opens nothing sent after the newer one was made.
2. **Inside the replay window:** a counter higher than any seen under that key, or one of the 64 below the highest not
   seen yet. Only an authentic packet counts, so a forgery uses up nothing. The windows live in memory, and
   `RadioInbox::restore` fills them again at start from the counters of the messages the store keeps, so the counter of
   a key far into its life is still rebuilt and a replay still refused.
3. **Not a duplicate by id:** the store doesn't have the message's id.

`receive_text_message` takes a MeshCore text message through the three and keeps what passes in the store. A refusal
returns nothing to show and sends nothing. When MDK has the id already (the relay copy came first), the message is kept
without its text: nothing new is shown or notified, but the message details (#1081) know when and how it came by radio.

**On arrival** (#1081) the store keeps, with a received message: `kept_at`, when this device got it by radio; `hops`, the
repeaters that passed it on, from the path length the radio gives with it (the low six bits; 0xFF, a packet that came
along a known route, tells none, so it is left out); and `snr_quarter_db`, the last hop's signal-to-noise ratio. The
companion radio gives no signal strength (RSSI) with a message. With a sent one it keeps `confirmed_at`, when the other
radio's confirmation came. All of them reach the front end in `MessageRadio`.

**Tests** (no hardware): `radio::format` against the vectors, refusals, the counter table, 20,000 random inputs and the
fuzz seeds; `radio::inbox` for each rule and the restored windows; `radio::store` for keys and counters across restarts,
the contact's keys, messages, the sealed file, a damaged file, and the account's folder; and
`core/crates/domain/tests/radio_transport/packets.rs`: two accounts exchange packets over mock radios and over fake MeshCore
radios, with replays, forgeries, reflections, strangers, relay copies and a restart refused, and the longest text in one
text message. The fuzz target is in `core/crates/meshcore/fuzz` ([radio-format-v0.md](radio-format-v0.md#in-the-app)).

## The records in the chat's state (#1028)

`core/crates/meshcore/src/record.rs`, `core/crates/domain/src/radio/records.rs` and the record parts of `store.rs`, carried over from the earlier client
(`core/src/radio/address.rs`, the records in `core/src/app/radio.rs`, `core/src/app/radio_contacts.rs`, and their tests
`core/tests/issue_128_radio_records.rs`, `issue_163_exposed_radio_keys.rs`, `issue_35_radio_contacts.rs`). The record is
version 1 of [the design carried over](#the-design-carried-over), unchanged. No command, event or screen uses it yet:
pairing (#1031) attaches a radio, and the screens (#1031, #1032) show what `RadioRecords` answers.

**`RadioRecords`**, one per account, over a `ChatState`: `MdkChatState` reads with `group_app_component`, writes with
`update_app_component`, and takes the direct chats from the chat list (`Direct`, accepted, still a member) and the members
from `group_roster`.

| When | What happens |
| --- | --- |
| A radio is attached (`attach_radio`) | Every direct chat gets a record of this device's, with a random key, in the account's component (`0xf910` for the account whose key sorts first, `0xf911` for the other) |
| Another radio, or the same with another name or settings | A new record with a new key (the next `rkn`), written again |
| The chat's members change (a device linked or gone) | A new key on every mesh, written again. From the commit that changes them, the key of the record in the state seals nothing, also before the new one is written (#167) |
| A device of the account left the chat, and this device has no record there (#167) | This account's component is emptied, as its record may be the gone device's; a device of the account that still has a radio writes its record again on the same change |
| An epoch, a joined chat, or a changed state (`follow`, on MDK's `EpochChanged`, `GroupJoined`, `GroupStateUpdated`), and every 60 seconds | The contact's records are read again; this device's are written where the state hasn't them |
| A change to the chat waits for the relays (`group_roster` not `Stable`) | Nothing is written: MDK sends the change by itself. A key seals packets only once the settled state holds its record |
| A write fails | Tried again on the next epoch or refresh; the key seals nothing until then |
| A write is on its way (MDK queued it for a later epoch: `AcceptedPending`) | The same bytes are not written again on the announcements meanwhile: each would be a commit of its own, racing the contact's, about ten for one change, for seconds and far longer on a busy device (#1049). Written again once MDK tells that it dropped the change (`QueuedIntentRefused`, `GroupChangeNotDelivered`, or `GroupChangeSuperseded` of the components other than `reissued` or `already_satisfied`), and on the 60-second refresh |
| Someone else is in a direct chat (another app added them; this one never does) | This account's component is emptied (MDK keeps an empty one: it can't remove it), every key that was in the chat's state, this device's and the contact's, is retired for good (kept as SHA-256 digests in the store), the contact's records of the chat are forgotten, and the contact's other direct chats get new keys |
| "Share my radio address" off (`set_sharing(false)`) | Every direct chat's component is emptied, and this device's keys seal nothing |
| … on again | Every record gets a new key, as the contact took the old one for replaced when the record went |

- **Only a chat of exactly the account and its contact** gets a record: never a group, nor a chat MDK doesn't list as
  direct.
- **The contact's records**: one per mesh, those the app can't use kept as they came. A key that is this device's own,
  or retired, is never taken. A record that goes (an empty component) replaces its key, which still opens packets on the
  way for 10 minutes (#1027); one that comes back is current again.
- **The paired radio's contacts** get the MeshCore radio each contact's newest record names, under the name it gives
  (`contact_name`), so that the radio sends to it and reads what it sends without having heard an advert. A new name
  renames the app's entry; another radio replaces it; a contact whose record goes loses it. An entry the radio held
  already, from an advert or another app, is left as it is. A radio that refuses a new contact, as a full one does, gets
  no more this time and is tried again later. Nothing goes on the air.
- **What the screens get**: `contact_radios(contact)` (a contact's Radio row, 1.6.1) and `contacts_by_mesh()` (the Radio
  settings' "Your contacts by mesh", 1.8.5). The records themselves hold keys and stay in Rust.
- **A member added to a direct chat** (#167), a device or a person: the records in the state belong to the members
  before. Nobody seals with their keys once the commit that adds the member is in: each device with a record makes a
  new key for the new members and seals nothing until the state holds its new record; a person who isn't the account or
  its contact retires every key of the chat (the row above). Those who share their radio address write new records on
  the next commit, and the new device takes them; one who doesn't writes none. A device without a record notes the
  members too, so that it empties the account's component when a device of the account leaves.
  The records are not cleared in the commit that adds the member itself, as the earlier client planned: MDK v0.19.0
  takes no component change with an add. `SendIntent::Invite` has only `group_id`, `key_packages` and `initial_admins`
  (`crates/traits/src/engine.rs` lines 200–210), and the commits that add a linked device to the chats
  (`AddOwnAccountDevices`, `crates/cgka-engine/src/own_account_devices.rs`) carry their own proposals and nothing else.
  So they go in the next commit, by each member's app. The new member can read the old records in the Welcome; their
  keys seal nothing again.
- **The switch is per account** and defaults to on, as the earlier client decided (`docs/spec.md` there: "all direct
  contacts by default ... The user can exclude a contact or turn sharing off"). Excluding one contact is not built.

**Tests** (no hardware): `radio::record` (the canonical JSON, a component's records, the component ids);
`radio::store` (records across restarts and with new members, radios and settings, the contact's records and radios, a
retired key refused wherever it comes back, the switch, the radio's contacts and the members last read across restarts);
`radio::records` over a chat state in memory shared by two or three accounts, or two or three devices of one, and radios
with a contact list (every row of the table, a group, an entry the radio held already, a full radio, the events that
read the records again; #167: `adding_a_device_retires_the_records_at_that_commit_and_those_who_share_write_new_ones`,
`a_removed_device_s_record_goes`); and `core/crates/domain/tests/radio_records.rs`
over MDK and a relay with fake MeshCore radios over TCP: the records travel both ways by the epoch alone, each radio holds
the other's, and a packet sealed with one record's key opens with the key the other took; a new radio; Carol added to the
direct chat by Bob's other app; and the switch off and on.

## Reach, path and confirmation (#1029)

`core/crates/meshcore/src/{reach,airtime}.rs`, `core/crates/domain/src/radio/{path,view}.rs`, `core/crates/domain/src/radio/scope.rs` and `core/crates/domain/src/api/radio.rs`, carried over from the
earlier client (`core/src/reach.rs`, `core/src/transport.rs`, `core/src/radio/airtime.rs`, the sending, confirming and
receiving of `core/src/app/radio.rs`, the route of `send_message` in `core/src/app.rs`, and their tests
`core/tests/radio_reach.rs`, `radio_confirmation.rs` and `radio_chat.rs`). The rules are those of
[the design carried over](#the-design-carried-over), unchanged.

**Reach**, per chat, is `internet`, `radio` or `unreachable`:

| When | Reach | `radioIssue` |
| --- | --- | --- |
| A relay of the account is connected, or dropped less than 10 seconds ago (`DOWN_AFTER`), or MDK has reported none yet | `internet` | none |
| Otherwise, a chat that isn't direct (radio keys are for the two people of a direct chat) | `unreachable` | none |
| Otherwise, this device's radio is connected and MeshCore, the contact's record in the chat names a radio on the same mesh and preset (frequency, bandwidth, spreading factor, coding rate), and the hour's airtime has room for the shortest message | `radio` | none |
| … no radio, or its link is down | `unreachable` | `noRadio` |
| … no record of the contact's in the chat | `unreachable` | `noContactRadio` |
| … another mesh, another preset | `unreachable` | `otherMesh`, `otherPreset` |
| … the hour's airtime is used | `unreachable` | `airtimeUsed` |

- **The relays** come from MDK's relay liveness (`subscribe_relay_liveness`, as `core/crates/domain/src/network/` shows them): a
  relay counts as connected only when MDK says `connected`. A relay that keeps failing doesn't restart the 10 seconds,
  and one that connects brings the internet back at once. The system's online flag plays no part.
- **Nothing is sent to find out** whether the contact's radio is in range, as in the earlier client: a radio that is off
  shows only as messages that time out.
- **The account's relays, not the chat's.** MDK reports the liveness of the account's relays only; the earlier client
  followed a chat's own relays where the account had them, and else all of the account's, which is what MDK allows here.

**The route** of a send, after MDK has taken it (`send_text_with_client_token`, and `send_message_draft_with_client_token`
for a draft without a reply or attachments): the internet while a relay is reachable; else radio, when the chat is
reachable by radio; else it waits, and MDK publishes it once a relay is back. A message never goes by radio while a relay
is reachable. By radio:

- The text must fit (96 bytes) and MDK's id must be the one a packet rebuilds: the account, MDK's time (a second between
  just before and just after the submit) and the text, without tags. A reply, or a text with mentions, waits.
- A new key first, if the chat's members changed, and the contact's radio into the radio's contacts (#1028); then the
  hour's airtime; then the counter, stored as used before the packet goes; then the radio.
- What the radio can't take (it fails, the key isn't in the chat's state yet) waits for the internet. The command answers
  as soon as MDK has the message: the radio's part runs on, and a `message` change tells what came of it.

**Airtime.** Every packet's size and time on air (LoRa's formula, MeshCore's framing, `airtime.rs`) goes into a log in
the radio store, kept two days. At most 36 seconds in any hour (`HOURLY_AIRTIME`), retries included; the app sends
nothing that would go over it. `radioState` shows the hour's use, the cap, when the oldest of it comes free, and the log.

**Confirmation.** A packet that went is kept in the radio store with the radio's confirmation code, and is `awaiting`.

| What happens | It is |
| --- | --- |
| The other radio confirms the first try or the retry, also after it timed out | `confirmed` |
| No confirmation within the radio's estimate and a second (`CONFIRM_MARGIN`), and the chat is still direct and reachable by radio, no relay is, and the airtime allows | sent once more, as it was, with its own code (`retry` in the log) |
| No confirmation after the retry, or no retry allowed | `timedOut` |
| The app closed while awaiting | on start, overdue ones are `timedOut`; the others are awaited, without a retry |

A tick means only "confirmed by the other radio". The relay copy goes as for any message, whatever came of the radio.
A confirmation that comes before `send_text` returns is kept for it (16 at most).

**Receiving.** The radio's text messages go through the inbox (#1027). The sending radio's chat is tried first when its
contact has exactly one direct chat; a packet that doesn't open makes the records be read again once. What passes is kept
in the radio store until its relay copy comes; one whose copy came meanwhile loses its text at once. The timeline shows
them ([below](#radio-messages-in-the-timeline-1030)).

**The interface:**

| Command | Answers |
| --- | --- |
| `radioState(scopeId)` | The radio (mesh, name, key, connected, frequency in kHz, bandwidth in Hz, spreading factor, coding rate) or none, the hour's airtime (`usedMs`, `capMs`, `left`, `freesAtMs`), and the transmissions of the last two days (`atMs`, `bytes`, `airtimeMs`, `reason`: `message` or `retry`) |
| `chatReach(scopeId, groupIdHex)` | `reach` and `radioIssue`; from then on a change is a `reach` change |
| `radioMessages(scopeId, groupIdHex)` | The radio fields of the chat's messages that travelled by radio: `messageIdHex`, `outgoing`, `sentAtMs`, and for a sent one its `confirmation`: `awaiting`, `confirmed` or `timedOut` |
| `openRadioChanges(scopeId, channel)` | A subscription of the scope, as the app's others ([subscriptions.md](subscriptions.md)): `{kind: "radio"}` first and whenever the radio, its link or the hour's airtime changes; `{kind: "reach", groupIdHex, reach}`; `{kind: "message", groupIdHex, messageIdHex}`. 16 may be on their way unanswered; one missed becomes `radio` |

The account's radio path opens on the first of these commands and ends with the account's scope; an account with a
radio paired on this computer also opens it as it becomes active ([below](#pairing-over-usb-1031)). When MDK's runtime
stops (a phone suspends the app), its relay reports end: the scope lets go of the path and all it held of that runtime,
and the next command opens a new one, which opens the paired radio again. The fake back end's chats are all `internet`.

**Left out, from the earlier client:** the switch that sent everything by radio, for testing before the app chose the
way by itself; and sending by radio a message that waited, once radio becomes reachable (MDK keeps such a message and
publishes it when a relay is back). When a contact's radio was last heard came with #1031.

**Tests** (no hardware): `radio::reach` (the relays, the radio's reach, every row of the route), `radio::airtime` (the
formula and the cap), `radio::store` (confirmation, retry, time-out, restart, the log and the hour), `radio::path` over a
chat state in memory and mock radios (reach by internet, radio and why not; the route; a retry that gets through; a
message that times out after one retry and nothing more; no retry without airtime, once a relay is back, or without a
radio; after a restart; a duplicate refused), `radio::view` (the wire), `commands::radio` over a runtime and a relay (the
commands, a scope that ended, the `reach` change when the relay goes), and `core/crates/domain/tests/radio_sending.rs` over MDK, a
relay and fake MeshCore radios: MDK's liveness makes the chat reachable by radio, a text MDK takes offline goes by radio,
Bob's app keeps it under MDK's id, his radio confirms it, a mention waits, and the relay copy has the same id; and without
a radio a text waits.

## Radio messages in the timeline (#1030)

`core/crates/domain/src/radio/overlay.rs`, and the conversation window (`conversation/window.rs`, `api/conversation.rs`), the
chat list (`chats/window.rs`, `chats/row.rs`, `api/chats.rs`) and `markTimelineMessageRead` (`commands/messages.rs`),
carried over from the earlier client (`core/src/app.rs`: `message_view`, `radio_view`; `core/src/app/radio.rs`:
`receive_by_radio`; its test `core/tests/radio_chat.rs`). This is [the overlay](#the-overlay), built.

| Where | What the radio adds |
| --- | --- |
| A row of the conversation window | `radio`: the message's radio fields (as `radioMessages` gives them), on MDK's row of every message that travelled by radio, sent or received. A row without them didn't |
| The window's rows | A received radio message MDK doesn't have yet is a row of its own: `kind` 9, `direction` `received`, the sender, the text, `timelineAt` the sender's time, no `sourceMessageIdHex`, no reactions. It goes between MDK's rows by that time, after MDK's of the same second. A window with more before it takes none older than its first row, one with more after it none newer than its last |
| The window's read state | Such a row is unread until the user reads it or MDK's read state passes its time: `unreadCount` counts it, and it is `firstUnreadMessageIdHex` when MDK has none. A window of radio rows alone follows the latest |
| A chat list row | Such a row newer than MDK's last message is the preview (`lastMessage`, with `radio`, and `preview` `message` in place of `empty`); else MDK's last message keeps its `radio`. Unread ones add to `unreadCount`, set `hasUnread` and `canMarkRead`. Also in `presentedChatListRow` and the row `markTimelineMessageRead` answers with |

- **The relay copy replaces the row.** Whenever a window or the list is drawn, a radio row whose id MDK has now loses its
  text in the store, and MDK's row is shown under the same id, with its radio fields: the front end gets it as a changed
  row, not a removed one, so it stays where it was read.
- **Live.** The window and the list follow the radio's `message` changes besides MDK's: on one, MDK's last state is sent
  again with the radio's new part, under the same revision. The changes come on one channel per account, which outlives
  a radio path, and the store is shared with the path, so the timeline shows what the store keeps after a restart, before
  anything opened the radio path. A store is opened for the timeline only when its file exists: an account that never
  used a radio reads nothing.
- **Commands about a radio row** (`setConversationWindowAnchor`, `jumpConversationWindowToMessage`) name MDK's row before
  it, else after it, in the window that showed it. **Reading one** (`markTimelineMessageRead` with its id) marks it and
  the received radio rows before it read (`read` in the store), and MDK's row before it, or MDK's last message no newer
  than it when no window showed it. With nothing of MDK's before it, the answer is none.

**Left out:** the chat list's order is MDK's (a chat with a new radio row doesn't move up, and its `activitySortAt` is
MDK's); the account's total of unread chats (`accountAttention`) and notifications don't count radio rows; a received
radio message doesn't follow the chat's disappearing timer before its relay copy comes (the store keeps its text until
then); and the screens (#1032). The fake back end has no radio: `radio` is always null.

**Tests** (no hardware): `radio::overlay` (which messages are rows, unread, the place among MDK's rows on each kind of
page, the neighbors, the chat list row, reading, the relay copy, commands); `commands::conversation` (a radio row in a
live window over a runtime: its place, fields, unread count, anchoring on it, and reading it re-sends the window);
`commands::chats` (the preview, the mark, the unread count in the live list and `presentedChatListRow`, and after reading);
and `core/crates/domain/tests/radio_sending.rs` over MDK, a relay and fake MeshCore radios: Bob's window and list show Alice's text
received by radio as a row of its own, the preview and one more unread, Alice's shows her own row with the radio's fields,
and once the relay copy comes Bob's MDK row replaces the radio row under the same id and keeps the mark.

## Pairing over USB (#1031)

`core/crates/domain/src/radio/pairing.rs` (a part of the path), the pairing and last-heard parts of `store.rs`, `radioPorts`,
`pairRadio`, `forgetRadio` and `radioContacts` in `api/radio.rs`, and the screens in `src/features/radio/`, carried
over from the earlier client (`core/src/app/pairing.rs`, `radio_status` and `hear` of `core/src/app/radio.rs`, its test
`core/tests/radio_pairing.rs`, and `src/screens/RadioSettings.tsx` and `PairRadio.tsx`). Nothing on the radio changes but
its contacts (#1028).

**Pairing.** The app gives the core the ports radios are paired on (`RadioPortsState`, `Core::radio_ports`): the computer's USB serial ports
(`SerialPorts`), none on a phone (Bluetooth is P21). `pairRadio(path)` lists the ports, opens the radio on the chosen one,
reads its key, name and settings, remembers it in the account's radio store and attaches it to the path in place of any
radio before, closing that one's link so that its port is free.

| What happens | What the app does |
| --- | --- |
| The port is no longer listed | `RadioPairing` `portGone` |
| The device there doesn't answer as a MeshCore companion radio | `noAnswer`, and its port is let go of |
| The port can't be opened | `portBusy` |
| A device without ports | `cantPair`, and `radioState.canPair` is false: the Radio row is not shown |
| The paired radio again, connected | Nothing: the port isn't opened twice |
| The radio's link drops (restart, cable) | `connection` `connecting`; the app looks for it after 1 s, then waits twice as long each time, up to 10 s; it finds it on its port or on another with its USB serial number; another radio there isn't taken for it. A link that drops again as the radio comes back is looked for again: the look ends only with the link up (#1049) |
| The account becomes active (`activateAccountScope`), with a radio paired on this computer | Its path opens and the radio is opened again, before anything asks |
| A new path replaces one whose runtime stopped | The old one lets go of the radio; the new one opens it again |
| `forgetRadio` | The radio's link closes and the pairing is forgotten, also for the next start; nothing looks for it any more |

- **Per account.** The pairing is in the account's radio store, as the radio's key is the account's address on the mesh:
  another account on the same computer pairs its own. The earlier client kept one pairing per installation.
- **The status** (`radioState.radio`): the radio in use, else the paired one while the app looks for it, with
  `connection` (`connected`, `connecting`, `disconnected`), `port`, and `expectedPreset`: whether it is MeshCore's EU/UK
  (Narrow) preset, 869.618 MHz, 62.5 kHz, SF 8, CR 4/8. `sharing` is "Share my radio address".

**Heard.** The paired radio hears a contact's radio when it announces itself (an advert), sends a text the inbox takes,
or confirms a message. Only a radio that a contact's record names is kept, with the time, in the store; each is a
`radio` change. `radioContacts` gives those heard in the last day (`HEARD_RECENTLY_MS`), newest first, with the people
with a direct chat (`directContacts`), how many have a radio on each mesh (MeshCore always first), on more than one, and
on MeshCore with the expected preset.

**Hops (#1070).** Each one heard comes with `hops`: the length of the route the paired radio holds to the radio of theirs
heard last, from the contact's `out_path_len` in the radio's contact list (its low six bits; the top two hold the size of
each hop's hash). 0 is "direct", n is "n hops"; null (0xFF on the wire, no route: messages flood) shows only the time, and
so does a radio that isn't connected. The adapter keeps the routes from every contact list it reads, so nothing more is
asked of the radio. When the radio learns or loses a route it sends PATH_UPDATED (0x81) with the contact's key alone; the
adapter reads the contacts again (command 4, already in the table below) and reports `RouteChanged`, which is a `radio`
change for a contact's radio. Nothing goes on the air.

**The screens** (boards 1.8.1, 1.8.5, 1.8.6, 2.1.7): the Radio row after Linked devices in the settings home, which is the
simplified settings on a phone and the settings behind the avatar on a computer, only where the device can pair; the
Radio page with the radio card (name, connection, preset, "Address shared with"), the warning for another preset, "Pair
a radio" or "Pair another radio", "Forget this radio" after asking, what the app never changes, "Your contacts by mesh"
with a bar against all direct contacts, and "Heard recently" while a radio is paired. Before pairing the page is short
(UI spec U23, #427): two sentences, "Pair a radio", and the line that only USB works on Windows and Linux where it
applies; "Radio and privacy" is then reached from a chat's radio pill. And "Pair a radio" with the USB
ports, "Look again", what went wrong, and "What your contacts use". The fake back end has a computer's two USB devices, a
MeshCore radio (`T1000-E`) and a serial adapter, two contacts on MeshCore, one also on Meshtastic, and two heard.

**Left out:** Bluetooth pairing and the Nearby list (P21; on Android since #1043, below); "Mesh channels" (P23); the chevron on the radio card, which
leads nowhere yet. The "Share my radio address" switch came with [the switches](#the-switches-in-the-settings-1046).

**Tests** (no hardware): `radio::path::pairing` (the waits, finding the port by serial number, the problems' names);
`radio::path` over mock radios on mock ports (another radio on the paired port, the pairing remembered across a restart and
forgotten, a contact heard by advert and by confirmation, and not a stranger); `radio::view` (the wire of the radio and the
contacts); `commands::radio` over a runtime and a relay (pairing through the commands with its refusals, the radio's link
dropping and coming back on another port, forgetting, the radio opened again when its account becomes active, a device
without ports, the contacts); `src/backend/radio.test.ts` (the fake's radio); `src/features/radio/radio.test.tsx` (the row,
the page, pairing, the warning, the link, forgetting); and `tests/browser/radio.spec.ts` (the screens at both widths, in
light and dark).

## What the app sends, and when (#52)

Mesh etiquette: a MeshCore mesh is shared airtime, so the app puts nothing on the air by itself. A packet goes out only
as the direct result of something the user did. The radio firmware's own adverts and its confirmations of texts it
receives are not the app's, and are not counted.

**Every place the app writes to a radio** (`core/crates/domain/src/radio/`), with the MeshCore companion command
(meshcore-rs 0.2.0, `commands/base.rs`, from the firmware) and whether the radio transmits for it:

| Where | Triggered by | Command | On the air |
| --- | --- | --- | --- |
| `path.rs` `send_by_radio` | The user sends a plain text in a direct chat while no relay can be reached and the chat is reachable by radio | `SEND_TXT_MSG` (2), once | Yes: one text message to the contact's radio |
| `path.rs` `retry_by_radio` | That message isn't confirmed in time, while the chat is still direct and reachable by radio, no relay is, and the hour's airtime allows | `SEND_TXT_MSG` (2), the same message, at most once (`RADIO_RETRIES`) | Yes: one more. Not after a restart |
| `meshcore.rs` `greet`, `info` | Pairing (`pairRadio`), opening the paired radio as the account becomes active, and the reconnect after a lost link (1 s, then twice as long, up to 10 s; after a link that held less than 60 s, on from the last wait, #488) | `APP_START` (1), `DEVICE_QUERY` (22), `GET_CONTACTS` (4) | No: reads |
| `records.rs` (`set_contact`, `remove_contact`) | A contact's radio record arrives, changes or goes: on attach, MDK's epochs and every 60 s | `GET_CONTACTS` (4), `ADD_UPDATE_CONTACT` (9), `REMOVE_CONTACT` (15) | No: the radio's contact table |
| `meshcore.rs` `collect_waiting` | The radio says messages wait, the app starts listening, or a link check is answered while a collection didn't finish; a failed try again after 0.5 s, 1 s, 2 s, then every 10 s until none wait (#488) | `SYNC_NEXT_MESSAGE` (10) | No: reads the radio's queue |
| `meshcore.rs` `watch_link` | Every 10 s on a link that can end silently (TCP, and Bluetooth with P21); not on USB serial | `GET_BATT_AND_STORAGE` (20) | No: the battery level |
| `meshcore.rs` `advertise` | Nothing in the app: only the lab run (`examples/verify_radio`) calls it | `SEND_SELF_ADVERT` (7) | Yes: one zero-hop advert |
| `meshcore.rs` `channels` (#509) | The front end asks for the radio's channels (`radioChannels`), once per link | `DEVICE_QUERY` (22), then `GET_CHANNEL` (31) for each slot | No: reads |
| `channels.rs` `send_channel` (#509) | The user sends a message to one of the radio's channels (`sendRadioChannelMessage`), within the hour's airtime | `SEND_CHANNEL_TXT_MSG` (3), once | Yes: one group text on the channel. Nobody confirms it; no retry |

- **Nothing else transmits.** A message that waited for the internet never goes by radio later; a text with mentions, a
  reply or one over 96 bytes waits; a group never goes by radio; reach is never probed ("nothing is sent to find out");
  a received packet, accepted or refused, is answered with nothing; no typing, read receipt, presence or key exchange
  goes by radio, and the radio records travel only in the chat's state, over the relays.
- **The limits** are those of [the design carried over](#the-design-carried-over): one retry, and at most 36 seconds of
  airtime an hour (`HOURLY_AIRTIME`), retries and channel messages included. Every transmission is logged with its
  reason (`message`, `retry` or `channel`) in the radio store and shown by `radioState`.

**Tests** (no hardware), `radio::on_air_tests`: two radio paths pair fake MeshCore radios (`fake-radio`, which logs every
command the app writes and every packet it puts on the air) through ports, as the app does.

| Test | Shows |
| --- | --- |
| `pairing_and_the_contacts_sync_stay_on_the_link` | Pairing and the contacts sync write 1, 22, 4 and one 9, and nothing goes on the air |
| `an_idle_paired_app_puts_nothing_on_the_air_with_or_without_the_internet` | Paired, contacts known, idle with the internet and then without it (reachable by radio), with the records and the reach refreshed and the link checked many times: only commands of the table that stay on the link, nothing on the air, nothing logged |
| `a_lost_link_is_opened_again_without_anything_on_the_air` | A link that goes quiet is found lost by the link checks and opened again; nothing on the air |
| `a_text_sent_with_the_internet_puts_nothing_on_the_air` | With a relay, a text goes by the internet only |
| `a_text_sent_without_the_internet_goes_on_the_air_once` | Exactly one `SEND_TXT_MSG`, to the contact's radio, holding a packet; one `message` logged; the receiving app only collects it |
| `an_unconfirmed_text_goes_once_more_and_then_nothing` | Two `SEND_TXT_MSG` of the same message to the same radio, `message` and `retry`, then it times out and nothing follows |
| `advertise_sends_one_advert_and_nothing_else` | `advertise` writes one `SEND_SELF_ADVERT` and puts one advert on the air |

**On the lab radios,** `npm run verify:radio` leaves both apps idle for 90 s with the relay and 90 s without it, once
each chat is reachable by radio, with the link checked every 10 s, and fails if either app sends its radio a command
outside 1, 4, 9, 10, 15, 20, 22 or logs a transmission ([radio-lab.md](radio-lab.md)).

## The lab run on real radios (#1033)

`npm run verify:radio`, apart from `npm run verify`: see [radio-lab.md](radio-lab.md). It reads `~/factory/radios.toml`,
takes the lab lock, checks every radio's firmware, preset and power before anything is sent, and then runs this path
between the lab's two USB radios: pairing, records, contacts, reach, a message each way and a reconnect. It changes no
radio setting. Its tests run the same against fake radios. The first run (2026-12-04) passed; confirmations came within a
second, well inside the radio's estimate and `CONFIRM_MARGIN`.

## The relay's return (#1042)

A relay can go away while the device keeps its internet: the relay's own outage, or a path to it that dies. The system
then reports no change of network, so the app's connectivity recovery (`core/crates/domain/src/network/connectivity/`, after White
Noise's), which tells MDK `notify_connectivity_restored` and then `catch_up_accounts` when the network comes back, used to
have nothing to start it. Radio messages' relay copies and the messages that waited (mentions, replies, texts sent while
the relay was gone) were left to MDK alone.

**How the app notices.** By the signal that took the chat to radio: MDK's relay liveness (`subscribe_relay_liveness`),
which the radio path follows ([reach](#reach-path-and-confirmation-1029)). A relay counts as gone after `DOWN_AFTER`
(10 s) unconnected; when one that had counted as gone is `connected` again, the path (`RadioPath::on_relays_back`) tells
the app, which runs the same recovery as for the network's return (`Connectivity::relays_returned`): one at a time, a
newer request starting afresh, retried up to four times. A short drop, a relay that keeps failing, or a relay added to the
account asks nothing.

**No polling of its own.** MDK's transport tries an unconnected relay again every 5 seconds by itself
(`SDK_RELAY_RETRY_INTERVAL` in transport-nostr-adapter's `sdk_client.rs`, which pins nostr-sdk's growing interval), and
reports each attempt in the liveness. So the app learns of the return within about 5 s of it, without sending anything of
its own, and adds no wake-ups on a phone. MDK's `reconnect_relay` would dial once more, but it waits for no answer and
flushes nothing; it isn't needed.

**Why the recovery, when MDK reconnects anyway.** By MDK's source, a send whose connection was refused is tried again
every 5 s; one that reached the relay without an answer (the relay went quiet in the middle) is tried again after 30 s,
then 60 s, doubling up to an hour (marmot-session's `FROZEN_FANOUT_AMBIGUOUS_RETRY_BASE_MS`), unless MDK is told that
connectivity is back; and the catch-up fetches what the relay kept for the account meanwhile. The spike (#1025) saw
nothing go for a minute without the recovery. In this task's tests, though, MDK sent everything that waited about 5 s
after the relay's return also with the recovery left out, the unanswered text included (probably MDK's wake of retained sends
when a transport opens again, `wake_retained_sends_after_transport_start`). So on this machine the recovery doesn't change the time; it makes sure a relay's return does all
that the network's return does, whichever of MDK's retries a send is in.

**Only with the radio path.** The path follows the liveness only for an account whose radio path is open (a radio command
was used, or a radio is paired on this computer). Elsewhere a relay's return is still left to MDK, as in White Noise,
which has no such watch.

**Tests.** `radio::path` (`a_relay_that_comes_back_after_counting_as_gone_is_told_once`: told once, not for a short
drop, a relay that keeps failing, or a new relay); `commands::radio`
(`a_relay_back_after_an_outage_asks_the_connectivity_recovery`: the account's path over a runtime and a relay asks the
app's recovery once, after the relay is back, and not during the outage); and `core/crates/domain/tests/radio_sending.rs`
(`a_relay_back_while_the_network_stayed_up_sends_what_waited_within_seconds`): two apps and a relay on this machine
(`TestRelay`), the relay first goes quiet (`set_stalled`) on a text sent by the internet, then offline; a text each way
goes by radio and a mention waits; the relay comes back, nobody calls the network-return path, and the relay copies of
both radio texts, the mention and the unanswered text arrive within 15 s (`RELAY_BACK_BOUND`). They came after about
5 s. On the lab radios: `npm run verify:radio -- --outage-noticed` ([radio-lab.md](radio-lab.md#the-outage-run)), which
passed twice on R1 and R2 (2026-12-05): the apps noticed the relay 0.3 and 4.9 s after its return, and every relay copy
came within 9.8 s.

## Radio over Bluetooth on Android (#1043)

The Android part of P21. An Android phone finds MeshCore companion radios over Bluetooth Low Energy, pairs with the one
the user picks, and uses it as a computer uses a radio over USB: the same radio path, records, contacts, sending,
receiving and confirmations. The native side only scans, bonds, connects and moves bytes
([plugins/radio](../plugins/radio/README.md)); the rest is Rust.

**How it fits.** A radio a scan finds is a port (`core/crates/meshcore/src/ble.rs`): its path is `ble:` and its Bluetooth address, its
description the name it announces, its serial number the address, and it has a signal. `BluetoothPorts` implements
`RadioPorts` over a `BleCentral` (the plugin on a phone, a fake in tests), so pairing, forgetting and opening the radio
again are those of [pairing over USB](#pairing-over-usb-1031). Opening a port bonds and connects, then runs
`MeshCoreRadio::over_link` on a link that moves meshcore-rs's frames as characteristic values, and watches it every 10 s
(`watch_link`): a Bluetooth link can end without a word.

| What happens | What the app does |
| --- | --- |
| Pair a radio, on a phone | Scans 5 s (`list`), the strongest first; Pair bonds (the system's PIN dialog), connects, reads the radio as over USB, without a second scan (`find` keeps what the scan found) |
| The radio restarts, or goes out of range | `connecting`; the path looks for it as over USB (1 s, then twice as long, up to 10 s), among the bonded devices by address (`reachable`), without scanning |
| The link drops again within 60 s of coming back | The looks go on from the last wait (2 s, 4 s, … 10 s), not from 1 s again (`STEADY_LINK`, #488) |
| The link goes silent | The link checks find it lost after two unanswered checks; the link is closed and opened again |
| A device that doesn't answer as a companion radio | `noAnswer`; its link is closed |
| Bluetooth off; nearby devices not allowed; the PIN cancelled or wrong | `bluetoothOff`, `noPermission`, `notBonded`, each with its sentence |
| The first link to a radio paired over Bluetooth | The `connectedDevice` foreground service starts, and keeps the link while the phone is locked; it stays through reconnects |
| Forget this radio | The link closes and the foreground service stops (`RadioPorts::forgotten`) |

- **Framing.** Over USB a frame is `<` or `>`, its length and the payload; over Bluetooth each frame is one
  characteristic value. The phone asks for an MTU of 512; with a smaller one a notification of the full size is the first
  piece of a longer frame and is joined with what follows (`Joiner`), and the app's longer frames are written in pieces.
- **One link per radio, ended once (#488).** The phone ends links by the radio's address, and a new link to the radio
  takes the address over. A `BleLink` (and the Android USB `CableLink`, by device name) therefore ends the phone's link
  only once, and not after the phone said it ended: before, a radio let go of late (still held by a send in flight, or
  dropped after the path had already opened the radio again) ended the link that replaced it, and the path connected
  again: the likeliest cause of the lab Pixel's link being rebuilt five times in seven seconds (10 December 2026), not
  yet confirmed on the phone. Together with the growing waits above, a link that keeps failing is opened again less
  and less often.
- **Another app on the radio** can't be told: the companion protocol says nothing about other connections, and a
  message another app took off the radio is simply not there any more. Other MeshCore apps should stay disconnected from
  the radio (a point for the demo checklist).
- **Nothing more on the air.** The commands are those of [what the app sends](#what-the-app-sends-and-when-52); the link
  checks are the battery level, as on TCP.
- **The screens** (boards 1.8.5, 1.8.6): on an Android phone Pair a radio says "Turn your radio on and keep it close to
  the phone.", lists Nearby radios with "MeshCore, Bluetooth" and the signal in words (strong from −70 dBm, fair from
  −85 dBm, else weak), and that the PIN comes next; the radio card says "Connected by Bluetooth", and "Looking for it.
  Check that it’s on and close by." while the app looks for it. `radioState.pairsBy` says how the device pairs. The fake
  back end's Android phone (`?phone=android`) finds two radios.
- **Left out:** iOS (CoreBluetooth, [#1044](#radio-over-bluetooth-on-iphone-1044)), "Connect with a USB cable instead",
  Meshtastic radios in Nearby, and the eight hours' battery measurement of old #25, which need the phone.

**Tests** (no hardware): `radio::ble` (joining pieces, ports, the UUIDs); `radio::ble_tests`, two radio paths pairing
fake companion radios (`fake-radio`) through `BluetoothPorts` over a fake phone Bluetooth stack that splits each frame into
notifications of the MTU's size: a text each way received and confirmed at an MTU of 512 and of 23 (every frame in
pieces), the contacts sync, one scan and one bond for pairing and the foreground service kept until forgetting, a dropped
link and a radio out of range coming back without a scan, a silent link found and opened again, a device that never
answers let go of, and each refusal; `radio::collect_tests` (#488), a fake companion radio behind a fake phone Bluetooth
stack that can lose a command, hold an answer back past its timeout and end the link just after an answer: messages
still waiting after a failed collection come without a new push, a collection tried again until the radio answers, ten
queued messages in order at an MTU of 23 (frames of exactly one, two and three notifications among them), ten arriving
while collecting at an MTU of 23, a late answer bringing its message once, a message taken off the radio just before
the link ends passed on first, messages waiting while a link check is unanswered, a collection stopped between two messages by an unanswered link
check going on with the next answer, and a radio let go of late leaving the
link that replaced it open; `radio::pairing` (the growing waits after a link that keeps dropping); `plugins::radio` (the native codes); `src/radio-plugin.test.ts` (the manifest's
permissions and service, and that Kotlin and Rust agree on commands, UUIDs and codes); the Kotlin rules
(`RadioPolicyTest`); `src/backend/radio.test.ts` and `src/features/radio/radio.test.tsx` (the fake's Android phone, the
screens, the refusals); `tests/browser/radio-bluetooth.spec.ts` (the screens at phone width, light and dark).

## Radio over Bluetooth on iPhone (#1044)

The iOS part of P21: the same as [on Android](#radio-over-bluetooth-on-android-1043), over CoreBluetooth. The Swift side
(`plugins/radio/ios/`, [its README](../plugins/radio/README.md#ios-1044)) answers the same six commands with the same
refusal codes, so `BluetoothPorts`, the radio path and every screen are unchanged; the app registers the plugin and
`BluetoothPorts` on both phones (`cfg(mobile)`), and computers pair over USB (a Mac over Bluetooth too since
[#1045](#radio-over-bluetooth-on-macos-1045)).

| What differs from Android | On an iPhone |
| --- | --- |
| A radio's address | iOS shows none: the identifier iOS gives the radio for this app, so a port is `ble:6F1C2A40-…` |
| The permission | Bluetooth (`NSBluetoothAlwaysUsageDescription`), asked for at the first scan |
| Bonding | No call for it: iOS shows the PIN dialog when the app turns the radio's notifications on; a cancelled PIN is `notBonded` |
| The MTU | iOS settles it (commonly 185); Rust joins and splits as on Android when it is less |
| The paired radios (`bonded`) | iOS keeps no list for apps: the radios this app was linked to, and those connected now |
| Keeping the link (`keepLinks`) | The `bluetooth-central` background mode; a dropped kept radio is connected again by the system, without a timeout, and wakes the app; state restoration relaunches an app iOS ended for the radio |

- **The screens** are Android's: Nearby radios with the signal, the PIN to come, "Connected by Bluetooth", and the Radio row
  and both radio switches in the settings. The fake back end's iPhone (`?phone`, `?phone=ios`) finds the same two radios.
- **Not checked here:** anything on a real iPhone: the simulator has no Bluetooth, so the plugin answers `link` there and
  Pair a radio says it couldn't look. The foreman's steps with R3 are in the task's report.

**Tests** (no hardware): `radio::ble_tests` run with iOS's identifiers and MTU as well as Android's (a text each way at an
MTU of 185 and of 23, and a dropped link and a radio out of range coming back by its identifier); `radio::ble` (an iOS
port); `src/radio-plugin.test.ts` (Swift and Rust agree on commands, UUIDs, codes, events and answers; pairing through the
notifications; the restore identifier and no permission at launch); `src/ios-project.test.ts` (the Bluetooth purpose and
the `bluetooth-central` mode); `src/backend/radio.test.ts`, `src/features/radio/radio.test.tsx` and
`tests/browser/radio-bluetooth.spec.ts` (the screens on the fake's iPhone).

## Radio over Bluetooth on macOS (#1045)

The desktop part of P21. A Mac pairs a radio over Bluetooth as an iPhone does, and over USB as before; Windows and Linux
stay on USB, and the Radio settings say so.

**The native side** is the iPhone's, unchanged: `plugins/radio/Package.swift` builds `ios/Sources` for macOS, with a small
stand-in for the bits of Tauri's iOS plugin API it uses (`macos/Tauri`: `Plugin`, `Invoke`, `Channel`, writing the same
JSON) and a C function Rust calls (`macos/Bridge`). Tauri has no Swift plugins on a Mac, so the plugin's `build.rs` builds
and links the package there with swift-rs, as Tauri does on iOS. The one difference in the Swift is that a Mac's central
has no restore identifier (`#if os(iOS)`): macOS neither ends nor relaunches an app for a radio. See the plugin's
[README](../plugins/radio/README.md#macos-1045).

**How it fits.** A Mac's ports are `ComputerPorts` (`core/crates/meshcore/src/ports.rs`): its USB serial ports and `BluetoothPorts` over the
plugin. Each path goes to the ports of its link (`PortLink::of`): opening, finding, and looking for the paired radio again
after a drop (`reachable` now takes the paired port). So a Mac that pairs over USB never asks Bluetooth anything, and
never sees the system's Bluetooth question. Nothing at launch touches Bluetooth: the central is made at the first scan.

| What | On a Mac | Windows, Linux | Phones |
| --- | --- | --- | --- |
| `radioState.pairsBy` | `["usb", "bluetooth"]` | `["usb"]` | `["bluetooth"]` |
| `radioPorts(link)` | that link's alone: the USB ports at once, the radios nearby after a 5 s scan | `usb` | `bluetooth` |
| Pair a radio | Nearby first, then USB ports, each loading and failing on its own; the PIN hint under Nearby | USB ports, and "On Windows and Linux, radios pair with a USB cable for now." | Nearby |
| Radio settings | as before | the same sentence | as before |

- **The permission.** `NSBluetoothAlwaysUsageDescription` in `Info.macos.plist` (the iPhone's words); the Mac App Store
  build's sandbox needs `com.apple.security.device.bluetooth` (`entitlements.plist`, [release notes](release/README.md)).
  Refusals read in the Mac's words: "Allow it in System Settings, under Privacy & Security", "The Mac didn’t pair".
- **Addresses** are the identifiers CoreBluetooth gives each radio, as on an iPhone: `ble:6F1C2A40-…`.
- **Keeping the link** (`keepLinks`): a kept radio that drops is connected again by the system when it is back, as on an
  iPhone; there is no background mode or relaunch on a Mac.
- **The fake back end's computer** is a Mac; `?computer=linux` or `?computer=windows` makes it pair over USB alone.

**Tests** (no Bluetooth: macOS allows it only to an app bundle or a launchd job): `radio::ble_tests::a_mac_pairs_over_bluetooth_and_over_usb`
(`ComputerPorts` with mock USB ports and the fake Bluetooth stack: each link listed alone, pairing over Bluetooth, a USB
radio taking its place, its cable pulled and back without a word to Bluetooth, forgetting); `api::radio::command_tests`
(`radioPorts` by link); `plugins::radio::the_macs_bridge_answers_with_the_plugins_codes` (the real Swift bridge, with calls
that need no central: a write refused `notConnected`, a channel let go of); the plugin crate's own `macos` tests (the JSON);
`src/radio-plugin.test.ts` (the package builds the iOS sources; the bridge dispatches the six commands);
`src/macos-bundle.test.ts` (the Bluetooth purpose and the entitlement); `src/backend/radio.test.ts`,
`src/features/radio/radio.test.tsx` and `tests/browser/radio-mac.spec.ts` (the screens on the fake's Mac and Linux).

## A radio by USB cable on Android (#1072)

Design audit P17, board 1.8.6 ("Connect with a USB cable instead"). An Android phone pairs a radio by Bluetooth and by its
USB port, as a Mac does (`ComputerPorts`); an iPhone gives apps no way to a USB serial device, and the pairing page says so.

- **The link** (`core/crates/meshcore/src/cable.rs`, `plugins/radio/android/…/UsbSerial.kt`). Android has no serial ports for apps: the plugin
  lists the USB devices with a CDC-ACM serial interface (a CDC data interface with a bulk endpoint each way), claims it, sets
  the line as MeshCore's companion firmware expects it (115200 baud 8N1, DTR and RTS up), and moves bytes. Rust frames them
  as meshcore-rs does on a serial port (`<` or `>`, a little-endian length, the payload) and hands meshcore-rs's command
  handler to `MeshCoreRadio::over_link`, as for Bluetooth.
- **Ports** are `usb:` and the name Android gives the device, `usb:/dev/bus/usb/001/002`. The name changes when the cable is
  plugged in again and Android shows the serial number only once the app may use the device, so a port's serial number is
  the vendor and product (`usb:2886:0057`): the paired radio is found again by it, and opening checks its key.
- **The USB dialog.** No permission of the app's own: Android asks the user about each device when the app opens it, and
  again each time it is plugged in. Pairing (the user tapped Pair) always asks; looking for the paired radio after the
  cable came out asks once for each time it is plugged in, so a "Cancel" is not asked again every few seconds. A refusal
  is `usbRefused`, told as "The app may not use the radio on the cable. Tap Pair again, then allow it."
- **The cable coming out** ends the link (Android's detach broadcast, or a read that fails at once on a device that is gone);
  the path looks for the radio as after any drop. The foreground service keeps the link while the phone is locked, as for
  Bluetooth.
- **Which radios.** Boards with native USB, whose firmware offers CDC-ACM: nRF52 (T1000-E, RAK4631, T-Echo) and ESP32-S3.
  Boards behind a USB-to-serial bridge chip (CP210x, CH34x: Heltec V3, older T-Beams) have no CDC interface and are not
  listed; they pair over Bluetooth.
- **The page**: Nearby with "Connect with a USB cable instead" under it; that shows the USB port in Nearby's place ("USB
  port", the radio's product name, "USB cable"), with "Look for radios nearby instead" to go back. A radio on the cable is
  "Connected by USB" on the radio card.

**Tests**: `radio::cable::tests` (framing and unframing in pieces of any size, ports); `radio::cable_tests` (two radio
paths pair fake radios through `CablePorts` over a fake USB host: a text each way confirmed; the dialog on pairing, Deny,
Pair again; a device that never answers let go of; the cable out and in under another name, asked once, the radio back);
`plugins::radio` (the codes); the plugin's `RadioPolicyTest.kt` (which interfaces are serial, the line coding, when the
dialog shows); `src/radio-plugin.test.ts` (Kotlin and Rust agree on the commands and codes, the manifest);
`src/backend/radio.test.ts`, `src/features/radio/radio.test.tsx` and `tests/browser/radio-cable.spec.ts` (the screens on the
fake's Android phone and iPhone). The run with a phone, a cable and a radio is Brian's.

## The switches in the settings (#1046)

Design audit P22, boards 1.8.8 and 1.8.9. Both switches belong to the account, are kept in its radio store, and are shown
under a "Radio" heading only where the device can pair a radio (as the Radio row of the settings).

| Switch | Page | At first | Command | What it does |
| --- | --- | --- | --- | --- |
| "Share my radio address / With direct contacts only" | Privacy, after App security | On | `setRadioSharing(scopeId, sharing)` | Off empties this device's record in every direct chat's state; on writes new records with new keys ([the records](#the-records-in-the-chats-state-1028)). Groups never get one |
| "A contact comes within radio range / Only while the internet is down" | Notifications, last | Off | `setRadioInRangeNotices(scopeId, enabled)` | A notification when a contact comes within radio range |

`radioState` has both (`sharing`, `inRangeNotices`); each change is a `radio` change of `openRadioChanges`. A store that
can't be written answers `Runtime`, and the page says "Couldn't change this" and shows the switch as it was.

**Coming within radio range** (`RadioPath::hear`, `came_within_range`). The paired radio hears a contact's radio when it
announces itself, sends a text or confirms one; the path already keeps when (#1032). A contact comes within range when
it is heard and none of their radios was heard for `OUT_OF_RANGE_AFTER_MS` (12 hours) before, or ever. While they keep
being heard more often than that, they stay in range and nothing more is told: at most one notice per arrival. The time
is kept in the store, so a restart doesn't make an arrival. The notice is given only when, at that moment, the switch is
on and no relay is reachable (the internet as reach counts it, [above](#reach-path-and-confirmation-1029)); an arrival
while the internet is up is used up, and the internet going later while the contact stays in range tells nothing.
**Nothing goes on the air for it:** the path only listens ([what the app sends](#what-the-app-sends-and-when-52)).

**The notice.** The path calls its `on_contact_in_range` hook, which the account's scope points at `radio::notice`: it
sends the page `radioContactInRange { accountIdHex, contactIdHex, groupIdHex }`. On a computer the page
(`DesktopIntegration`, `src/features/radio/inRangeNotice.ts`) names the contact (the account's nickname, else the name this
device knows, else "A contact"), says "{name} is within radio range / You can send them short texts by radio while the
internet is down", and shows it through `showDesktopNotification`, one per contact under the id
`radio-in-range:{account}:{contact}`. Not shown while the account's notifications are off. A click brings the window to
the front.

**Left out:** (phones pair over Bluetooth since [#1043](#radio-over-bluetooth-on-android-1043) and
[#1044](#radio-over-bluetooth-on-iphone-1044), and show both switches); opening the chat from a
click on the notice; a notice from a wake of a closed app (a radio is heard only while the app runs). The 12 hours are
provisional: a contact's radio announces itself as often as its owner set it to, and the app sends nothing to find out.

**Tests.** `radio::path` (`a_contact_comes_within_range_when_first_heard_or_after_a_while_unheard`;
`a_contact_coming_within_range_is_told_once_while_the_internet_is_down`: once, with the direct chat, not again on another
announcement or a confirmation, nothing on the air; `a_contact_coming_within_range_while_the_internet_is_up_is_not_told`,
also after the internet goes while they stay; `a_contact_coming_within_range_is_not_told_with_the_switch_off`);
`radio::store` (`the_in_range_switch_is_off_until_turned_on_and_survives_restarts`, and
`the_share_switch_and_the_radios_contacts_survive_restarts`); `radio::records`
(`share_my_radio_address_off_empties_the_records_and_on_writes_new_keys`); `commands::radio`
(`the_radio_switches_change_the_state_and_are_kept`); `src/features/radio/switches.test.tsx` (both rows, their defaults,
a failed change, a phone, and the notice over the fake); and `tests/browser/radio.spec.ts` (the screenshots).

## Notifying a radio text (#1047)

A text that comes over the radio is notified as any message is, with "· by radio" after its title. White Noise has no
radio; the notification is its notification of a message in a direct chat ([notifications.md](notifications.md)).

**The way.** `RadioPath::receive` hands each text that passes the inbox, and whose relay copy MDK doesn't have yet, to its
`on_text_received` hook (`TextReceived`). The account's scope (`radio/scope.rs`) builds the `NotificationUpdate` MDK would
make for the message (`notify::radio::radio_update`: a direct chat, MDK's message id, the sender as MDK knows their name
by `display_name_for_account_id`, the text, the sender's time) and hands it to the core's notices (`notify::notices`), which
is the same code as MDK's notifications:

| Where | Code | Shown by |
| --- | --- | --- |
| A phone (Android now; iOS once it can pair a radio) | `notify::local::radio_text` (the core) → `Presenter::present_by_radio` | The plugin notify, as MDK's messages |
| A computer | `notify::desktop_follow::radio_text` (the core) → `Deliveries::admit_by_radio` | The page's `desktopNotificationDue`, as MDK's messages |

- **The same gates**: the account's local notifications, an archived chat, MDK's mute and the chat's mode on this device
  (muted, mentions only: a radio text never mentions), the chat on screen while the app is in front, the preview mode, and
  the two-second batch per chat. A tap opens the chat at the message.
- **The mark** is `NotificationText::ByRadio` around the title: "Alice · by radio" (`notificationText.by-radio`). Not in
  the generic preview mode, which must not tell more than a wake with nothing; the lock screen of an Android phone set to
  hide content shows the generic words, as for every message.
- **Once.** The presenter and the deliveries remember the last 512 radio messages told (`RadioNotified`), by account and
  message id. A radio text that is decided (shown or held back) is remembered; MDK's notification of its relay copy, which
  has the same id, is then dropped, and so is the same message handed on again. A relay copy that came first was told by
  MDK, and the path hands nothing on; a replayed packet is refused by the inbox.
- **A locked Android phone.** The radio's link runs in the `connectedDevice` foreground service
  ([#1043](#radio-over-bluetooth-on-android-1043)), so the app, its runtime and the radio path keep running; the presenter
  shows the notification through the plugin as it does MDK's, with no native code of its own.
- **iOS**: the radio's link runs in the `bluetooth-central` background mode (#1044), and while the radio carries the
  messages the runtime stays open in the background for as long as iOS gives time
  ([below](#the-radio-in-the-background-on-an-iphone-1069)). The notifying code is the same; nothing here is Android's
  only.

**Left out:** a radio text received while the app was closed (a radio is heard only while the app runs), the sender's
picture, and the user's nickname for the sender (the page's, as for MDK's notifications on a phone).

**Tests.** `radio::path` (`a_radio_text_is_handed_on_to_be_notified_once`, also when the same packet comes again;
`a_radio_text_whose_relay_copy_came_first_is_not_handed_on`); `notify::radio` (the update, the mark in each preview mode,
the relay copy by id in any case, the bound); `notify::presenter` and `notify::desktop`
(`a_radio_text_is_shown_once_…`, `the_relay_copy_of_a_radio_text_is_not_shown_again`,
`a_radio_text_in_a_muted_chat_is_not_shown_nor_its_relay_copy`, and on a phone the preview modes and the chat on screen);
`notify::text` and `src/features/notifications/text.test.ts` (the words).

## The radio in the background on an iPhone (#1069)

Design audit P14, boards 1.5.2 and 1.8.8. White Noise has no radio; the rule is White Noise's suspension
(`whitenoise_iosApp.swift`, `RuntimeLifecycle.swift`, [runtime.md](runtime.md#ios)) with one more case.

**The radio carries the messages** (`RadioPath::carries_messages`) while the path follows MDK's runtime, the paired
radio's link is up, and no relay is reachable (the internet as reach counts it, [above](#reach-path-and-confirmation-1029)).
The path tells its `on_carrying` hook when that changes (on each report of the relays, each change of the radio or its
link, and every `REACH_REFRESH`), and `false` when it ends; the account's scope points the hook at
the core's `Carriers` (`radio::background`), which counts the paths that carry them and publishes whether any does.

**The lifecycle** (`session/lifecycle/scene.rs` in the core, `SceneRuntimeAction::KeepForRadio`):

| When | What happens |
| --- | --- |
| The app goes to the background while a radio carries the messages | The runtime and the radio path stay open; a background task, "Keep Marmot runtime for the radio", begins. What the page opens stays open |
| The radio stops carrying them in the background (a relay is back, the link dropped, the radio was forgotten) | The runtime is suspended as when the app left; the suspension's task begins before the radio's ends |
| iOS says the time is over (the task's expiration) | The same suspension. The runtime then stays closed until the app is active, also when the page asks for it |
| iOS gives no time | Suspended at once |
| The app is active again | The radio's task ends; the runtime was never closed, so it is the same one |
| The radio starts carrying them after the runtime was suspended | Nothing opens: the app runs again when it is active |

- **Why the task.** iOS runs a `bluetooth-central` app only for a moment at each event of the radio and suspends it in
  between, and kills an app it suspends with a file of the App Group locked (`0xdead10cc`). So the runtime is open only
  while a background task holds the app, and is closed before that task ends. iOS gives a background task about 30
  seconds; what comes over the radio in that time is received, kept and notified ([#1047](#notifying-a-radio-text-1047)).
- **Calls.** #1065 (design audit P2) keeps the runtime for a call in the same way; the two rules join where `resolve`
  takes both.

**Left out, needs more than this task:** keeping the radio for longer than iOS's background time. The radio's link
belongs to the path, which ends with the runtime, so after the suspension the link is let go of and no event of the radio
wakes the app. Hearing the radio while the app is suspended needs the link to outlive the runtime, and a short-lived
runtime opened for each event of the radio (as the notification extension does for a push). Nothing here was tried on an
iPhone with a radio: the simulator has no Bluetooth.

**Tests.** `session::lifecycle::tests::radio` (the rule; kept with a task; what the page opens stays open; a relay back
or the link gone suspends before the task ends; the time over suspends, and nothing opens after it; no time; coming back
keeps the same runtime; a radio that starts after the suspension opens nothing; leaving again keeps again; and over the
real runtime, the App Group root is locked while kept and free before the task ends); `radio::path`
(`the_radio_carries_the_messages_while_its_link_is_up_and_no_relay_is`,
`a_path_that_ends_while_the_radio_carries_the_messages_says_so`); `radio::background` (the count of paths).

## Checking the radio's settings (#486)

The core of "verify the radio's settings when pairing, and offer to reconfigure it" (Brian, 10 December 2026):
`core/crates/meshcore/src/settings.rs` (the rules), `apply.rs` (a part of the path), `settings_view.rs` (the wire), and
`radioSettingsCheck` and `applyRadioSettings` in `api/radio.rs`. New for peoples.chat: White Noise has no radio. The
screens are [below](#the-screens-487).

**Inputs.** The radio in use and its settings as it reported them (frequency, bandwidth, SF, CR and transmit power: what
`radioState` reads); the country, an ISO 3166-1 code the screens pass from the device's region setting, never a
location; the list of [radio-presets.md](radio-presets.md) (`src/features/radio/presets.json`, compiled in); and the
MeshCore records of the direct contacts (#1028), their preset only: a record has no power.

**The check** (`radioSettingsCheck(country)`, null without a radio; it changes nothing):

1. **Legal first.** The channel, centre ± half the bandwidth, has to lie wholly inside one of the country's bands, as
   `checkPreset` in `presets.ts`, at no more than that band's maximum power (dBm ERP, rounded down). Where several bands
   hold it (Denmark's 869.7–870 MHz at 5 mW and at 25 mW), the one that allows the power counts. `legal` is `inside`
   (with the band and its maximum; null where the list doesn't know it, as outside Europe), `outsideBands`, `abovePower`
   (with the band and its maximum), or `unknown`: no country, a country the list doesn't have (Iceland), one without
   legal bands (Japan, India, South Korea), or a list whose `status` isn't `researched`. Outside is always flagged, the
   rest of the check whatever it finds.
2. **The suggestion is never outside the limits**, and there is none where they are `unknown`, nor for a Meshtastic
   radio. In this order:
   - **The contacts' consensus:** of the direct contacts with a MeshCore record, those whose preset some band of the
     country holds (a contact on an illegal preset is left out, as if they had no radio): when two or more remain, the
     preset at least half of them use. Two halves tie: the radio's own preset if it is one of them, else the country's
     community preset if it is, else neither, and the next rule.
   - **The country's community preset**, where the list has one inside its bands.
   - **Otherwise none.**
3. **Power** is never a contact's or a community's: the radio keeps its own, unless it is above the legal maximum of the
   suggested preset's band; then that maximum less 3 dB (`POWER_MARGIN_DB`), rounded down, so that an antenna of up to
   about 5 dBi stays under an ERP limit. Where the list doesn't know the band's maximum, a radio above 10 dBm
   (`DEFAULT_POWER_DBM`) gets 10 dBm.
4. **Why**, as data the screens put into words: `contacts` with `using` and `withRadio` ("8 of your 9 contacts with a
   radio use EU/UK (Narrow)"), or `community` with the country, the source's title, URL and site ("the Danish
   community's preset (meshguide.dk)"); the power as `kept`, `belowLimit` with the maximum, or `default`; and the legal
   flag with the band and maximum ("outside the legal limits for Denmark: 869.9 MHz at 22 dBm"). `presetName` and
   `currentName` are the community's name for a preset (MeshCore's list), where it has one. `changes` is false when the
   radio is set so already.

**Applying** (`applyRadioSettings(country, settings)`), only when the screens call it, after the person confirmed;
nothing calls it by itself:

| What happens | Answer |
| --- | --- |
| No radio, its link down, or not MeshCore | `noRadio`; nothing is sent |
| The settings are outside the country's limits, the limits are unknown, or the band's maximum is unknown and the power above 10 dBm | `notAllowed`; nothing is sent |
| The radio refuses either command, doesn't answer, or its link goes | `failed` with `refused`, `noAnswer` or `linkLost`; nothing of the app's changes |
| The radio answers OK, and reading it back (app start, command 1) finds other settings | `notTaken` with what it read; nothing of the app's changes |
| Read back the same | `applied`: the path and the pairing take the new settings, a `radio` change follows, and every direct chat gets a new record with a new key, as when a radio with other settings is attached (#1028), so that contacts reach it again |

- **The commands**, MeshCore's companion protocol, one after the other under the path's pairing lock:
  `SET_RADIO_PARAMS` (11) with the frequency in kHz and the bandwidth in Hz as little-endian u32s, then the spreading
  factor and the coding rate, a byte each; then `SET_RADIO_TX_POWER` (12) with the power in dBm, one byte. Each is
  answered with OK (0) or an error (1). meshcore-rs 0.2.0 names command 11 (`CMD_SET_RADIO_PARAMS`, unused) and has
  `set_tx_power` for 12, which waits for OK only, so that a refusal would look like a five-second timeout: the adapter
  writes both frames itself with `send_multi` and takes OK or an error. The layout of 11 is the one the radio reports
  its settings in, `SELF_INFO`, as meshcore-rs reads it (`radio_freq` in kHz, `radio_bw` in Hz, `sf`, `cr`).
- **Whether the radio needs a restart** to use new settings could not be checked: MeshCore's firmware and its companion
  protocol docs were not among the sources this task could read (no GitHub), and meshcore-rs says nothing about it. So
  the app doesn't restart the radio, and takes only what reading it back shows. If the firmware keeps the new settings
  for its next start only, the read-back may show them before the radio uses them; the lab run on real radios has to
  tell (see the PR).
- **The fake companion radio** takes both commands, refuses values out of range (137–1020 MHz, 7.8–500 kHz, SF 5–12,
  CR 5–8, more than 22 dBm) with ILLEGAL_ARG, reports its settings in `SELF_INFO`, and can refuse every change or say OK
  and keep its own (`on_settings`). Mock radios do the same (`MockMesh::on_settings`).

**Tests** (no hardware): `radio::settings` (the legal flag per country of the list, the consensus with 0, 1, 2 and many
contacts, exactly half, ties, contacts on illegal presets, the community fallback and none, power kept, lowered and
defaulted and never raised, no suggestion outside the limits over every country, preset, power and set of contacts,
an incomplete list); `radio::settings_view` (the wire); `radio::path` over mock radios and a chat state shared by two or
three accounts (`the_settings_are_checked_against_the_law_and_the_contacts_records_and_nothing_is_applied`,
`applying_sets_the_radio_reads_it_back_and_updates_the_records_and_the_pairing`,
`a_failed_apply_says_so_and_leaves_the_record_as_it_was`); `core/crates/domain/tests/radio_transport/meshcore.rs` against the fake
companion radio over TCP (the two frames and the read-back; a refusal at once, too much power, a radio that keeps its
own); and `src/backend/radio.test.ts` (the fake back end, which knows Denmark only, and the real commands' wire).

### The screens (#487)

`src/features/radio/RadioSettingsCheck.tsx` and `settingsCheck.ts` (the words and what is kept on the device):

- **After pairing**, Pair a radio checks the radio and, where the suggestion differs from the radio's settings or the
  settings are outside the law, Radio opens a sheet: the radio's settings and the suggested ones, why (the contacts'
  count, or the country's community and its site), what happens to the power, the country checked for, and "Use these
  settings" / "Keep mine". Settings outside the law come first, in the warning card; "Keep mine" stays and says what it
  means. Nothing is offered when the check finds nothing to change, or fails.
- **Applying** shows progress and can't be closed meanwhile; then the values the radio reported back, or what went wrong
  (refused, no answer, link lost, not taken with the values read back, not allowed, no radio) and that nothing changed,
  with Try again.
- **This radio** has a Settings row ("EU/UK (Narrow), as most of your contacts", "Differs from most of your contacts",
  "Not allowed in Denmark") with Review where there is something to do, and a Country row.
- **When the contacts move** to another preset, This radio shows one quiet notice with Review and Not now, never a sheet.
  The suggestion last seen per radio (by public key) is kept in `localStorage`; the first one This radio sees is the
  baseline, so a radio paired before this check gets no notice for what was already so.
- **The country** is the device's region from its language settings (`navigator.languages`: the first tag with a region,
  else the first language's likely one), never a location; the person can choose one of the list's countries instead
  (kept in `localStorage`) or go back to the region.

## Channels (#509)

Besides direct messages, MeshCore radios carry channels: group text under a key that everyone on the channel shares. The
best known is "Public", with its well-known key, which every MeshCore radio comes with in slot 0. A channel message is
**not Marmot and not end-to-end encrypted** to anyone in particular: anyone with the key reads it, and the sender's name
in front of it (`Name: text`) is whatever their radio calls itself. Nothing of it goes to the relays or into MDK. This is
the radio side; the chat list shows the channels in #510.

- **Reading the channels** (`radio/channels.rs`, `meshcore.rs` `channels`): `DEVICE_INFO` says how many slots the radio
  has (8 when older firmware doesn't say), and `GET_CHANNEL` (31) reads each until the radio answers one with an error,
  as firmware does past its last. A slot without a name is empty. meshcore-rs 0.2.0's `get_channel` waits for the channel
  only, so a refusal would read as a timeout: the adapter writes the frame and takes an error as an answer. The path
  reads them the first time they are asked for after a link opened, and keeps them until the link is replaced. The app
  never adds, removes or re-keys a channel: `SET_CHANNEL` (32) is never sent, and the lab harness refuses it.
- **Receiving**: the radio queues a channel message as it does a direct one, and the collection (`SYNC_NEXT_MESSAGE`)
  brings it as `CHANNEL_MSG_RECV(_V3)`, which meshcore-rs parses (`parse_channel_msg`, `parse_channel_msg_v3`). The
  adapter reports it as `RadioEvent::ChannelTextReceived` with the channel's index on this radio; the path splits the
  sender's name off at the first `": "` and keeps it.
- **Keeping**: in the account's radio store (encrypted, beside the radio messages), by the radio's public key and the
  channel's index on it: sender, text, the sender's time, when it was kept, and for one received its hops and SNR. The
  last 500 of each channel (`CHANNEL_HISTORY`); older ones are dropped as new ones come. Shown also while the radio's link
  is down.
- **Sending** (`send_channel`, `SEND_CHANNEL_TXT_MSG`, 3): only with a MeshCore radio connected, to a channel it has,
  text that isn't empty and fits with the radio's name in front (`Name: ` and the text in 160 bytes; firmware v1.18.0
  cuts what doesn't). Its airtime (`airtime::channel_airtime`: header, path length, channel hash, MAC, and the encrypted
  time, flags and `Name: text` in 16-byte blocks) counts against the same 36 seconds an hour as direct messages
  (`HOURLY_AIRTIME`); a message that would go over is refused and nothing is sent. It is logged as a `channel`
  transmission and kept as sent. Nobody confirms a channel message, so there is no retry.
- **Commands** (`api/radio.rs`): `radioChannels` (index and name), `radioChannelMessages(channelIndex)`, oldest
  first, and `sendRadioChannelMessage(channelIndex, text)`, which answers the message as kept. Failures are
  `RadioChannel` errors (`noRadio`, `unknownChannel`, `empty`, `tooLong`, `invalidText`, `airtimeUsed`, `failed`). A
  message received or sent is a `channelMessage` change of `openRadioChanges`, with the radio's public key and the
  channel's index.
- **Without hardware**: the mock radios (`MockMesh::set_channels`, `channel_sent`) hear each other on channels of the
  same name; the fake companion radio on channels of the same key; the fake back end has the paired radio's Public with
  two messages, and `receiveOnChannel` and `setChannels` for tests.

**Tests**: `radio::path::channels::tests` (reading, no radio, receiving by channel and slot, the store across a restart,
the bound of 500, sending with its airtime logged, the hour's airtime shared with direct messages, what is refused; and
the MeshCore adapter against two fake companion radios: slots read and none written, a message each way on two
channels, an unknown slot); `radio::airtime` (the size on air); `src/backend/radio.test.ts` (the fake back end and the
commands' wire); and on the lab radios `npm run verify:radio -- --channel` ([radio-lab.md](radio-lab.md)).
