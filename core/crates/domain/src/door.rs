// SPDX-License-Identifier: AGPL-3.0-only
//! The one handle of the core (docs/core-split/README.md, 4.4): every area's state, made in one place, and what runs
//! from the app's start to its end. Whoever runs the core (the app over Tauri, a test) builds one, gives it the ports,
//! and starts it.

use http::{Request, Response};
use std::{
    path::{Path, PathBuf},
    sync::{
        Arc, Mutex, OnceLock, PoisonError, Weak,
        atomic::{AtomicBool, Ordering},
    },
};

use tokio::sync::watch;

use crate::{
    accounts::{AccountScopeChanged, Accounts, AccountsChanged, Notice},
    api::app::AppInfo,
    calls::{self, CallFollowers, CallService, MediaEngine, phone::PhoneCalls},
    chats::{
        invites::InviteChanges,
        list::notes::NotesToSelf,
        people::{nicknames::NicknameChanges, warmup::Warmup},
    },
    connectivity::Connectivity,
    conversation::withheld::HiddenChanges,
    devices::{
        events::{Told as DeviceTold, told as devices_told},
        requests::LinkRequests,
    },
    executor,
    groups::lifecycle::events::{Told as GroupTold, follow as follow_groups, follow_events},
    identity::{
        key_export::clipboard::SecretCopies,
        onboarding::{clipboard::PastedKeys, recovery::Recoveries, setup::AccountSetups},
        sign_up::{
            SignUp,
            journal::{JournalStore, Memory},
        },
    },
    invites,
    link_previews::LinkPreviews,
    linking::device::{CodeLinkChanged, CodeLinks},
    media::{
        read::{
            auto_download::{AutoDownload, FILE},
            policy::{self, AttachmentPermissionChanged, AttachmentPolicy},
            serve,
        },
        share::{IncomingShares, PickedFiles, RecentOffers, ShareReceived},
        write::{chosen::ChosenFiles, shrink::VideoShrinker},
    },
    mutations::sweep,
    network::online::Online,
    nip46::{OFFER_RELAYS, RemoteSigners, flow::PairingFlow},
    notify::{
        background::{BackgroundConnectionChanged, BackgroundConnectionStop},
        desktop_follow,
        local::LocalNotifications,
        notices::{self, Notices},
        push::{
            AppPush, PushPlatform, PushRegistrationFailed, PushServerConfig, PushStatusChanged,
            calls::MarmotCalls,
            flow::{Notice as PushNotice, PushFlow},
            off::NoPush,
            restore::{self, RestoreIntents},
        },
    },
    people::{PageTransport, People, PinnedFetcher, pictures},
    ports::{
        Background, CallScreen, CoreEvent, DesktopShell, EventSink, Network, NoBackground,
        NoCallScreen, NoPicker, NoPlatform, Notifier, OwnerAuth, PageTells, PermissionAsker,
        PhoneCallScreen, Picker, Platform, PushDevice, SystemPasteboard,
        picker::Incoming,
        platform::{PhoneSystem, SceneChange},
        push::{DeviceEvent, NobodyAsks},
    },
    radio::{background::Carriers, scope::RadioPortsState},
    runtime::{AppRuntime, RuntimePhase, RuntimeState},
    scope::{
        Around, SessionState,
        app::{AppFocusChanged, LinkOpened, RuntimeStateChanged, ScenePhaseChanged},
        desktop::{self, Desktop, MenuCommandChosen, menu::MenuCommand},
        lock::AppLock,
        root::Root,
        settings::{SettingsChanges, SettingsStore},
    },
    search::AppSearches,
    stickers,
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
    /// What the scopes of the session reach of this core: its connectivity, its carriers, its calls' followers.
    around: Around,
    session: SessionState,
    accounts: Accounts,
    people: People,
    link_previews: LinkPreviews,
    attachments: AttachmentPolicy,
    link_requests: LinkRequests,
    updates: UpdatesState,
    remote_signers: RemoteSigners,
    /// The pairing with a remote signer that a page follows (`identity/nip46/flow.rs`).
    signer_pairing: Arc<PairingFlow>,
    /// Which chats are the accounts' notes to self (`chats/list/notes.rs`).
    notes_to_self: Arc<NotesToSelf>,
    searches: AppSearches,
    /// What was hidden, for the open windows (`conversation/withheld.rs`).
    hidden_changes: HiddenChanges,
    /// Whether the app is offline (`network/online.rs`).
    online: Arc<Online>,
    /// Whose names changed, for the open windows (`chats/people/nicknames.rs`).
    nickname_changes: NicknameChanges,
    /// Whose invites changed, for the card about people (`chats/invites/`).
    invite_changes: InviteChanges,
    /// The profiles of the people the chat list cannot name, being fetched (`chats/people/warmup.rs`).
    warmup: Warmup,
    /// The device's settings changed, for what follows them (`session/settings.rs`).
    settings_changes: SettingsChanges,
    /// The links by code of this app: one at a time.
    code_links: Arc<CodeLinks>,
    radio_ports: RadioPortsState,
    pasteboard: Option<SystemPasteboard>,
    /// The key a paste put in the sign-in's field, until it is used or the form is left.
    pasted_keys: PastedKeys,
    /// What the recovery of profiles that cannot be opened did (`identity/onboarding/recovery.rs`).
    recoveries: Recoveries,
    /// The account setups that screens followed (`identity/onboarding/setup.rs`).
    account_setups: AccountSetups,
    /// The sign-up and its journal (`identity/sign_up/`).
    sign_up: Arc<SignUp>,
    /// Where the app is, and which account is active (`session/root/`).
    root: Arc<Root>,
    secret_clipboard: Option<SecretCopies>,
    call_screen: Arc<dyn CallScreen>,
    /// What a phone's own call screen was told of the calls. In a core without such a phone it holds none.
    phone_calls: PhoneCalls,
    /// The phone's own call screen. None on a computer.
    phone_call_screen: Option<Arc<dyn PhoneCallScreen>>,
    owner_auth: Arc<dyn OwnerAuth>,
    /// The app lock, which the scene feeds (`session::lock`).
    app_lock: Arc<AppLock>,
    platform: Arc<dyn Platform>,
    network: Arc<dyn Network>,
    push_relay: Option<String>,
    picker: Arc<dyn Picker>,
    video_shrinker: Option<Arc<dyn VideoShrinker>>,
    /// What a computer's open panel gave, until it is staged or dropped.
    chosen_files: ChosenFiles,
    /// The copies the photo picker made, until they are in a draft or dropped.
    picked_files: PickedFiles,
    /// The photo library's newest, as the page was last shown them.
    recent_offers: RecentOffers,
    /// What another app shared, until the page takes it.
    incoming_shares: IncomingShares,
    desktop_shell: Option<Arc<dyn DesktopShell>>,
    desktop: Desktop,
    push: AppPush,
    background: Arc<dyn Background>,
    /// A phone's notifications while the app runs.
    local_notifications: LocalNotifications,
    /// The phone that shows them. None on a computer.
    notifier: Option<Arc<dyn Notifier>>,
    /// Whether the push flow follows the runtime and the accounts: on a phone with a push device.
    push_follows: bool,
    device_folder: Option<PathBuf>,
    cache_folder: Option<PathBuf>,
    events: Arc<dyn EventSink>,
    /// The runtime's states since the core was built, until `start` follows them.
    runtime_states: Mutex<Option<watch::Receiver<RuntimeState>>>,
    started: AtomicBool,
}

/// What a core is built from. See [`Core::builder`].
pub struct CoreBuilder {
    runtime: AppRuntime,
    about: AppInfo,
    events: Arc<dyn EventSink>,
    connectivity: Connectivity,
    device_folder: Option<PathBuf>,
    update_source: Result<Arc<dyn UpdateSource>, UpdatesOff>,
    people: Option<People>,
    pages: Option<PageTransport>,
    signer_relays: Vec<String>,
    radio_ports: RadioPortsState,
    pasteboard: Option<SystemPasteboard>,
    secret_clipboard: Option<SecretCopies>,
    call_screen: Arc<dyn CallScreen>,
    phone_call_screen: Option<Arc<dyn PhoneCallScreen>>,
    media_engine: Option<Arc<dyn MediaEngine>>,
    owner_auth: Arc<dyn OwnerAuth>,
    platform: Arc<dyn Platform>,
    network: Arc<dyn Network>,
    push_relay: Option<String>,
    picker: Arc<dyn Picker>,
    video_shrinker: Option<Arc<dyn VideoShrinker>>,
    cache_folder: Option<PathBuf>,
    desktop_shell: Option<Arc<dyn DesktopShell>>,
    push_platform: PushPlatform,
    push_device: Option<(Arc<dyn PushDevice>, Option<PushServerConfig>)>,
    permission_asker: Arc<dyn PermissionAsker>,
    background: Arc<dyn Background>,
    local_notifications: LocalNotifications,
    notifier: Option<Arc<dyn Notifier>>,
}

impl CoreBuilder {
    /// The recovery of the connection, when whoever runs the core made it before the core: on Android the background
    /// service can start the runtime, and follow the network for it, before there is an app. Without it: the core's own.
    #[must_use]
    pub fn connectivity(mut self, connectivity: Connectivity) -> Self {
        self.connectivity = connectivity;
        self
    }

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

    /// Where what is known of people beyond MDK comes from: who a Nostr address names, and profile pictures. Without
    /// it: the internet, through the fetcher that refuses what is not a public host.
    #[must_use]
    pub fn people(mut self, people: People) -> Self {
        self.people = Some(people);
        self
    }

    /// Where the pages come from that links are previewed from. Without it: the internet, through the fetcher that
    /// refuses what is not a public host.
    #[must_use]
    pub fn pages(mut self, pages: PageTransport) -> Self {
        self.pages = Some(pages);
        self
    }

    /// The relays a connection code asks a remote signer to answer on. Without it: `nip46::OFFER_RELAYS`.
    #[must_use]
    pub fn signer_relays(mut self, relays: Vec<String>) -> Self {
        self.signer_relays = relays;
        self
    }

    /// Where this device's radios are plugged in, for pairing: its USB serial ports, its Bluetooth. Without it:
    /// nowhere, and no radio is paired or opened.
    #[must_use]
    pub fn radio_ports(mut self, ports: RadioPortsState) -> Self {
        self.radio_ports = ports;
        self
    }

    /// The system's clipboard, where it counts its changes, so that a pasted key can be taken off it. Without it:
    /// nothing is taken off the clipboard.
    #[must_use]
    pub fn pasteboard(mut self, pasteboard: Option<SystemPasteboard>) -> Self {
        self.pasteboard = pasteboard;
        self
    }

    /// Where a copied key goes for two minutes. Without it: a key cannot be copied.
    #[must_use]
    pub fn secret_clipboard(mut self, clipboard: Option<SecretCopies>) -> Self {
        self.secret_clipboard = clipboard;
        self
    }

    /// The system's side of a call, as the commands ask it: its microphone, and its settings for recording the screen.
    /// Without it: a system that asks for the microphone by itself and has no such settings.
    #[must_use]
    pub fn call_screen(mut self, call_screen: Arc<dyn CallScreen>) -> Self {
        self.call_screen = call_screen;
        self
    }

    /// A phone's own call screen and call list: it is told of every account's calls from their start, and what the
    /// user does there reaches the calls. Without it: a computer, where the app's own screen is the call screen.
    #[must_use]
    pub fn phone_call_screen(mut self, screen: Arc<dyn PhoneCallScreen>) -> Self {
        self.phone_call_screen = Some(screen);
        self
    }

    /// The engine the calls of this core's accounts run their sound and pictures on. Without it: the build's own, of
    /// which a process has one. A test gives each core a scripted one, so that a call connects without a microphone.
    #[must_use]
    pub fn media_engine(mut self, engine: Arc<dyn MediaEngine>) -> Self {
        self.media_engine = Some(engine);
        self
    }

    /// What proves who holds the device, and keeps the app from sight. Without it: nothing does.
    #[must_use]
    pub fn owner_auth(mut self, owner_auth: Arc<dyn OwnerAuth>) -> Self {
        self.owner_auth = owner_auth;
        self
    }

    /// The system the app runs on: which it is, its theme, its camera permission, its settings of the app, the link
    /// it opened the app with. Without it: a computer that says nothing.
    #[must_use]
    pub fn platform(mut self, platform: Arc<dyn Platform>) -> Self {
        self.platform = platform;
        self
    }

    /// Where the app learns of the network. Without it: from the page alone.
    #[must_use]
    pub fn network(mut self, network: Arc<dyn Network>) -> Self {
        self.network = network;
        self
    }

    /// The relay of the push server the build registers with. Without it: the build has no push server.
    #[must_use]
    pub fn push_relay(mut self, relay: Option<String>) -> Self {
        self.push_relay = relay;
        self
    }

    /// The files the system hands the app: a phone's picked copies, a computer's open panel. Without it: none.
    #[must_use]
    pub fn picker(mut self, picker: Arc<dyn Picker>) -> Self {
        self.picker = picker;
        self
    }

    /// The system's encoder that makes a film smaller before it goes into a draft. Without it: a film goes as it is.
    #[must_use]
    pub fn video_shrinker(mut self, shrinker: Option<Arc<dyn VideoShrinker>>) -> Self {
        self.video_shrinker = shrinker;
        self
    }

    /// Where the app keeps what it can make again: copies that wait to be uploaded. Without it: the system's folder
    /// for temporary files.
    #[must_use]
    pub fn cache_folder(mut self, folder: Option<PathBuf>) -> Self {
        self.cache_folder = folder;
        self
    }

    /// What a computer shows of the app besides its page: notifications, the tray, the menu bar, the badge, the
    /// panels, the login items. Without it: a phone, whose desktop commands answer `unsupported`.
    #[must_use]
    pub fn desktop_shell(mut self, shell: Arc<dyn DesktopShell>) -> Self {
        self.desktop_shell = Some(shell);
        self
    }

    /// The push service a token of this system is for. Without it: Apple's.
    #[must_use]
    pub fn push_platform(mut self, platform: PushPlatform) -> Self {
        self.push_platform = platform;
        self
    }

    /// The device's push service, and the push server the build registers with, if it names one. Without it: a
    /// build without push, which has the accounts' choices about local notifications and the system's question
    /// (`permission_asker`).
    #[must_use]
    pub fn push_device(
        mut self,
        device: Arc<dyn PushDevice>,
        server: Option<PushServerConfig>,
    ) -> Self {
        self.push_device = Some((device, server));
        self
    }

    /// The system's question whether the app may notify, for a core without a push device. Without it: nobody is
    /// asked, as on a desktop system.
    #[must_use]
    pub fn permission_asker(mut self, asker: Arc<dyn PermissionAsker>) -> Self {
        self.permission_asker = asker;
        self
    }

    /// Android's service that keeps the runtime connected while the app is away. Without it: a system that has none,
    /// whose background connection is unavailable.
    #[must_use]
    pub fn background(mut self, background: Arc<dyn Background>) -> Self {
        self.background = background;
        self
    }

    /// What a phone's notifications keep while the app runs, when whoever runs the core made it before the core: on
    /// Android the background service can show notifications, and follow MDK's for them, before there is an app.
    /// Without it: the core's own.
    #[must_use]
    pub fn local_notifications(mut self, notifications: LocalNotifications) -> Self {
        self.local_notifications = notifications;
        self
    }

    /// The phone that shows the notifications, takes them away and tells of a tap. Without it: a computer, whose
    /// notifications are the desktop shell's, or nothing that shows any.
    #[must_use]
    pub fn notifier(mut self, notifier: Arc<dyn Notifier>) -> Self {
        self.notifier = Some(notifier);
        self
    }

    /// Makes every area's state. Nothing runs yet: see [`Core::start`].
    pub fn build(self) -> Core {
        let Self {
            runtime,
            about,
            events,
            connectivity,
            device_folder,
            update_source,
            people,
            pages,
            signer_relays,
            radio_ports,
            pasteboard,
            secret_clipboard,
            call_screen,
            phone_call_screen,
            media_engine,
            owner_auth,
            platform,
            network,
            push_relay,
            picker,
            video_shrinker,
            cache_folder,
            desktop_shell,
            push_platform,
            push_device,
            permission_asker,
            background,
            local_notifications,
            notifier,
        } = self;
        // A missed call and a text over the radio are shown by the core, which is not made yet.
        let late = WeakCore::default();
        let notices: Arc<dyn Notices> = Arc::new(notices::Shown(late.clone()));
        // Push follows the runtime and the accounts on a phone only: a desktop system has no push service.
        let phone = platform.phone_system().is_some();
        let push = match push_device {
            Some((device, server)) => {
                let events = Arc::clone(&events);
                let intents = device_folder
                    .as_ref()
                    .map(|folder| folder.join(restore::FILE));
                AppPush::Native(PushFlow::new(
                    device,
                    MarmotCalls::new(runtime.clone()),
                    push_platform,
                    server,
                    RestoreIntents::open(intents),
                    Arc::new(move |notice| {
                        events.tell(match notice {
                            PushNotice::StatusChanged => {
                                CoreEvent::PushStatusChanged(PushStatusChanged {})
                            }
                            PushNotice::RegistrationFailed => {
                                CoreEvent::PushRegistrationFailed(PushRegistrationFailed {})
                            }
                        });
                    }),
                ))
            }
            None => AppPush::Off(NoPush::with_asker(
                runtime.clone(),
                permission_asker,
                push_platform,
                phone,
            )),
        };
        let following_push = push.native().filter(|_| phone).cloned();
        let push_follows = following_push.is_some();
        let registry = SubscriptionRegistry::new(runtime.subscribe());
        let around = Around {
            connectivity,
            carriers: Carriers::default(),
            call_followers: CallFollowers::default(),
            media_engine,
            notices: Arc::clone(&notices),
            events: Arc::clone(&events),
        };
        // Before any account's calls start: each missed one is a notice.
        around
            .call_followers
            .add(calls::notice::missed_calls(notices));
        // And a phone's own call screen follows them.
        let phone_calls = PhoneCalls::new(runtime.clone(), Arc::clone(&events));
        if phone_call_screen.is_some() {
            around.call_followers.add(phone_calls.follower());
        }
        let session = SessionState::in_core(registry.clone(), around.clone());
        let root = Arc::new(Root::new(SettingsStore::in_folder(
            device_folder.as_deref(),
        )));
        let attachments = {
            let events = events.clone();
            let file = device_folder.as_ref().map(|folder| folder.join(FILE));
            AttachmentPolicy::new(AutoDownload::open(file), move || {
                events.tell(CoreEvent::AttachmentPermissionChanged(
                    AttachmentPermissionChanged {},
                ));
            })
        };
        let accounts = {
            let (events, attachments, root) =
                (events.clone(), attachments.clone(), Arc::clone(&root));
            Accounts::new(Arc::new(move |notice| match notice {
                Notice::Accounts(list) => {
                    root.accounts_changed(&list);
                    events.tell(CoreEvent::AccountsChanged(AccountsChanged { list }));
                    // Which accounts may download by themselves is read again.
                    attachments.changed();
                    // And which are registered for push.
                    if let Some(push) = following_push.clone() {
                        executor::spawn(async move { push.accounts_changed().await });
                    }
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
        let code_links = {
            let events = Arc::clone(&events);
            Arc::new(CodeLinks::new(Arc::new(move |state| {
                events.tell(CoreEvent::CodeLinkChanged(CodeLinkChanged { state }));
            })))
        };
        let core = Core(Arc::new(Parts {
            about,
            registry,
            around,
            session,
            accounts,
            people: people.unwrap_or_else(|| People::new(PinnedFetcher::transport())),
            link_previews: LinkPreviews::new(pages.unwrap_or_else(PinnedFetcher::page_transport)),
            attachments,
            link_requests: LinkRequests::default(),
            updates: UpdatesState(Arc::new(updates)),
            remote_signers: RemoteSigners::new(signer_relays),
            signer_pairing: Arc::default(),
            notes_to_self: Arc::default(),
            searches: AppSearches::default(),
            hidden_changes: HiddenChanges::default(),
            online: Arc::default(),
            nickname_changes: NicknameChanges::default(),
            invite_changes: InviteChanges::default(),
            warmup: Warmup::default(),
            settings_changes: SettingsChanges::default(),
            code_links,
            radio_ports,
            pasteboard,
            pasted_keys: PastedKeys::default(),
            recoveries: Recoveries::default(),
            account_setups: AccountSetups::default(),
            root,
            sign_up: Arc::new(SignUp::new(device_folder.as_deref().map_or_else(
                || JournalStore::in_memory(Memory::default()),
                JournalStore::in_folder,
            ))),
            secret_clipboard,
            call_screen,
            phone_calls,
            phone_call_screen,
            app_lock: AppLock::new(
                device_folder.as_deref(),
                Arc::clone(&owner_auth),
                Arc::clone(&events),
            ),
            owner_auth,
            platform,
            network,
            push_relay,
            picker,
            video_shrinker,
            chosen_files: ChosenFiles::default(),
            picked_files: PickedFiles::default(),
            recent_offers: RecentOffers::default(),
            incoming_shares: IncomingShares::default(),
            desktop_shell,
            desktop: Desktop::default(),
            push,
            push_follows,
            background,
            local_notifications,
            notifier,
            device_folder,
            cache_folder,
            runtime_states: Mutex::new(Some(runtime.subscribe())),
            runtime,
            events,
            started: AtomicBool::new(false),
        }));
        let _ = late.0.set(Arc::downgrade(&core.0));
        core
    }
}

/// A core, for what is made before it or must not keep it: nothing until the core is built, and after it is gone.
#[derive(Clone, Default)]
pub(crate) struct WeakCore(Arc<OnceLock<Weak<Parts>>>);

impl WeakCore {
    pub(crate) fn get(&self) -> Option<Core> {
        self.0.get()?.upgrade().map(Core)
    }
}

impl Core {
    /// The core, for what it keeps and what must not keep it.
    pub(crate) fn weak(&self) -> WeakCore {
        let weak = WeakCore::default();
        let _ = weak.0.set(Arc::downgrade(&self.0));
        weak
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
            connectivity: Connectivity::default(),
            device_folder: None,
            update_source: Err(UpdatesOff::NotInBuild),
            people: None,
            pages: None,
            signer_relays: OFFER_RELAYS
                .iter()
                .map(|relay| (*relay).to_owned())
                .collect(),
            radio_ports: RadioPortsState::default(),
            pasteboard: None,
            secret_clipboard: None,
            call_screen: Arc::new(NoCallScreen),
            phone_call_screen: None,
            media_engine: None,
            owner_auth: Arc::new(NoPlatform),
            platform: Arc::new(NoPlatform),
            network: Arc::new(PageTells),
            push_relay: None,
            picker: Arc::new(NoPicker),
            video_shrinker: None,
            cache_folder: None,
            desktop_shell: None,
            push_platform: PushPlatform::Apns,
            push_device: None,
            permission_asker: Arc::new(NobodyAsks),
            background: Arc::new(NoBackground),
            local_notifications: LocalNotifications::default(),
            notifier: None,
        }
    }

    /// Starts what runs as long as the app does, in the order the app always started it: telling where the runtime is
    /// in its life, following the network, the attachment policy, the sweeps of expired messages, what the groups, the invites and the devices tell, and the
    /// updater's own checks. Each follows the runtime, whether it is open yet or not. Once: a second call does
    /// nothing.
    pub fn start(&self) {
        if self.0.started.swap(true, Ordering::SeqCst) {
            return;
        }
        let runtime = &self.0.runtime;
        // Where the runtime is in its life, as it changes: also what changed since the core was built.
        let states = self
            .0
            .runtime_states
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .take();
        if let Some(mut states) = states {
            let events = self.0.events.clone();
            executor::spawn(async move {
                while states.changed().await.is_ok() {
                    let state = *states.borrow_and_update();
                    events.tell(CoreEvent::RuntimeStateChanged(RuntimeStateChanged {
                        state,
                    }));
                }
            });
        }
        self.0.around.connectivity.follow(runtime.clone());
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
        let (events, changes) = (self.0.events.clone(), self.0.invite_changes.clone());
        executor::spawn(invites::follow(runtime.clone(), move |joined| {
            changes.tell(&joined.account_id_hex);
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
        // Push registers while the runtime runs, and stands still while it does not.
        if self.0.push_follows
            && let Some(push) = self.0.push.native().cloned()
        {
            let mut states = runtime.subscribe();
            executor::spawn(async move {
                let mut phase = states.borrow_and_update().phase;
                loop {
                    match phase {
                        RuntimePhase::Running => push.schedule(),
                        _ => push.cancel(),
                    }
                    if states.changed().await.is_err() {
                        return;
                    }
                    phase = states.borrow_and_update().phase;
                }
            });
        }
        // A phone's notifications, and the badge of the app's icon. A computer's core has no such phone.
        if let Some(notifier) = self.0.notifier.clone() {
            self.0.local_notifications.launch(
                runtime.clone(),
                self.0.accounts.clone(),
                notifier,
                Arc::clone(&self.0.events),
                self.0.platform.phone_system() == Some(PhoneSystem::Ios),
            );
        }
        // A phone's own call screen: listened to, and told what the calls came to so far.
        if let Some(screen) = self.0.phone_call_screen.clone() {
            self.0.phone_calls.launch(screen);
        }
        // A computer's notifications, badge and tray. A phone's core has no shell, and starts neither.
        if self.0.desktop_shell.is_some() {
            executor::spawn(desktop_follow::follow(self.clone()));
            executor::spawn(desktop::attention::follow(self.clone()));
        }
    }

    /// A page is loading, so the one that held the subscriptions is gone. The system can do that to a web view at any
    /// time.
    pub fn page_replaced(&self) {
        self.0.session.abandon();
        self.0.registry.abandon_all();
    }

    /// The app's window got or lost the focus: the page is told. In front again, the attachment policy is applied if
    /// it could not be before.
    pub fn focus_changed(&self, focused: bool) {
        self.0
            .events
            .tell(CoreEvent::AppFocusChanged(AppFocusChanged { focused }));
        // The chat on screen is quiet only while the window has the focus (`notify::desktop`).
        self.0.desktop.app_active.store(focused, Ordering::SeqCst);
        // A call that rings is told once the window is not in front.
        if !focused && self.0.desktop_shell.is_some() {
            desktop_follow::tell_rings(self);
        }
        if focused && !self.0.attachments.bridge.is_reconciled() {
            self.0.attachments.changed();
        }
    }

    /// The app came or went, as the system says: a phone's scene, or a computer's window closed to the tray and back.
    /// The app lock hears it.
    pub fn scene_changed(&self, change: SceneChange) {
        // First the lock, so that the page has heard of it when it hears of the scene and lets the cover go.
        drop(self.0.app_lock.scene_changed(change));
        self.0
            .events
            .tell(CoreEvent::ScenePhaseChanged(ScenePhaseChanged { change }));
    }

    /// The engine the core was given for its calls, in place of the build's.
    pub(crate) fn own_media_engine(&self) -> Option<&Arc<dyn MediaEngine>> {
        self.0.around.media_engine.as_ref()
    }

    /// The system opened the app with a link, which the page takes with `take_opened_link`.
    pub fn link_opened(&self) {
        self.0.events.tell(CoreEvent::LinkOpened(LinkOpened {}));
    }

    /// The build this core is part of, as its builder was told.
    pub fn about(&self) -> &AppInfo {
        &self.0.about
    }

    /// The scheme `avatar`: the picture of a person or a group that the path of an address names. Whatever is wrong is
    /// "not found".
    pub async fn avatar(&self, path: &str) -> Response<Vec<u8>> {
        let parts = &self.0;
        pictures::respond(path, &parts.runtime, &parts.session, &parts.people).await
    }

    /// The scheme `sticker`: the picture of a sticker or a custom emoji that the account's front end was given.
    pub fn sticker(&self, path: &str) -> Response<Vec<u8>> {
        stickers::pictures::respond(path, Some(&self.0.session))
    }

    /// The scheme `attachment`: the bytes of an attachment, whole or the range the request asks for.
    pub async fn attachment(&self, request: &Request<Vec<u8>>) -> Response<Vec<u8>> {
        serve::respond(request, &self.0.runtime, &self.0.session).await
    }

    /// The recovery of the connection: whoever hears that the network came back tells it.
    pub fn connectivity(&self) -> &Connectivity {
        &self.0.around.connectivity
    }

    /// The radio paths that carry the messages: an iPhone keeps the runtime open in the background while any does.
    pub fn carriers(&self) -> &Carriers {
        &self.0.around.carriers
    }

    /// From now on, `attach` follows the calls of every account as they start; what it answers runs when the scope
    /// ends. Before any account's calls start. A phone's own call screen asks.
    pub fn on_call_service_started(
        &self,
        attach: impl Fn(&Arc<CallService>) -> Box<dyn FnOnce() + Send> + Send + Sync + 'static,
    ) {
        self.0.around.call_followers.add(attach);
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

    pub fn signer_pairing(&self) -> &Arc<PairingFlow> {
        &self.0.signer_pairing
    }

    pub fn notes_to_self(&self) -> &Arc<NotesToSelf> {
        &self.0.notes_to_self
    }

    pub fn searches(&self) -> &AppSearches {
        &self.0.searches
    }

    pub fn online(&self) -> &Arc<Online> {
        &self.0.online
    }

    pub fn hidden_changes(&self) -> &HiddenChanges {
        &self.0.hidden_changes
    }

    pub fn nickname_changes(&self) -> &NicknameChanges {
        &self.0.nickname_changes
    }

    pub fn invite_changes(&self) -> &InviteChanges {
        &self.0.invite_changes
    }

    pub fn warmup(&self) -> &Warmup {
        &self.0.warmup
    }

    pub fn settings_changes(&self) -> &SettingsChanges {
        &self.0.settings_changes
    }

    pub fn code_links(&self) -> &Arc<CodeLinks> {
        &self.0.code_links
    }

    pub fn radio_ports(&self) -> &RadioPortsState {
        &self.0.radio_ports
    }

    pub fn pasteboard(&self) -> Option<&SystemPasteboard> {
        self.0.pasteboard.as_ref()
    }

    pub fn recoveries(&self) -> &Recoveries {
        &self.0.recoveries
    }

    pub fn account_setups(&self) -> &AccountSetups {
        &self.0.account_setups
    }

    pub fn root(&self) -> &Arc<Root> {
        &self.0.root
    }

    pub fn sign_up(&self) -> &Arc<SignUp> {
        &self.0.sign_up
    }

    pub fn pasted_keys(&self) -> &PastedKeys {
        &self.0.pasted_keys
    }

    pub fn secret_clipboard(&self) -> Option<&SecretCopies> {
        self.0.secret_clipboard.as_ref()
    }

    pub fn call_screen(&self) -> &dyn CallScreen {
        self.0.call_screen.as_ref()
    }

    /// What a phone's own call screen holds of the calls.
    pub fn phone_calls(&self) -> &PhoneCalls {
        &self.0.phone_calls
    }

    pub fn app_lock(&self) -> &Arc<AppLock> {
        &self.0.app_lock
    }

    pub fn owner_auth(&self) -> &dyn OwnerAuth {
        self.0.owner_auth.as_ref()
    }

    pub fn platform(&self) -> &dyn Platform {
        self.0.platform.as_ref()
    }

    pub fn network(&self) -> &dyn Network {
        self.0.network.as_ref()
    }

    /// The relay of the push server the build registers with, when it has one.
    pub fn push_relay(&self) -> Option<&str> {
        self.0.push_relay.as_deref()
    }

    pub fn picker(&self) -> &dyn Picker {
        self.0.picker.as_ref()
    }

    pub fn video_shrinker(&self) -> Option<&dyn VideoShrinker> {
        self.0.video_shrinker.as_deref()
    }

    pub fn chosen_files(&self) -> &ChosenFiles {
        &self.0.chosen_files
    }

    pub fn picked_files(&self) -> &PickedFiles {
        &self.0.picked_files
    }

    pub fn recent_offers(&self) -> &RecentOffers {
        &self.0.recent_offers
    }

    pub fn incoming_shares(&self) -> &IncomingShares {
        &self.0.incoming_shares
    }

    /// Another app shared something with this one (Android): it waits for the page, which is told. Its files become
    /// the picker's, so the page releases them as it releases those.
    pub fn share_received(&self, incoming: Incoming) {
        self.0.incoming_shares.put(incoming, &self.0.picked_files);
        self.0
            .events
            .tell(CoreEvent::ShareReceived(ShareReceived {}));
    }

    /// Push, and the accounts' choices about notifications.
    pub fn push(&self) -> &AppPush {
        &self.0.push
    }

    /// The device's push service said something without being asked: a token, or that there is none.
    pub fn push_device_event(&self, event: DeviceEvent) {
        self.0.push.device_event(event);
    }

    /// Android's service that keeps the runtime connected while the app is away.
    pub fn background(&self) -> &dyn Background {
        self.0.background.as_ref()
    }

    /// The background connection turned off by itself: Android refused the service, or the runtime would not start in
    /// it. The page reads it again.
    pub fn background_stopped(&self, stop: BackgroundConnectionStop) {
        let changed = BackgroundConnectionChanged { stop };
        self.0
            .events
            .tell(CoreEvent::BackgroundConnectionChanged(changed));
    }

    /// A phone's notifications while the app runs: what waits, what was opened, which chat is on screen.
    pub fn local_notifications(&self) -> &LocalNotifications {
        &self.0.local_notifications
    }

    /// The phone that shows the notifications. None on a computer.
    pub fn notifier(&self) -> Option<&dyn Notifier> {
        self.0.notifier.as_deref()
    }

    /// A computer's shell. None on a phone.
    pub fn desktop_shell(&self) -> Option<&dyn DesktopShell> {
        self.0.desktop_shell.as_deref()
    }

    /// What a computer's integration keeps: the notifications while the app runs, the click that waits, the user's
    /// choices, the words of the menus.
    pub fn desktop(&self) -> &Desktop {
        &self.0.desktop
    }

    /// The user chose the item `id` of the menu bar. One that is not a command of the page's is not told.
    pub fn menu_item_chosen(&self, id: &str) {
        if let Some(command) = MenuCommand::from_id(id) {
            self.0
                .events
                .tell(CoreEvent::MenuCommandChosen(MenuCommandChosen { command }));
        }
    }

    /// Where the app keeps what is this device's alone, when it has such a folder.
    pub fn device_folder(&self) -> Option<&Path> {
        self.0.device_folder.as_deref()
    }

    /// Where the app keeps what it can make again, when it has such a folder.
    pub fn cache_folder(&self) -> Option<&Path> {
        self.0.cache_folder.as_deref()
    }

    /// Where what the core tells goes. For what outlives a command and is held by the core's own state: it keeps this,
    /// not the core, which would then hold itself.
    pub(crate) fn events(&self) -> Arc<dyn EventSink> {
        Arc::clone(&self.0.events)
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
        link_previews::LinkPreviewLoad,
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
            Self::with(|builder| builder).await
        }

        /// One whose builder was told more.
        async fn with(more: impl FnOnce(CoreBuilder) -> CoreBuilder) -> Self {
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
                core: more(Core::builder(runtime, about(), Arc::new(sink))).build(),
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

    /// Two apps in one process share nothing of what is one app's (docs/core-split/README.md, D7 and G9): the recovery
    /// of the connection, the radio paths that carry the messages, and what follows the calls. An account's scope
    /// reaches those of its own core.
    #[tokio::test(flavor = "multi_thread")]
    async fn what_is_one_apps_is_not_the_other_cores() {
        let _turn = TURN.lock().await;
        let (one, other) = (App::new().await, App::new().await);
        for app in [&one, &other] {
            app.core.start();
        }
        // Each catches up once after its runtime's start.
        let caught_up = async {
            while [&one, &other]
                .iter()
                .any(|app| app.core.connectivity().requested() < 1)
            {
                tokio::time::sleep(std::time::Duration::from_millis(10)).await;
            }
        };
        tokio::time::timeout(std::time::Duration::from_secs(30), caught_up)
            .await
            .expect("a catch-up after each start");

        one.core.connectivity().network_returned();
        assert_eq!(one.core.connectivity().requested(), 2);
        assert_eq!(other.core.connectivity().requested(), 1);

        let carries = one.core.carriers().hook();
        carries(true);
        assert!(*one.core.carriers().any().borrow());
        assert!(!*other.core.carriers().any().borrow());

        // The notices of missed calls follow in both; one more follows in the first.
        one.core.on_call_service_started(|_| Box::new(|| {}));
        for (app, followers, asked) in [(&one, 2, 2), (&other, 1, 1)] {
            let id = app.add("alice");
            let session = app.core.session();
            let account = ScopeAccount {
                account_ref: id.clone(),
                account_id_hex: id,
            };
            let scope = session
                .activate(session.request(), account)
                .await
                .expect("activate");
            let around = scope.around();
            assert_eq!(around.call_followers.len(), followers);
            assert_eq!(around.connectivity.requested(), asked);
            assert_eq!(*around.carriers.any().borrow(), followers == 2);
        }
        for app in [one, other] {
            app.core.runtime().shut_down().await;
        }
    }

    /// A scheme of the core answers what its area answers: for an address that names nothing, "not found" with the
    /// area's headers. What each answers for a real address is in the areas' tests.
    #[tokio::test(flavor = "multi_thread")]
    async fn a_scheme_answers_what_its_area_answers() {
        let _turn = TURN.lock().await;
        let app = App::new().await;
        let same = |one: Response<Vec<u8>>, other: Response<Vec<u8>>| {
            assert_eq!(one.status(), http::StatusCode::NOT_FOUND);
            assert_eq!(one.status(), other.status());
            assert_eq!(one.headers(), other.headers());
            assert_eq!(one.body(), other.body());
        };
        let request = Request::builder()
            .uri("attachment://localhost/7/ab/cd")
            .body(Vec::new())
            .expect("a request");
        same(app.core.attachment(&request).await, serve::not_found());
        same(app.core.avatar("/nobody").await, pictures::not_found());
        same(
            app.core.sticker("/1/nothing"),
            stickers::pictures::respond("/1/nothing", None),
        );
        app.core.runtime().shut_down().await;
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

    /// Whoever runs the core decides what its link previews reach: the development host, nothing beyond its machine.
    #[tokio::test(flavor = "multi_thread")]
    async fn links_are_previewed_from_the_pages_the_builder_names() {
        let _turn = TURN.lock().await;
        let asked: Arc<Mutex<Vec<String>>> = Arc::default();
        let log = asked.clone();
        let pages: PageTransport = Arc::new(move |request| {
            log.lock().expect("asked").push(request.url.to_string());
            Box::pin(async { Err(crate::people::FetchError::ResolutionFailed) })
        });
        let app = App::with(|builder| builder.pages(pages)).await;
        let links = ["https://site.example/page".to_owned()];
        let load = app.core.link_previews().preview(&links, true).await;
        assert!(matches!(load, LinkPreviewLoad::Failed));
        assert_eq!(*asked.lock().expect("asked"), links);
        app.core.runtime().shut_down().await;
    }
}
