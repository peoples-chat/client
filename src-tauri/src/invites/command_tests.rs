// SPDX-License-Identifier: AGPL-3.0-only
//! The invite commands, over a real runtime and a relay in this process. The path between two installations is in
//! tests/invites.rs.

use std::sync::Arc;

use cgka_traits::TransportEndpoint;
use marmot_app::AccountSetupRequest;
use tauri::{
    App, Manager,
    test::{MockRuntime, mock_builder, mock_context, noop_assets},
};

use super::*;
use crate::{
    commands::chats::command_tests::{TURN, relay},
    invites::{InviteState, store::LIFETIME_SECS},
    runtime::{
        MarmotHost, RuntimeOwner,
        testing::{self, MemorySecretStore},
    },
    scope::{AccountScope, ScopeAccount},
    subscriptions::SubscriptionRegistry,
};

struct Kit {
    _app_data: tempfile::TempDir,
    _relay: relay::TestRelay,
    _turn: tokio::sync::MutexGuard<'static, ()>,
    app: App<MockRuntime>,
    scope: Arc<AccountScope>,
    group: String,
}

impl Kit {
    async fn new() -> Self {
        let turn = TURN.lock().await;
        let relay = relay::TestRelay::start().await;
        let url = relay.url().to_owned();
        let app_data = tempfile::tempdir().expect("temporary directory");
        let host = MarmotHost::new(
            Some(app_data.path().to_owned()),
            testing::config(vec![url.clone()], MemorySecretStore::default()),
        );
        let owner = RuntimeOwner::new(host);
        owner.start().await.expect("start");
        let runtime = owner.lease().expect("lease").runtime.clone();
        let relays = vec![TransportEndpoint(url)];
        let request = AccountSetupRequest {
            default_relays: relays.clone(),
            bootstrap_relays: relays.clone(),
            inbox_relays: relays,
            publish_missing_relay_lists: true,
            publish_initial_key_package: true,
            ..Default::default()
        };
        let account = runtime
            .create_identity(request)
            .await
            .expect("account")
            .account;
        let group = runtime
            .create_group(&account.account_id_hex, "Mine", &[], None)
            .await
            .expect("group");
        let registry = SubscriptionRegistry::new(owner.subscribe());
        let session = SessionState::new(registry.clone());
        let scope = session
            .activate(
                session.request(),
                ScopeAccount {
                    account_ref: account.label,
                    account_id_hex: account.account_id_hex,
                },
            )
            .await
            .expect("activate");
        let app = mock_builder()
            .manage(owner.clone())
            .manage(session)
            .manage(registry)
            .build(mock_context(noop_assets()))
            .expect("build");
        Self {
            _app_data: app_data,
            _relay: relay,
            _turn: turn,
            app,
            scope,
            group: hex::encode(group.operation.expect("a group").as_slice()),
        }
    }

    fn scope(&self) -> U64Text {
        self.scope.id().wire()
    }

    fn npub(&self) -> String {
        super::invites::npub(&self.scope.account().account_id_hex)
    }

    async fn make(&self, for_name: Option<&str>) -> Invite {
        make_invite(
            self.scope(),
            for_name.map(str::to_owned),
            self.app.state(),
            self.app.state(),
        )
        .await
        .expect("make")
    }

    async fn list(&self) -> Vec<Invite> {
        invites(self.scope(), self.app.state(), self.app.state())
            .await
            .expect("list")
    }

    async fn turn_off(&self, token: &str) -> Result<Invite, InviteError> {
        turn_off_invite(
            self.scope(),
            token.to_owned(),
            self.app.state(),
            self.app.state(),
        )
        .await
    }

    async fn send(&self, token: &str) -> Result<bool, InviteError> {
        send_invite_token(
            self.scope(),
            self.group.clone(),
            token.to_owned(),
            self.app.state(),
            self.app.state(),
        )
        .await
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn an_invite_is_a_link_to_the_account_with_its_token_after_the_hash_and_lasts_7_days() {
    let kit = Kit::new().await;
    let invite = kit.make(Some("Emil")).await;
    assert_eq!(
        invite.link,
        format!("https://on.peoples.chat/{}#{}", kit.npub(), invite.token)
    );
    assert!(kit.npub().starts_with("npub1"));
    assert_eq!(invite.token.len(), 22);
    assert_eq!(invite.for_name.as_deref(), Some("Emil"));
    assert_eq!(invite.state, InviteState::Open);
    let lasts = invite.expires_at_ms.0 - invite.made_at_ms.0;
    assert_eq!(lasts, i64::try_from(LIFETIME_SECS * 1000).expect("fits"));
    assert_eq!(
        (invite.used_by_account_id_hex, invite.group_id_hex),
        (None, None)
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn invites_are_listed_newest_first_and_one_turned_off_stays_off() {
    let kit = Kit::new().await;
    let first = kit.make(None).await;
    let second = kit.make(Some("Dani")).await;
    let listed: Vec<String> = kit.list().await.into_iter().map(|one| one.token).collect();
    assert_eq!(listed, [second.token.clone(), first.token.clone()]);

    let off = kit.turn_off(&first.token).await.expect("turned off");
    assert_eq!(off.state, InviteState::Off);
    assert_eq!(kit.list().await[1].state, InviteState::Off);
    assert_eq!(kit.list().await[0].state, InviteState::Open);
}

#[tokio::test(flavor = "multi_thread")]
async fn turning_off_an_unknown_invite_says_so() {
    let kit = Kit::new().await;
    assert_eq!(
        kit.turn_off("AAAAAAAAAAAAAAAAAAAAAA").await,
        Err(InviteError::of(InviteErrorCode::InviteUnknown))
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn a_token_is_sent_once_per_chat_and_one_of_another_form_is_refused() {
    let kit = Kit::new().await;
    assert_eq!(
        kit.send("not a token").await,
        Err(InviteError::of(InviteErrorCode::InviteTokenInvalid))
    );
    let token = "AAAAAAAAAAAAAAAAAAAAAA";
    assert_eq!(kit.send(token).await, Ok(true));
    assert_eq!(kit.send(token).await, Ok(false), "sent before");
    assert_eq!(
        kit.send("BBBBBBBBBBBBBBBBBBBBBB").await,
        Ok(false),
        "once per chat"
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn a_closed_scope_is_refused() {
    let kit = Kit::new().await;
    let scope = kit.scope();
    kit.app.state::<SessionState>().deactivate().await;
    let refused = make_invite(scope, None, kit.app.state(), kit.app.state()).await;
    assert!(matches!(refused, Err(InviteError::Open(_))), "{refused:?}");
}
