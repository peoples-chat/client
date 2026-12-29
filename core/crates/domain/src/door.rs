// SPDX-License-Identifier: AGPL-3.0-only
//! The one handle of the core (docs/core-split/README.md, 4.4): every area's state, made in one place, and what runs
//! from the app's start to its end. Whoever runs the core (the app over Tauri, a test) builds one, gives it the ports,
//! and starts it.

use std::{
    path::PathBuf,
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    },
};

use crate::{
    accounts::{AccountScopeChanged, Accounts, AccountsChanged, Notice},
    api::app::AppInfo,
    connectivity,
    devices::{
        events::{Told as DeviceTold, told as devices_told},
        requests::LinkRequests,
    },
    executor,
    groups::lifecycle::events::{Told as GroupTold, follow as follow_groups, follow_events},
    invites,
    link_previews::LinkPreviews,
    media::read::{
        auto_download::{AutoDownload, FILE},
        policy::{self, AttachmentPermissionChanged, AttachmentPolicy},
    },
    mutations::sweep,
    nip46::{OFFER_RELAYS, RemoteSigners},
    people::{People, PinnedFetcher},
    ports::{CoreEvent, EventSink},
    runtime::AppRuntime,
    scope::SessionState,
    subscriptions::SubscriptionRegistry,
    updates::{
        self, UpdateSource, UpdateStatusChanged, Updates, UpdatesOff, UpdatesState,
        store::UpdatesStore,
    },
};

/// The core of one app. A handle: its copies are the same core.
#[derive(Clone)]
pub struct Core(Arc<Parts>);

struct Parts {
    about: AppInfo,
    runtime: AppRuntime,
    registry: SubscriptionRegistry,
    session: SessionState,
    accounts: Accounts,
    people: People,
    link_previews: LinkPreviews,
    attachments: AttachmentPolicy,
    link_requests: LinkRequests,
    updates: UpdatesState,
    remote_signers: RemoteSigners,
    events: Arc<dyn EventSink>,
    started: AtomicBool,
}

/// What a core is built from. See [`Core::builder`].
pub struct CoreBuilder {
    runtime: AppRuntime,
    about: AppInfo,
    events: Arc<dyn EventSink>,
    device_folder: Option<PathBuf>,
    update_source: Result<Arc<dyn UpdateSource>, UpdatesOff>,
}

impl CoreBuilder {
    /// Where this device keeps what is no account's and not MDK's: which attachments are downloaded by themselves.
    /// Without one the choice lasts as long as the app runs.
    #[must_use]
    pub fn device_folder(mut self, folder: Option<PathBuf>) -> Self {
        self.device_folder = folder;
        self
    }

    /// The updater of the direct downloads, or why this build has none. Without it: not in the build.
    #[must_use]
    pub fn update_source(mut self, source: Result<Arc<dyn UpdateSource>, UpdatesOff>) -> Self {
        self.update_source = source;
        self
    }

    /// Makes every area's state. Nothing runs yet: see [`Core::start`].
    pub fn build(self) -> Core {
        let Self {
            runtime,
            about,
            events,
            device_folder,
            update_source,
        } = self;
        let registry = SubscriptionRegistry::new(runtime.subscribe());
        let session = SessionState::new(registry.clone());
        let attachments = {
            let events = events.clone();
            let file = device_folder.map(|folder| folder.join(FILE));
            AttachmentPolicy::new(AutoDownload::open(file), move || {
                events.tell(CoreEvent::AttachmentPermissionChanged(
                    AttachmentPermissionChanged {},
                ));
            })
        };
        let accounts = {
            let (events, attachments) = (events.clone(), attachments.clone());
            Accounts::new(Arc::new(move |notice| match notice {
                Notice::Accounts(list) => {
                    events.tell(CoreEvent::AccountsChanged(AccountsChanged { list }));
                    // Which accounts may download by themselves is read again.
                    attachments.changed();
                }
                Notice::Scope(scope) => {
                    events.tell(CoreEvent::AccountScopeChanged(AccountScopeChanged {
                        scope,
                    }));
                }
                Notice::Removed(removed) => events.tell(CoreEvent::AccountRemoved(removed)),
            }))
        };
        let updates = {
            let events = events.clone();
            let store = runtime.host().app_data().map(UpdatesStore::in_folder);
            Updates::new(
                &about.version,
                update_source,
                store,
                Box::new(move |status| {
                    let status = status.clone();
                    events.tell(CoreEvent::UpdateStatusChanged(UpdateStatusChanged {
                        status,
                    }));
                }),
                Box::new(updates::now),
            )
        };
        let offer_relays = OFFER_RELAYS.iter().map(|relay| (*relay).to_owned());
        Core(Arc::new(Parts {
            about,
            registry,
            session,
            accounts,
            people: People::new(PinnedFetcher::transport()),
            link_previews: LinkPreviews::new(PinnedFetcher::page_transport()),
            attachments,
            link_requests: LinkRequests::default(),
            updates: UpdatesState(Arc::new(updates)),
            remote_signers: RemoteSigners::new(offer_relays.collect()),
            runtime,
            events,
            started: AtomicBool::new(false),
        }))
    }
}

impl Core {
    /// A core over `runtime`, which whoever runs the core owns and starts. `about` is the build of whoever runs it:
    /// its version is the one the updater compares. What the core tells goes to `events`.
    pub fn builder(runtime: AppRuntime, about: AppInfo, events: Arc<dyn EventSink>) -> CoreBuilder {
        CoreBuilder {
            runtime,
            about,
            events,
            device_folder: None,
            update_source: Err(UpdatesOff::NotInBuild),
        }
    }

    /// Starts what runs as long as the app does, in the order the app always started it: following the network, the
    /// attachment policy, the sweeps of expired messages, what the groups, the invites and the devices tell, and the
    /// updater's own checks. Each follows the runtime, whether it is open yet or not. Once: a second call does
    /// nothing.
    pub fn start(&self) {
        if self.0.started.swap(true, Ordering::SeqCst) {
            return;
        }
        let runtime = &self.0.runtime;
        connectivity::follow(runtime.clone());
        executor::spawn(policy::follow(
            runtime.clone(),
            self.0.attachments.bridge.clone(),
        ));
        let events = self.0.events.clone();
        executor::spawn(sweep::run(runtime.clone(), move |expired| {
            events.tell(CoreEvent::MessagesExpired(expired));
        }));
        let events = self.0.events.clone();
        executor::spawn(follow_groups(runtime.clone(), move |told| match told {
            GroupTold::Notice(raised) => events.tell(CoreEvent::GroupNoticeRaised(raised)),
            GroupTold::Updated(updated) => events.tell(CoreEvent::GroupStateUpdated(updated)),
        }));
        let events = self.0.events.clone();
        executor::spawn(invites::follow(runtime.clone(), move |joined| {
            events.tell(CoreEvent::InviteJoined(joined));
        }));
        let core = self.clone();
        executor::spawn(follow_events(runtime.clone(), move |event| {
            for told in devices_told(event) {
                match told {
                    DeviceTold::Changed(changed) => {
                        core.0.events.tell(CoreEvent::DevicesChanged(changed));
                    }
                    // Leaving an account can take a while, and holds up no other event.
                    DeviceTold::Unlinked(unlinked) => {
                        let core = core.clone();
                        executor::spawn(async move {
                            let parts = &core.0;
                            let id = &unlinked.account_id_hex;
                            parts
                                .accounts
                                .leave_unlinked(&parts.runtime, &parts.session, id)
                                .await;
                            parts.events.tell(CoreEvent::DeviceUnlinked(unlinked));
                        });
                    }
                }
            }
        }));
        executor::spawn(self.0.updates.0.clone().run_automatic());
    }

    /// A page is loading, so the one that held the subscriptions is gone. The system can do that to a web view at any
    /// time.
    pub fn page_replaced(&self) {
        self.0.session.abandon();
        self.0.registry.abandon_all();
    }

    /// The app's window got or lost the focus. In front again, the attachment policy is applied if it could not be
    /// before.
    pub fn focus_changed(&self, focused: bool) {
        if focused && !self.0.attachments.bridge.is_reconciled() {
            self.0.attachments.changed();
        }
    }

    /// The build this core is part of, as its builder was told.
    pub fn about(&self) -> &AppInfo {
        &self.0.about
    }

    pub fn runtime(&self) -> &AppRuntime {
        &self.0.runtime
    }

    pub fn registry(&self) -> &SubscriptionRegistry {
        &self.0.registry
    }

    pub fn session(&self) -> &SessionState {
        &self.0.session
    }

    pub fn accounts(&self) -> &Accounts {
        &self.0.accounts
    }

    pub fn people(&self) -> &People {
        &self.0.people
    }

    pub fn link_previews(&self) -> &LinkPreviews {
        &self.0.link_previews
    }

    pub fn attachments(&self) -> &AttachmentPolicy {
        &self.0.attachments
    }

    pub fn link_requests(&self) -> &LinkRequests {
        &self.0.link_requests
    }

    pub fn updates(&self) -> &UpdatesState {
        &self.0.updates
    }

    pub fn remote_signers(&self) -> &RemoteSigners {
        &self.0.remote_signers
    }
}

#[cfg(test)]
mod tests {
    use std::sync::Mutex;

    use marmot_account::AccountHome;
    use tempfile::TempDir;

    use super::*;
    use crate::{
        accounts::testing::TURN,
        runtime::{
            MarmotHost, RuntimeOwner,
            testing::{self, MemorySecretStore},
        },
        scope::ScopeAccount,
    };

    const VERSION: &str = "9.8.7";

    fn about() -> AppInfo {
        AppInfo {
            version: VERSION.to_owned(),
            mdk_version: "1.2.3".to_owned(),
            mdk_commit: "0123abc".to_owned(),
        }
    }

    /// One app in this process: a core over its own runtime, with no relay, and what it told of its accounts.
    struct App {
        core: Core,
        told: Arc<Mutex<Vec<&'static str>>>,
        app_data: TempDir,
        secrets: MemorySecretStore,
    }

    impl App {
        async fn new() -> Self {
            let app_data = tempfile::tempdir().expect("temporary directory");
            let secrets = MemorySecretStore::default();
            let runtime = RuntimeOwner::new(MarmotHost::new(
                Some(app_data.path().to_owned()),
                testing::config(Vec::new(), secrets.clone()),
            ));
            runtime.start().await.expect("start");
            let told: Arc<Mutex<Vec<&'static str>>> = Arc::default();
            let heard = told.clone();
            // Of the accounts only: what the tasks of `start` tell comes when it comes.
            let sink = move |event: CoreEvent| {
                let name = match event {
                    CoreEvent::AccountsChanged(_) => "accounts changed",
                    CoreEvent::AccountScopeChanged(_) => "scope changed",
                    CoreEvent::AccountRemoved(_) => "account removed",
                    _ => return,
                };
                heard.lock().expect("told").push(name);
            };
            Self {
                core: Core::builder(runtime, about(), Arc::new(sink)).build(),
                told,
                app_data,
                secrets,
            }
        }

        /// An account MDK knows and has not set up, so that nothing is published for it.
        fn add(&self, label: &str) -> String {
            let home = AccountHome::open_with_secret_store(
                self.app_data.path().join("Marmot"),
                Arc::new(self.secrets.clone()),
            );
            home.create_account(label).expect("create").account_id_hex
        }

        fn told(&self) -> Vec<&'static str> {
            std::mem::take(&mut *self.told.lock().expect("told"))
        }
    }

    /// Two apps in one process, as the development host runs them: what one core tells, the other's sink does not
    /// hear (docs/core-split/README.md, D7). A second `start` starts nothing again.
    #[tokio::test(flavor = "multi_thread")]
    async fn what_a_core_tells_goes_to_its_own_sink() {
        let _turn = TURN.lock().await;
        let (one, other) = (App::new().await, App::new().await);
        for app in [&one, &other] {
            app.core.start();
            app.core.start();
        }
        one.add("alice");
        let lease = one.core.runtime().lease().expect("lease");
        one.core.accounts().announce(&lease).await;
        drop(lease);
        assert_eq!(one.told(), ["accounts changed"]);
        assert!(other.told().is_empty());
        for app in [one, other] {
            app.core.runtime().shut_down().await;
        }
    }

    /// The parts of a core are one state each: what a command does through Tauri's copy of a part, the core sees.
    #[tokio::test(flavor = "multi_thread")]
    async fn a_copy_of_a_part_is_the_cores_own_and_a_replaced_page_ends_its_scope() {
        let _turn = TURN.lock().await;
        let app = App::new().await;
        let id = app.add("alice");
        let session = app.core.session().clone();
        let account = ScopeAccount {
            account_ref: id.clone(),
            account_id_hex: id,
        };
        let scope = session
            .activate(session.request(), account)
            .await
            .expect("activate");
        assert!(app.core.session().scope(scope.id()).is_ok());
        app.core.page_replaced();
        assert!(session.active_scope().is_none());
        app.core.runtime().shut_down().await;
    }

    /// The updater says the version the core was given, which is the app's.
    #[tokio::test(flavor = "multi_thread")]
    async fn the_updater_says_the_version_the_core_was_given() {
        let _turn = TURN.lock().await;
        let app = App::new().await;
        let status = app.core.updates().0.status();
        assert_eq!(status.current_version, VERSION);
        app.core.runtime().shut_down().await;
    }
}
