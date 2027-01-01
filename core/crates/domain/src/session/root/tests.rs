// SPDX-License-Identifier: AGPL-3.0-only
// The root (`mod.rs`, `run.rs`), with the rest of the core as a script. Tests from what was the page's
// src/app/session.test.ts.

use std::{
    collections::{HashSet, VecDeque},
    sync::{Arc, Mutex, PoisonError},
    time::Duration,
};

use async_trait::async_trait;
use tokio::sync::watch;

use super::*;
use crate::{
    accounts::AccountItem,
    error::CommandError,
    identity::onboarding::{AccountOnboardingState, plans, relays::default_relays},
    runtime::{RuntimeError, RuntimeErrorCode},
};

#[derive(Default)]
struct Scripted {
    accounts: Vec<AccountItem>,
    revision: u64,
    /// The next reads of the list fail with these.
    list_failures: VecDeque<OpenError>,
    lists: usize,
    signing_up: Option<String>,
    listed: Vec<AccountOnboarding>,
    gone: HashSet<String>,
    cancelled: HashSet<String>,
    start: VecDeque<Result<RuntimeState, OpenError>>,
    sleeps: Vec<u64>,
    deactivated: usize,
}

#[derive(Clone)]
struct Script {
    scripted: Arc<Mutex<Scripted>>,
    runtime: Arc<watch::Sender<RuntimeState>>,
}

impl Script {
    fn with<T>(&self, change: impl FnOnce(&mut Scripted) -> T) -> T {
        change(&mut self.scripted.lock().unwrap_or_else(PoisonError::into_inner))
    }

    fn set_runtime(&self, phase: RuntimePhase, generation: u32) {
        self.runtime.send_replace(runtime(phase, generation));
    }
}

fn runtime(phase: RuntimePhase, generation: u32) -> RuntimeState {
    RuntimeState {
        phase,
        generation,
        error: (phase == RuntimePhase::Failed).then(|| RuntimeError::new(RuntimeErrorCode::Io)),
    }
}

#[async_trait]
impl RootSteps for Script {
    async fn list_accounts(&self) -> Result<AccountList, OpenError> {
        self.with(|it| {
            it.lists += 1;
            if let Some(error) = it.list_failures.pop_front() {
                return Err(error);
            }
            Ok(AccountList {
                revision: U64Text(it.revision),
                accounts: it.accounts.clone(),
            })
        })
    }

    async fn restore_sign_up(&self) -> Result<Option<String>, OpenError> {
        Ok(self.with(|it| it.signing_up.clone()))
    }

    async fn list_onboarding(&self) -> Result<Vec<AccountOnboarding>, OpenError> {
        Ok(self.with(|it| it.listed.clone()))
    }

    async fn refresh_setup(&self, account_id_hex: &str) -> Result<bool, OpenError> {
        Ok(!self.with(|it| it.gone.contains(account_id_hex)))
    }

    fn setup_cancelling(&self, _: &str) -> bool {
        false
    }

    fn setup_cancelled(&self, account_id_hex: &str) -> bool {
        self.with(|it| it.cancelled.contains(account_id_hex))
    }

    async fn start_runtime(&self) -> Result<RuntimeState, OpenError> {
        let answer = self.with(|it| it.start.pop_front());
        let answer = answer.unwrap_or(Ok(runtime(RuntimePhase::Running, 2)));
        if let Ok(state) = answer {
            self.runtime.send_replace(state);
        }
        answer
    }

    async fn deactivate_scope(&self) {
        self.with(|it| it.deactivated += 1);
    }

    async fn sleep(&self, delay_ms: u64) {
        self.with(|it| it.sleeps.push(delay_ms));
        tokio::time::sleep(Duration::from_millis(delay_ms)).await;
    }
}

fn account(id: &str, signed_out: bool) -> AccountItem {
    AccountItem {
        label: format!("ref-{id}"),
        account_id_hex: id.to_owned(),
        npub: None,
        display_name: Some(format!("Name {id}")),
        picture_url: None,
        local_signing: true,
        external_signing: false,
        signed_out,
        running: !signed_out,
        unlinked: false,
        key_missing: false,
    }
}

fn unfinished(id: &str) -> AccountOnboarding {
    AccountOnboarding {
        account_id_hex: id.to_owned(),
        state: AccountOnboardingState::Unfinished {
            snapshot: Box::new(OnboardingSnapshot {
                account_id_hex: id.to_owned(),
                recovery_epoch: None,
                revision: U64Text(1),
                ready: false,
                steps: Vec::new(),
                proposal: None,
                single_device_notice: None,
                cancellation_pending: false,
                default_relays: default_relays(),
                profile_plan: plans::profile_plan(None, None),
            }),
        },
    }
}

struct Kit {
    root: Arc<Root>,
    script: Script,
    _folder: tempfile::TempDir,
    folder: std::path::PathBuf,
}

impl Kit {
    fn new(accounts: &[(&str, bool)]) -> Self {
        let folder = tempfile::tempdir().expect("folder");
        let path = folder.path().to_owned();
        let (runtime, _) = watch::channel(runtime(RuntimePhase::Starting, 0));
        let script = Script {
            scripted: Arc::new(Mutex::new(Scripted {
                accounts: accounts.iter().map(|(id, out)| account(id, *out)).collect(),
                ..Scripted::default()
            })),
            runtime: Arc::new(runtime),
        };
        Self {
            root: Arc::new(Root::new(SettingsStore::in_folder(Some(&path)))),
            script,
            _folder: folder,
            folder: path,
        }
    }

    fn open(&self) {
        self.root
            .open(self.script.clone(), self.script.runtime.subscribe());
    }

    /// Opened, with the runtime running, and the accounts read.
    async fn started(&self) -> RootView {
        self.open();
        self.script.set_runtime(RuntimePhase::Running, 1);
        self.settled().await
    }

    /// Once everything spawned ran.
    async fn settled(&self) -> RootView {
        for _ in 0..50 {
            tokio::task::yield_now().await;
        }
        self.root.view()
    }

    /// The app started again, with what it kept.
    fn restarted(&self) -> Self {
        let (runtime, _) = watch::channel(runtime(RuntimePhase::Starting, 0));
        let script = Script {
            scripted: Arc::clone(&self.script.scripted),
            runtime: Arc::new(runtime),
        };
        Self {
            root: Arc::new(Root::new(SettingsStore::in_folder(Some(&self.folder)))),
            script,
            _folder: tempfile::tempdir().expect("folder"),
            folder: self.folder.clone(),
        }
    }

    async fn send(&self, command: RootCommand) -> Result<bool, OpenError> {
        self.root.send(&self.script, command).await
    }

    fn list(&self) -> AccountList {
        self.script.with(|it| {
            it.revision += 1;
            AccountList {
                revision: U64Text(it.revision),
                accounts: it.accounts.clone(),
            }
        })
    }
}

fn refs(view: &RootView) -> Vec<&str> {
    view.accounts
        .iter()
        .map(|account| account.account_ref.as_str())
        .collect()
}

fn busy() -> OpenError {
    OpenError::Command(CommandError::StorageBusy {
        details: String::new(),
    })
}

#[tokio::test(start_paused = true)]
async fn it_reads_nothing_before_the_page_follows_it_and_waits_for_the_runtime() {
    let kit = Kit::new(&[("a", false)]);
    kit.script.set_runtime(RuntimePhase::Running, 1);
    assert_eq!(
        kit.settled().await.presentation,
        RootPresentation::Bootstrap
    );
    assert_eq!(kit.script.with(|it| it.lists), 0);
    let kit = Kit::new(&[("a", false)]);
    kit.open();
    assert_eq!(
        kit.settled().await.presentation,
        RootPresentation::Bootstrap
    );
    kit.script.set_runtime(RuntimePhase::Running, 1);
    let view = kit.settled().await;
    assert_eq!(view.presentation, RootPresentation::Main);
    assert_eq!(view.active_account_ref.as_deref(), Some("ref-a"));
}

#[tokio::test(start_paused = true)]
async fn the_first_signed_in_is_active_and_remembered_and_none_is_onboarding() {
    let kit = Kit::new(&[("a", true), ("b", false), ("c", false)]);
    let view = kit.started().await;
    assert_eq!(view.active_account_ref.as_deref(), Some("ref-b"));
    assert_eq!(refs(&view), ["ref-a", "ref-b", "ref-c"]);
    assert!(
        kit.send(RootCommand::Select {
            account_ref: "ref-c".into()
        })
        .await
        .expect("chosen")
    );
    // After a restart the choice holds.
    let again = kit.restarted();
    assert_eq!(
        again.started().await.active_account_ref.as_deref(),
        Some("ref-c")
    );
    // One signed out cannot be chosen.
    assert!(
        !kit.send(RootCommand::Select {
            account_ref: "ref-a".into()
        })
        .await
        .expect("answered")
    );
    let none = Kit::new(&[("a", true)]);
    let view = none.started().await;
    assert_eq!(view.phase, RootPhase::Onboarding);
    assert_eq!(view.presentation, RootPresentation::Onboarding);
}

#[tokio::test(start_paused = true)]
async fn after_signing_out_the_user_chooses_also_after_a_restart() {
    let kit = Kit::new(&[("a", false), ("b", false)]);
    kit.started().await;
    kit.send(RootCommand::ChooseProfile).await.expect("asked");
    let view = kit.root.view();
    assert_eq!(view.presentation, RootPresentation::ProfileSelection);
    assert_eq!(kit.script.with(|it| it.deactivated), 1);
    let again = kit.restarted();
    assert_eq!(
        again.started().await.presentation,
        RootPresentation::ProfileSelection
    );
    again
        .send(RootCommand::Select {
            account_ref: "ref-b".into(),
        })
        .await
        .expect("chosen");
    let third = again.restarted();
    assert_eq!(
        third.started().await.active_account_ref.as_deref(),
        Some("ref-b")
    );
}

#[tokio::test(start_paused = true)]
async fn the_accounts_are_read_again_while_they_fail_for_a_moment_and_then_fail() {
    let kit = Kit::new(&[("a", false)]);
    kit.script
        .with(|it| it.list_failures.extend([busy(), busy()]));
    kit.open();
    kit.script.set_runtime(RuntimePhase::Running, 1);
    tokio::time::sleep(Duration::from_secs(1)).await;
    assert_eq!(kit.root.view().presentation, RootPresentation::Main);
    assert_eq!(kit.script.with(|it| it.sleeps.clone()), [100, 200]);

    let kit = Kit::new(&[("a", false)]);
    kit.script
        .with(|it| it.list_failures.extend(std::iter::repeat_n(busy(), 7)));
    kit.open();
    kit.script.set_runtime(RuntimePhase::Running, 1);
    tokio::time::sleep(Duration::from_secs(10)).await;
    assert!(matches!(
        kit.root.view().phase,
        RootPhase::Failed {
            retrying: false,
            ..
        }
    ));
    assert_eq!(kit.script.with(|it| it.sleeps.clone()), RETRY_DELAYS_MS);

    // Another error fails at once.
    let kit = Kit::new(&[("a", false)]);
    kit.script.with(|it| {
        it.list_failures
            .push_back(OpenError::Command(CommandError::RuntimeStopping))
    });
    let view = kit.started().await;
    assert!(matches!(view.phase, RootPhase::Failed { .. }));
    assert!(kit.script.with(|it| it.sleeps.is_empty()));
}

#[tokio::test(start_paused = true)]
async fn the_background_leaves_the_screens_and_the_return_reads_again() {
    let kit = Kit::new(&[("a", false)]);
    kit.started().await;
    kit.script.set_runtime(RuntimePhase::Suspended, 1);
    kit.script.with(|it| it.accounts.push(account("b", false)));
    assert_eq!(refs(&kit.settled().await), ["ref-a"]);
    kit.script.set_runtime(RuntimePhase::Running, 2);
    let view = kit.settled().await;
    assert_eq!(refs(&view), ["ref-a", "ref-b"]);
    assert_eq!(view.active_account_ref.as_deref(), Some("ref-a"));
}

#[tokio::test(start_paused = true)]
async fn a_failed_start_waits_for_the_user_whose_retry_starts_the_runtime() {
    let kit = Kit::new(&[("a", false)]);
    kit.open();
    kit.script.set_runtime(RuntimePhase::Failed, 0);
    assert!(matches!(
        kit.settled().await.phase,
        RootPhase::Failed {
            retrying: false,
            ..
        }
    ));
    // A return to the foreground does not retry.
    kit.script.set_runtime(RuntimePhase::Running, 1);
    assert_eq!(kit.settled().await.presentation, RootPresentation::Failed);
    kit.script.with(|it| {
        it.start.push_back(Err(OpenError::Runtime(RuntimeError::new(
            RuntimeErrorCode::Io,
        ))))
    });
    assert!(kit.send(RootCommand::Retry).await.expect("tried"));
    assert!(matches!(
        kit.root.view().phase,
        RootPhase::Failed {
            retrying: false,
            ..
        }
    ));
    assert!(kit.send(RootCommand::Retry).await.expect("tried"));
    let view = kit.settled().await;
    assert_eq!(view.presentation, RootPresentation::Main);
    // Nothing failed: nothing to retry.
    assert!(!kit.send(RootCommand::Retry).await.expect("answered"));
}

#[tokio::test(start_paused = true)]
async fn a_retry_reads_the_accounts_again_when_only_they_had_failed() {
    let kit = Kit::new(&[("a", false)]);
    kit.script.with(|it| {
        it.list_failures
            .push_back(OpenError::Command(CommandError::RuntimeStopping))
    });
    kit.started().await;
    kit.script
        .with(|it| it.start.push_back(Ok(runtime(RuntimePhase::Running, 1))));
    kit.send(RootCommand::Retry).await.expect("tried");
    assert_eq!(kit.settled().await.presentation, RootPresentation::Main);
}

#[tokio::test(start_paused = true)]
async fn an_active_account_that_is_lost_is_left_for_the_choice_or_onboarding() {
    let kit = Kit::new(&[("a", false), ("b", false)]);
    kit.started().await;
    // Another one unlinked: the active one stays, and it is known.
    kit.script.with(|it| it.accounts[1].signed_out = true);
    kit.root.accounts_changed(&kit.list());
    let view = kit.root.view();
    assert_eq!(view.active_account_ref.as_deref(), Some("ref-a"));
    assert!(view.accounts[1].signed_out);
    // The active one: the user chooses, also with one left, as the core does not move into it.
    kit.script.with(|it| {
        it.accounts[1].signed_out = false;
        it.accounts[0].signed_out = true;
    });
    kit.send(RootCommand::Refresh).await.expect("read");
    kit.script.with(|it| it.accounts.remove(0));
    kit.root.accounts_changed(&kit.list());
    let view = kit.root.view();
    assert_eq!(view.presentation, RootPresentation::ProfileSelection);
    assert_eq!(refs(&view), ["ref-b"]);
    // The only one: onboarding.
    kit.script.with(|it| it.accounts.clear());
    kit.root.accounts_changed(&kit.list());
    assert_eq!(kit.root.view().presentation, RootPresentation::Onboarding);
}

#[tokio::test(start_paused = true)]
async fn what_the_core_tells_takes_only_what_is_gone_and_no_older_list() {
    let kit = Kit::new(&[("a", false)]);
    kit.started().await;
    let newer = {
        kit.script.with(|it| it.accounts.push(account("b", false)));
        kit.list()
    };
    let older = AccountList {
        revision: U64Text(0),
        accounts: Vec::new(),
    };
    kit.root.accounts_changed(&newer);
    // A new one waits for the flow that adds it.
    assert_eq!(refs(&kit.root.view()), ["ref-a"]);
    kit.root.accounts_changed(&older);
    assert_eq!(kit.root.view().presentation, RootPresentation::Main);
}

#[tokio::test(start_paused = true)]
async fn a_refresh_leaves_a_failure_and_one_from_before_a_choice_does_not_undo_it() {
    let kit = Kit::new(&[("a", false)]);
    kit.script.with(|it| {
        it.list_failures
            .push_back(OpenError::Command(CommandError::RuntimeStopping))
    });
    kit.started().await;
    kit.send(RootCommand::Refresh).await.expect("read");
    assert_eq!(kit.root.view().presentation, RootPresentation::Failed);

    let kit = Kit::new(&[("a", false), ("b", false)]);
    kit.started().await;
    kit.script.with(|it| it.accounts.push(account("c", false)));
    kit.send(RootCommand::Refresh).await.expect("read");
    kit.send(RootCommand::Select {
        account_ref: "ref-c".into(),
    })
    .await
    .expect("chosen");
    assert_eq!(kit.root.view().active_account_ref.as_deref(), Some("ref-c"));
    // A failed refresh is the caller's; the screens stay.
    kit.script.with(|it| it.list_failures.push_back(busy()));
    assert_eq!(kit.send(RootCommand::Refresh).await, Err(busy()));
    assert_eq!(kit.root.view().presentation, RootPresentation::Main);
}

#[tokio::test(start_paused = true)]
async fn an_unfinished_sign_up_or_setup_is_held_back_until_its_chats_are_opened() {
    let kit = Kit::new(&[("a", false), ("b", false), ("c", false)]);
    kit.script.with(|it| {
        it.signing_up = Some("b".into());
        it.listed.push(unfinished("c"));
    });
    let view = kit.started().await;
    assert_eq!(refs(&view), ["ref-a"]);
    // The first unfinished setup of an account signed in is shown.
    let setup = view.setup.expect("a setup");
    assert_eq!(
        (setup.account_ref.as_str(), setup.account_id_hex.as_str()),
        ("ref-c", "c")
    );
    // Finished, it is held back until the user opens its chats.
    kit.script.with(|it| it.listed.clear());
    kit.send(RootCommand::Refresh).await.expect("read");
    assert_eq!(refs(&kit.root.view()), ["ref-a"]);
    assert!(
        kit.send(RootCommand::Enter {
            account_id_hex: "c".into()
        })
        .await
        .expect("entered")
    );
    let view = kit.root.view();
    assert_eq!(refs(&view), ["ref-a", "ref-c"]);
    assert_eq!(view.active_account_ref.as_deref(), Some("ref-c"));
    assert!(view.setup.is_none());
    // The sign-up's, once it let go.
    kit.script.with(|it| it.signing_up = None);
    assert!(
        kit.send(RootCommand::Enter {
            account_id_hex: "b".into()
        })
        .await
        .expect("entered")
    );
    assert_eq!(kit.root.view().active_account_ref.as_deref(), Some("ref-b"));
}

#[tokio::test(start_paused = true)]
async fn a_setup_that_is_gone_is_left_and_a_cancelled_one_closed() {
    let kit = Kit::new(&[("a", false), ("c", false)]);
    kit.script.with(|it| it.listed.push(unfinished("c")));
    assert!(kit.started().await.setup.is_some());
    kit.script.with(|it| {
        it.listed.clear();
        it.gone.insert("c".into());
    });
    kit.send(RootCommand::Refresh).await.expect("read");
    let view = kit.root.view();
    assert!(view.setup.is_none());
    assert_eq!(refs(&view), ["ref-a", "ref-c"]);

    let kit = Kit::new(&[("a", false), ("c", false)]);
    kit.script.with(|it| it.listed.push(unfinished("c")));
    kit.started().await;
    assert!(!kit.send(RootCommand::CloseSetup).await.expect("answered"));
    kit.script.with(|it| it.cancelled.insert("c".into()));
    assert!(kit.send(RootCommand::CloseSetup).await.expect("closed"));
    assert!(kit.root.view().setup.is_none());
}

#[tokio::test(start_paused = true)]
async fn a_setup_the_sign_in_began_is_shown_and_held_back() {
    let kit = Kit::new(&[("a", false), ("d", false)]);
    kit.started().await;
    let AccountOnboardingState::Unfinished { snapshot } = unfinished("d").state else {
        unreachable!()
    };
    kit.root.setup_begun("d".into(), "d".into(), *snapshot);
    kit.send(RootCommand::Refresh).await.expect("read");
    let view = kit.root.view();
    assert_eq!(
        view.setup
            .as_ref()
            .map(|setup| setup.account_id_hex.as_str()),
        Some("d")
    );
    assert_eq!(refs(&view), ["ref-a"]);
}

#[tokio::test(start_paused = true)]
async fn an_erase_forgets_the_choice() {
    let kit = Kit::new(&[("a", false), ("b", false)]);
    kit.started().await;
    kit.send(RootCommand::Select {
        account_ref: "ref-b".into(),
    })
    .await
    .expect("chosen");
    kit.root.forget();
    kit.root.select("ref-a");
    SettingsStore::in_folder(Some(&kit.folder))
        .clear()
        .expect("erased");
    let again = kit.restarted();
    assert_eq!(
        again.started().await.active_account_ref.as_deref(),
        Some("ref-a")
    );
}

#[test]
fn the_view_is_in_camel_case_and_not_in_debug_output() {
    let root = Root::new(SettingsStore::in_folder(None));
    let view = serde_json::to_value(root.view()).expect("json");
    assert_eq!(
        view["phase"],
        serde_json::json!({ "kind": "bootstrapping" })
    );
    assert_eq!(view["presentation"], "bootstrap");
    assert!(view.get("activeAccountRef").is_some());
    let failed = RootPhase::Failed {
        error: busy(),
        retrying: true,
    };
    let failed = serde_json::to_value(failed).expect("json");
    assert_eq!(failed["kind"], "failed");
    assert_eq!(failed["error"]["code"], "StorageBusy");
    assert!(!format!("{:?}", root.view()).contains("bootstrap"));
}

/// As the page named them (`nameOf`, `keyMissingAccounts` in src/features/settings/account/rules.ts).
#[test]
fn an_account_is_named_by_its_own_name_or_its_key_shortened_and_an_unlinked_one_misses_no_key() {
    let named = |display_name: Option<&str>, npub: Option<&str>| {
        let mut item = account("a", false);
        item.display_name = display_name.map(str::to_owned);
        item.npub = npub.map(str::to_owned);
        RootAccount::from(&item).display_name
    };
    assert_eq!(named(Some("  Ada  "), None), "Ada");
    assert_eq!(
        named(Some(" "), Some("npub1abcdefghijklmnopqrstuvwxyz")),
        "npub1abc…uvwxyz"
    );
    assert_eq!(named(None, Some("npub1short")), "npub1short");
    assert_eq!(named(None, None), "");

    let missing = |signed_out: bool, unlinked: bool| {
        let mut item = account("a", signed_out);
        item.key_missing = true;
        item.unlinked = unlinked;
        RootAccount::from(&item).key_missing
    };
    assert!(missing(true, false));
    assert!(!missing(false, false));
    assert!(!missing(true, true));
}

/// The settings show every account of the newest list, also one held back, as they did when the page read the list.
#[tokio::test(start_paused = true)]
async fn the_profiles_are_of_the_newest_list_and_follow_the_active_one() {
    let kit = Kit::new(&[("a", false), ("b", false)]);
    let profiles = |view: &RootView| -> Vec<(String, Option<ProfileMark>)> {
        view.profiles
            .signed_in
            .iter()
            .map(|profile| (profile.account_ref.clone(), profile.mark))
            .collect()
    };
    assert_eq!(kit.root.view().profiles, RootProfiles::default());
    let view = kit.started().await;
    assert_eq!(
        profiles(&view),
        [
            ("ref-a".to_owned(), Some(ProfileMark::Active)),
            ("ref-b".to_owned(), None)
        ]
    );
    assert_eq!(view.active_account_id(), Some("a"));

    kit.send(RootCommand::Select {
        account_ref: "ref-b".to_owned(),
    })
    .await
    .expect("selected");
    let view = kit.root.view();
    assert_eq!(view.profiles.signed_in[0].account_ref, "ref-b");
    assert_eq!(view.profiles.others, ["ref-a"]);

    let newer = {
        kit.script.with(|it| it.accounts.push(account("c", false)));
        kit.list()
    };
    let before = kit.root.view().version.0;
    kit.root.accounts_changed(&newer);
    let view = kit.root.view();
    assert!(view.version.0 > before);
    assert_eq!(refs(&view), ["ref-a", "ref-b"]);
    assert_eq!(view.profiles.others, ["ref-a", "ref-c"]);

    // An older list and the same one again change nothing.
    let version = view.version.0;
    kit.root.accounts_changed(&AccountList {
        revision: U64Text(0),
        accounts: Vec::new(),
    });
    kit.root.accounts_changed(&newer);
    assert_eq!(kit.root.view().version.0, version);
    assert_eq!(kit.root.view().profiles.others, ["ref-a", "ref-c"]);
}
