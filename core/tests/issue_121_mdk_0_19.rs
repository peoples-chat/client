//! MDK 0.19 (#121): a chat the core starts no longer requires the agent text stream component
//! (`0x8006`), which Marmot retired on 21 November 2026. MDK 0.18 put it into every chat it
//! founded, for good.
//!
//! The other person is a plain MDK app, as White Noise is. It reads the chat's state as every
//! member holds it.

mod support;

use std::time::Duration;

use marmot_account::AccountHome;
use marmot_app::{
    AccountSetupReadiness, AccountSetupRequest, AppError, AppGroupRecord, MarmotApp,
    MarmotAppConfig, MarmotAppRuntime, UserProfileMetadata,
};
use peoples_chat_core::Messaging;
use support::{TestRelay, WAIT, options, use_mock_keychain};

/// The retired agent text stream component, `marmot.group.agent-text-stream.quic.v1`.
const AGENT_TEXT_STREAM: u16 = 0x8006;
/// The group profile component, which every Marmot chat requires.
const GROUP_PROFILE: u16 = 0x8001;

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn issue_121_a_chat_the_core_starts_does_not_require_the_agent_text_stream() {
    let _turn = support::take_turn().await;
    let relay = TestRelay::start().await;
    let data = tempfile::tempdir().unwrap();
    use_mock_keychain();
    let ada = Messaging::open(options(
        data.path(),
        &relay.url(),
        "chat.peoples.client.test-121-ada",
    ))
    .await
    .unwrap();
    let account = ada.create_account("Ada Lund").await.unwrap();
    ada.wait_until_published(&account, WAIT).await.unwrap();
    let ada_hex = account.public_key_hex;

    let bea_data = tempfile::tempdir().unwrap();
    let bea_home =
        AccountHome::open_with_keychain(bea_data.path(), "chat.peoples.client.test-121-bea")
            .unwrap();
    let bea_app = MarmotApp::try_with_relays_and_account_home_and_config(
        bea_data.path(),
        vec![relay.url()],
        bea_home,
        MarmotAppConfig::default().with_allow_loopback_relay_endpoints(true),
    )
    .unwrap();
    let bea = bea_app.runtime();
    bea.start().await.unwrap();
    let bea_hex = create_published_account(&bea, &relay.url(), "Bea Holm").await;

    let chat_id = ada
        .start_direct_chat(&ada_hex, &bea_hex, &[])
        .await
        .unwrap();
    let record = accept(&bea, &bea_hex, &chat_id).await;
    let group_id = cgka_traits::GroupId::new(hex::decode(&chat_id).unwrap());
    let state = bea.group_mls_state(&bea_hex, &group_id).await.unwrap();

    assert!(
        state.required_app_components.contains(&GROUP_PROFILE),
        "the chat's required components weren't read: {:?}",
        state.required_app_components
    );
    assert!(
        !state.required_app_components.contains(&AGENT_TEXT_STREAM),
        "the chat requires the retired agent text stream: {:?}",
        state.required_app_components
    );
    assert!(
        record
            .unknown_components
            .iter()
            .all(|component| component.component_id != AGENT_TEXT_STREAM),
        "the chat carries the retired agent text stream: {:?}",
        record
            .unknown_components
            .iter()
            .map(|component| &component.component)
            .collect::<Vec<_>>()
    );

    // The chat works: Bea's message reaches Ada.
    bea.submit_text(
        &bea_hex,
        &group_id,
        "Hej Ada".to_owned(),
        "121-1".to_owned(),
    )
    .await
    .unwrap();
    support::until("Bea's message", || {
        ada.chat_messages(&ada_hex, &chat_id)
            .unwrap()
            .into_iter()
            .find(|message| message.text == "Hej Ada")
    })
    .await;

    bea.shutdown_and_close().await.unwrap();
    ada.close().await.unwrap();
}

async fn create_published_account(runtime: &MarmotAppRuntime, relay: &str, name: &str) -> String {
    let relays = vec![cgka_traits::TransportEndpoint(relay.to_owned())];
    let request = AccountSetupRequest {
        default_relays: relays.clone(),
        bootstrap_relays: relays,
        publish_missing_relay_lists: true,
        publish_initial_key_package: true,
        ..Default::default()
    };
    let profile = UserProfileMetadata {
        name: Some(name.to_owned()),
        ..Default::default()
    };
    let account_hex = runtime
        .create_identity_local_ready_with_initial_profile(request, profile)
        .await
        .unwrap()
        .account
        .account_id_hex;
    let deadline = tokio::time::Instant::now() + WAIT;
    while runtime.account_setup_readiness(&account_hex).unwrap()
        != AccountSetupReadiness::NetworkReady
    {
        assert!(tokio::time::Instant::now() < deadline, "not published");
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    account_hex
}

/// Accepts the invitation to `chat_id` once it has arrived, and returns the chat's state.
async fn accept(runtime: &MarmotAppRuntime, account_hex: &str, chat_id: &str) -> AppGroupRecord {
    let group_id = cgka_traits::GroupId::new(hex::decode(chat_id).unwrap());
    let deadline = tokio::time::Instant::now() + WAIT;
    loop {
        match runtime.accept_group_invite(account_hex, &group_id).await {
            Ok(record) => return record,
            Err(AppError::AccountWorkerBusy | AppError::UnknownGroup(_))
                if tokio::time::Instant::now() < deadline =>
            {
                tokio::time::sleep(Duration::from_millis(50)).await;
            }
            Err(error) => panic!("couldn't accept the invitation: {error}"),
        }
    }
}
