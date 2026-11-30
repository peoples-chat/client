//! Issue #194: a test relay's port comes from the system when the relay binds it, so relays that
//! start at the same time, here or in another checkout's tests, never ask for the same one.

// Other tests use the rest of it.
#[allow(dead_code)]
#[path = "support/relay.rs"]
mod relay;

use std::collections::HashSet;
use std::path::Path;
use std::time::Duration;

use nostr_relay_builder::RelayBuilder;
use nostr_sdk::prelude::{Client, EventBuilder, Filter, FinalizeEvent, Keys, Kind, ReqTarget};
use relay::TestRelay;
use tokio::task::JoinSet;

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn issue_194_relays_that_start_together_each_get_a_port_of_their_own() {
    let mut starting = JoinSet::new();
    for _ in 0..100 {
        starting.spawn(TestRelay::start());
    }
    let relays = starting.join_all().await;
    let urls: HashSet<String> = relays.iter().map(TestRelay::url).collect();
    assert_eq!(urls.len(), relays.len());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn issue_194_the_front_door_hands_its_connections_to_the_relay() {
    let relay = TestRelay::start().await;
    let url = relay.url();
    let client = Client::builder().build();
    client.add_relay(&url).await.unwrap();
    client.connect().await;
    let keys = Keys::generate();
    let note = EventBuilder::new(Kind::TextNote, "through the front door")
        .finalize(&keys)
        .unwrap();
    client.send_event(&note).await.unwrap();
    let events = client
        .fetch_events(ReqTarget::single(
            &url,
            [Filter::new().author(keys.public_key())],
        ))
        .timeout(Duration::from_secs(5))
        .await
        .unwrap();
    assert_eq!(
        events.iter().map(|event| event.id).collect::<Vec<_>>(),
        [note.id]
    );
}

#[tokio::test]
async fn issue_194_a_relay_at_a_taken_address_is_not_started_elsewhere() {
    // A fixed address, as `examples/local_relay.rs` asks for, stays fixed.
    let relay = TestRelay::start().await;
    let address = relay.url().trim_start_matches("ws://").to_owned();
    let second = tokio::spawn(async move {
        TestRelay::start_with(RelayBuilder::default(), &address).await;
    });
    assert!(second.await.unwrap_err().is_panic());
}

/// `LocalRelay::run` and `MockRelay` try a random port, let it go and bind it again.
#[test]
fn issue_194_no_test_lets_the_relay_library_pick_a_port() {
    fn check(folder: &Path, checked: &mut usize) {
        for entry in std::fs::read_dir(folder).unwrap() {
            let path = entry.unwrap().path();
            if path.is_dir() {
                check(&path, checked);
            } else if path.extension().is_some_and(|extension| extension == "rs")
                && !path.ends_with("issue_194_test_relay.rs")
            {
                let source = std::fs::read_to_string(&path).unwrap();
                for forbidden in ["MockRelay::run", "relay.run()"] {
                    assert!(
                        !source.contains(forbidden),
                        "{}: {forbidden}",
                        path.display()
                    );
                }
                *checked += 1;
            }
        }
    }
    let core = Path::new(env!("CARGO_MANIFEST_DIR"));
    let mut checked = 0;
    for folder in ["src", "tests", "examples"] {
        check(&core.join(folder), &mut checked);
    }
    assert!(checked > 0);
}
