// SPDX-License-Identifier: AGPL-3.0-only
//! A pasted key and the clipboard a core was given. The commands as the front end calls them are tested with the
//! app's (src-tauri/src/onboarding/command_tests.rs).

use super::*;
use crate::{
    api::chats::command_tests::{about, core},
    runtime::{
        AppRuntime, MarmotHost, RuntimeOwner,
        testing::{self, MemorySecretStore},
    },
};

/// A clipboard that counts its changes, as Apple's do.
#[derive(Default)]
struct Clipboard {
    held: std::sync::Mutex<(i64, Option<String>)>,
}

impl Clipboard {
    fn copy(&self, text: &str) {
        let mut held = self.held.lock().expect("lock");
        *held = (held.0 + 1, Some(text.to_owned()));
    }

    fn text(&self) -> Option<String> {
        self.held.lock().expect("lock").1.clone()
    }
}

impl crate::ports::Pasteboard for Clipboard {
    fn change_count(&self) -> i64 {
        self.held.lock().expect("lock").0
    }

    fn has_strings(&self) -> bool {
        self.held.lock().expect("lock").1.is_some()
    }

    fn clear(&self) {
        let mut held = self.held.lock().expect("lock");
        *held = (held.0 + 1, None);
    }
}

fn unopened() -> AppRuntime {
    let config = testing::config(Vec::new(), MemorySecretStore::default());
    RuntimeOwner::new(MarmotHost::new(None, config))
}

/// The private key NIP-19 gives as its example.
const NSEC: &str = "nsec1vl029mgpspedva04g90vltkh6fvh240zqtv9k0t9af8935ke9laqsnlfe5";

/// A core with a clipboard the key was just copied to, and the key pasted into the form.
fn pasted() -> (crate::Core, std::sync::Arc<Clipboard>) {
    let clipboard = std::sync::Arc::new(Clipboard::default());
    let told = std::sync::Arc::new(|_: crate::ports::CoreEvent| {});
    let core = crate::Core::builder(unopened(), about(), told)
        .pasteboard(Some(clipboard.clone()))
        .build();
    clipboard.copy(NSEC);
    key_paste_began(&core);
    key_paste_made(&core, format!(" {NSEC}\n"));
    (core, clipboard)
}

#[test]
fn a_pasted_key_is_taken_off_the_clipboard_the_core_was_given_unless_it_changed() {
    let (core, clipboard) = pasted();
    assert!(key_form_left(&core));
    assert_eq!(clipboard.text(), None);
    // Once: there is no paste any more.
    clipboard.copy(NSEC);
    assert!(!key_form_left(&core));
    assert_eq!(clipboard.text().as_deref(), Some(NSEC));

    // What the user copied after the paste is theirs.
    let (core, clipboard) = pasted();
    clipboard.copy("https://example.com/some-link");
    assert!(!key_form_left(&core));
    assert_eq!(
        clipboard.text().as_deref(),
        Some("https://example.com/some-link")
    );
}

#[tokio::test]
async fn the_sign_in_that_used_a_pasted_key_takes_it_off_the_clipboard_however_it_ended() {
    let (core, clipboard) = pasted();
    // Nothing is open, so the sign-in fails.
    assert!(begin_onboarding(&core, NSEC.to_owned()).await.is_err());
    assert_eq!(clipboard.text(), None);

    // Another key than the pasted one is not the clipboard's.
    let (core, clipboard) = pasted();
    let other = {
        use nostr::prelude::{Keys, ToBech32};
        Keys::generate().secret_key().to_bech32().expect("a key")
    };
    assert!(begin_onboarding(&core, other).await.is_err());
    assert_eq!(clipboard.text().as_deref(), Some(NSEC));
    // And the paste was used up: leaving the form clears nothing either.
    assert!(!key_form_left(&core));
}

#[test]
fn a_core_without_a_clipboard_clears_nothing() {
    let core = core(&unopened());
    key_paste_began(&core);
    key_paste_made(&core, NSEC.to_owned());
    assert!(!key_form_left(&core));
}

#[test]
fn what_stands_in_the_key_form_is_told_by_the_core() {
    let core = core(&unopened());
    let asked = |text: &str, from| classify_key_input(&core, text.to_owned(), from);
    assert_eq!(
        asked(&NSEC.to_uppercase(), KeyInputFrom::Field),
        KeyInput::PrivateKey { nsec: NSEC.into() }
    );
    assert_eq!(
        asked("bunker://abc", KeyInputFrom::Field),
        KeyInput::BunkerLink
    );
    assert_eq!(asked("hello", KeyInputFrom::Read), KeyInput::None);
}

#[test]
fn a_refused_sign_in_is_asked_first_and_goes_on_with_the_yes_to_its_own_question() {
    let unlinked = OpenError::Command(CommandError::AccountUnlinked {
        account_ref: "alice".to_owned(),
    });
    let broken = OpenError::Command(CommandError::AccountSetupRecoveryRequired);
    let (remove, recover) = (
        Some(SignInQuestion::RemoveUnlinked),
        Some(SignInQuestion::Recover),
    );
    assert_eq!(
        after_refusal(&unlinked, None),
        AfterRefusal::Ask(SignInQuestion::RemoveUnlinked)
    );
    assert_eq!(
        after_refusal(&unlinked, recover),
        AfterRefusal::Ask(SignInQuestion::RemoveUnlinked),
        "a yes to another question is none"
    );
    assert_eq!(
        after_refusal(&unlinked, remove),
        AfterRefusal::RemoveAndBegin("alice".to_owned())
    );
    assert_eq!(
        after_refusal(&broken, None),
        AfterRefusal::Ask(SignInQuestion::Recover)
    );
    assert_eq!(
        after_refusal(&broken, remove),
        AfterRefusal::Ask(SignInQuestion::Recover)
    );
    assert_eq!(after_refusal(&broken, recover), AfterRefusal::Recover);
    assert_eq!(
        after_refusal(&OpenError::SCOPE_CLOSED, recover),
        AfterRefusal::Refused
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn the_recovery_offers_a_signed_out_profile_its_key_and_removes_no_readable_or_active_one() {
    use serde_json::json;

    use crate::api::{
        accounts::sign_out,
        groups::command_tests::{Kit, code, wire},
    };

    let kit = Kit::new().await;
    let (active, other) = (kit.account().await, kit.account().await);
    kit.activate(&active).await;
    sign_out(kit.core(), other.account_ref.clone())
        .await
        .expect("signed out");
    let profiles = wire(recovery_profiles(kit.core()).await.expect("profiles"));
    assert_eq!(profiles["broken"], json!([]));
    let ready = profiles["ready"].as_array().expect("ready");
    assert_eq!(ready.len(), 1, "the signed-in one needs nothing");
    assert_eq!(
        ready[0]["account"]["accountIdHex"],
        json!(other.account_id_hex)
    );

    // Its setup can be read, so it is not removed here; the active account never is.
    let removing = |id: &str| remove_broken_profile(kit.core(), id.to_owned());
    assert_eq!(
        code(removing(&other.account_id_hex).await),
        "OnboardingActionUnavailable"
    );
    assert_eq!(code(removing(&active.account_id_hex).await), "Runtime");
    let unknown = recover_profile(kit.core(), "ab".repeat(32)).await;
    assert_eq!(code(unknown), "UnknownAccount");
    let still = wire(recovery_profiles(kit.core()).await.expect("profiles"));
    assert_eq!(still, profiles);
}

#[tokio::test(flavor = "multi_thread")]
async fn the_setup_runs_its_checks_when_a_screen_follows_it_and_after_each_command() {
    use nostr::prelude::{Keys, ToBech32};
    use serde_json::{Value, json};
    use tokio::sync::mpsc;

    use crate::api::{
        chats::command_tests::Sent,
        groups::command_tests::{Kit, wire},
        subscriptions::ack_subscription,
    };

    /// The views that come until nothing runs.
    async fn settled(core: &crate::Core, messages: &mut mpsc::UnboundedReceiver<Value>) -> Value {
        loop {
            let message = tokio::time::timeout(std::time::Duration::from_secs(60), messages.recv())
                .await
                .expect("in time")
                .expect("a message");
            assert_eq!(message["type"], json!("update"), "{message}");
            ack_subscription(
                core,
                serde_json::from_value(message["subId"].clone()).expect("an id"),
            );
            if message["data"]["running"].is_null() {
                return message["data"].clone();
            }
        }
    }
    let status = |view: &Value, step: usize| view["snapshot"]["steps"][step]["status"].clone();

    let kit = Kit::new().await;
    let core = kit.core();
    let nsec = Keys::generate().secret_key().to_bech32().expect("nsec");
    let begun = begin_onboarding(core, nsec).await.expect("begun");
    let account = begun.account.account_id_hex.clone();
    let scope = begun.scope.expect("the active account").scope_id;

    let (sent, mut messages) = mpsc::unbounded_channel();
    let opened = open_account_setup(core, scope, false, Box::new(Sent(sent)))
        .await
        .expect("opened");
    let opened = wire(opened.snapshot);
    assert_eq!(opened["running"], json!("advance"), "checking at once");
    assert_eq!(opened["connected"], json!(true));
    let view = settled(core, &mut messages).await;
    // Nothing was published for this key, and a profile is for the person to add or skip.
    assert_eq!(status(&view, 0), json!("needsInput"));
    assert_eq!(view["waitsForPerson"], json!(true));

    let skip: SetupCommand =
        serde_json::from_value(json!({ "type": "skip", "step": "profile" })).expect("skip");
    let skipped = wire(
        send_account_setup(core, account.clone(), skip)
            .await
            .expect("sent"),
    );
    assert_eq!(skipped["done"], json!(true));
    let view = &skipped["view"];
    assert_eq!(view["running"], json!(null));
    assert_eq!(status(view, 0), json!("skipped"));
    // The checks went on after it, as far as they go without the person.
    assert_eq!(status(view, 1), json!("skipped"));
    assert_eq!(status(view, 2), json!("needsInput"));
    assert_eq!(view["settled"], view["snapshot"]);

    // What the setup does not offer changes nothing, and the checks do not run after it.
    let approve: SetupCommand = serde_json::from_value(json!({
        "type": "approve", "revision": "0", "recoveryEpoch": null, "acceptsInconclusiveCheck": false
    }))
    .expect("approve");
    let refused = wire(
        send_account_setup(core, account.clone(), approve)
            .await
            .expect("sent"),
    );
    assert_eq!(refused["done"], json!(false));
    assert_eq!(refused["view"]["failure"], json!("settingsChanged"));
    assert_eq!(refused["view"]["snapshot"], view["snapshot"]);

    let cancelled = wire(
        cancel_account_setup(core, account.clone())
            .await
            .expect("cancelled"),
    );
    assert_eq!(cancelled["next"]["type"], json!("onboarding"));
    assert_eq!(cancelled["view"]["cancelled"], json!(true));
    assert_eq!(cancelled["view"]["connected"], json!(false));
    let again = wire(
        send_account_setup(core, account, SetupCommand::Advance)
            .await
            .expect("sent"),
    );
    assert_eq!(again["done"], json!(false), "nothing goes on after it");
}
