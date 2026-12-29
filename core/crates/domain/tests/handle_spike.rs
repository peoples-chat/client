// SPDX-License-Identifier: AGPL-3.0-only
// Not a translation: White Noise has no handles. The `l` label with a namespace follows MDK's moderation reports
// (mdk/crates/marmot-app/src/moderation_reports.rs), which put a NIP-32 label on an event of another kind.
//! Spike #400: can a short handle (`on.peoples.chat/emil-k7qm`) stand in a link in place of the key, looked up on the
//! relays with no store of our own? The finding is docs/spikes/400-handle-links.md; this is its proof, against relays in
//! this process. No code of the app uses it.
//!
//! The scheme tried: a profile publishes a replaceable event of its own kind, with the handle in an `l` tag, which relays
//! index as they index every one-letter tag. The handle is a free name, a dash and the first characters of the npub after
//! `npub1`, so whoever looks it up can check which of the keys that claim it could own it.

use std::{
    collections::HashMap,
    net::SocketAddr,
    sync::Mutex,
    time::{Duration, Instant},
};

use nostr::prelude::*;
use nostr_relay_builder::{
    LocalRelay, RelayBuilder,
    builder::{PolicyResult, WritePolicy},
    prelude::{BoxedFuture, Event as RelayEvent},
};
use nostr_sdk::prelude::Client;

/// A replaceable kind (10000 to 19999): a key holds one handle, and a new one replaces the old. Unregistered; the finding
/// leaves the number to be chosen.
const HANDLE_KIND: u16 = 10_400;
/// The NIP-32 namespace of the label.
const NAMESPACE: &str = "chat.peoples.handle";
/// The characters of the npub the handle carries.
const SUFFIX: usize = 4;
const WAIT: Duration = Duration::from_secs(5);

/// `name-` and the first `length` characters of the npub after `npub1`.
fn handle(name: &str, keys: &Keys, length: usize) -> String {
    let npub = keys.public_key().to_bech32().expect("an npub");
    format!("{name}-{}", &npub[5..5 + length])
}

/// Whether `key` could own `handle`: its npub begins with the handle's suffix.
fn could_own(handle: &str, key: &PublicKey) -> bool {
    let Some((_, suffix)) = handle.rsplit_once('-') else {
        return false;
    };
    let npub = key.to_bech32().expect("an npub");
    !suffix.is_empty() && npub[5..].starts_with(suffix)
}

fn label(handle: &str) -> [Tag; 2] {
    [
        Tag::parse(["L", NAMESPACE]).expect("a tag"),
        Tag::parse(["l", handle, NAMESPACE]).expect("a tag"),
    ]
}

fn claim(keys: &Keys, handle: &str) -> Event {
    EventBuilder::new(Kind::Custom(HANDLE_KIND), "")
        .tags(label(handle))
        .finalize(keys)
        .expect("sign")
}

/// The keys whose newest claim on the relay is `handle`, as the app or the page would ask.
// The nostr fork of MDK v0.22.0 deprecates `fetch_events` for `stream_events`; this spike keeps the call it measured.
#[allow(deprecated)]
async fn look_up(client: &Client, handle: &str) -> Result<Vec<PublicKey>, String> {
    let filter = Filter::new()
        .kind(Kind::Custom(HANDLE_KIND))
        .custom_tag(SingleLetterTag::from_char('l').expect("a letter"), handle);
    let events = client
        .fetch_events(filter)
        .timeout(WAIT)
        .await
        .map_err(|error| error.to_string())?;
    let mut keys: Vec<PublicKey> = events.iter().map(|event| event.pubkey).collect();
    keys.sort();
    keys.dedup();
    Ok(keys)
}

/// What `relay.peoples.chat` would do to keep a handle to one key: the first key to claim it holds it.
#[derive(Debug, Default)]
struct FirstClaim(Mutex<HashMap<String, String>>);

impl WritePolicy for FirstClaim {
    fn admit_event<'a>(
        &'a self,
        event: &'a RelayEvent,
        _: &'a SocketAddr,
    ) -> BoxedFuture<'a, PolicyResult> {
        let result = if event.kind.as_u16() != HANDLE_KIND {
            PolicyResult::Accept
        } else {
            let owner = event.pubkey.to_hex();
            let mut held = self.0.lock().expect("the claims");
            let handles: Vec<String> = event
                .tags
                .iter()
                .filter_map(|tag| match tag.as_slice() {
                    [name, value, ..] if name == "l" => Some(value.clone()),
                    _ => None,
                })
                .collect();
            match handles
                .iter()
                .find(|handle| held.get(*handle).is_some_and(|holder| *holder != owner))
            {
                Some(handle) => PolicyResult::Reject(format!("{handle} is held by another key")),
                None => {
                    for handle in handles {
                        held.insert(handle, owner.clone());
                    }
                    PolicyResult::Accept
                }
            }
        };
        Box::pin(async move { result })
    }
}

struct Relay {
    relay: LocalRelay,
}

impl Relay {
    async fn open() -> Self {
        Self::with(RelayBuilder::default()).await
    }

    async fn first_claim() -> Self {
        Self::with(RelayBuilder::default().write_policy(FirstClaim::default())).await
    }

    async fn with(builder: RelayBuilder) -> Self {
        let relay = LocalRelay::new(builder);
        relay.run().await.expect("start the relay");
        Self { relay }
    }

    async fn url(&self) -> String {
        self.relay.url().await.to_string()
    }
}

async fn client(relays: &[String]) -> Client {
    let client = Client::builder().build();
    for relay in relays {
        client.add_relay(relay).await.expect("a relay address");
    }
    client.connect().and_wait(WAIT).await;
    client
}

/// Sends `event` and returns the relay's refusal, if any.
async fn publish(client: &Client, event: &Event) -> Result<(), String> {
    let output = client
        .send_event(event)
        .await
        .map_err(|error| error.to_string())?;
    match output.failed.values().next() {
        Some(reason) => Err(reason.clone()),
        None if output.success.is_empty() => Err("no relay took it".to_owned()),
        None => Ok(()),
    }
}

/// A key whose npub begins as `victim`'s does for `length` characters: what an impostor would search for.
fn grind(victim: &Keys, length: usize) -> (Keys, u64) {
    let npub = victim.public_key().to_bech32().expect("an npub");
    let target = &npub[5..5 + length];
    let mut tries = 0;
    loop {
        tries += 1;
        let keys = Keys::generate();
        if keys.public_key().to_bech32().expect("an npub")[5..].starts_with(target) {
            return (keys, tries);
        }
    }
}

#[tokio::test]
async fn a_handle_is_published_and_found_by_its_tag() {
    let relay = Relay::open().await;
    let url = relay.url().await;
    let emil = Keys::generate();
    let name = handle("emil", &emil, SUFFIX);
    publish(
        &client(std::slice::from_ref(&url)).await,
        &claim(&emil, &name),
    )
    .await
    .expect("the relay takes the claim");

    let found = look_up(&client(&[url]).await, &name)
        .await
        .expect("an answer");
    assert_eq!(found, vec![emil.public_key()]);
    assert!(could_own(&name, &emil.public_key()));
    println!(
        "handle {name} -> {}",
        emil.public_key().to_bech32().expect("an npub")
    );
}

#[tokio::test]
async fn a_new_handle_replaces_the_old_one() {
    let relay = Relay::open().await;
    let url = relay.url().await;
    let emil = Keys::generate();
    let first = handle("emil", &emil, SUFFIX);
    let second = handle("emilk", &emil, SUFFIX);
    let publisher = client(std::slice::from_ref(&url)).await;
    publish(&publisher, &claim(&emil, &first))
        .await
        .expect("the first claim");
    // Replaceable events are ordered by their time in seconds.
    tokio::time::sleep(Duration::from_millis(1_100)).await;
    publish(&publisher, &claim(&emil, &second))
        .await
        .expect("the second claim");

    let lookup = client(&[url]).await;
    assert_eq!(look_up(&lookup, &first).await.expect("an answer"), vec![]);
    assert_eq!(
        look_up(&lookup, &second).await.expect("an answer"),
        vec![emil.public_key()]
    );
}

#[tokio::test]
async fn an_open_relay_keeps_a_second_claim_and_the_suffix_check_drops_it() {
    let relay = Relay::open().await;
    let url = relay.url().await;
    let emil = Keys::generate();
    let mallory = Keys::generate();
    let name = handle("emil", &emil, SUFFIX);
    let publisher = client(std::slice::from_ref(&url)).await;
    publish(&publisher, &claim(&emil, &name))
        .await
        .expect("Emil's claim");
    publish(&publisher, &claim(&mallory, &name))
        .await
        .expect("the relay takes a second claim too");

    let mut both = vec![emil.public_key(), mallory.public_key()];
    both.sort();
    let found = look_up(&client(&[url]).await, &name)
        .await
        .expect("an answer");
    assert_eq!(found, both);
    let owners: Vec<_> = found.iter().filter(|key| could_own(&name, key)).collect();
    // Mallory's npub begins with Emil's four characters once in 2^20 keys.
    assert_eq!(owners, vec![&emil.public_key()]);
}

#[tokio::test]
async fn a_key_searched_for_its_suffix_passes_the_check() {
    // Two characters (10 bits) keep the test short; each character more multiplies the search by 32. The rate printed
    // here is this machine's naive one, on one core: see the finding for what dedicated searchers do.
    let relay = Relay::open().await;
    let url = relay.url().await;
    let emil = Keys::generate();
    let name = handle("emil", &emil, 2);
    let started = Instant::now();
    let (impostor, tries) = grind(&emil, 2);
    let rate = tries as f64 / started.elapsed().as_secs_f64();
    let publisher = client(std::slice::from_ref(&url)).await;
    publish(&publisher, &claim(&emil, &name))
        .await
        .expect("Emil's claim");
    publish(&publisher, &claim(&impostor, &name))
        .await
        .expect("the impostor's claim");

    let found = look_up(&client(&[url]).await, &name)
        .await
        .expect("an answer");
    assert_eq!(found.len(), 2);
    assert!(found.iter().all(|key| could_own(&name, key)));
    println!("{tries} keys tried for 2 characters, about {rate:.0} keys a second");
}

#[tokio::test]
async fn a_first_claim_relay_refuses_a_handle_another_key_holds() {
    let relay = Relay::first_claim().await;
    let url = relay.url().await;
    let emil = Keys::generate();
    let mallory = Keys::generate();
    let name = handle("emil", &emil, SUFFIX);
    let publisher = client(std::slice::from_ref(&url)).await;
    publish(&publisher, &claim(&emil, &name))
        .await
        .expect("Emil's claim");
    let refused = publish(&publisher, &claim(&mallory, &name))
        .await
        .expect_err("the second claim is refused");
    assert!(refused.contains("held by another key"), "{refused}");
    // The holder may publish it again.
    tokio::time::sleep(Duration::from_millis(1_100)).await;
    publish(&publisher, &claim(&emil, &name))
        .await
        .expect("Emil again");

    let found = look_up(&client(&[url]).await, &name)
        .await
        .expect("an answer");
    assert_eq!(found, vec![emil.public_key()]);
    println!("second claim: {refused}");
}

#[tokio::test]
async fn the_rule_of_one_relay_does_not_bind_the_others() {
    let ours = Relay::first_claim().await;
    let theirs = Relay::open().await;
    let urls = [ours.url().await, theirs.url().await];
    let emil = Keys::generate();
    let mallory = Keys::generate();
    let name = handle("emil", &emil, SUFFIX);
    let publisher = client(&urls).await;
    publish(&publisher, &claim(&emil, &name))
        .await
        .expect("Emil's claim");
    // Ours refuses, the other relay takes it: `send_event` reports one of each.
    let output = publisher
        .send_event(&claim(&mallory, &name))
        .await
        .expect("sent");
    assert_eq!(output.success.len(), 1);
    assert_eq!(output.failed.len(), 1);

    let mut both = vec![emil.public_key(), mallory.public_key()];
    both.sort();
    let found = look_up(&client(&urls).await, &name)
        .await
        .expect("an answer");
    assert_eq!(found, both);
}

#[tokio::test]
async fn a_lookup_with_the_relay_down_finds_nobody() {
    let relay = Relay::open().await;
    let url = relay.url().await;
    let emil = Keys::generate();
    let name = handle("emil", &emil, SUFFIX);
    publish(
        &client(std::slice::from_ref(&url)).await,
        &claim(&emil, &name),
    )
    .await
    .expect("Emil's claim");
    relay.relay.shutdown();
    tokio::time::sleep(Duration::from_millis(200)).await;

    let started = Instant::now();
    let answer = look_up(&client(&[url]).await, &name).await;
    // The caller cannot tell "nobody has this handle" from "the relay did not answer" by the result alone.
    println!("relay down: {answer:?} after {:?}", started.elapsed());
    assert!(answer.as_ref().map_or(true, Vec::is_empty), "{answer:?}");
}
