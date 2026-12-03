// SPDX-License-Identifier: AGPL-3.0-only
// Translated from whitenoise-android/app/src/test/java/dev/ipf/whitenoise/android/core/ChatLinkTest.kt (which accounts hold
// a chat); the rest is ours.
use cgka_traits::TransportEndpoint;
use marmot_app::AccountSetupRequest;
use tauri::{
    Manager,
    test::{mock_builder, mock_context, noop_assets},
};

use super::*;
use crate::{
    commands::chats::command_tests::{TURN, relay},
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

#[test]
fn a_desktop_system_has_no_lock_and_a_silent_phone_is_not_taken_for_one() {
    assert_eq!(phone_system(), None);
    let none = capability(Err(Error::Unsupported)).expect("an answer");
    assert!(!none.available);
    // The lock must not open because the plugin failed.
    assert_eq!(capability(Err(Error::Native)), None);
    let answered = LockCapability {
        available: true,
        biometry: Biometry::FaceId,
    };
    assert_eq!(capability(Ok(answered)), Some(answered));
}

#[test]
fn what_the_native_side_sends_and_gets_is_in_camel_case() {
    let change: tauri_plugin_phone::SceneChange =
        serde_json::from_str(r#"{"phase":"background","atMs":1764675600123.5,"cover":3}"#)
            .expect("a change");
    assert_eq!(change.cover, 3);
    assert_eq!(change.phase, tauri_plugin_phone::ScenePhase::Background);
    let privacy = ScreenPrivacy {
        hide_content: true,
        ..Default::default()
    };
    assert_eq!(
        serde_json::to_value(privacy).expect("JSON"),
        serde_json::json!({ "hideContent": true, "lock": false, "locked": false })
    );
    let capability: LockCapability =
        serde_json::from_str(r#"{"available":true,"biometry":"touchId"}"#).expect("capability");
    assert_eq!(capability.biometry, Biometry::TouchId);
    for (text, access) in [
        (r#""granted""#, CameraAccess::Granted),
        (r#""notDetermined""#, CameraAccess::NotDetermined),
        (r#""denied""#, CameraAccess::Denied),
        (r#""restricted""#, CameraAccess::Restricted),
    ] {
        let parsed: CameraAccess = serde_json::from_str(text).expect("access");
        assert_eq!(parsed, access);
    }
}

#[test]
fn the_apps_theme_goes_to_the_window_and_the_phone_as_chosen() {
    assert_eq!(window_theme(ThemeChoice::System), None);
    assert_eq!(window_theme(ThemeChoice::Light), Some(tauri::Theme::Light));
    assert_eq!(window_theme(ThemeChoice::Dark), Some(tauri::Theme::Dark));
    // What the native sides read: `theme` on iOS, `dark` on Android.
    let appearance = Appearance {
        theme: ThemeChoice::Dark,
        dark: true,
    };
    assert_eq!(
        serde_json::to_value(appearance).expect("JSON"),
        serde_json::json!({ "theme": "dark", "dark": true })
    );
}

#[test]
fn the_window_takes_the_apps_theme() {
    let app = mock_builder()
        .build(mock_context(noop_assets()))
        .expect("app");
    // No window: nothing was told.
    assert!(!set_window_theme(app.handle(), ThemeChoice::Dark));
    tauri::WebviewWindowBuilder::new(&app, "main", Default::default())
        .build()
        .expect("window");
    assert!(set_window_theme(app.handle(), ThemeChoice::Dark));
    assert!(set_window_theme(app.handle(), ThemeChoice::System));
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
    let app = mock_builder()
        .manage(owner.clone())
        .build(mock_context(noop_assets()))
        .expect("build");
    let holding = |id: String| accounts_holding_chat(id, app.state());

    assert_eq!(
        holding(id.to_uppercase()).await.expect("read"),
        [accounts[0].label.clone()]
    );
    assert!(holding("ab".repeat(16)).await.expect("read").is_empty());
    assert!(holding("not hex".into()).await.is_err());

    runtime
        .sign_out(&accounts[0].label, Default::default())
        .await
        .expect("sign out");
    assert!(holding(id).await.expect("read").is_empty());
}
