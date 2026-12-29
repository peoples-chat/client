// SPDX-License-Identifier: AGPL-3.0-only
// Translated from mdk/crates/marmot-uniffi/tests/native_host_smoke.swift, runtime_threads.rs and smoke.rs
//! Two installations of the back end talk over a relay on this machine. See docs/two-client-tests.md.

use std::{collections::BTreeSet, sync::Arc};

use cgka_traits::GroupId;
use marmot_account::AccountHome;
use marmot_app::{AppMessageQuery, DirectConversationOptions, MarmotRootRuntimeLease};
use pc_testkit::two_clients::{Client, TestRelay, group_of_two, scenario, wait_until};
use peoples_chat_lib::{
    error::CommandError,
    ids,
    runtime::{
        MarmotHost, RuntimeHost, RuntimePhase,
        testing::{self, MemorySecretStore},
    },
};
use tokio::io::{AsyncReadExt, AsyncWriteExt};

#[tokio::test(flavor = "multi_thread")]
async fn the_relay_publishes_the_limit_it_enforces() {
    scenario(async {
        let relay = TestRelay::start().await;
        let address = relay.url().strip_prefix("ws://").expect("a ws address");
        let mut stream = tokio::net::TcpStream::connect(address)
            .await
            .expect("connect to the relay");
        stream
            .write_all(b"GET / HTTP/1.1\r\nHost: relay\r\nAccept: application/nostr+json\r\n\r\n")
            .await
            .expect("ask for the document");
        let mut reply = String::new();
        stream
            .read_to_string(&mut reply)
            .await
            .expect("read the document");
        assert!(reply.starts_with("HTTP/1.1 200 OK"));
        assert!(reply.ends_with(r#"{"supported_nips":[],"limitation":{"max_limit":500}}"#));
    })
    .await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_client_knows_no_relay_but_the_local_one() {
    scenario(async {
        let relay = TestRelay::start().await;
        let client = Client::with_account(&relay).await;
        let lease = client.lease();
        assert!(lease.app.discovery_indexer_relays().is_empty());
        let nip65 = lease.runtime.account_nip65_relays(client.account());
        assert_eq!(nip65.expect("read the list"), [relay.url()]);
        let inbox = lease.runtime.account_inbox_relays(client.account());
        assert_eq!(inbox.expect("read the list"), [relay.url()]);
    })
    .await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_group_is_created_accepted_and_carries_messages_both_ways() {
    scenario(async {
        let relay = TestRelay::start().await;
        let alice = Client::with_account(&relay).await;
        let bob = Client::with_account(&relay).await;

        let group = alice.create_group("Two clients", &[&bob]).await;
        wait_until("the invitation arrives", || bob.chat(&group).is_some()).await;
        let invited = bob.chat(&group).expect("Bob's chat");
        assert_eq!(invited.group_name, "Two clients");
        assert!(invited.pending_confirmation);
        bob.accept_invite(&group).await;
        assert!(!bob.chat(&group).expect("Bob's chat").pending_confirmation);

        alice.send(&group, "Hello Bob").await;
        bob.receive(&alice, &group, "Hello Bob").await;
        bob.send(&group, "Hello Alice").await;
        alice.receive(&bob, &group, "Hello Alice").await;

        let texts = |client: &Client| -> BTreeSet<(String, String)> {
            let messages = client.messages(&group).into_iter();
            messages
                .map(|message| (message.sender, message.plaintext))
                .collect()
        };
        assert_eq!(texts(&alice), texts(&bob));
        assert_eq!(alice.messages(&group).len(), 2);
        assert_eq!(bob.messages(&group).len(), 2);
    })
    .await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_client_outside_the_group_sees_nothing_of_it() {
    scenario(async {
        let relay = TestRelay::start().await;
        let alice = Client::with_account(&relay).await;
        let bob = Client::with_account(&relay).await;
        let carol = Client::with_account(&relay).await;
        let group = group_of_two(&alice, &bob).await;
        alice.send(&group, "Not for Carol").await;
        bob.receive(&alice, &group, "Not for Carol").await;

        // Carol reads the same relay. Her own chat shows that she receives, and is all she has.
        let other = bob.create_group("With Carol", &[&carol]).await;
        carol.accept_invite(&other).await;
        bob.send(&other, "For Carol").await;
        carol.receive(&bob, &other, "For Carol").await;
        assert_eq!(carol.chats().len(), 1);
        assert!(carol.messages(&group).is_empty());
    })
    .await;
}

#[tokio::test(flavor = "multi_thread")]
async fn every_message_of_a_burst_arrives_once() {
    const MESSAGES: usize = 40;
    scenario(async {
        let relay = TestRelay::start().await;
        let alice = Client::with_account(&relay).await;
        let bob = Client::with_account(&relay).await;
        let group = group_of_two(&alice, &bob).await;
        let sent: Vec<String> = (0..MESSAGES).map(|n| format!("message {n}")).collect();
        for text in &sent {
            alice.send(&group, text).await;
        }
        wait_until("the burst arrives", || {
            bob.messages(&group).len() >= MESSAGES
        })
        .await;
        let mut received: Vec<String> = bob
            .messages(&group)
            .into_iter()
            .map(|message| message.plaintext)
            .collect();
        received.sort();
        let mut sent = sent;
        sent.sort();
        assert_eq!(received, sent);
    })
    .await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_client_closed_and_opened_again_keeps_its_account_and_goes_on() {
    scenario(async {
        let relay = TestRelay::start().await;
        let mut alice = Client::with_account(&relay).await;
        let bob = Client::with_account(&relay).await;
        let group = group_of_two(&alice, &bob).await;
        alice.send(&group, "before").await;
        bob.receive(&alice, &group, "before").await;

        let spent = alice.lease().clone();
        alice.close_and_reopen().await;
        assert!(spent.runtime.storage_is_closed());
        assert_eq!(account_ids(&alice), [alice.account()]);
        assert_eq!(alice.messages_from(&alice, &group, "before").len(), 1);

        alice.send(&group, "after").await;
        bob.receive(&alice, &group, "after").await;
        bob.send(&group, "still here").await;
        alice.receive(&bob, &group, "still here").await;
    })
    .await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_suspended_client_receives_what_it_missed_when_it_resumes() {
    scenario(async {
        let relay = TestRelay::start().await;
        let alice = Client::with_account(&relay).await;
        let bob = Client::with_account(&relay).await;
        let group = group_of_two(&alice, &bob).await;
        alice.send(&group, "while running").await;
        bob.receive(&alice, &group, "while running").await;

        bob.owner().suspend().await;
        assert_eq!(bob.owner().state().phase, RuntimePhase::Suspended);
        alice.send(&group, "while suspended").await;

        bob.owner().resume().await.expect("resume");
        bob.receive(&alice, &group, "while suspended").await;
        assert_eq!(bob.messages_from(&alice, &group, "while running").len(), 1);
    })
    .await;
}

#[tokio::test(flavor = "multi_thread")]
async fn removing_one_reaction_keeps_the_others_on_both_sides() {
    scenario(async {
        let relay = TestRelay::start().await;
        let mut alice = Client::with_account(&relay).await;
        let bob = Client::with_account(&relay).await;
        let group = group_of_two(&alice, &bob).await;
        alice.send(&group, "react to this").await;
        let target = bob.receive(&alice, &group, "react to this").await;

        for (client, emoji) in [(&alice, "👍"), (&alice, "❤️"), (&bob, "👍")] {
            let lease = client.lease();
            let reacted = lease
                .runtime
                .react_to_message(client.account(), &group, &target, emoji);
            reacted.await.expect("react");
        }
        let all = reactions([(&alice, "👍"), (&alice, "❤️"), (&bob, "👍")]);
        wait_until("Alice has the reactions", || {
            reactions_of(&alice, &group, &target) == all
        })
        .await;
        wait_until("Bob has the reactions", || {
            reactions_of(&bob, &group, &target) == all
        })
        .await;

        assert_eq!(
            unreact(&alice, &group, &target, "🔥").await,
            Err("ReactionNotFound")
        );
        assert_eq!(reactions_of(&alice, &group, &target), all);

        assert_eq!(unreact(&alice, &group, &target, "👍").await, Ok(()));
        let rest = reactions([(&alice, "❤️"), (&bob, "👍")]);
        assert_eq!(reactions_of(&alice, &group, &target), rest);
        wait_until("Bob has the removal", || {
            reactions_of(&bob, &group, &target) == rest
        })
        .await;

        // The removal survives a restart.
        alice.close_and_reopen().await;
        assert_eq!(
            unreact(&alice, &group, &target, "👍").await,
            Err("ReactionNotFound")
        );
        assert_eq!(reactions_of(&alice, &group, &target), rest);

        // Without an emoji, all of one's own go.
        let lease = alice.lease();
        let removed = lease
            .runtime
            .unreact_from_message(alice.account(), &group, &target);
        removed.await.expect("remove the rest");
        drop(lease);
        let bobs = reactions([(&bob, "👍")]);
        assert_eq!(reactions_of(&alice, &group, &target), bobs);
        wait_until("Bob has the last removal", || {
            reactions_of(&bob, &group, &target) == bobs
        })
        .await;
    })
    .await;
}

/// Issue #960. White Noise opens a chat with `initializeChatReadState` (whitenoise-mac WorkspaceState+Timeline.swift);
/// without it MDK counts nothing as unread. The chat list marks a chat read through its last message
/// (whitenoise-ios ChatsListView.swift, markRead).
#[tokio::test(flavor = "multi_thread")]
async fn a_chat_opened_once_counts_what_comes_later_as_unread_until_its_last_message_is_read() {
    scenario(async {
        let relay = TestRelay::start().await;
        let alice = Client::with_account(&relay).await;
        let bob = Client::with_account(&relay).await;
        let group = group_of_two(&alice, &bob).await;
        let group_hex = hex::encode(group.as_slice());
        let unread = |client: &Client| {
            let row = client.chat(&group).expect("the chat");
            (row.unread_count, row.has_unread)
        };

        // Alice opens the new chat while it is empty.
        let lease = alice.lease();
        let opened = lease
            .runtime
            .initialize_chat_read_state(alice.account(), &group_hex)
            .expect("initialise the read state")
            .expect("Alice's chat");
        drop(lease);
        assert_eq!((opened.unread_count, opened.has_unread), (0, false));

        bob.send(&group, "after").await;
        let last = alice.receive(&bob, &group, "after").await;
        wait_until("the chat counts it", || unread(&alice) == (1, true)).await;

        // Mark as read from the list.
        let lease = alice.lease();
        let read = lease
            .runtime
            .mark_timeline_message_read(alice.account(), &group_hex, &last)
            .expect("mark read")
            .expect("Alice's chat");
        drop(lease);
        assert_eq!((read.unread_count, read.has_unread), (0, false));
        assert_eq!(unread(&alice), (0, false));
    })
    .await;
}

/// Issue #390, docs/invite-protocol.md. The two facts one-time invite links rest on: the inviter's device reads a message
/// of a direct chat it has not accepted yet, also one of the app's own kind (9910), which MDK keeps out of the list's
/// preview and unread count; and the app can then accept the chat by itself.
#[tokio::test(flavor = "multi_thread")]
async fn a_message_of_the_apps_own_kind_is_read_before_the_chat_is_accepted() {
    const INVITE_TOKEN_KIND: u64 = 9910;
    scenario(async {
        let relay = TestRelay::start().await;
        let inviter = Client::with_account(&relay).await;
        let joiner = Client::with_account(&relay).await;

        // The joiner starts the direct chat, as the app does from a link.
        let group = joiner
            .lease()
            .runtime
            .start_direct_conversation_with_options(
                joiner.account(),
                inviter.account(),
                DirectConversationOptions::default(),
            )
            .await
            .expect("start a direct chat");
        let group_hex = hex::encode(group.as_slice());
        wait_until("the request arrives", || inviter.chat(&group).is_some()).await;
        assert!(
            inviter
                .chat(&group)
                .expect("the request")
                .pending_confirmation
        );
        let lease = inviter.lease();
        lease
            .runtime
            .initialize_chat_read_state(inviter.account(), &group_hex)
            .expect("initialise the read state");
        drop(lease);

        joiner
            .lease()
            .runtime
            .send_custom_event(
                joiner.account(),
                &group,
                INVITE_TOKEN_KIND,
                Vec::new(),
                "token".to_owned(),
            )
            .await
            .expect("a kind of the app's own is not reserved");
        let tokens = || {
            let query = AppMessageQuery {
                group_id_hex: Some(group_hex.clone()),
                kinds: Some(vec![INVITE_TOKEN_KIND]),
                limit: None,
            };
            inviter
                .lease()
                .runtime
                .messages_with_query(inviter.account(), query)
                .expect("read the messages")
        };
        wait_until("the token arrives", || !tokens().is_empty()).await;
        let token = tokens().remove(0);
        assert_eq!(
            (token.sender.as_str(), token.plaintext.as_str()),
            (joiner.account(), "token")
        );
        let row = inviter.chat(&group).expect("the request");
        assert!(row.pending_confirmation, "read while still a request");
        assert_ne!(
            row.last_message.map(|last| last.kind),
            Some(INVITE_TOKEN_KIND)
        );
        assert_eq!((row.unread_count, row.has_unread), (0, false));

        // A chat message of the same request is counted, so the token's zero above is the kind's, not the request's.
        joiner.send(&group, "Hello").await;
        inviter.receive(&joiner, &group, "Hello").await;
        wait_until("the request counts the message", || {
            let row = inviter.chat(&group).expect("the request");
            (row.unread_count, row.has_unread) == (1, true)
        })
        .await;
        assert!(
            inviter
                .chat(&group)
                .expect("the request")
                .pending_confirmation
        );

        inviter.accept_invite(&group).await;
        assert!(!inviter.chat(&group).expect("the chat").pending_confirmation);
    })
    .await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_member_that_is_no_identity_is_refused_and_creates_nothing() {
    scenario(async {
        let relay = TestRelay::start().await;
        let alice = Client::with_account(&relay).await;
        let lease = alice.lease();
        let created = lease
            .runtime
            .create_group(
                alice.account(),
                "invalid member",
                &["not-a-member-ref".to_owned()],
                None,
            )
            .await
            .map(|_| ());
        assert_eq!(code(created), Err("InvalidIdentity"));
        assert!(alice.chats().is_empty());
    })
    .await;
}

#[tokio::test(flavor = "multi_thread")]
async fn an_account_that_is_not_here_is_refused() {
    scenario(async {
        let relay = TestRelay::start().await;
        let alice = Client::start(&relay).await;
        let lease = alice.lease();
        let group = GroupId::new(vec![0x11; 16]);
        let sent = lease
            .runtime
            .send_message("missing", &group, b"text".to_vec())
            .await
            .map(|_| ());
        assert_eq!(code(sent), Err("UnknownAccount"));
        let listed = lease.runtime.chat_list("missing", false).map(|_| ());
        assert_eq!(code(listed), Err("UnknownAccount"));
        let left = lease
            .runtime
            .leave_group("missing", &group)
            .await
            .map(|_| ());
        assert_eq!(code(left), Err("UnknownAccount"));
        let prewarmed = lease
            .runtime
            .prewarm_group_member_key_packages("missing", &[])
            .await
            .map(|_| ());
        assert_eq!(code(prewarmed), Err("UnknownAccount"));
        let retried = lease
            .runtime
            .retry_group_convergence("missing", &group)
            .await
            .map(|_| ());
        assert_eq!(code(retried), Err("UnknownAccount"));
        let history = AppMessageQuery {
            group_id_hex: ids::optional_group_id_hex(Some(" ABCD ".to_owned())).expect("hex"),
            kinds: None,
            limit: Some(25),
        };
        let read = lease.runtime.messages_with_query("missing", history);
        assert_eq!(code(read.map(|_| ())), Err("UnknownAccount"));
        let name = lease.runtime.display_name_for_account_id(&"0".repeat(64));
        assert_eq!(name, None);
    })
    .await;
}

#[tokio::test(flavor = "multi_thread")]
async fn an_account_is_imported_once_and_can_be_removed() {
    scenario(async {
        let relay = TestRelay::start().await;
        let alice = Client::with_account(&relay).await;
        let lease = alice.lease();
        let unread = lease.runtime.account_unread_summary().expect("summary");
        assert_eq!(unread.len(), 1);
        assert_eq!(unread[0].account_id_hex, alice.account());
        assert_eq!(unread[0].unread_count, 0);
        assert_eq!(unread[0].unread_conversations, 0);
        assert_eq!(unread[0].attention_only_conversations, 0);
        assert!(!unread[0].has_unread);

        let nsec = lease
            .runtime
            .reveal_nsec(alice.account(), "two-client test")
            .expect("reveal the key");
        let mut request = alice.setup_request();
        request.import_nsec = Some(nsec);
        let imported = lease.runtime.create_or_import_account(request).await;
        assert_eq!(code(imported.map(|_| ())), Err("DuplicateIdentity"));

        let accounts = lease.runtime.accounts();
        accounts
            .remove_account(alice.account())
            .await
            .expect("remove the account");
        assert!(account_ids(&alice).is_empty());
        let again = accounts.remove_account(alice.account()).await;
        assert_eq!(code(again.map(|_| ())), Err("UnknownAccount"));
    })
    .await;
}

/// The account switcher's badges work for accounts that were never loaded.
#[tokio::test(flavor = "multi_thread")]
async fn the_unread_summary_needs_no_started_runtime() {
    scenario(async {
        let relay = TestRelay::start().await;
        let app_data = tempfile::tempdir().expect("temporary directory");
        let secrets = MemorySecretStore::default();
        let config = testing::config(vec![relay.url().to_owned()], secrets.clone());
        let host = MarmotHost::new(Some(app_data.path().to_owned()), config);
        let open = host.open().await.expect("open without starting");
        let summary = open.runtime.account_unread_summary().expect("summary");
        assert!(summary.is_empty());

        let root = app_data.path().join("Marmot");
        let account = AccountHome::open_with_secret_store(&root, Arc::new(secrets))
            .create_nostr_account()
            .expect("create a local account");
        let summary = open.runtime.account_unread_summary().expect("summary");
        assert_eq!(summary.len(), 1);
        assert_eq!(summary[0].account_id_hex, account.account_id_hex);
        assert_eq!(summary[0].unread_count, 0);
        assert_eq!(summary[0].unread_conversations, 0);
        assert_eq!(summary[0].attention_only_conversations, 0);
        assert!(!summary[0].has_unread);
        host.close(open).await;
    })
    .await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_closed_client_has_freed_its_root() {
    scenario(async {
        let relay = TestRelay::start().await;
        let client = Client::with_account(&relay).await;
        let root = client.app_data().join("Marmot");
        // Kept to the end: a handle that outlives the close must not hold the root.
        let spent = client.lease().clone();
        assert!(MarmotRootRuntimeLease::try_acquire(&root).is_err());
        client.owner().shut_down().await;
        assert!(root.exists());
        drop(MarmotRootRuntimeLease::try_acquire(&root).expect("the root is free"));
        assert!(spent.runtime.storage_is_closed());
    })
    .await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_dropped_client_closes_its_storage_and_deletes_its_files() {
    scenario(async {
        let relay = TestRelay::start().await;
        let client = Client::with_account(&relay).await;
        let root = client.app_data().join("Marmot");
        let spent = client.lease().clone();
        drop(client);
        assert!(spent.runtime.storage_is_closed());
        assert!(!root.exists());
    })
    .await;
}

fn account_ids(client: &Client) -> Vec<String> {
    let accounts = client.lease().runtime.accounts().managed_accounts();
    accounts
        .expect("read the accounts")
        .into_iter()
        .map(|account| account.account_id_hex)
        .collect()
}

/// What the front end would be told.
fn code(result: Result<(), marmot_app::AppError>) -> Result<(), &'static str> {
    result.map_err(|error| CommandError::from(error).code())
}

async fn unreact(
    client: &Client,
    group: &GroupId,
    target: &str,
    emoji: &str,
) -> Result<(), &'static str> {
    let lease = client.lease();
    let removed = lease
        .runtime
        .unreact_from_message_matching(client.account(), group, target, Some(emoji))
        .await;
    code(removed.map(|_| ()))
}

type Reactions = BTreeSet<(String, String)>;

fn reactions<const N: usize>(expected: [(&Client, &str); N]) -> Reactions {
    expected
        .map(|(client, emoji)| (client.account().to_owned(), emoji.to_owned()))
        .into()
}

fn reactions_of(client: &Client, group: &GroupId, target: &str) -> Reactions {
    let group = hex::encode(group.as_slice());
    let reactions = client
        .lease()
        .runtime
        .message_reactions(client.account(), &group, target);
    reactions
        .expect("read the reactions")
        .into_iter()
        .map(|reaction| (reaction.sender, reaction.emoji))
        .collect()
}
