# Spike #408: nicknames on all your devices

Can a nickname set on one device reach the account's other devices without anyone else seeing it? UI spec U37 and E3;
part of the epic "UI spec P1 to P3". No app code ships from this card. The proof of the one route that works today is
a test, `core/crates/domain/tests/nickname_spike.rs`.

**In short**

- **MDK v0.22.0 has no store for private app data.** Nothing public publishes, reads or extends the backup pointer
  (kind 30078), the backups, or the state MDK syncs between an account's devices. MDK main (`0.23.0-dev`, 9 December
  2026) adds nothing here either.
- **The device group would be the right channel, but the app cannot send in it.** It holds only the account's own
  devices and already carries "small state" (read, pin, mute, archive) between them. Its message kinds are a closed list
  inside MDK, and the app never sees the group.
- **The card's gap is smaller than it says.** `AccountHome::load_signing_keys` is public. It gives the app the account
  key without the insecure mark that `reveal_nsec` sets, and the app already calls it (`core/crates/domain/src/radio/store.rs:85`).
  So the app can sign a NIP-78 event (kind 30078) itself, with the nicknames NIP-44 encrypted to the account. The proof
  shows that another device reads it and a stranger cannot. It works only for accounts whose key is on the device, not
  for remote-signer accounts, and the app would own a merge rule, a size limit and a format no other Marmot app reads.
- **Recommendation:** ask upstream for an account-level item in small state, keep nicknames on the device until MDK has
  it (as White Noise does), and build the kind 30078 route only if Brian wants nicknames synced before then. Syncing at
  all is a departure from White Noise and Brian's call.

## Sources

| What | Where |
| --- | --- |
| The card | `.factory/issue.md` (#408). The UI spec it names, `docs/ui-review/peoples-chat-ui-spec.md` (U37, E3), is **not in this repository** on any branch, as #400 found too; this note rests on the card, which wins over the spec anyway |
| Nicknames in this app | `src/features/profile/nicknames.ts` ("Only on this device, and never published"), `docs/profile.md` |
| Nicknames in White Noise | `whitenoise-ios/Shared/ContactNicknameStore.swift:3-6`: "Private, per-device contact nicknames … nothing stored here is ever published". macOS (`Core/ContactNicknameFileStore.swift`) and Android (`state/ContactNicknamePreferences.kt`) keep them on the device too |
| The key | MDK v0.22.0, `crates/marmot-account/src/home.rs:2370-2380` (`load_signing_keys`), `:2398-2432` (`mark_key_handled_insecurely`, `reveal_nsec`) |
| The backup pointer | `crates/marmot-app/src/client/backup_writer.rs:84-85` (`KIND_BACKUP_POINTER: u64 = 30078`, `pub(crate)`); spec `marmot/transports/nostr.md:865-875` and `marmot/features/account-sync.md:1051-1068` at marmot `487afcd` |
| The device group | `crates/marmot-app/src/client/device_group.rs:33-35`, `client/device_group/messages.rs:15-18, 62-80` |
| Small state | `crates/marmot-app/src/small_state.rs:24-80`; spec `marmot/features/account-sync.md:32-112, 376-391` at `487afcd` |
| The private block list | `crates/marmot-app/src/user_blocks.rs:283-293` (NIP-44 to the account's own key, through MDK's own signer) |
| App events in a chat | `crates/marmot-app/src/runtime/mod.rs:3699-3719` (`send_custom_event`) |
| MDK main | `~/factory/repos/marmot-protocol/mdk` at `37f31a67` (9 December 2026), `0.23.0-dev`. The one change since v0.22.0 near this topic is recovery key v2 (`changelog.d/3975-recovery-key-v2.md`), which changes how the pointer is addressed and encrypted, not who may write it |
| The proof | `core/crates/domain/tests/nickname_spike.rs`; run it with `npm run cargo -- nextest run --manifest-path src-tauri/Cargo.toml -p pc-domain --test nickname_spike --no-capture` |

MDK paths are in its v0.22.0 checkout (tag `v0.22.0`, `6ef5a34`). The NIP texts are not among the reference checkouts;
what this note says about NIP-78 and NIP-44 is the common reading of them, and the size limits are measured below, not
quoted.

## The card's points, one by one

### "Nicknames are kept on the device only"

Right. `nicknames.ts` keeps them in the device's storage under `contacts.nicknamesByContactKey`, keyed by the owning
account and the contact, and nothing sends them. That is what White Noise does on all three platforms.

### "MDK keeps its backup pointer as a kind 30078 event on the profile's own relays"

Right, and it is the closest thing MDK has to private app data on relays:

- The account key signs it (`nostr.md:865-873`: "kind `30078`, authored and signed by the account identity").
- Its `d` tag and its encryption both come from the **recovery key**, not from the account key (`account-sync.md:1051-1068`):
  the address is an HKDF of the recovery key's public half, and the content is ChaCha20-Poly1305 under a key derived
  from it. Only a device that holds the recovery words can find and read it.
- It lists backups (`{"v":1,"backups":[…]}`, at most 16) and nothing else. The app drives backups through MDK's
  commands (`begin_recovery_words`, `run_due_backup_pass`, `begin_backup_restore` …), none of which takes app data. The
  backup itself holds every chat but the device group, and a small-state blob of read, pin, mute and archive; there is
  no hook for anything else.

So the pointer cannot carry nicknames, but its shape (kind 30078, signed by the account, content only the account can
read) is the shape of the fallback below.

### "MDK offers no function to sign such an event with the profile key"

Right for MDK's **app** layer, wrong for the **account** layer:

- `marmot-app` keeps its signer to itself. `AccountSigner::as_nostr_signer` and the block list's NIP-44 to self
  (`user_blocks.rs:283-293`) are crate-private. There is no public `sign_event`, `nip44_encrypt` or app-data call.
- `marmot-account` exports `AccountHome`, and `AccountHome::load_signing_keys(account_ref)` returns the account's
  `nostr::Keys`. It does not touch the security byte: `reveal_nsec` calls it and then marks the key
  (`home.rs:2423-2430`); `load_signing_keys` alone does not. The app already uses it to derive the radio store's key and
  to tell a signed-out account (`core/crates/marmot/src/runtime/host.rs:164`).
- For an account with an external or remote (NIP-46) signer it returns `SecretNotFound` (`home.rs:2372-2374`). MDK
  signs for those accounts through the remote signer, but that path is crate-private too. So the app can sign for
  accounts whose key is on the device, and for no others.

`docs/recovery-protocol.md` section 9 says "Not exposed" for a signature by the account key. That holds for MDK's API
but not for the key itself; a follow-up below corrects that row.

### "`reveal_nsec` is not a way round: it marks the key for good"

Right (`home.rs:2398-2432`: once `0x00`, "it stays 0x00 across restarts"), and the UniFFI layer also writes an audit
entry. The route below does not use it.

### "It departs from White Noise, where nicknames stay on the device"

Right. Every route here is a departure, and the decision is Brian's. White Noise on another device with the same key
would neither read our nicknames nor send its own, whichever route we take, unless MDK itself carries them (route 3).

## The three routes

### 1. A private kind 30078 event the app signs (works today, with limits)

The app signs a NIP-78 event with the key from `load_signing_keys`. The content is the nickname list, NIP-44 encrypted
from the account to itself, and the `d` tag is a hash of the account's secret, so it reads as random. Other devices of
the account fetch it from the account relays, decrypt it, and merge it.

```json
{
  "kind": 30078,
  "pubkey": "<the account>",
  "tags": [["d", "<sha256(\"peoples.chat nicknames v1\" ‖ account secret), hex>"]],
  "content": "<NIP-44 v2 of {\"v\":1,\"names\":{\"<contact hex>\":{\"name\":\"Mum\",\"version\":1,\"change\":\"<16 bytes hex>\"}}}>"
}
```

What the proof shows (`core/crates/domain/tests/nickname_spike.rs`, against rust-nostr's relay in the test's process; nothing was
published to a public relay; run on 10 December 2026):

| Test | What it shows |
| --- | --- |
| `a_nickname_set_on_the_phone_is_read_on_the_computer` | A second client holding only the account key finds the event by author, kind and `d`, decrypts it, and gets the list the phone sent |
| `anyone_else_sees_only_an_opaque_event` | The event as a relay hands it out holds neither the nickname, nor the contact's key, nor the word "nickname". A stranger's key cannot decrypt it. What a relay does learn: the author, the kind, when it changed, and roughly how long the list is |
| `a_newer_list_replaces_the_older_on_the_relay` | It is a replaceable event: the newer list is the only one the relay returns |
| `two_devices_that_change_names_apart_keep_both_only_by_merging` | Phone names Mum, computer names Dad, neither sees the other first: the relay keeps only the newer event, and Mum is lost. Reading, merging by entry and publishing again keeps both |
| `the_same_winner_whatever_order_the_lists_arrive_in` | Small state's rule per entry (higher version, then lower change id; a removal is a newer version with no name) gives both devices the same answer in either order, and an old list does not bring a removed name back |
| `one_event_holds_about_250_nicknames` | Each nickname of 20 characters takes 155 bytes. 250 make an event of 55,122 bytes; 300 make 66,046, over the 64 KiB that many relays take (strfry's default, described here and not tested). NIP-44 is not the limit: this nostr fork takes up to 4 GiB |

What the app would own if it takes this route:

- **A merge.** The relay keeps one event per address, so two devices that write while apart overwrite each other.
  Every write must fetch, merge and publish, and a device must merge again when it sees a newer event. Small state
  solves this inside MDK; here we would write it again.
- **A ceiling.** About 250 nicknames per event. Past that, the list needs pages (several addresses) or a refusal.
- **Remote-signer accounts are left out.** Their nicknames stay on the device, and the profile sheet would have to say
  so.
- **The ciphertext stays on public relays.** It is encrypted under the account key, with no forward secrecy: whoever
  keeps a copy and later gets the key reads every list ever published. Messages in Marmot chats do not work that way.
- **Our own format.** No other Marmot app reads it; White Noise with the same key keeps its own nicknames.
- **Recovery comes free.** After a recovery with the key, the event is still on the relays and opens with that key.

### 2. A message in the device group (the right channel, closed to the app)

The device group is a hidden MLS group of the account's own devices (`device_group.rs:1-7`). It is what the card
hoped for: only the account's devices are in it, messages are end-to-end encrypted with MLS's forward secrecy, and a new
device is brought up to date when it joins. MDK already uses it for small state, history delivery and heartbeats.

The app cannot send in it with MDK v0.22.0:

- "The group's own events never reach the host; `LinkedDevicesChanged` stands in for them" (`device_group.rs:33-35`).
  The app sees linked devices, never the group; we found no host call that returns its id.
- Its kinds are a closed list (`is_device_group_kind`, `messages.rs:67-80`): "a device reads one only in the device
  group it trusts and ignores it in any other group, so no chat projects one and no host sends one as a custom event".
  The send calls (`AppClient::send_device_group_message`, `send_device_group_event`) belong to MDK's own client, not
  to the runtime the host drives (`MarmotApp`, `marmot-uniffi`'s commands).
- `send_custom_event` (`runtime/mod.rs:3708`) sends an app event, but in a chat, where it shows as a row of the
  timeline. A chat of one, used as a mailbox for the account's devices, would be visible in this app and in White Noise
  with the same key, and whether siblings join a chat with no other member was not checked. It is not an option.

Small state itself (`small_state.rs`; spec `account-sync.md:32-112`) is the model to follow: versioned items, the
higher version wins and then the lower change id, a broadcast of every item each day and when a device joins, and
part of every backup. But its items are per chat ("named by the chat and the item's name", `account-sync.md:45-47`) and
their names are a closed enum (`SmallStateItemName`), so a nickname, which belongs to a contact and not to a chat, has
no place in it today. The spec already plans for more items: a device "skips an item whose `item` it does not know, so
a later version can add items without older devices dropping the update" (`account-sync.md:385-386`).

### 3. Asking upstream (the best fit, not in our hands)

What to ask MDK and the Marmot spec for, in order of preference:

1. **An account-level small-state item for contact nicknames**, keyed by the contact's account id rather than a chat,
   with the versioned rule small state already has, and with host calls in `marmot-app` to set, clear, list and
   subscribe. Every Marmot app could then share nicknames between its own devices, White Noise included, and they would
   be in backups. This is also the item White Noise would need if it ever syncs its nicknames.
2. **Or a general app item**: a small-state item with an app-chosen name and opaque content up to a fixed size, merged
   with the same rule. More flexible, but each app's items are unreadable to the others.
3. **Or a send and receive call for app kinds in the device group**, from a reserved range, with the app owning the
   merge. The least work for MDK and the most for us.

A draft to file (the factory cannot reach GitHub; the foreman or Brian files it):

> **Account-level small state for contact nicknames.** Clients keep private nicknames for contacts (White Noise keeps
> them per device: `ContactNicknameStore.swift`). We would like a nickname set on one device to reach the account's
> other devices and nobody else. Small state is the right channel, but its items are per chat and closed to the host.
> Could the spec add an item keyed by a contact's account id (for example `contact-name`, value a string or null, with
> version and change id as for `pin`), and `marmot-app` expose set, clear, list and subscribe for it, with the item in
> backups? Older devices skip it already (`account-sync.md`, "Receiving"). If an account-level item is not wanted, a
> host call to send app kinds from a reserved range in the device group would let apps do it themselves.

## Weighing them

| | 1. Our kind 30078 event | 2. Device group, as MDK is today | 3. Upstream small-state item |
| --- | --- | --- | --- |
| Possible now | Yes | No | No; needs a spec and MDK change |
| Who can read it | The account key, now or later | — | The account's devices (MLS) |
| Remote-signer accounts | Left out | — | Included |
| Merging two devices' edits | Ours to write | — | MDK's, already written for pin and mute |
| Limit | About 250 nicknames per event | — | Per item; no list limit |
| In backups and recovery | On relays, opened by the key | — | In every backup |
| White Noise with the same key | Does not read it | — | Reads it once White Noise uses the item |
| Public footprint | An event on the account's write relays | — | None beyond MLS traffic |

## Recommendation

1. **Ask upstream** for route 3, option 1, with the draft above.
2. **Keep nicknames on the device until MDK has it**, as White Noise does. The copy "Only on this device" stays true.
3. **Build route 1 only if Brian wants nicknames synced before upstream answers.** It works, but it leaves out
   remote-signer accounts, leaves a permanent ciphertext on public relays, and becomes a migration once route 3 exists.
4. Whichever is built, the sync is a departure from White Noise and goes under `## Differences` in its card.

## What Brian must decide

1. **Should nicknames follow the account to its other devices at all?** White Noise keeps them on each device.
   Recommended: yes, through MDK (route 3).
2. **If yes, may we put an encrypted nickname list on the account's public relays to have it sooner** (route 1), with
   remote-signer accounts left out? Recommended: no, wait for route 3, unless upstream says no or takes long.

## Follow-up cards

| Card | What | Size | Depends on |
| --- | --- | --- | --- |
| A | File the upstream request (route 3) with the draft above, on the Marmot spec and MDK | XS | Brian's decision 1 |
| B | Correct `docs/recovery-protocol.md` section 9: a signature by the account key is possible through `AccountHome::load_signing_keys` without the insecure mark, for accounts with the key on the device | XS | — |
| C | Nicknames on all your devices through MDK's small-state item: upgrade MDK, back-end commands and event, a one-time move of this device's nicknames into items, the profile sheet's wording, a two-client test | M | A, and an MDK release with the item |
| D | (Only if Brian says yes to decision 2) Nicknames on all your devices through a private kind 30078 event: a back-end module that signs with `load_signing_keys`, encrypts to self, publishes to the account's write relays, fetches at start and when a newer event arrives, merges per entry as in the proof; remote-signer accounts stay local, with a line saying so; a ceiling or pages past 250; a two-client test | L | Brian's decision 2 |
| E | (After D, once C is possible) Move the kind 30078 list into the small-state item, and delete the event from the relays (NIP-09) | S | C, D |

## Limits of this spike

- The relay in the proof is rust-nostr's, in the test process. Size limits of public relays are described, not tested.
- MDK main was checked by its changelog fragments and the files named here, not by reading every diff since v0.22.0.
- Whether a sibling device joins a chat with no other member, as a mailbox for route 2's workaround, was not tested;
  the route is rejected for being visible anyway.
- The UI spec the card names is not in this repository, so this note does not check its wording against U37 and E3.
