# Spike #400: a short handle in the link, looked up on relays

Can a short, memorable handle stand in a link in place of the key, as in `https://on.peoples.chat/emil-k7qm`, looked
up on the relays, with no store of our own? Brian asked on 9 December 2026. Parent #389, card 12. No app code ships
from this card; the proof is a test, `core/crates/domain/tests/handle_spike.rs`.

**In short**

- **It works mechanically.** A profile publishes its handle as a small event of its own, with the handle in an indexed
  tag; the app or the page asks the relays for that tag and gets the key. The proof does this against relays in the
  test's process.
- **It cannot be made unique without a registry.** Every relay that does not refuse a second claim keeps it, and a
  lookup then finds both keys. The only fix is one relay whose answer wins, which is a service that holds identities:
  Brian's decision 2 says no.
- **The suffix from the key is what protects, and four characters protect nothing.** A handle like `emil-k7qm` is in
  effect a 20-bit fingerprint of the key. Someone who wants to stand in for Emil searches keys until one starts with
  `k7qm`: about a million tries, seconds on a laptop. Twelve characters (60 bits) are the least that holds against a
  determined attacker, and then the handle is no longer short.
- **Recommendation:** keep the key in every link and QR code, above all in invite links with a token. If Brian wants
  handles, offer them as a way to **find** a person (typed into search, said aloud), where the app shows everyone who
  claims the handle and the person picks; never as the thing a link or a one-time token resolves through.

## Sources

| What | Where |
| --- | --- |
| The decisions on links, handles and servers | [`docs/invite-links.md`](../invite-links.md), decisions 2, 4 and 5 (Brian, 28 November 2026) |
| The UI spec and its plan | `docs/ui-review/p0-implementation-plan.md` and `docs/ui-review/peoples-chat-ui-spec.md`, which the issue names. **Neither is in this repository** at `f21d4a88` (on any branch); this finding rests on the issue text and `docs/invite-links.md`, which the issue says wins over both |
| White Noise's relays | MDK v0.19.0, `crates/marmot-app/src/deployment.rs:61-81`: the operated relays `relay.eu.whitenoise.chat` and `relay.us.whitenoise.chat` run strfry |
| How MDK publishes a profile | MDK v0.19.0, `crates/marmot-app/src/profile_publication.rs:70-77`: kind 0 with no tags |
| A NIP-32 label on an event of another kind | MDK v0.19.0, `crates/marmot-app/src/moderation_reports.rs`: reports (kind 1984) carry an `l` label with the deployment's namespace |
| The app's relays | `core/crates/marmot/src/runtime/deployment.rs`: White Noise's account and inbox relays with `wss://relay.peoples.chat` added |
| The proof | `core/crates/domain/tests/handle_spike.rs`; run it with `npm run cargo -- nextest run --manifest-path src-tauri/Cargo.toml -p pc-domain --test handle_spike --no-capture` |

The NIP texts themselves are not among the reference checkouts here. What this document says about NIP-01 (one-letter
tags are indexed, kinds 10000 to 19999 are replaceable) and NIP-50 is the common reading of them, not quoted from a
pinned copy.

## Why a handle needs an event of its own

- **Relays index tags, not profile fields.** A filter can ask for events by kind, author, id and one-letter tag
  (`#e`, `#p`, `#l` …). A name inside a profile's JSON can only be found by full-text search (NIP-50), which strfry and
  most relays do not offer, and which no source here confirms for our relays. White Noise finds people by name through a
  third party (Vertex's Open Ranking service, `deployment.rs:76`), not through relays.
- **The handle cannot ride on the profile (kind 0).** A label tag on the profile would be indexed, but MDK publishes the
  profile with an empty tag list (`profile_publication.rs:70-77`), so the first edit of the profile in our app, or in
  White Noise with the same key, would drop it.
- **`name@domain` is no answer** (NIP-05): it needs a file on a web server for each domain, and for `on.peoples.chat`
  that server would be the registry decision 2 rules out.

### The event the proof uses

```json
{
  "kind": 10400,
  "pubkey": "<Emil's key>",
  "tags": [["L", "chat.peoples.handle"], ["l", "emil-k7qm", "chat.peoples.handle"]],
  "content": ""
}
```

- **A replaceable kind (10000 to 19999).** A key holds one handle; publishing another replaces it, and the old handle
  stops resolving on every relay that received the new one (`a_new_handle_replaces_the_old_one`). `10400` is a
  placeholder: it is not registered, and the number needs a check against the NIPs' kind list before anything ships.
- **The handle in an `l` tag, with a NIP-32 namespace in `L`.** `l` is a one-letter tag, so relays index it, and the
  namespace keeps our labels apart from anyone else's, as MDK already does on its reports. The lookup is
  `{"kinds": [10400], "#l": ["emil-k7qm"]}`.
- **The handle:** a name the person chooses, a dash, and the first characters of their npub after `npub1`. Because the
  suffix comes from the key, the app and the page can drop any claimant whose npub does not start with it, and a person
  can compare it with the npub on the profile.

## What the proof shows

`core/crates/domain/tests/handle_spike.rs`, against rust-nostr's relay (`nostr-relay-builder`, the relay of our two-client tests)
in the test's process. Nothing was published to a public relay. Output of one run on 9 December 2026:

| Test | What it shows |
| --- | --- |
| `a_handle_is_published_and_found_by_its_tag` | Emil publishes `emil-q828`; a lookup by the `#l` tag returns `npub1q828pf34…`, and the suffix check passes |
| `a_new_handle_replaces_the_old_one` | After `emilk-…` replaces `emil-…`, the old handle finds nobody and the new one finds Emil |
| `an_open_relay_keeps_a_second_claim_and_the_suffix_check_drops_it` | Mallory claims Emil's handle with her own key. The relay takes it, and a lookup returns both keys. The suffix check keeps only Emil, since a random key matches four characters once in about a million |
| `a_key_searched_for_its_suffix_passes_the_check` | An impostor searches keys until one starts with Emil's suffix (two characters here, to keep the test short: 1,506 tries, about 2,400 keys a second on one core of this Mac in a test build). Both claims pass the check, and nothing tells them apart |
| `a_first_claim_relay_refuses_a_handle_another_key_holds` | A relay that remembers who claimed a handle first refuses Mallory: `OK false`, "blocked: emil-fa35 is held by another key". Emil can publish it again |
| `the_rule_of_one_relay_does_not_bind_the_others` | With that relay and an open one, Mallory's claim is refused by the first and stored by the second; a lookup across both finds both keys |
| `a_lookup_with_the_relay_down_finds_nobody` | With the relay stopped, the lookup returns an empty list after 10 s, the same answer as "nobody has this handle" |

## Weighing the questions of the issue

### `relay.peoples.chat` refuses a handle another key already holds: is our relay then a service that holds identities?

**Yes.** The proof's first-claim relay is a few lines, but what it does is a registry:

- **Only its answer counts.** Every other relay on our list (White Noise's, `nos.lol`, `relay.primal.net` …) stores
  the second claim (`the_rule_of_one_relay_does_not_bind_the_others`), so the app and the page must ask our relay alone,
  or rank its answer above the others. A handle then means "whoever `relay.peoples.chat` says".
- **It holds state that people depend on.** If the relay loses its database, is down, or is run by someone else later,
  handles break or change owner. That is the "persistent server beyond relays" of decision 2.
- **It needs rules for disputes**: who gets `emil` when two Emils want it, taking a name back, a waiting period. Brian
  already doubted these can be enforced (decision 5), and short names are not unique by decision.
- **Personal data.** It keeps a list of chosen names against keys, which needs the privacy note of task 16 to say so.

With the suffix check in place, a first-claim rule adds little anyway: an impostor needs a key that matches the suffix
whether or not the relay refuses duplicates, and once they have one, a race to claim first is all the rule decides.

### How many characters stop someone from searching for a matching key?

Each npub character after `npub1` carries 5 bits, so matching `n` characters takes about 32^n tries on average. Making
a candidate key is one elliptic-curve step; vanity-key searchers for secp256k1 do this incrementally, and GPU searchers
are reported in the region of a billion keys a second per card. That rate is an assumption, not measured here; this
machine's naive rate in the proof was about 2,400 a second on one core.

| Suffix | Bits | Tries on average | One core, naive (2,400/s) | One GPU (assumed 10^9/s) | Holds against |
| --- | --- | --- | --- | --- | --- |
| 4 (`emil-k7qm`) | 20 | 1 million | 7 minutes | 1 ms | Typos and random clashes only |
| 6 | 30 | 1 billion | 5 days | 1 s | Nobody determined |
| 8 | 40 | 1.1 × 10^12 | 15 years | 18 minutes | Nobody with a graphics card |
| 10 | 50 | 1.1 × 10^15 | — | 13 days (100 rented GPUs: 3 hours) | Casual attackers |
| 12 | 60 | 1.2 × 10^18 | — | 36 years (1,000 GPUs: 2 weeks) | Most attackers, at a cost |
| 16 | 80 | 1.2 × 10^24 | — | out of reach | Everyone |

- **Many targets make it cheaper.** Someone who wants to stand in for *anyone*, not one person, matches any of N
  suffixes at once: with 10,000 users and 8 characters, a match takes about 10^8 tries, a fraction of a second on a GPU.
- **The name part adds nothing**: the impostor writes `emil` too.
- **A slow hash would help, but not enough.** Deriving the suffix from a deliberately slow hash of the key (say 0.1 s
  each) makes each try 10^8 times dearer, but the page then has to compute it for every claimant, and 4 characters
  still fall to rented hardware. It also makes the suffix differ from the npub people can see.
- **So:** a handle short enough to say aloud (4 to 6 characters of suffix) is a convenience and a typo check, never
  proof of who someone is. A handle that is proof (12 or more) is `emil-k7qm4x2pa9cd`, half as long as the npub link
  and as hard to read out.

### The page lists everyone who claims a handle, and invite links keep the key

This is the variant that fits the decisions, and the one recommended:

- `on.peoples.chat/emil-k7qm` (or the app's search field) asks the relays and shows **every** key whose claim passes
  the suffix check, each with photo, name and npub. With one claimant, the page still shows the npub, and says that
  handles are not checked.
- **Links that carry something, keep the key.** An invite or group link with a one-time `#token` must name the key
  (`on.peoples.chat/npub1…#token`): resolving it through a handle would hand the token to whichever claimant the person
  picks, or the page picks. The QR code has no reason to use a handle at all; length does not matter to a camera.
- A shared profile link may show the handle as text next to the key link, so people can recognise and say it, while
  the link itself still opens by key.

### Which kind and tag; how White Noise's relays treat the event; what happens when the relay is down

- **Kind and tag:** a replaceable kind of our own with an `l`/`L` label, as above. The kind number is to be chosen and
  checked against the NIPs' list; an existing NIP for handles was not found among the sources here.
- **White Noise's relays** run strfry (`deployment.rs:79-81`). strfry's default stores events of any kind and indexes
  every one-letter tag, so the event and the `#l` query should work there; whether White Noise's operators restrict
  kinds with a write policy is not in any source here and was not tested, since nothing may be published to public
  relays. The other relays on our list are third parties with their own policies. White Noise's apps ignore a kind they
  do not know, so the event does them no harm; they would not show the handle either.
- **When the relay is down:** a lookup through one relay returns an empty list after the timeout, the same answer as
  "nobody has this handle" (`a_lookup_with_the_relay_down_finds_nobody`, 10 s). A real lookup must ask all the account
  relays and wait for each one's end-of-stored-events, as the app's linking session does
  (`core/crates/linking/src/session.rs:130-150`), so that it can say "could not look this up" apart from "nobody". With a
  first-claim relay as the authority, that one relay being down means no handle resolves at all. A link with the key
  keeps working in the app whatever is down: the app needs any one relay for the profile, and nothing for the key.

## Recommendation

1. **Links and QR codes keep the key**, as decided on 28 November (decisions 3 and 4). Never resolve an invite or a
   one-time token through a handle.
2. **No first-claim rule on `relay.peoples.chat`.** It would make the relay a registry, against decision 2, and adds
   little once the suffix check is there.
3. **If handles are wanted at all**, as a way to find people: the replaceable event above, with a suffix of 4 to 6
   npub characters, looked up on all the account relays; the app and the page list every claimant that passes the
   check, each with its npub, and say plainly that a handle is not proof of who someone is. This is close to the "short
   name" of decision 5 and the name search of task 24, and should be planned with them rather than with links.
4. **Not now** is also a sound answer: the app already finds people by `name@domain`, by link, by QR code and by npub.

## What Brian must decide

1. **Handles in links: yes or no?** Recommended: no. Links keep the key; a handle, if any, is shown as text and used for
   search.
2. **May `relay.peoples.chat` refuse a handle another key holds?** Recommended: no, as decision 2 stands. A yes
   reverses decision 2 and needs rules for disputes, a privacy note and a relay we must keep running for handles to work.
3. **If handles are built, how long is the suffix?** 4 characters stop only typos; 12 resist a determined impostor but
   are no longer short. Recommended: 4 to 6, and never trusted.
4. **If handles are built:** the kind number (to be registered or checked against the NIPs' list), and whether to ask
   White Noise's operators whether their relays take it.

## Limits of this spike

- The relay in the proof is rust-nostr's, not strfry; strfry's behaviour is described, not tested.
- Search rates for GPUs are an assumption from what vanity-key searchers report, not measured.
- The UI spec and plan the issue names (`docs/ui-review/…`) are not in this repository, so this finding does not check
  its wording against them.
