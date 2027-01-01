// SPDX-License-Identifier: AGPL-3.0-only
// After White Noise: whitenoise-android/app/src/test/java/dev/ipf/whitenoise/android/ui/onboarding/remotesigner/
// RemoteSignerPairingTest.kt and RemoteSignerPresentationTest.kt
//! The pairing flow with MDK's steps scripted.

use std::{
    collections::HashMap,
    sync::{Arc, Mutex, MutexGuard, PoisonError},
    time::Duration,
};

use async_trait::async_trait;
use tokio::sync::watch;

use super::{
    GrantGroup, PairedAccount, PairingChanges, PairingCommand, PairingFailure, PairingFlow,
    PairingLinkError, PairingMethod, PairingStep, PairingSteps, PairingView, grants_by_group,
};
use crate::{
    accounts::SecretText,
    error::{CommandError, Nip46Error},
    ipc::U64Text,
    nip46::{
        Nip46Approval, Nip46Permissions, Nip46State, Nip46Status, RemoteSignerMethod,
        RemoteSignerPairing, approval_host,
    },
    subscriptions::OpenError,
};

const SIGNER: &str = "abababababababababababababababababababababababababababababababab";
const LINK: &str = "bunker://key?relay=wss://relay.example&secret=s";

fn permissions() -> Nip46Permissions {
    Nip46Permissions {
        version: 1,
        grants: [
            "sign_event:450",
            "sign_event:30443",
            "sign_event:13",
            "nip44_encrypt",
            "nip44_decrypt",
        ]
        .map(str::to_owned)
        .to_vec(),
    }
}

fn nip46(reason: Nip46Error) -> CommandError {
    CommandError::Nip46 { reason }
}

#[derive(Clone)]
struct Hold {
    reached: watch::Sender<bool>,
    open: watch::Sender<bool>,
}

impl Hold {
    async fn reached(&self) {
        let _ = self.reached.subscribe().wait_for(|it| *it).await;
    }

    fn release(&self) {
        self.open.send_replace(true);
    }
}

#[derive(Default)]
struct World {
    next: u32,
    calls: Vec<(&'static str, String)>,
    failures: HashMap<&'static str, (u32, CommandError)>,
    holds: HashMap<&'static str, Hold>,
    /// The signer's page, while it asks for a check.
    approval: Option<String>,
    requests: u32,
}

/// MDK as a script.
#[derive(Default)]
struct Script(Mutex<World>);

impl Script {
    fn world(&self) -> MutexGuard<'_, World> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn args(&self, name: &str) -> Vec<String> {
        let world = self.world();
        world
            .calls
            .iter()
            .filter(|(it, _)| *it == name)
            .map(|(_, args)| args.clone())
            .collect()
    }

    fn fail(&self, name: &'static str, times: u32, error: CommandError) {
        self.world().failures.insert(name, (times, error));
    }

    fn hold(&self, name: &'static str) -> Hold {
        let hold = Hold {
            reached: watch::Sender::new(false),
            open: watch::Sender::new(false),
        };
        self.world().holds.insert(name, hold.clone());
        hold
    }

    fn ask_approval(&self, url: &str) {
        let mut world = self.world();
        world.approval = Some(url.to_owned());
        world.requests += 1;
    }

    async fn step<T>(
        &self,
        name: &'static str,
        args: String,
        work: impl FnOnce(&mut World) -> T,
    ) -> Result<T, OpenError> {
        let hold = {
            let mut world = self.world();
            world.calls.push((name, args));
            world.holds.get(name).cloned()
        };
        if let Some(hold) = hold {
            hold.reached.send_replace(true);
            let _ = hold.open.subscribe().wait_for(|it| *it).await;
        }
        let mut world = self.world();
        if let Some((times, error)) = world.failures.get_mut(name).filter(|(times, _)| *times > 0) {
            *times -= 1;
            return Err(error.clone().into());
        }
        Ok(work(&mut world))
    }
}

#[async_trait]
impl PairingSteps for Script {
    async fn start(&self, method: RemoteSignerMethod) -> Result<RemoteSignerPairing, OpenError> {
        let args = match method {
            RemoteSignerMethod::BunkerLink { link } => link,
            RemoteSignerMethod::ConnectionCode => "code".to_owned(),
        };
        self.step("start", args, |world| {
            world.next += 1;
            RemoteSignerPairing {
                pairing_id: world.next,
                permissions: permissions(),
            }
        })
        .await
    }

    async fn approve(
        &self,
        pairing_id: u32,
        permissions: Nip46Permissions,
    ) -> Result<(), OpenError> {
        self.step(
            "approve",
            format!("{pairing_id} {}", permissions.grants.join(",")),
            |_| (),
        )
        .await
    }

    async fn offer(&self, pairing_id: u32) -> Result<SecretText, OpenError> {
        self.step("offer", pairing_id.to_string(), |_| {
            SecretText::new("nostrconnect://offer")
        })
        .await
    }

    async fn connect(&self, pairing_id: u32) -> Result<String, OpenError> {
        self.step("connect", pairing_id.to_string(), |_| SIGNER.to_owned())
            .await
    }

    async fn status(&self, _pairing_id: u32) -> Result<Nip46Status, OpenError> {
        let world = self.world();
        let approval = world.approval.as_ref().map(|url| Nip46Approval {
            host: approval_host(url),
            url: url.clone(),
            request_id: format!("request-{}", world.requests),
        });
        Ok(Nip46Status {
            state: if approval.is_some() {
                Nip46State::Approval
            } else {
                Nip46State::Connecting
            },
            last_error: None,
            approval,
            generation: U64Text(1),
        })
    }

    async fn complete_approval(&self, pairing_id: u32, request_id: String) {
        let mut world = self.world();
        world
            .calls
            .push(("complete_approval", format!("{pairing_id} {request_id}")));
        world.approval = None;
    }

    fn cancel(&self, pairing_id: u32) {
        self.world().calls.push(("cancel", pairing_id.to_string()));
    }

    async fn finish(
        &self,
        pairing_id: u32,
        repair: Option<&PairedAccount>,
    ) -> Result<PairedAccount, OpenError> {
        let args = format!(
            "{pairing_id} {}",
            repair.map_or("sign-in", |it| it.account_ref.as_str())
        );
        self.step("finish", args, |_| PairedAccount {
            account_ref: repair.map_or_else(|| "signer".to_owned(), |it| it.account_ref.clone()),
            account_id_hex: SIGNER.to_owned(),
        })
        .await
    }
}

struct Setup {
    flow: Arc<PairingFlow>,
    script: Arc<Script>,
    id: u64,
}

fn set_up(repair: Option<PairedAccount>, link: Option<&str>) -> Setup {
    let (flow, script) = (
        Arc::new(PairingFlow::default()),
        Arc::new(Script::default()),
    );
    let id = flow.begin(&script, repair, link.map(str::to_owned));
    Setup { flow, script, id }
}

impl Setup {
    async fn send(&self, command: PairingCommand) -> bool {
        self.flow.send(&self.script, command).await.handled
    }

    fn step(&self) -> PairingStep {
        self.flow.view().step
    }

    async fn until(&self, done: impl Fn(&PairingView) -> bool) -> PairingView {
        let (_, mut changes) = self.flow.follow();
        let waited =
            tokio::time::timeout(Duration::from_secs(60), changes.wait_for(|view| done(view)))
                .await;
        let view = self.flow.view();
        assert!(waited.is_ok(), "the flow stayed at {:?}", kind(&view.step));
        view
    }

    async fn until_kind(&self, wanted: &str) -> PairingView {
        self.until(|view| kind(&view.step) == wanted).await
    }

    /// Up to the review of a bunker link.
    async fn reviewing(self) -> Self {
        self.send(PairingCommand::Choose {
            method: PairingMethod::BunkerLink,
        })
        .await;
        self.send(PairingCommand::SubmitLink {
            link: format!("  {LINK}  "),
        })
        .await;
        self.until_kind("review").await;
        self
    }
}

fn kind(step: &PairingStep) -> &'static str {
    match step {
        PairingStep::Choose => "choose",
        PairingStep::EnterLink => "enterLink",
        PairingStep::Review { .. } => "review",
        PairingStep::Connecting => "connecting",
        PairingStep::Waiting { .. } => "waiting",
        PairingStep::Approval { .. } => "approval",
        PairingStep::SigningIn => "signingIn",
        PairingStep::Done { .. } => "done",
        PairingStep::Failed { .. } => "failed",
    }
}

fn failure(step: &PairingStep) -> Option<PairingFailure> {
    match step {
        PairingStep::Failed { failure, .. } => Some(*failure),
        _ => None,
    }
}

#[tokio::test(start_paused = true)]
async fn the_method_is_chosen_before_anything_starts_and_a_connection_code_starts_at_once() {
    let setup = set_up(None, None);
    assert!(setup.step() == PairingStep::Choose);
    setup
        .send(PairingCommand::Choose {
            method: PairingMethod::BunkerLink,
        })
        .await;
    assert!(setup.step() == PairingStep::EnterLink);
    assert!(setup.script.args("start").is_empty());
    assert!(setup.send(PairingCommand::Back).await);
    setup
        .send(PairingCommand::Choose {
            method: PairingMethod::ConnectionCode,
        })
        .await;
    setup.until_kind("review").await;
    assert_eq!(setup.script.args("start"), ["code"]);
}

#[tokio::test(start_paused = true)]
async fn the_link_must_be_a_bunker_link_and_editing_clears_what_was_wrong() {
    let setup = set_up(None, None);
    setup
        .send(PairingCommand::Choose {
            method: PairingMethod::BunkerLink,
        })
        .await;
    setup
        .send(PairingCommand::SubmitLink {
            link: "nostrconnect://abc".to_owned(),
        })
        .await;
    let view = setup.flow.view();
    assert_eq!(view.link_error, Some(PairingLinkError::NotBunkerLink));
    assert!(view.step == PairingStep::EnterLink);
    setup.send(PairingCommand::LinkEdited).await;
    assert_eq!(setup.flow.view().link_error, None);
    tokio::task::yield_now().await;
    assert!(setup.script.args("start").is_empty());
}

#[tokio::test(start_paused = true)]
async fn a_link_mdk_cannot_use_says_so_under_the_field() {
    let (flow, script) = (
        Arc::new(PairingFlow::default()),
        Arc::new(Script::default()),
    );
    script.fail("start", 1, nip46(Nip46Error::Invalid));
    let setup = Setup {
        id: flow.begin(&script, None, Some(LINK.to_owned())),
        flow,
        script,
    };
    let view = setup.until(|view| view.link_error.is_some()).await;
    assert_eq!(view.link_error, Some(PairingLinkError::Invalid));
    assert!(view.step == PairingStep::EnterLink);
}

#[tokio::test(start_paused = true)]
async fn a_link_from_the_key_field_goes_straight_to_the_review_trimmed() {
    let setup = set_up(None, Some(&format!(" {LINK} ")));
    let view = setup.until_kind("review").await;
    assert_eq!(setup.script.args("start"), [LINK]);
    assert_eq!(view.method, Some(PairingMethod::BunkerLink));
}

#[tokio::test(start_paused = true)]
async fn the_link_is_emptied_when_going_back_from_its_field() {
    let setup = set_up(None, None);
    setup
        .send(PairingCommand::Choose {
            method: PairingMethod::BunkerLink,
        })
        .await;
    let field = setup.flow.view().link_field;
    assert!(setup.send(PairingCommand::Back).await);
    let view = setup.flow.view();
    assert!(view.step == PairingStep::Choose);
    assert_ne!(view.link_field, field);
    assert!(!setup.send(PairingCommand::Back).await);
}

#[tokio::test(start_paused = true)]
async fn the_review_shows_mdks_exact_grants_approves_them_and_signs_in() {
    let setup = set_up(None, None).reviewing().await;
    let PairingStep::Review { review } = setup.step() else {
        panic!("not the review");
    };
    assert_eq!(review.permissions, permissions());
    assert_eq!(review.groups, grants_by_group(&permissions().grants));
    let field = setup.flow.view().link_field;
    setup.send(PairingCommand::Approve).await;
    let view = setup.until_kind("done").await;
    assert_eq!(
        setup.script.args("approve"),
        [format!("1 {}", permissions().grants.join(","))]
    );
    assert_eq!(setup.script.args("finish"), ["1 sign-in"]);
    let PairingStep::Done { account } = view.step else {
        unreachable!()
    };
    assert_eq!(account.account_id_hex, SIGNER);
    // The page keeps the link until the flow closes, to clear it from the clipboard.
    assert_eq!(view.link_field, field);
    assert!(setup.script.args("cancel").is_empty());
}

#[tokio::test(start_paused = true)]
async fn going_back_from_the_review_ends_the_pairing_and_returns_to_the_link() {
    let setup = set_up(None, None).reviewing().await;
    let field = setup.flow.view().link_field;
    assert!(setup.send(PairingCommand::Back).await);
    let view = setup.flow.view();
    assert!(view.step == PairingStep::EnterLink);
    // The field keeps what was put in it, to correct.
    assert_eq!(view.link_field, field);
    assert_eq!(setup.script.args("cancel"), ["1"]);
}

#[tokio::test(start_paused = true)]
async fn the_review_comes_back_when_the_grants_changed() {
    let setup = set_up(None, None).reviewing().await;
    setup
        .script
        .fail("connect", 1, nip46(Nip46Error::PermissionApprovalRequired));
    setup.send(PairingCommand::Approve).await;
    setup
        .until(|_| !setup.script.args("connect").is_empty())
        .await;
    setup.until_kind("review").await;
}

#[tokio::test(start_paused = true)]
async fn the_connection_code_is_shown_while_mdk_listens_and_the_signers_account_signs_in() {
    let setup = set_up(None, None);
    let gate = setup.script.hold("connect");
    setup
        .send(PairingCommand::Choose {
            method: PairingMethod::ConnectionCode,
        })
        .await;
    setup.until_kind("review").await;
    setup.send(PairingCommand::Approve).await;
    gate.reached().await;
    let PairingStep::Waiting { offer } = setup.step() else {
        panic!("no code");
    };
    assert!(offer.0.starts_with("nostrconnect://"));
    gate.release();
    setup.until_kind("done").await;
    assert_eq!(setup.script.args("finish"), ["1 sign-in"]);
}

#[tokio::test(start_paused = true)]
async fn a_connection_code_that_could_not_start_fails_as_unreachable_and_tries_again() {
    let setup = set_up(None, None);
    setup
        .script
        .fail("start", 1, nip46(Nip46Error::Unavailable));
    setup
        .send(PairingCommand::Choose {
            method: PairingMethod::ConnectionCode,
        })
        .await;
    let view = setup.until_kind("failed").await;
    assert_eq!(failure(&view.step), Some(PairingFailure::Unreachable));
    setup.send(PairingCommand::Retry).await;
    setup.until_kind("review").await;
    assert_eq!(setup.script.args("start").len(), 2);
}

#[tokio::test(start_paused = true)]
async fn a_browser_check_is_shown_with_its_host_acknowledged_once_and_not_shown_again() {
    let setup = set_up(None, None).reviewing().await;
    let gate = setup.script.hold("connect");
    setup.send(PairingCommand::Approve).await;
    gate.reached().await;
    setup
        .script
        .ask_approval("https://signer.example/approve?token=t");
    let view = setup.until_kind("approval").await;
    assert!(
        view.step
            == PairingStep::Approval {
                url: "https://signer.example/approve?token=t".to_owned(),
                host: "signer.example".to_owned(),
                request_id: "request-1".to_owned(),
            }
    );
    setup.send(PairingCommand::ApprovalFinished).await;
    assert!(setup.step() == PairingStep::Connecting);
    assert_eq!(setup.script.args("complete_approval"), ["1 request-1"]);
    // The same request again: it was acknowledged, and is not shown again.
    {
        let mut world = setup.script.world();
        world.approval = Some("https://signer.example/approve?token=t".to_owned());
    }
    tokio::time::sleep(Duration::from_secs(2)).await;
    assert!(setup.step() == PairingStep::Connecting);
    gate.release();
    setup.until_kind("done").await;
}

#[tokio::test(start_paused = true)]
async fn a_browser_check_that_went_away_returns_to_the_code() {
    let setup = set_up(None, None);
    let gate = setup.script.hold("connect");
    setup
        .send(PairingCommand::Choose {
            method: PairingMethod::ConnectionCode,
        })
        .await;
    setup.until_kind("review").await;
    setup.send(PairingCommand::Approve).await;
    gate.reached().await;
    setup.script.ask_approval("https://signer.example/approve");
    setup.until_kind("approval").await;
    setup.script.world().approval = None;
    setup.until_kind("waiting").await;
    gate.release();
    setup.until_kind("done").await;
}

#[tokio::test(start_paused = true)]
async fn a_browser_check_on_a_page_that_is_not_https_ends_the_pairing_as_unsupported() {
    let setup = set_up(None, None).reviewing().await;
    let gate = setup.script.hold("connect");
    setup.send(PairingCommand::Approve).await;
    gate.reached().await;
    setup.script.ask_approval("http://signer.example/approve");
    let view = setup.until_kind("failed").await;
    assert!(
        view.step
            == PairingStep::Failed {
                failure: PairingFailure::Unsupported,
                starts_over: true
            }
    );
    assert_eq!(setup.script.args("cancel"), ["1"]);
    gate.release();
    // Start over: back to the link.
    setup.send(PairingCommand::Retry).await;
    assert!(setup.step() == PairingStep::EnterLink);
}

#[tokio::test(start_paused = true)]
async fn a_failure_is_tried_again_on_the_same_pairing() {
    let setup = set_up(None, None).reviewing().await;
    setup.script.fail("connect", 1, nip46(Nip46Error::Timeout));
    setup.send(PairingCommand::Approve).await;
    let view = setup.until_kind("failed").await;
    assert!(
        view.step
            == PairingStep::Failed {
                failure: PairingFailure::TimedOut,
                starts_over: false
            }
    );
    setup.send(PairingCommand::Retry).await;
    setup.until_kind("done").await;
    assert_eq!(setup.script.args("start").len(), 1);
    assert_eq!(setup.script.args("connect").len(), 2);
}

#[tokio::test(start_paused = true)]
async fn a_failure_that_was_a_cancel_steps_back_to_the_choice() {
    let setup = set_up(None, None).reviewing().await;
    setup
        .script
        .fail("connect", 1, nip46(Nip46Error::Cancelled));
    setup.send(PairingCommand::Approve).await;
    setup
        .until(|_| !setup.script.args("connect").is_empty())
        .await;
    setup.until_kind("choose").await;
}

#[tokio::test(start_paused = true)]
async fn a_failed_sign_in_asks_the_signer_for_a_new_link_as_the_old_one_is_spent() {
    let setup = set_up(None, None).reviewing().await;
    setup
        .script
        .fail("finish", 1, CommandError::ConsentRequired);
    setup.send(PairingCommand::Approve).await;
    let view = setup.until_kind("failed").await;
    assert_eq!(failure(&view.step), Some(PairingFailure::SignInFailed));
    assert_eq!(setup.script.args("cancel"), ["1"]);
    setup.send(PairingCommand::Retry).await;
    let after = setup.flow.view();
    assert!(after.step == PairingStep::EnterLink);
    assert_ne!(after.link_field, view.link_field);
}

#[tokio::test(start_paused = true)]
async fn a_signer_for_another_account_is_refused_when_pairing_again_and_starts_over() {
    let other = PairedAccount {
        account_ref: "other".to_owned(),
        account_id_hex: "cd".repeat(32),
    };
    let setup = set_up(Some(other), None).reviewing().await;
    setup.send(PairingCommand::Approve).await;
    let view = setup.until_kind("failed").await;
    assert!(
        view.step
            == PairingStep::Failed {
                failure: PairingFailure::WrongAccount,
                starts_over: true
            }
    );
    assert!(setup.script.args("finish").is_empty());
    setup.send(PairingCommand::Retry).await;
    assert!(setup.step() == PairingStep::EnterLink);
}

#[tokio::test(start_paused = true)]
async fn pairing_again_gives_the_pairing_to_the_account() {
    let same = PairedAccount {
        account_ref: "mine".to_owned(),
        account_id_hex: SIGNER.to_uppercase(),
    };
    let setup = set_up(Some(same), None).reviewing().await;
    setup.send(PairingCommand::Approve).await;
    setup.until_kind("done").await;
    assert_eq!(setup.script.args("finish"), ["1 mine"]);
}

#[test]
fn mdks_reasons_map_as_white_noise_does() {
    let of = |error: CommandError| PairingFailure::of(&error.into());
    assert_eq!(of(nip46(Nip46Error::Cancelled)), None);
    assert_eq!(
        of(nip46(Nip46Error::Rejected)),
        Some(PairingFailure::Declined)
    );
    assert_eq!(
        of(nip46(Nip46Error::Timeout)),
        Some(PairingFailure::TimedOut)
    );
    assert_eq!(
        of(nip46(Nip46Error::Storage)),
        Some(PairingFailure::NotSaved)
    );
    assert_eq!(
        of(nip46(Nip46Error::Mismatch)),
        Some(PairingFailure::WrongAccount)
    );
    for reason in [
        Nip46Error::Unsupported,
        Nip46Error::Invalid,
        Nip46Error::ProxyConfig,
    ] {
        assert_eq!(of(nip46(reason)), Some(PairingFailure::Unsupported));
    }
    assert_eq!(
        of(nip46(Nip46Error::LoggedOut)),
        Some(PairingFailure::Ended)
    );
    assert_eq!(
        of(nip46(Nip46Error::PermissionApprovalRequired)),
        Some(PairingFailure::PermissionsChanged)
    );
    for reason in [
        Nip46Error::Unavailable,
        Nip46Error::RelayPublish,
        Nip46Error::Busy,
        Nip46Error::Disconnected,
        Nip46Error::RequestNotFound,
    ] {
        assert_eq!(of(nip46(reason)), Some(PairingFailure::Unreachable));
    }
    assert_eq!(
        of(CommandError::AccountUnlinked {
            account_ref: "a".to_owned()
        }),
        Some(PairingFailure::Unlinked)
    );
    assert_eq!(
        of(CommandError::ExternalSignerRejected),
        Some(PairingFailure::Declined)
    );
    assert_eq!(
        of(CommandError::ExternalSignerMismatch),
        Some(PairingFailure::WrongAccount)
    );
    assert_eq!(
        of(CommandError::ConsentRequired),
        Some(PairingFailure::SignInFailed)
    );
    let over = [
        PairingFailure::Unlinked,
        PairingFailure::WrongAccount,
        PairingFailure::Unsupported,
        PairingFailure::Ended,
    ];
    assert!(over.iter().all(|failure| failure.starts_over()));
    let again = [
        PairingFailure::Declined,
        PairingFailure::TimedOut,
        PairingFailure::Unreachable,
        PairingFailure::NotSaved,
        PairingFailure::SignInFailed,
    ];
    assert!(!again.iter().any(|failure| failure.starts_over()));
}

#[tokio::test(start_paused = true)]
async fn leaving_ends_the_pairing_under_way() {
    let setup = set_up(None, None).reviewing().await;
    setup.flow.close(setup.script.as_ref(), setup.id);
    assert_eq!(setup.script.args("cancel"), ["1"]);
}

#[tokio::test(start_paused = true)]
async fn leaving_waits_while_signing_in_and_a_sign_in_under_way_finishes_on_its_own() {
    let setup = set_up(None, None).reviewing().await;
    let gate = setup.script.hold("finish");
    setup.send(PairingCommand::Approve).await;
    setup.until_kind("signingIn").await;
    assert!(setup.send(PairingCommand::Back).await);
    assert!(setup.step() == PairingStep::SigningIn);
    setup.flow.close(setup.script.as_ref(), setup.id);
    gate.release();
    setup.until_kind("done").await;
    assert_eq!(setup.script.args("finish").len(), 1);
    assert!(setup.script.args("cancel").is_empty());
}

#[tokio::test(start_paused = true)]
async fn closing_an_earlier_flow_changes_nothing() {
    let setup = set_up(None, None);
    let second = setup.flow.begin(&setup.script, None, None);
    assert_ne!(second, setup.id);
    setup.flow.close(setup.script.as_ref(), setup.id);
    setup
        .send(PairingCommand::Choose {
            method: PairingMethod::ConnectionCode,
        })
        .await;
    setup.until_kind("review").await;
    // The page that follows it lets go: it is closed, and its pairing ends.
    let (_, changes) = setup.flow.follow();
    let (flow, script) = (Arc::clone(&setup.flow), Arc::clone(&setup.script));
    drop(PairingChanges::new(changes, move || {
        flow.close(script.as_ref(), second)
    }));
    assert_eq!(setup.script.args("cancel"), ["1"]);
}

#[tokio::test(start_paused = true)]
async fn a_new_flow_ends_the_pairing_of_the_one_before() {
    let setup = set_up(None, None).reviewing().await;
    setup.flow.begin(&setup.script, None, None);
    assert_eq!(setup.script.args("cancel"), ["1"]);
    assert!(setup.step() == PairingStep::Choose);
}

#[test]
fn the_grants_are_grouped_in_mdks_order_an_unknown_one_kept_under_other() {
    let mut grants = permissions().grants;
    grants.extend(
        [
            "sign_event:0",
            "sign_event:3",
            "sign_event:10000",
            "sign_event:10002",
            "sign_event:10050",
            "sign_event:22242",
            "sign_event:24242",
            "sign_event:451",
            "sign_event:30078",
            "sign_event:5",
            "sign_event:9999",
        ]
        .map(str::to_owned),
    );
    let groups = grants_by_group(&grants);
    let order: Vec<GrantGroup> = groups.iter().map(|it| it.group).collect();
    assert_eq!(
        order,
        [
            GrantGroup::Messages,
            GrantGroup::Profile,
            GrantGroup::Access,
            GrantGroup::Backup,
            GrantGroup::Other
        ]
    );
    let known = groups
        .iter()
        .flat_map(|it| &it.grants)
        .filter(|grant| grant.kind.is_some())
        .count();
    assert_eq!(known, 15);
    let first: Vec<&str> = groups[0]
        .grants
        .iter()
        .map(|grant| grant.id.as_str())
        .collect();
    assert_eq!(
        first,
        [
            "sign_event:450",
            "sign_event:30443",
            "sign_event:13",
            "nip44_encrypt",
            "nip44_decrypt"
        ]
    );
    let other = &groups[4].grants;
    assert_eq!(other.len(), 1);
    assert_eq!(
        (other[0].id.as_str(), other[0].kind),
        ("sign_event:9999", None)
    );
}
