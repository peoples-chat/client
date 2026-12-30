// SPDX-License-Identifier: AGPL-3.0-only
// Translated from whitenoise-android/app/src/test/java/dev/ipf/whitenoise/android/core/ChatLinkTest.kt (which accounts hold
// a chat); the rest is ours.
//! Which accounts hold a chat, over a real runtime. The commands that ask the system are tested with a scripted one in
//! the core (core/crates/domain/src/api/phone.rs), and what the app's own system answers beside it: plugins/phone.rs.
use cgka_traits::TransportEndpoint;
use marmot_app::AccountSetupRequest;

use super::*;
use crate::{
    api::chats::command_tests::{TURN, core, relay},
    runtime::{
        MarmotHost, RuntimeOwner,
        testing::{self, MemorySecretStore},
    },
};

fn setup(url: &str) -> AccountSetupRequest {
    let relays = vec![TransportEndpoint::from(url)];
    AccountSetupRequest {
        default_relays: relays.clone(),
        bootstrap_relays: relays.clone(),
        inbox_relays: relays,
        publish_missing_relay_lists: true,
        publish_initial_key_package: true,
        ..Default::default()
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn the_accounts_that_have_a_chat_are_the_signed_in_ones_with_it() {
    let _turn = TURN.lock().await;
    let relay = relay::TestRelay::start().await;
    let url = relay.url().to_owned();
    let app_data = tempfile::tempdir().expect("temporary directory");
    let owner = RuntimeOwner::new(MarmotHost::new(
        Some(app_data.path().to_owned()),
        testing::config(vec![url.clone()], MemorySecretStore::default()),
    ));
    owner.start().await.expect("start");
    let runtime = owner.lease().expect("lease").runtime.clone();
    let mut accounts = Vec::new();
    for _ in 0..2 {
        let created = runtime.create_identity(setup(&url)).await;
        accounts.push(created.expect("create an account").account);
    }
    let group = runtime
        .create_group(&accounts[0].account_id_hex, "Club", &[], None)
        .await
        .expect("create a group");
    let id = hex::encode(group.operation.expect("a group").as_slice());
    let core = core(&owner);
    let holding = |id: String| accounts_holding_chat(&core, id);

    assert_eq!(
        holding(id.to_uppercase()).await.expect("read"),
        [accounts[0].label.clone()]
    );
    assert!(holding("ab".repeat(16)).await.expect("read").is_empty());
    assert!(holding("not hex".into()).await.is_err());

    // A link to the chat opens it in the account that has it, whichever is the active one.
    let leads =
        |active: Option<&str>| chat_link_destination(&core, id.clone(), active.map(str::to_owned));
    let open = ChatDestination::Open {
        account_ref: accounts[0].label.clone(),
    };
    assert_eq!(leads(Some(&accounts[1].label)).await.expect("read"), open);
    assert_eq!(leads(None).await.expect("read"), open);
    assert_eq!(
        chat_link_destination(&core, "ab".repeat(16), None)
            .await
            .expect("read"),
        ChatDestination::NotFound
    );
    assert!(matches!(
        resolve_link(&core, format!("marmot://chat/{id}")),
        ResolvedLink::Chat { group_id_hex } if group_id_hex == id
    ));

    runtime
        .sign_out(&accounts[0].label, Default::default())
        .await
        .expect("sign out");
    assert!(holding(id).await.expect("read").is_empty());
}
