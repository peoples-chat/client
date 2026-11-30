//! #186: the snapshot says which of the account's lists, account relays or inbox relays, names
//! each relay. It follows the lists when they change, without a restart.

mod support;

use std::path::Path;

use peoples_chat_core::interface::RelayListKind::{self, Account, Inbox};
use peoples_chat_core::{Core, MessagingOptions};
use support::{TestRelay, options, until};

fn options_on(
    data_dir: &Path,
    keychain_service: &str,
    relays: &[String],
    inbox: &[String],
) -> MessagingOptions {
    MessagingOptions {
        relays: relays.to_vec(),
        inbox_relays: inbox.to_vec(),
        ..options(data_dir, &relays[0], keychain_service)
    }
}

/// The lists that name `url`, as the snapshot has them.
fn lists(core: &Core, url: &str) -> Vec<RelayListKind> {
    core.snapshot()
        .relays
        .into_iter()
        .find(|relay| relay.url == url)
        .map(|relay| relay.lists)
        .unwrap_or_default()
}

/// Waits until `url` is on exactly `expected`.
async fn until_on(core: &Core, url: &str, expected: &[RelayListKind]) {
    until("the relay's lists", || {
        (lists(core, url) == expected).then_some(())
    })
    .await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn issue_186_the_snapshot_says_which_lists_name_each_relay() {
    let _turn = support::take_turn().await;
    support::use_mock_keychain();
    let ours = TestRelay::start().await;
    let white_noise = TestRelay::start().await;
    let relays = [ours.url(), white_noise.url()];
    let inbox = [white_noise.url()];
    let data = tempfile::tempdir().unwrap();
    let keychain = "chat.peoples.client.test-186-new";
    let start = || Core::start(options_on(data.path(), keychain, &relays, &inbox));

    let core = start().await.unwrap();
    core.create_account("Nora Berg").await.unwrap();
    until_on(&core, &ours.url(), &[Account]).await;
    until_on(&core, &white_noise.url(), &[Account, Inbox]).await;
    core.wait_until_published(support::WAIT).await.unwrap();
    core.close().await.unwrap();

    // After a restart they are there from the start.
    let core = start().await.unwrap();
    assert_eq!(lists(&core, &ours.url()), [Account]);
    assert_eq!(lists(&core, &white_noise.url()), [Account, Inbox]);
    core.close().await.unwrap();
}

/// An account renewed as in #175, whose old relay is on neither of its new lists.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn issue_186_the_snapshot_follows_lists_that_change() {
    let _turn = support::take_turn().await;
    support::use_mock_keychain();
    let public = TestRelay::start().await;
    let ours = TestRelay::start().await;
    let white_noise = TestRelay::start().await;
    let old = [public.url()];
    let relays = [ours.url(), white_noise.url()];
    let inbox = [white_noise.url()];
    let data = tempfile::tempdir().unwrap();
    let keychain = "chat.peoples.client.test-186-renewed";

    let core = Core::start(options_on(data.path(), keychain, &old, &[]))
        .await
        .unwrap();
    core.create_account("Olle Sand").await.unwrap();
    core.wait_until_published(support::WAIT).await.unwrap();
    until_on(&core, &public.url(), &[Account, Inbox]).await;
    core.close().await.unwrap();

    let core = Core::start(MessagingOptions {
        previous_relays: vec![old.to_vec()],
        ..options_on(data.path(), keychain, &relays, &inbox)
    })
    .await
    .unwrap();
    until_on(&core, &ours.url(), &[Account]).await;
    until_on(&core, &white_noise.url(), &[Account, Inbox]).await;
    assert_eq!(lists(&core, &public.url()), []);
    core.close().await.unwrap();
}
