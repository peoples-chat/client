//! #175: account relays (kind 10002) and inbox relays (kind 10050) as White Noise has them, plus
//! the project's own relay. Here two test relays stand for them: "ours", on the account relays
//! only, and "White Noise's", on both lists.

mod support;

use std::collections::BTreeSet;
use std::path::Path;
use std::time::Duration;

use nostr_sdk::prelude::{Client, Event, Filter, Kind, PublicKey, ReqTarget};
use peoples_chat_core::{
    Core, DEFAULT_RELAYS, Messaging, MessagingOptions, RelayLists, inbox_relays, lookup_relays,
    profile_copy_relays,
};
use support::{OtherApp, TestRelay, next_invitation, options};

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

fn set(relays: &[String]) -> BTreeSet<String> {
    relays
        .iter()
        .map(|relay| relay.trim_end_matches('/').to_owned())
        .collect()
}

/// The newest event of `kind` by `author` on `relay`, read by a client that is not MDK.
async fn newest(relay: &str, author: &str, kind: Kind) -> Event {
    find_newest(relay, author, kind)
        .await
        .unwrap_or_else(|| panic!("no kind {kind} on {relay}"))
}

/// As [`newest`], or `None` while there is no such event.
async fn find_newest(relay: &str, author: &str, kind: Kind) -> Option<Event> {
    let client = Client::builder().build();
    client.add_relay(relay).await.unwrap();
    client.connect().await;
    let filter = Filter::new()
        .author(PublicKey::from_hex(author).unwrap())
        .kind(kind);
    let events = client
        .fetch_events(ReqTarget::single(relay, [filter]))
        .timeout(Duration::from_secs(5))
        .await
        .unwrap();
    client.disconnect().await;
    events.into_iter().max_by_key(|event| event.created_at)
}

/// Waits until an event of `kind` by `author` is on `relay`.
async fn wait_for(relay: &str, author: &str, kind: Kind) {
    let deadline = tokio::time::Instant::now() + support::WAIT;
    while find_newest(relay, author, kind).await.is_none() {
        assert!(
            tokio::time::Instant::now() < deadline,
            "no kind {kind} on {relay} in time"
        );
        tokio::time::sleep(Duration::from_millis(200)).await;
    }
}

/// The relays a relay-list event names.
fn listed(event: &Event) -> BTreeSet<String> {
    event
        .tags
        .iter()
        .filter_map(|tag| tag.as_slice().get(1))
        .map(|relay| relay.trim_end_matches('/').to_owned())
        .collect()
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn issue_175_a_new_account_publishes_account_and_inbox_relays_of_their_own() {
    let _turn = support::take_turn().await;
    support::use_mock_keychain();
    let ours = TestRelay::start().await;
    let white_noise = TestRelay::start().await;
    let relays = [ours.url(), white_noise.url()];
    let inbox = [white_noise.url()];
    let data = tempfile::tempdir().unwrap();
    let messaging = Messaging::open(options_on(
        data.path(),
        "chat.peoples.client.test-175-new",
        &relays,
        &inbox,
    ))
    .await
    .unwrap();

    let account = messaging.create_account("Nora Berg").await.unwrap();
    messaging
        .wait_until_published(&account, support::WAIT)
        .await
        .unwrap();

    let lists = messaging.relay_lists(&account.public_key_hex).unwrap();
    assert_eq!(set(&lists.account), set(&relays));
    assert_eq!(set(&lists.inbox), set(&inbox));
    // Both lists are on every account relay, where others look them up.
    for relay in &relays {
        let account_list = newest(relay, &account.public_key_hex, Kind::RelayList).await;
        assert_eq!(listed(&account_list), set(&relays), "on {relay}");
        let inbox_list = newest(relay, &account.public_key_hex, Kind::InboxRelays).await;
        assert_eq!(listed(&inbox_list), set(&inbox), "on {relay}");
    }
    messaging.close().await.unwrap();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn issue_175_an_existing_account_publishes_the_new_lists_once() {
    let _turn = support::take_turn().await;
    support::use_mock_keychain();
    let ours = TestRelay::start().await;
    let white_noise = TestRelay::start().await;
    let old = [ours.url()];
    let relays = [ours.url(), white_noise.url()];
    let inbox = [white_noise.url()];
    let previous = [old.to_vec()];
    let data = tempfile::tempdir().unwrap();
    let keychain = "chat.peoples.client.test-175-existing";

    // An account made with the old defaults: one list for both kinds.
    let before = Messaging::open(options_on(data.path(), keychain, &old, &[]))
        .await
        .unwrap();
    let account = before.create_account("Olle Sand").await.unwrap();
    before
        .wait_until_published(&account, support::WAIT)
        .await
        .unwrap();
    let hex = account.public_key_hex.clone();
    let RelayLists {
        account: listed_account,
        inbox: listed_inbox,
    } = before.relay_lists(&hex).unwrap();
    assert_eq!(set(&listed_account), set(&old));
    assert_eq!(set(&listed_inbox), set(&old));
    before.close().await.unwrap();

    // The new build: it publishes the new lists.
    let after = Messaging::open(options_on(data.path(), keychain, &relays, &inbox))
        .await
        .unwrap();
    assert!(after.renew_relay_lists(&hex, &previous).await.unwrap());
    let lists = after.relay_lists(&hex).unwrap();
    assert_eq!(set(&lists.account), set(&relays));
    assert_eq!(set(&lists.inbox), set(&inbox));
    // On the old relay, which others still look on, and on the new one.
    for relay in &relays {
        let account_list = newest(relay, &hex, Kind::RelayList).await;
        assert_eq!(listed(&account_list), set(&relays), "on {relay}");
        let inbox_list = newest(relay, &hex, Kind::InboxRelays).await;
        assert_eq!(listed(&inbox_list), set(&inbox), "on {relay}");
    }
    // Once: not again, also after a restart.
    let published = newest(&ours.url(), &hex, Kind::RelayList).await.id;
    assert!(!after.renew_relay_lists(&hex, &previous).await.unwrap());
    after.close().await.unwrap();
    let again = Messaging::open(options_on(data.path(), keychain, &relays, &inbox))
        .await
        .unwrap();
    assert!(!again.renew_relay_lists(&hex, &previous).await.unwrap());
    assert_eq!(set(&again.relay_lists(&hex).unwrap().inbox), set(&inbox));
    assert_eq!(
        newest(&ours.url(), &hex, Kind::RelayList).await.id,
        published
    );
    again.close().await.unwrap();
}

/// An account whose account relays are the old defaults but whose inbox relays are not is also
/// renewed: either list on the old defaults is enough (#175, review of #184).
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn issue_175_an_account_with_only_one_list_on_the_old_defaults_gets_the_new_lists() {
    let _turn = support::take_turn().await;
    support::use_mock_keychain();
    let ours = TestRelay::start().await;
    let white_noise = TestRelay::start().await;
    let old = [ours.url()];
    let relays = [ours.url(), white_noise.url()];
    let inbox = [white_noise.url()];
    let previous = [old.to_vec()];
    let data = tempfile::tempdir().unwrap();
    let keychain = "chat.peoples.client.test-175-one-list";

    // Account relays on the old defaults, inbox relays elsewhere.
    let before = Messaging::open(options_on(data.path(), keychain, &old, &inbox))
        .await
        .unwrap();
    let account = before.create_account("Pia Strand").await.unwrap();
    before
        .wait_until_published(&account, support::WAIT)
        .await
        .unwrap();
    let hex = account.public_key_hex.clone();
    let lists = before.relay_lists(&hex).unwrap();
    assert_eq!(set(&lists.account), set(&old));
    assert_eq!(set(&lists.inbox), set(&inbox));
    before.close().await.unwrap();

    let after = Messaging::open(options_on(data.path(), keychain, &relays, &inbox))
        .await
        .unwrap();
    assert!(after.renew_relay_lists(&hex, &previous).await.unwrap());
    let lists = after.relay_lists(&hex).unwrap();
    assert_eq!(set(&lists.account), set(&relays));
    assert_eq!(set(&lists.inbox), set(&inbox));
    // Neither list is on the old defaults now, so not again.
    assert!(!after.renew_relay_lists(&hex, &previous).await.unwrap());
    // And no previous lists renew nothing.
    assert!(!after.renew_relay_lists(&hex, &[]).await.unwrap());
    after.close().await.unwrap();
}

/// With two sets of previous defaults, as the app has, an account on either one is renewed once,
/// and an account on relays that are neither set keeps its lists (#175, review of #184).
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn issue_175_accounts_on_either_previous_defaults_are_renewed_and_others_kept() {
    let _turn = support::take_turn().await;
    support::use_mock_keychain();
    let ours = TestRelay::start().await;
    let public = TestRelay::start().await;
    let white_noise = TestRelay::start().await;
    let relays = [ours.url(), white_noise.url()];
    let inbox = [white_noise.url()];
    // As the app's two: the older set is the newer one without our relay.
    let newer = vec![ours.url(), public.url()];
    let older = vec![public.url()];
    let previous = [newer.clone(), older.clone()];
    // Shares a relay with both sets and is neither.
    let own = vec![public.url(), white_noise.url()];

    for (name, before_relays, renewed) in [
        ("newer", &newer, true),
        ("older", &older, true),
        ("own", &own, false),
    ] {
        let data = tempfile::tempdir().unwrap();
        let keychain = format!("chat.peoples.client.test-175-sets-{name}");
        let before = Messaging::open(options_on(data.path(), &keychain, before_relays, &[]))
            .await
            .unwrap();
        let account = before.create_account("Tova Lind").await.unwrap();
        before
            .wait_until_published(&account, support::WAIT)
            .await
            .unwrap();
        let hex = account.public_key_hex.clone();
        let lists = before.relay_lists(&hex).unwrap();
        assert_eq!(set(&lists.account), set(before_relays), "{name}");
        assert_eq!(set(&lists.inbox), set(before_relays), "{name}");
        before.close().await.unwrap();
        let made = newest(&public.url(), &hex, Kind::RelayList).await.id;

        let after = Messaging::open(options_on(data.path(), &keychain, &relays, &inbox))
            .await
            .unwrap();
        assert_eq!(
            after.renew_relay_lists(&hex, &previous).await.unwrap(),
            renewed,
            "{name}"
        );
        let lists = after.relay_lists(&hex).unwrap();
        let (account_relays, inbox_relays) = if renewed {
            (set(&relays), set(&inbox))
        } else {
            (set(before_relays), set(before_relays))
        };
        assert_eq!(set(&lists.account), account_relays, "{name}");
        assert_eq!(set(&lists.inbox), inbox_relays, "{name}");
        // On the relays too: on the account's earlier relay, and for a renewed account on ours.
        let published = newest(&public.url(), &hex, Kind::RelayList).await;
        assert_eq!(listed(&published), account_relays, "{name}");
        assert_eq!(published.id != made, renewed, "{name}");
        if renewed {
            for relay in &relays {
                let account_list = newest(relay, &hex, Kind::RelayList).await;
                assert_eq!(listed(&account_list), account_relays, "{name} on {relay}");
                let inbox_list = newest(relay, &hex, Kind::InboxRelays).await;
                assert_eq!(listed(&inbox_list), inbox_relays, "{name} on {relay}");
            }
        }
        // Once: a second time publishes nothing more.
        assert!(!after.renew_relay_lists(&hex, &previous).await.unwrap());
        assert_eq!(
            newest(&public.url(), &hex, Kind::RelayList).await.id,
            published.id,
            "{name}"
        );
        after.close().await.unwrap();
    }
}

/// The real start-up path: an account made on the previous lists gets the new ones when the core
/// starts with [`MessagingOptions::previous_relays`], as the app does with
/// [`peoples_chat_core::previous_relays`] (#175, review of #184).
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn issue_175_the_core_renews_an_existing_account_when_it_starts() {
    let _turn = support::take_turn().await;
    support::use_mock_keychain();
    let ours = TestRelay::start().await;
    let white_noise = TestRelay::start().await;
    let old = [ours.url()];
    let relays = [ours.url(), white_noise.url()];
    let inbox = [white_noise.url()];
    let data = tempfile::tempdir().unwrap();
    let keychain = "chat.peoples.client.test-175-core-start";

    // The build before #175: one list for both kinds.
    let before = Core::start(options_on(data.path(), keychain, &old, &[]))
        .await
        .unwrap();
    let hex = before.create_account("Rut Ek").await.unwrap().public_key;
    before.wait_until_published(support::WAIT).await.unwrap();
    assert_eq!(
        listed(&newest(&ours.url(), &hex, Kind::InboxRelays).await),
        set(&old)
    );
    before.close().await.unwrap();

    // The new build, which knows the previous lists.
    let after = Core::start(MessagingOptions {
        previous_relays: vec![old.to_vec()],
        ..options_on(data.path(), keychain, &relays, &inbox)
    })
    .await
    .unwrap();
    let deadline = tokio::time::Instant::now() + support::WAIT;
    loop {
        let mut renewed = true;
        for relay in &relays {
            let client = Client::builder().build();
            client.add_relay(relay.as_str()).await.unwrap();
            client.connect().await;
            let filter = Filter::new()
                .author(PublicKey::from_hex(&hex).unwrap())
                .kinds([Kind::RelayList, Kind::InboxRelays]);
            let events = client
                .fetch_events(ReqTarget::single(relay.as_str(), [filter]))
                .timeout(Duration::from_secs(5))
                .await
                .unwrap();
            client.disconnect().await;
            let newest_of = |kind: Kind| {
                events
                    .iter()
                    .filter(|event| event.kind == kind)
                    .max_by_key(|event| event.created_at)
                    .map(listed)
            };
            renewed &= newest_of(Kind::RelayList) == Some(set(&relays))
                && newest_of(Kind::InboxRelays) == Some(set(&inbox));
        }
        if renewed {
            break;
        }
        assert!(
            tokio::time::Instant::now() < deadline,
            "the core did not publish the new lists after it started"
        );
        tokio::time::sleep(Duration::from_millis(200)).await;
    }
    after.close().await.unwrap();

    // A core without previous lists leaves an account alone.
    let other = tempfile::tempdir().unwrap();
    let plain = Core::start(options_on(
        other.path(),
        "chat.peoples.client.test-175-core-plain",
        &old,
        &[],
    ))
    .await
    .unwrap();
    let kept = plain.create_account("Siv Ås").await.unwrap().public_key;
    plain.wait_until_published(support::WAIT).await.unwrap();
    plain.close().await.unwrap();
    let plain = Core::start(options_on(
        other.path(),
        "chat.peoples.client.test-175-core-plain",
        &relays,
        &inbox,
    ))
    .await
    .unwrap();
    tokio::time::sleep(Duration::from_secs(2)).await;
    assert_eq!(
        listed(&newest(&ours.url(), &kept, Kind::InboxRelays).await),
        set(&old)
    );
    plain.close().await.unwrap();
}

/// A renewed account listens on its new inbox relays straight away: without a restart, someone
/// who knows only "White Noise's" relay, which the account did not use before, starts a chat with
/// it. Its KeyPackage goes to the new account relays (#175, review of #184).
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn issue_175_a_renewed_account_receives_invitations_on_its_new_relays_without_a_restart() {
    let _turn = support::take_turn().await;
    support::use_mock_keychain();
    let public = TestRelay::start().await;
    let ours = TestRelay::start().await;
    let white_noise = TestRelay::start().await;
    // As the three relays before #154: none of them is on the new inbox list, and some are still
    // account relays, so the KeyPackage can be found.
    let old = [public.url()];
    let relays = [ours.url(), white_noise.url(), public.url()];
    let inbox = [white_noise.url()];
    let data = tempfile::tempdir().unwrap();
    let keychain = "chat.peoples.client.test-175-renewed";

    let before = Core::start(options_on(data.path(), keychain, &old, &[]))
        .await
        .unwrap();
    let hex = before.create_account("Vera Dal").await.unwrap().public_key;
    before.wait_until_published(support::WAIT).await.unwrap();
    before.close().await.unwrap();

    let after = Core::start(MessagingOptions {
        previous_relays: vec![old.to_vec()],
        ..options_on(data.path(), keychain, &relays, &inbox)
    })
    .await
    .unwrap();
    wait_for(&white_noise.url(), &hex, Kind::RelayList).await;
    wait_for(&white_noise.url(), &hex, Kind::InboxRelays).await;

    let bea = OtherApp::start(
        &white_noise.url(),
        "chat.peoples.client.test-175-renewed-bea",
        "Bea Holm",
    )
    .await;
    let mut events = after.subscribe();
    let group = bea
        .runtime
        .start_direct_conversation(&bea.account_hex, &hex)
        .await
        .unwrap();
    let invitation = next_invitation(&mut events).await;
    assert_eq!(invitation.id, group.to_string());
    after.accept_invitation(&invitation.id).await.unwrap();

    // The KeyPackage is on the new account relays too, not only on the one kept from before.
    for relay in [ours.url(), white_noise.url()] {
        wait_for(&relay, &hex, Kind::Custom(30443)).await;
    }

    bea.close().await;
    after.close().await.unwrap();
}

/// White Noise looks a contact up only on its own relays (#22). With them on both lists, a
/// White Noise user can start a chat with an account made here; "ours" isn't needed for it.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn issue_175_a_white_noise_user_starts_a_chat_with_a_new_account() {
    let _turn = support::take_turn().await;
    support::use_mock_keychain();
    let ours = TestRelay::start().await;
    let white_noise = TestRelay::start().await;
    let relays = [ours.url(), white_noise.url()];
    let inbox = [white_noise.url()];
    let data = tempfile::tempdir().unwrap();
    let core = Core::start(options_on(
        data.path(),
        "chat.peoples.client.test-175-ada",
        &relays,
        &inbox,
    ))
    .await
    .unwrap();
    let ada = core.create_account("Ada Lund").await.unwrap().public_key;
    core.wait_until_published(support::WAIT).await.unwrap();

    // Bea is on an MDK app that knows only White Noise's relay, as White Noise does.
    let bea = OtherApp::start(
        &white_noise.url(),
        "chat.peoples.client.test-175-bea",
        "Bea Holm",
    )
    .await;
    let mut events = core.subscribe();
    let group = bea
        .runtime
        .start_direct_conversation(&bea.account_hex, &ada)
        .await
        .unwrap();
    let invitation = next_invitation(&mut events).await;
    assert_eq!(invitation.id, group.to_string());
    core.accept_invitation(&invitation.id).await.unwrap();

    bea.close().await;
    core.close().await.unwrap();
}

/// The same on the live relays: the core on the app's defaults, and someone on White Noise's
/// library (MDK) who knows only White Noise's relay. Publishes two throwaway accounts to public
/// relays, so it runs only when asked: `cargo test --test issue_175_relay_lists -- --ignored`.
/// Every step has two minutes at most.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
#[ignore = "talks to public relays"]
async fn issue_175_live_a_white_noise_user_starts_a_chat_with_a_new_account() {
    const STEP: Duration = Duration::from_secs(120);
    let _turn = support::take_turn().await;
    support::use_mock_keychain();
    let relays: Vec<String> = DEFAULT_RELAYS.iter().map(|r| (*r).to_owned()).collect();
    let data = tempfile::tempdir().unwrap();
    let core = Core::start(MessagingOptions {
        inbox_relays: inbox_relays(&relays),
        profile_copies: profile_copy_relays(&relays),
        lookup_relays: lookup_relays(&relays),
        ..options_on(
            data.path(),
            "chat.peoples.client.test-175-live",
            &relays,
            &[],
        )
    })
    .await
    .unwrap();
    let ada = core.create_account("peoples.chat 175 check").await.unwrap();
    tokio::time::timeout(STEP, core.wait_until_published(STEP))
        .await
        .expect("publishing the account timed out")
        .unwrap();
    println!("peoples.chat account {} published", ada.public_key);

    let bea = tokio::time::timeout(
        STEP,
        OtherApp::start(
            "wss://relay.us.whitenoise.chat",
            "chat.peoples.client.test-175-live-bea",
            "White Noise 175 check",
        ),
    )
    .await
    .expect("the White Noise side timed out setting up");
    let mut events = core.subscribe();
    let group = tokio::time::timeout(
        STEP,
        bea.runtime
            .start_direct_conversation(&bea.account_hex, &ada.public_key),
    )
    .await
    .expect("the White Noise side timed out starting the chat")
    .expect("the White Noise side found the account and started a chat");
    let invitation = tokio::time::timeout(STEP, next_invitation(&mut events))
        .await
        .expect("the invitation did not arrive in time");
    assert_eq!(invitation.id, group.to_string());
    core.accept_invitation(&invitation.id).await.unwrap();
    println!("chat {group} started by White Noise's library and accepted");

    bea.close().await;
    let _ = core.delete_account().await;
    core.close().await.unwrap();
}

/// What relays new chats get: the account relays, the app's [`Messaging::relays`]. MDK writes
/// them into the chat's state when it founds the chat; the inbox relays only carry invitations.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn issue_175_new_chats_get_the_account_relays() {
    let _turn = support::take_turn().await;
    support::use_mock_keychain();
    let ours = TestRelay::start().await;
    let white_noise = TestRelay::start().await;
    let relays = [ours.url(), white_noise.url()];
    let inbox = [white_noise.url()];
    let data = tempfile::tempdir().unwrap();
    let messaging = Messaging::open(options_on(
        data.path(),
        "chat.peoples.client.test-175-chats",
        &relays,
        &inbox,
    ))
    .await
    .unwrap();
    let account = messaging.create_account("Cleo Dahl").await.unwrap();
    messaging
        .wait_until_published(&account, support::WAIT)
        .await
        .unwrap();
    let bea = OtherApp::start(
        &white_noise.url(),
        "chat.peoples.client.test-175-chats-bea",
        "Bea Holm",
    )
    .await;

    let chat_id = messaging
        .start_direct_chat(&account.public_key_hex, &bea.account_hex, &[])
        .await
        .unwrap();
    let chats = messaging
        .follow_direct_chats(&account.public_key_hex)
        .await
        .unwrap();
    let chat = chats
        .current()
        .into_iter()
        .find(|chat| chat.id == chat_id)
        .unwrap();
    assert_eq!(set(&chat.relays), set(&relays));

    bea.close().await;
    messaging.close().await.unwrap();
}
