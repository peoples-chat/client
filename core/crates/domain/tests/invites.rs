// SPDX-License-Identifier: AGPL-3.0-only
// White Noise has no invitation tokens: docs/invite-protocol.md (#390, #391).
//! One-time invite links between installations of the back end over a relay on this machine: the joiner sends the
//! token, the inviter's app accepts by itself, and the token never shows. See docs/two-client-tests.md.

use std::{sync::Arc, time::Duration};

use cgka_traits::GroupId;
use marmot_app::{
    AppMessageQuery, ConversationOpenQuery, ConversationOpenTarget, DirectConversationOptions,
    NotificationTrigger, NotificationUpdate,
};
use pc_domain::{
    chats::invites::{
        self, Checked, InviteJoined, InviteStore, RecordState, Refusal, token::Token,
    },
    conversation::ConversationDiff,
};
use pc_marmot::subscriptions::{Received, SubscriptionSource};
use pc_testkit::two_clients::{Client, TestRelay, Wake, scenario, until_true};
use tokio::{sync::mpsc, task::JoinHandle};

fn hex(group: &GroupId) -> String {
    hex::encode(group.as_slice())
}

fn store(client: &Client) -> InviteStore {
    InviteStore::in_folder(client.app_data())
}

/// The inviter's app honouring tokens, as `invites::launch` runs it: what it accepts comes out of the receiver.
struct Honouring {
    task: JoinHandle<()>,
    joined: mpsc::UnboundedReceiver<InviteJoined>,
}

impl Honouring {
    fn start(client: &Client) -> Self {
        let (tell, joined) = mpsc::unbounded_channel();
        let task = tokio::spawn(invites::follow(client.owner().clone(), move |one| {
            let _ = tell.send(one);
        }));
        Self { task, joined }
    }

    async fn next(&mut self) -> InviteJoined {
        tokio::time::timeout(pc_testkit::two_clients::STAGE_DEADLINE, self.joined.recv())
            .await
            .expect("never came: the invite is accepted")
            .expect("still following")
    }
}

impl Drop for Honouring {
    fn drop(&mut self) {
        self.task.abort();
    }
}

/// What the joiner's app does with `https://on.peoples.chat/<inviter>#<token>`: starts the direct chat, or finds it, and
/// sends the token. Answers the chat and whether the token was sent now.
async fn open_link(joiner: &Client, inviter: &Client, token: &str) -> (GroupId, bool) {
    let lease = joiner.lease();
    let group = lease
        .runtime
        .start_direct_conversation_with_options(
            joiner.account(),
            inviter.account(),
            DirectConversationOptions::default(),
        )
        .await
        .expect("start the direct chat");
    let token = Token::parse(token).expect("a token");
    let sent = invites::send_token(
        &lease.runtime,
        joiner.account(),
        joiner.account(),
        &group,
        &token,
    )
    .await
    .expect("send the token");
    (group, sent)
}

/// The token messages of a chat at `client`, as MDK keeps them.
fn tokens(client: &Client, group: &GroupId) -> Vec<marmot_app::AppMessageRecord> {
    let query = AppMessageQuery {
        group_id_hex: Some(hex(group)),
        kinds: Some(vec![invites::KIND]),
        limit: None,
    };
    client
        .lease()
        .runtime
        .messages_with_query(client.account(), query)
        .expect("read the messages")
}

async fn token_arrived(client: &Client, group: &GroupId) -> String {
    let wake = Wake::default().app(client);
    until_true("the token arrives", &wake, || {
        !tokens(client, group).is_empty()
    })
    .await;
    tokens(client, group).remove(0).message_id_hex
}

async fn request_arrived(client: &Client, group: &GroupId) {
    let wake = Wake::default().app(client);
    until_true("the request arrives", &wake, || {
        client.chat(group).is_some()
    })
    .await;
}

/// The ids of the rows the app's conversation window shows.
async fn window_rows(client: &Client, group: &GroupId) -> Vec<String> {
    let lease = client.lease();
    let window = lease
        .runtime
        .open_conversation_window(
            client.account(),
            group,
            ConversationOpenQuery {
                target: ConversationOpenTarget::Latest,
                limit: 50,
            },
        )
        .await
        .expect("open the window");
    ConversationDiff::default()
        .update(window.snapshot.clone())
        .order
}

fn pending(client: &Client, group: &GroupId) -> bool {
    client.chat(group).expect("the chat").pending_confirmation
}

async fn check(client: &Client, group: &GroupId) -> Checked {
    let lease = client.lease();
    invites::check_chat(
        &lease.runtime,
        &store(client),
        client.account(),
        client.account(),
        group,
    )
    .await
}

#[tokio::test(flavor = "multi_thread")]
async fn b_opens_a_s_invite_link_and_the_chat_is_open_on_both_with_no_request_on_a() {
    scenario(async {
        let relay = TestRelay::start().await;
        let inviter = Client::with_account(&relay).await;
        let joiner = Client::with_account(&relay).await;
        let mut honouring = Honouring::start(&inviter);
        let invite = store(&inviter)
            .make(
                inviter.account(),
                Some("Emil".to_owned()),
                invites::now_secs(),
            )
            .expect("make the invite");

        let (group, sent) = open_link(&joiner, &inviter, &invite.token).await;
        assert!(sent);
        let joined = honouring.next().await;
        assert_eq!(
            joined,
            InviteJoined {
                account_id_hex: inviter.account().to_owned(),
                group_id_hex: hex(&group),
                joiner_account_id_hex: joiner.account().to_owned(),
                for_name: Some("Emil".to_owned()),
            }
        );

        // Open on both: no request on the inviter's side, and the joiner's own chat was never one.
        assert!(!pending(&inviter, &group), "no request on A");
        assert!(!pending(&joiner, &group));
        assert!(matches!(
            &store(&inviter).list(inviter.account())[0].state,
            RecordState::Used { by_account_id_hex, group_id_hex, .. }
                if by_account_id_hex == joiner.account() && group_id_hex == &hex(&group)
        ));
        joiner.send(&group, "Hello").await;
        inviter.receive(&joiner, &group, "Hello").await;
        inviter.send(&group, "Welcome").await;
        joiner.receive(&inviter, &group, "Welcome").await;

        // The token shows nowhere: not a row on either side, not the preview, not unread.
        let token_id = tokens(&inviter, &group)[0].message_id_hex.clone();
        assert!(!window_rows(&inviter, &group).await.contains(&token_id));
        assert!(!window_rows(&joiner, &group).await.contains(&token_id));
        assert_eq!(window_rows(&inviter, &group).await.len(), 2);
        let row = inviter.chat(&group).expect("the chat");
        assert_ne!(row.last_message.map(|last| last.kind), Some(invites::KIND));

        // Opening the link again opens the chat and sends nothing.
        let (again, sent) = open_link(&joiner, &inviter, &invite.token).await;
        assert_eq!((again, sent), (group.clone(), false));
        assert_eq!(tokens(&joiner, &group).len(), 1);
    })
    .await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_second_person_on_the_same_link_stays_a_request() {
    scenario(async {
        let relay = TestRelay::start().await;
        let inviter = Client::with_account(&relay).await;
        let first = Client::with_account(&relay).await;
        let second = Client::with_account(&relay).await;
        let mut honouring = Honouring::start(&inviter);
        let token = store(&inviter)
            .make(inviter.account(), None, invites::now_secs())
            .expect("make the invite")
            .token;

        let (used, _) = open_link(&first, &inviter, &token).await;
        assert_eq!(honouring.next().await.group_id_hex, hex(&used));

        let (group, sent) = open_link(&second, &inviter, &token).await;
        assert!(sent, "the joiner cannot tell");
        request_arrived(&inviter, &group).await;
        token_arrived(&inviter, &group).await;
        assert_eq!(
            check(&inviter, &group).await,
            Checked::Refused(Refusal::Used)
        );
        assert!(pending(&inviter, &group), "a request");
        assert!(
            tokio::time::timeout(Duration::from_secs(2), honouring.joined.recv())
                .await
                .is_err(),
            "nothing accepted"
        );
        assert!(pending(&inviter, &group));
    })
    .await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_turned_off_link_leads_to_a_request() {
    scenario(async {
        let relay = TestRelay::start().await;
        let inviter = Client::with_account(&relay).await;
        let joiner = Client::with_account(&relay).await;
        let now = invites::now_secs();
        let token = store(&inviter)
            .make(inviter.account(), None, now)
            .expect("make the invite")
            .token;
        store(&inviter)
            .turn_off(inviter.account(), &token, now)
            .expect("write")
            .expect("turned off");

        let (group, _) = open_link(&joiner, &inviter, &token).await;
        request_arrived(&inviter, &group).await;
        token_arrived(&inviter, &group).await;
        assert_eq!(
            check(&inviter, &group).await,
            Checked::Refused(Refusal::TurnedOff)
        );
        assert!(pending(&inviter, &group));
    })
    .await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_token_that_came_while_the_app_was_closed_counts_when_it_starts() {
    scenario(async {
        let relay = TestRelay::start().await;
        let mut inviter = Client::with_account(&relay).await;
        let joiner = Client::with_account(&relay).await;
        let token = store(&inviter)
            .make(
                inviter.account(),
                Some("Dani".to_owned()),
                invites::now_secs(),
            )
            .expect("make the invite")
            .token;

        // Nothing honours tokens yet: the request and its token are stored as they come.
        let (group, _) = open_link(&joiner, &inviter, &token).await;
        request_arrived(&inviter, &group).await;
        token_arrived(&inviter, &group).await;
        assert!(pending(&inviter, &group));

        inviter.close_and_reopen().await;
        let mut honouring = Honouring::start(&inviter);
        let joined = honouring.next().await;
        assert_eq!(
            (joined.group_id_hex, joined.for_name),
            (hex(&group), Some("Dani".to_owned()))
        );
        assert!(!pending(&inviter, &group));
    })
    .await;
}

/// docs/invite-protocol.md, section 7: MDK raises no notification for the token message, while it does for a message
/// of the same request.
#[tokio::test(flavor = "multi_thread")]
async fn the_token_message_raises_no_notification() {
    scenario(async {
        let relay = TestRelay::start().await;
        let inviter = Client::with_account(&relay).await;
        let joiner = Client::with_account(&relay).await;
        let mut notifications = inviter
            .lease()
            .runtime
            .subscribe_notifications()
            .expect("subscribe");
        let seen: Arc<std::sync::Mutex<Vec<NotificationUpdate>>> = Arc::default();
        let collecting = {
            let seen = Arc::clone(&seen);
            tokio::spawn(async move {
                while let Received::Item(update) =
                    SubscriptionSource::recv(&mut notifications).await
                {
                    seen.lock().expect("seen").push(update);
                }
            })
        };

        let (group, _) = open_link(&joiner, &inviter, "AAAAAAAAAAAAAAAAAAAAAA").await;
        let token_id = token_arrived(&inviter, &group).await;
        joiner.send(&group, "Hello").await;
        let hello = inviter.receive(&joiner, &group, "Hello").await;
        until_true(
            "the message notifies",
            &Wake::default().app(&inviter),
            || {
                seen.lock()
                    .expect("seen")
                    .iter()
                    .any(|update| update.message_id_hex.as_deref() == Some(hello.as_str()))
            },
        )
        .await;
        collecting.abort();
        let seen = seen.lock().expect("seen");
        assert!(
            !seen
                .iter()
                .any(|update| update.message_id_hex.as_deref() == Some(token_id.as_str())),
            "no notification of the token"
        );
        let messages = seen
            .iter()
            .filter(|update| update.trigger == NotificationTrigger::NewMessage)
            .count();
        assert_eq!(messages, 1, "only Hello");
    })
    .await;
}
