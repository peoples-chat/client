// SPDX-License-Identifier: AGPL-3.0-only
// Not a translation: White Noise keeps nicknames on the device (whitenoise-ios/Shared/ContactNicknameStore.swift). The
// event follows MDK's backup pointer (mdk/crates/marmot-app/src/client/backup_writer.rs, kind 30078 signed by the account)
// and its private block list (mdk/crates/marmot-app/src/user_blocks.rs, NIP-44 to the account's own key); the merge rule
// is small state's (mdk/crates/marmot-app/src/small_state.rs).
//! Spike #408: can a nickname set on one device reach the account's other devices without anyone else seeing it? The
//! finding is docs/spikes/408-nicknames-on-all-devices.md; this is the proof of its fallback route, against a relay in
//! this process. No code of the app uses it.
//!
//! The route tried: the app signs a NIP-78 event (kind 30078) with the account key, which `AccountHome::load_signing_keys`
//! hands it for an account whose key is on the device, with the nicknames NIP-44 encrypted to the account itself and an
//! address (`d`) no one else can link to nicknames.

use std::{collections::BTreeMap, time::Duration};

use nostr::nips::nip44;
use nostr::prelude::*;
use nostr_relay_builder::LocalRelay;
use nostr_relay_builder::RelayBuilder;
use nostr_sdk::prelude::Client;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};

const WAIT: Duration = Duration::from_secs(5);

/// One nickname with small state's version and change id, so two devices pick the same winner.
#[derive(Clone, Debug, PartialEq)]
struct Entry {
    name: Option<String>,
    version: u64,
    change: [u8; 16],
}

type Names = BTreeMap<String, Entry>;

fn entry(name: Option<&str>, version: u64, change: u8) -> Entry {
    Entry {
        name: name.map(str::to_owned),
        version,
        change: [change; 16],
    }
}

/// The event's address: a hash of the account's secret, so a relay sees a random `d` and cannot tell it from any other
/// app's data, nor link it to the same account on another app.
fn address(keys: &Keys) -> String {
    let mut hash = Sha256::new();
    hash.update(b"peoples.chat nicknames v1");
    hash.update(keys.secret_key().to_secret_bytes());
    hex::encode(hash.finalize())
}

fn encode(names: &Names) -> String {
    let names: serde_json::Map<String, Value> = names
        .iter()
        .map(|(contact, entry)| {
            (
                contact.clone(),
                json!({ "name": entry.name, "version": entry.version, "change": hex::encode(entry.change) }),
            )
        })
        .collect();
    json!({ "v": 1, "names": names }).to_string()
}

fn decode(text: &str) -> Names {
    let value: Value = serde_json::from_str(text).expect("JSON");
    value["names"]
        .as_object()
        .expect("names")
        .iter()
        .map(|(contact, entry)| {
            let mut change = [0; 16];
            hex::decode_to_slice(entry["change"].as_str().expect("a change id"), &mut change)
                .expect("16 bytes");
            (
                contact.clone(),
                Entry {
                    name: entry["name"].as_str().map(str::to_owned),
                    version: entry["version"].as_u64().expect("a version"),
                    change,
                },
            )
        })
        .collect()
}

/// Small state's rule: the higher version wins, then the lower change id. A removed nickname is an entry with no name,
/// so a removal is not undone by a device that has not seen it yet.
fn merge(held: &mut Names, incoming: &Names) {
    for (contact, theirs) in incoming {
        let wins = held.get(contact).is_none_or(|ours| {
            theirs.version > ours.version
                || (theirs.version == ours.version && theirs.change < ours.change)
        });
        if wins {
            held.insert(contact.clone(), theirs.clone());
        }
    }
}

fn nicknames_event(keys: &Keys, names: &Names) -> Event {
    let content = nip44::encrypt(
        keys.secret_key(),
        &keys.public_key(),
        encode(names),
        nip44::Version::V2,
    )
    .expect("encrypt");
    EventBuilder::new(Kind::ApplicationSpecificData, content)
        .tag(Tag::identifier(address(keys)))
        .finalize(keys)
        .expect("sign")
}

async fn relay() -> (LocalRelay, String) {
    let relay = LocalRelay::new(RelayBuilder::default());
    relay.run().await.expect("start the relay");
    let url = relay.url().await.to_string();
    (relay, url)
}

async fn client(url: &str) -> Client {
    let client = Client::builder().build();
    client.add_relay(url).await.expect("a relay address");
    client.connect().and_wait(WAIT).await;
    client
}

async fn publish(client: &Client, event: &Event) {
    let output = client.send_event(event).await.expect("send");
    assert!(output.failed.is_empty(), "refused: {:?}", output.failed);
    assert!(!output.success.is_empty(), "no relay took it");
}

/// The nickname events of `author` at `d` the relay hands anyone who asks.
// The nostr fork of MDK v0.22.0 deprecates `fetch_events` for `stream_events`; the spike of #400 uses it too.
#[allow(deprecated)]
async fn fetch(client: &Client, author: PublicKey, d: &str) -> Vec<Event> {
    let filter = Filter::new()
        .author(author)
        .kind(Kind::ApplicationSpecificData)
        .identifier(d);
    client
        .fetch_events(filter)
        .timeout(WAIT)
        .await
        .expect("fetch")
        .into_iter()
        .collect()
}

/// What another device of the account reads: the newest event, decrypted with the account key.
async fn read(client: &Client, keys: &Keys) -> Names {
    let events = fetch(client, keys.public_key(), &address(keys)).await;
    assert_eq!(events.len(), 1, "one event per address");
    let text =
        nip44::decrypt(keys.secret_key(), &keys.public_key(), &events[0].content).expect("decrypt");
    decode(&text)
}

#[tokio::test]
async fn a_nickname_set_on_the_phone_is_read_on_the_computer() {
    let (_relay, url) = relay().await;
    let account = Keys::generate();
    let mum = Keys::generate().public_key().to_hex();
    let names = Names::from([(mum.clone(), entry(Some("Mum"), 1, 7))]);

    let phone = client(&url).await;
    publish(&phone, &nicknames_event(&account, &names)).await;

    // The computer holds the same account key and nothing else.
    let computer = client(&url).await;
    assert_eq!(read(&computer, &account).await, names);
}

#[tokio::test]
async fn anyone_else_sees_only_an_opaque_event() {
    let (_relay, url) = relay().await;
    let account = Keys::generate();
    let mum = Keys::generate().public_key();
    let names = Names::from([(mum.to_hex(), entry(Some("Mum"), 1, 7))]);
    publish(&client(&url).await, &nicknames_event(&account, &names)).await;

    let stranger = Keys::generate();
    let events = fetch(
        &client(&url).await,
        account.public_key(),
        &address(&account),
    )
    .await;
    let event = &events[0];
    // Who the account names, and what, are not in the clear; nor does the address say what the event holds.
    let seen = serde_json::to_string(event).expect("JSON");
    assert!(!seen.contains("Mum"));
    assert!(!seen.contains(&mum.to_hex()));
    assert!(!seen.contains("nickname"));
    // Only the account key opens it: not a stranger's, not even the contact's.
    assert!(nip44::decrypt(stranger.secret_key(), &account.public_key(), &event.content).is_err());
    // What a relay does learn: the author, the kind, when it changed, and roughly how long the list is.
    assert_eq!(event.pubkey, account.public_key());
    assert_eq!(event.kind, Kind::ApplicationSpecificData);
}

#[tokio::test]
async fn a_newer_list_replaces_the_older_on_the_relay() {
    let (_relay, url) = relay().await;
    let account = Keys::generate();
    let mum = Keys::generate().public_key().to_hex();
    let phone = client(&url).await;
    let first = Names::from([(mum.clone(), entry(Some("Mum"), 1, 7))]);
    publish(&phone, &nicknames_event(&account, &first)).await;
    // A replaceable event replaces the one before it only with a later `created_at`.
    tokio::time::sleep(Duration::from_millis(1_100)).await;
    let second = Names::from([(mum.clone(), entry(Some("Mother"), 2, 3))]);
    publish(&phone, &nicknames_event(&account, &second)).await;

    assert_eq!(read(&client(&url).await, &account).await, second);
}

#[tokio::test]
async fn two_devices_that_change_names_apart_keep_both_only_by_merging() {
    let (_relay, url) = relay().await;
    let account = Keys::generate();
    let (mum, dad) = (
        Keys::generate().public_key().to_hex(),
        Keys::generate().public_key().to_hex(),
    );
    let phone = client(&url).await;
    let computer = client(&url).await;

    // Each device names a different person while it cannot see the other's change.
    let on_phone = Names::from([(mum.clone(), entry(Some("Mum"), 1, 7))]);
    let on_computer = Names::from([(dad.clone(), entry(Some("Dad"), 1, 9))]);
    publish(&phone, &nicknames_event(&account, &on_phone)).await;
    tokio::time::sleep(Duration::from_millis(1_100)).await;
    publish(&computer, &nicknames_event(&account, &on_computer)).await;

    // The relay keeps only the newer event: Mum is gone from it.
    let kept = read(&phone, &account).await;
    assert_eq!(kept, on_computer);

    // So a device reads, merges by entry and publishes again before it is done.
    let mut merged = on_phone.clone();
    merge(&mut merged, &kept);
    tokio::time::sleep(Duration::from_millis(1_100)).await;
    publish(&phone, &nicknames_event(&account, &merged)).await;
    let both = read(&computer, &account).await;
    assert_eq!(both.len(), 2);
    assert_eq!(both[&mum].name.as_deref(), Some("Mum"));
    assert_eq!(both[&dad].name.as_deref(), Some("Dad"));
}

#[test]
fn the_same_winner_whatever_order_the_lists_arrive_in() {
    let contact = "ab".repeat(32);
    let a = Names::from([(contact.clone(), entry(Some("Mum"), 2, 9))]);
    let b = Names::from([(contact.clone(), entry(Some("Mother"), 2, 3))]);
    let removed = Names::from([(contact.clone(), entry(None, 3, 5))]);
    let (mut one, mut two) = (a.clone(), b.clone());
    merge(&mut one, &b);
    merge(&mut two, &a);
    // At an equal version, the lower change id wins on both devices.
    assert_eq!(one, two);
    assert_eq!(one[&contact].name.as_deref(), Some("Mother"));
    // A removal is a newer version with no name, and an older list does not bring the name back.
    merge(&mut one, &removed);
    merge(&mut one, &a);
    assert_eq!(one[&contact].name, None);
}

#[test]
fn one_event_holds_about_250_nicknames() {
    let account = Keys::generate();
    let list = |count: usize| -> Names {
        (0..count)
            .map(|_| {
                (
                    Keys::generate().public_key().to_hex(),
                    entry(Some("Twenty characters ok"), 1, 1),
                )
            })
            .collect()
    };
    // A nickname of 20 characters takes about 155 bytes with its contact, version and change id.
    let names = list(250);
    let each = encode(&names).len() / names.len();
    assert!((140..=170).contains(&each), "{each} bytes a nickname");
    // The limit is the relay's, not NIP-44's (this nostr fork takes up to 4 GiB): the whole event must stay under the
    // 64 KiB many relays take at most. NIP-44 pads the list, and base64 makes it a third longer again.
    let size = nicknames_event(&account, &names).as_json().len();
    println!("{each} bytes a nickname; {size} bytes for 250 nicknames");
    assert!(size < 65_536, "{size} bytes for 250 nicknames");
    let more = nicknames_event(&account, &list(300)).as_json().len();
    println!("{more} bytes for 300 nicknames");
    assert!(more > 65_536, "{more} bytes for 300 nicknames");
}
