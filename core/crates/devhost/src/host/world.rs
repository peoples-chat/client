// SPDX-License-Identifier: AGPL-3.0-only
//! A world: everything one page talks to. The page's own core, the other people of its scenario with a core each,
//! and the relay and the media server they share, which are in this process and the only ones any of them knows.
//! Worlds share nothing. The one exception is a world on the tests' relay ([`World::alone_on`]): one person, whose
//! relay is in a process of its own and is other dev hosts' worlds' relay too.

use std::{
    sync::{
        Arc, Mutex, PoisonError, Weak,
        atomic::{AtomicU64, Ordering},
    },
    time::Duration,
};

use futures_util::future::try_join_all;
use pc_domain::{
    Core,
    api::app::AppInfo,
    calls::fake_media::FakeMedia,
    ports::{CoreEvent, EventSink},
    radio::MockMesh,
};
use pc_marmot::runtime::{
    AppRuntime, MarmotHost, RuntimeOwner,
    testing::{self, MemorySecretStore},
};
use pc_testkit::two_clients::{RelayEvent, TestRelay};
use serde_json::{Value, json};
use tempfile::TempDir;
use tokio::sync::{OnceCell, mpsc};

use super::{
    events,
    media_server::{Kept, MediaServer},
    platform::{self, Options, Wires},
    reach,
    scenarios::{self, Part},
    snapshot::{Frozen, KEPT_FOLDERS, Snapshot},
};
use crate::{Outbox, call};

/// How long making an account may take until its relay lists and first key package are on the world's relay.
const PUBLISHED_WITHIN: Duration = Duration::from_secs(60);

/// The sockets of a world's page. A page that loads again opens a new one while the old one closes.
#[derive(Default)]
pub(crate) struct Sockets {
    open: Mutex<Vec<(u64, mpsc::UnboundedSender<String>)>>,
    /// How many sockets there have been: the next one's number.
    joined: AtomicU64,
}

impl Sockets {
    fn open(&self) -> std::sync::MutexGuard<'_, Vec<(u64, mpsc::UnboundedSender<String>)>> {
        self.open.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Adds a socket. Its number, and whether a socket was there before it: the page was loaded again.
    pub(crate) fn join(&self, frames: mpsc::UnboundedSender<String>) -> (u64, bool) {
        let number = self.joined.fetch_add(1, Ordering::SeqCst);
        self.open().push((number, frames));
        (number, number > 0)
    }

    /// Takes a socket away. Whether none is left.
    pub(crate) fn leave(&self, number: u64) -> bool {
        let mut open = self.open();
        open.retain(|(joined, _)| *joined != number);
        open.is_empty()
    }

    pub(crate) fn is_empty(&self) -> bool {
        self.open().is_empty()
    }

    /// How many sockets there have been.
    pub(crate) fn joined(&self) -> u64 {
        self.joined.load(Ordering::SeqCst)
    }

    /// A frame to every socket.
    fn tell(&self, frame: &Value) {
        let text = frame.to_string();
        self.open()
            .retain(|(_, frames)| frames.send(text.clone()).is_ok());
    }
}

/// What the page's core tells becomes a frame for the page.
struct ToThePage(Arc<Sockets>);

impl EventSink for ToThePage {
    fn tell(&self, event: CoreEvent) {
        let (name, payload) = events::named(event);
        self.0.tell(&json!({ "event": name, "payload": payload }));
    }
}

/// The relay of a world's people.
enum Relay {
    /// The world's own, in this process.
    Own(Arc<TestRelay>),
    /// The tests', in a process of its own, at this address of this machine.
    Tests(String),
}

impl Relay {
    fn url(&self) -> &str {
        match self {
            Self::Own(relay) => relay.url(),
            Self::Tests(url) => url,
        }
    }

    /// The world's own, for as long as the world has it.
    fn own(&self) -> Option<Weak<TestRelay>> {
        match self {
            Self::Own(relay) => Some(Arc::downgrade(relay)),
            Self::Tests(_) => None,
        }
    }

    /// What it stores now. Only a world's own can be asked.
    async fn events(&self) -> Result<Vec<RelayEvent>, String> {
        match self {
            Self::Own(relay) => Ok(relay.events().await),
            Self::Tests(_) => Err("the tests' relay is not a world's to copy".to_owned()),
        }
    }
}

/// What the people of a world share, and nobody else has.
pub(crate) struct Shared {
    relay: Relay,
    /// Where what they send with a file goes.
    media_server: MediaServer,
    /// What carries their calls to each other: nothing is heard, and no microphone is opened.
    calls: FakeMedia,
    /// The air their radios share.
    radios: MockMesh,
}

impl Shared {
    async fn start() -> Result<Self, String> {
        Self::start_with((0, 0), &[], Kept::new()).await
    }

    /// With the relay and the media server on those ports, or on free ones for 0, holding that from the start.
    async fn start_with(
        (relay, media): (u16, u16),
        events: &[RelayEvent],
        blobs: Kept,
    ) -> Result<Self, String> {
        let relay = Relay::Own(Arc::new(TestRelay::start_with(relay, events).await));
        Self::with(relay, media, blobs).await
    }

    /// With the tests' relay for its relay. The media server is still the world's own.
    async fn on(relay: &str) -> Result<Self, String> {
        Self::with(Relay::Tests(relay.to_owned()), 0, Kept::new()).await
    }

    async fn with(relay: Relay, media: u16, blobs: Kept) -> Result<Self, String> {
        Ok(Self {
            relay,
            media_server: MediaServer::start_with(media, blobs)
                .await
                .map_err(|error| format!("the world's media server did not start: {error}"))?,
            calls: FakeMedia::network(),
            radios: MockMesh::new(),
        })
    }

    /// The ports of the relay and of the media server.
    fn ports(&self) -> Result<(u16, u16), String> {
        let port = |url: &str| {
            let port = url.rsplit(':').next().and_then(|port| port.parse().ok());
            port.ok_or_else(|| format!("no port in {url}"))
        };
        Ok((port(self.relay.url())?, port(self.media_server.url())?))
    }
}

/// One person's app: a core over a runtime with its own folder and its own secrets, kept in memory. The page's own, or
/// somebody else's, which has no page.
pub(crate) struct Person {
    pub(crate) name: String,
    pub(crate) core: Core,
    owner: AppRuntime,
    /// The account, once the person has one: what the scenario says of it to the page's test.
    account: Option<Value>,
    /// The scope of the person's account that a scenario acts in, opened when it first does.
    scope: OnceCell<Value>,
    /// The secrets of the person's accounts, which no keychain has.
    secrets: MemorySecretStore,
    _wires: Wires,
    folder: TempDir,
}

impl Person {
    /// Somebody whose app is started for the first time.
    async fn start(
        name: &str,
        shared: &Shared,
        events: Arc<dyn EventSink>,
        options: Options,
    ) -> Result<Self, String> {
        let new = Frozen::new(name).map_err(|error| format!("a folder for {name}: {error}"))?;
        Self::open(new, shared, events, options).await
    }

    /// Starts the person's app on what it kept.
    async fn open(
        kept: Frozen,
        shared: &Shared,
        events: Arc<dyn EventSink>,
        options: Options,
    ) -> Result<Self, String> {
        let Frozen {
            name,
            account,
            secrets,
            folder,
        } = kept;
        let name = name.as_str();
        let relay = shared.relay.url();
        // What the app has from its system: a folder for its data, one for what it can make again, and its user's.
        let [data, cache] = KEPT_FOLDERS.map(|part| folder.path().join(part));
        for made in platform::USER_FOLDERS.map(|part| folder.path().join(part)) {
            std::fs::create_dir(&made).map_err(|error| format!("a folder for {name}: {error}"))?;
        }
        // Nothing but the world's relay, and never the system's keychain.
        let mut config = testing::config(vec![relay.to_owned()], secrets.clone());
        // The world's media server, for what is sent in a chat. A group's picture and a profile's have none: MDK
        // uploads and fetches those only over HTTPS at a public address, which nothing on this machine has. So a world
        // names no server for them, and the page is told that such a picture could not be set.
        config.deployment.new_group_media_endpoints = vec![shared.media_server.url().to_owned()];
        let owner = RuntimeOwner::new(MarmotHost::new(Some(data.clone()), config));
        owner
            .start()
            .await
            .map_err(|error| format!("{name}'s runtime did not start: {error:?}"))?;
        // As the app builds its core (src-tauri/src/launch.rs), with a double where the app has its system, and
        // without the internet.
        let builder = Core::builder(owner.clone(), about(), events)
            .device_folder(Some(data))
            .cache_folder(Some(cache));
        let builder = reach::within(builder, relay, shared.relay.own());
        let (core, wires) = platform::equip(
            builder,
            options,
            folder.path(),
            relay,
            &shared.calls,
            &shared.radios,
        )
        .build();
        core.start();
        Ok(Self {
            name: name.to_owned(),
            core,
            owner,
            account,
            scope: OnceCell::new(),
            secrets,
            _wires: wires,
            folder,
        })
    }

    /// A command of this person's core, as their page would call it.
    pub(crate) async fn ask(&self, command: &str, arguments: Value) -> Result<Value, String> {
        let nobody = Outbox::new(|_, _| false);
        call(&self.core, command, arguments, &nobody)
            .ok_or_else(|| format!("no command {command}"))?
            .await
            .map_err(|refused| format!("{}: {command} was refused: {refused}", self.name))
    }

    /// Makes the person's account under their name and waits until others can start a chat with them.
    pub(crate) async fn sign_up(&mut self) -> Result<(), String> {
        let profile = json!({
            "name": self.name,
            "displayName": self.name,
            "nip05": reach::address_of(&self.name),
        });
        let created = self
            .ask("create_identity", json!({ "profile": profile }))
            .await?;
        let account = created["account"].clone();
        let reference = json!({ "accountRef": account["label"] });
        let published = async {
            loop {
                let readiness = self
                    .ask("account_setup_readiness", reference.clone())
                    .await?;
                match readiness.as_str() {
                    Some("networkReady") => return Ok(()),
                    Some("recoveryRequired") => {
                        return Err(format!("{}'s account could not be published", self.name));
                    }
                    _ => tokio::time::sleep(Duration::from_millis(20)).await,
                }
            }
        };
        tokio::time::timeout(PUBLISHED_WITHIN, published)
            .await
            .map_err(|_| format!("{}'s account was not published in time", self.name))??;
        self.account = Some(account);
        Ok(())
    }

    /// Which of the accounts on the person's device is theirs to a scenario, when the device has several.
    pub(crate) fn uses(&mut self, account: Value) {
        self.account = Some(account);
    }

    /// The person's account, as `create_identity` answered it.
    pub(crate) fn account(&self) -> Result<&Value, String> {
        self.account
            .as_ref()
            .ok_or_else(|| format!("{} has no account", self.name))
    }

    /// The scope of the person's account that a scenario acts in.
    pub(crate) async fn scope(&self) -> Result<Value, String> {
        let opened = self.scope.get_or_try_init(|| async {
            let account = json!({ "accountRef": self.account()?["label"] });
            let scope = self.ask("activate_account_scope", account).await?;
            Ok::<_, String>(scope["scopeId"].clone())
        });
        opened.await.cloned()
    }

    /// What a test may know of the person: the name, and the account's ids if there is one.
    fn about(&self) -> Value {
        let account = self.account.as_ref();
        json!({
            "name": self.name,
            "npub": account.map(|account| account["npub"].clone()),
            "accountIdHex": account.map(|account| account["accountIdHex"].clone()),
        })
    }
}

/// What this build is: the dev host's own version, and the MDK it links, which its build script reads (`build.rs`).
fn about() -> AppInfo {
    AppInfo {
        version: env!("CARGO_PKG_VERSION").to_owned(),
        mdk_version: env!("MDK_VERSION").to_owned(),
        mdk_commit: env!("MDK_COMMIT").to_owned(),
    }
}

pub(crate) struct World {
    /// The scenario it was made of.
    pub(crate) scenario: String,
    /// What it was made with besides.
    pub(crate) options: Options,
    /// The person whose app the page is.
    pub(crate) page: Person,
    pub(crate) sockets: Arc<Sockets>,
    others: Vec<Person>,
    /// What its people share, until it ends.
    shared: Mutex<Option<Shared>>,
    /// The snapshot it started from, whose ports it has until it ends.
    from: Option<Arc<Snapshot>>,
    /// What somebody of the scenario does once the page follows its calls, until it was begun.
    part: Mutex<Option<Part>>,
}

/// A world while its scenario fills it.
pub(crate) struct Empty {
    shared: Shared,
    /// The person whose app the page is. A scenario that leaves them alone has a new install.
    pub(crate) page: Person,
    others: Vec<Person>,
}

impl Empty {
    /// One more person, with an app and no account yet.
    pub(crate) async fn person(&mut self, name: &str) -> Result<&mut Person, String> {
        // Nobody listens to what another person's core tells: they have no page.
        let nobody: Arc<dyn EventSink> = Arc::new(|_: CoreEvent| {});
        // On a Mac, as a world's page is unless it says otherwise.
        let person = Person::start(name, &self.shared, nobody, Options::default()).await?;
        self.others.push(person);
        Ok(self.others.last_mut().expect("just added"))
    }

    /// The person whose app the page is, and the others in the order they were added.
    pub(crate) fn everybody(&self) -> (&Person, &[Person]) {
        (&self.page, &self.others)
    }
}

impl World {
    /// A new world of that scenario, built by its people. Its relay and its media server are on this machine, each
    /// on a port of its own.
    pub(crate) async fn make(scenario: &str, options: Options) -> Result<Self, String> {
        let named = scenarios::named(scenario)?;
        let mut world = Self::built(named.state, options).await?;
        scenario.clone_into(&mut world.scenario);
        world.part = Mutex::new(named.part);
        world.settle().await?;
        Ok(world)
    }

    /// A world of the scenario `alone` on the tests' relay, which is on this machine in a process of its own. The
    /// worlds of other dev hosts are on it too: each is one person's app, as the end-to-end scenarios have them
    /// (docs/e2e.md).
    pub(crate) async fn alone_on(relay: &str, options: Options) -> Result<Self, String> {
        let world = Self::filled(Shared::on(relay).await?, scenarios::ALONE, options).await?;
        world.settle().await?;
        Ok(world)
    }

    /// The world in that state of a scenario, before the page's device has the settings its address names.
    async fn built(state: &str, options: Options) -> Result<Self, String> {
        scenarios::begun_again(|| async {
            Self::filled(Shared::start().await?, state, options.clone()).await
        })
        .await
    }

    async fn filled(shared: Shared, state: &str, options: Options) -> Result<Self, String> {
        let sockets = Arc::new(Sockets::default());
        let told: Arc<dyn EventSink> = Arc::new(ToThePage(sockets.clone()));
        let page = Person::start("me", &shared, told, options.clone()).await?;
        let mut empty = Empty {
            shared,
            page,
            others: Vec::new(),
        };
        scenarios::fill(state, &mut empty).await?;
        let Empty {
            shared,
            mut page,
            others,
        } = empty;
        // What the scenario had open as the page's person is nobody's, as when the app's web view loads a page.
        page.scope = OnceCell::new();
        page.core.page_replaced();
        Ok(Self {
            scenario: state.to_owned(),
            options,
            page,
            sockets,
            others,
            shared: Mutex::new(Some(shared)),
            from: None,
            part: Mutex::default(),
        })
    }

    /// The settings of the page's device that its address names. Previews are off on a new install. Nobody has
    /// answered a new install's question about diagnostics; at first somebody declined on a world's device, as on
    /// the fake's, and `diagnostics=ask` leaves it a new install's.
    async fn settle(&self) -> Result<(), String> {
        if self.options.previews {
            let on = json!({ "enabled": true });
            self.page.ask("set_link_previews_enabled", on).await?;
        }
        if !self.options.diagnostics_unanswered {
            let declined = json!({ "enabled": false });
            self.page
                .ask("set_usage_diagnostics_consent", declined)
                .await?;
        }
        Ok(())
    }

    /// A scenario's state, built once on a Mac and frozen: its people's apps are closed, and what they kept is the
    /// snapshot's, with what their relay and their media server held. The snapshot holds the two ports.
    pub(crate) async fn frozen(state: &str) -> Result<Snapshot, String> {
        let world = Self::built(state, Options::of_a_snapshot_s_builder()).await?;
        let shared = world.shared().take().ok_or("a world that ended")?;
        let ports = shared.ports()?;
        let events = shared.relay.events().await?;
        let blobs = shared.media_server.kept();
        // Closed first: what an app keeps is whole on the disk once its runtime has shut down.
        for person in world.everybody() {
            person.owner.shut_down().await;
        }
        let kept = |person: &Person| {
            let (account, from) = (person.account.as_ref(), person.folder.path());
            Frozen::copy_of(&person.name, account, &person.secrets, from)
                .map_err(|error| format!("{}'s folders were not copied: {error}", person.name))
        };
        let page = kept(&world.page)?;
        let others = world.others.iter().map(kept).collect::<Result<_, _>>()?;
        drop((shared, world));
        let snapshot = Snapshot::new(ports, events, blobs, page, others);
        snapshot.hold().await?;
        Ok(snapshot)
    }

    /// A world from a snapshot of its scenario's state: every app starts on a copy of what it kept, and the relay
    /// and the media server hold what they held, on the snapshot's ports. No other world of the snapshot may be
    /// there.
    pub(crate) async fn of(
        snapshot: &Arc<Snapshot>,
        scenario: &str,
        options: Options,
    ) -> Result<Self, String> {
        let part = scenarios::named(scenario)?.part;
        let thawed = |person: &Frozen| {
            let copy = person.thawed();
            copy.map_err(|error| format!("{}'s folders were not copied: {error}", person.name))
        };
        let page = thawed(&snapshot.page)?;
        let others: Vec<Frozen> = snapshot
            .others
            .iter()
            .map(thawed)
            .collect::<Result<_, _>>()?;
        // Its ports are free once the world before this one is gone; then they are this world's.
        snapshot.hold().await?;
        snapshot.release();
        let ports = (snapshot.relay_port, snapshot.media_port);
        let shared = Shared::start_with(ports, &snapshot.events, snapshot.blobs.clone()).await?;
        let sockets = Arc::new(Sockets::default());
        let told: Arc<dyn EventSink> = Arc::new(ToThePage(sockets.clone()));
        let nobody = || -> Arc<dyn EventSink> { Arc::new(|_: CoreEvent| {}) };
        let (page, others) = tokio::try_join!(
            Person::open(page, &shared, told, options.clone()),
            try_join_all(others.into_iter().map(|person| Person::open(
                person,
                &shared,
                nobody(),
                Options::default()
            ))),
        )?;
        let world = Self {
            scenario: scenario.to_owned(),
            options,
            page,
            sockets,
            others,
            shared: Mutex::new(Some(shared)),
            from: Some(snapshot.clone()),
            part: Mutex::new(part),
        };
        world.settle().await?;
        Ok(world)
    }

    fn shared(&self) -> std::sync::MutexGuard<'_, Option<Shared>> {
        self.shared.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn everybody(&self) -> impl Iterator<Item = &Person> {
        std::iter::once(&self.page).chain(&self.others)
    }

    /// Somebody else of the world, by name.
    pub(crate) fn other(&self, name: &str) -> Result<&Person, String> {
        let found = self.others.iter().find(|person| person.name == name);
        found.ok_or_else(|| format!("nobody of this world is called {name}"))
    }

    /// The page follows its calls in that scope of its person's account: what the scenario has somebody do then
    /// begins, once in the world's life.
    pub(crate) fn page_follows_calls(self: &Arc<Self>, scope: Value) {
        let part = self
            .part
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .take();
        let Some(part) = part else { return };
        let world = self.clone();
        tokio::spawn(async move {
            if let Err(why) = scenarios::calls::play(part, &world, scope).await {
                // Nobody waits for it: who reads the dev host's output sees why the page's call did not come.
                eprintln!("pc-devhost: a scenario's call was not played: {why}");
            }
        });
    }

    /// Every connection of a call in the world is lost, as when the network goes away.
    pub(crate) fn lose_calls(&self) {
        if let Some(shared) = self.shared().as_ref() {
            shared.calls.cut();
        }
    }

    /// The other people, for the page's test.
    pub(crate) fn people(&self) -> Value {
        self.others.iter().map(Person::about).collect()
    }

    /// The page's own person, for the page's test: without an account's ids in a new install.
    pub(crate) fn me(&self) -> Value {
        self.page.about()
    }

    /// Closes every runtime of the world, and its relay and media server. Its folders go when it is dropped. The
    /// snapshot it was from has its ports again, for its next world.
    pub(crate) async fn end(&self) {
        for person in self.everybody() {
            person.owner.shut_down().await;
        }
        let shared = self.shared().take();
        drop(shared);
        if let Some(snapshot) = &self.from {
            // Without them the next world of the snapshot still starts, if nothing else took a port meanwhile.
            let _ = snapshot.hold().await;
        }
    }
}

#[cfg(test)]
mod tests {
    use pc_domain::chats::people::{FetchError, FetchRequest};

    use super::*;

    /// About names the MDK the workspace locks, as the app's does: the dev host is built from the same lock.
    #[test]
    fn about_names_the_mdk_the_workspace_locks() {
        let lock = include_str!("../../../../../src-tauri/Cargo.lock");
        let about = about();
        let version = format!(
            "name = \"marmot-app\"\nversion = \"{}\"\n",
            about.mdk_version
        );
        assert!(lock.contains(&version), "{}", about.mdk_version);
        assert_eq!(about.mdk_commit.len(), 40);
        assert!(lock.contains(&format!("#{}\"", about.mdk_commit)));
    }

    /// Whom the world's domain says `name` is, as the page's person's core asks it.
    async fn named(person: &Person, name: &str) -> Value {
        let address = format!("https://example.com/.well-known/nostr.json?name={name}");
        let request = FetchRequest {
            url: address.parse().expect("an address"),
            accept: "application/json",
            timeout: Duration::from_secs(1),
            max_bytes: 1024,
            media_types: &[],
        };
        let fetch = person.core.people().transport().clone();
        let answered = fetch(request).await.expect("the domain answers");
        let answered: Value = serde_json::from_slice(&answered).expect("JSON");
        answered["names"].clone()
    }

    /// The app's fetcher refuses an address of this machine as not public, without asking anyone. A world's finds no
    /// address at all, so this is what tells the two apart with or without a network.
    #[test]
    fn a_world_s_people_fetch_nothing() {
        crate::host::testing::runtime().block_on(async {
            let world = World::make("new", Options::default())
                .await
                .expect("a world");
            let request = FetchRequest {
                url: "https://127.0.0.1/picture.png".parse().expect("an address"),
                accept: "*/*",
                timeout: Duration::from_secs(1),
                max_bytes: 1024,
                media_types: &[],
            };
            let fetch = world.page.core.people().transport().clone();
            assert_eq!(fetch(request).await, Err(FetchError::ResolutionFailed));
            world.end().await;
        });
    }

    /// What a person's subscriptions send, each message as the JSON a page gets.
    type Sent = Arc<Mutex<Vec<Value>>>;

    /// Keeps what a person's core sends, and says of each update that it was handled, as a page does: the next
    /// comes only then.
    fn collecting(core: &Core) -> (Outbox, Sent) {
        let sent = Sent::default();
        let (kept, core) = (sent.clone(), core.clone());
        let outbox = Outbox::new(move |_, message| {
            let handled = json!({ "subId": message["subId"] });
            kept.lock().expect("sent").push(message);
            let nobody = Outbox::new(|_, _| false);
            let acknowledged = call(&core, "ack_subscription", handled, &nobody);
            tokio::spawn(acknowledged.expect("the command"));
            true
        });
        (outbox, sent)
    }

    /// The call of the newest list a person was sent, once it is as `wanted`.
    async fn call_that(sent: &Sent, what: &str, wanted: impl Fn(&Value) -> bool) -> Value {
        let found = async {
            loop {
                let newest = sent.lock().expect("sent").last().cloned();
                let call = newest.map(|list| list["data"]["calls"][0].clone());
                if let Some(call) = call.filter(&wanted) {
                    return call;
                }
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
        };
        tokio::time::timeout(Duration::from_secs(60), found)
            .await
            .unwrap_or_else(|_| panic!("{what}: {:?}", sent.lock().expect("sent").last()))
    }

    /// The calls of a person's scope as they change.
    async fn follow_calls(person: &Person, scope: &Value) -> Sent {
        let (outbox, sent) = collecting(&person.core);
        let asked = json!({ "scopeId": scope, "channel": "calls" });
        call(&person.core, "open_call_changes", asked, &outbox)
            .expect("the command")
            .await
            .expect("the calls");
        sent
    }

    async fn scope_of(person: &Person, account: &Value) -> Value {
        person
            .ask("activate_account_scope", json!({ "accountRef": account }))
            .await
            .expect("a scope")["scopeId"]
            .clone()
    }

    /// What `asks` answers, once it answers something.
    async fn until<T, Asked>(what: &str, asks: impl Fn() -> Asked) -> T
    where
        Asked: Future<Output = Option<T>>,
    {
        let found = async {
            loop {
                if let Some(found) = asks().await {
                    return found;
                }
                tokio::time::sleep(Duration::from_millis(50)).await;
            }
        };
        tokio::time::timeout(Duration::from_secs(60), found)
            .await
            .unwrap_or_else(|_| panic!("{what}"))
    }

    /// The private key NIP-19 gives as its example.
    const NSEC: &str = "nsec1vl029mgpspedva04g90vltkh6fvh240zqtv9k0t9af8935ke9laqsnlfe5";

    /// The key on the clipboard is pasted into the sign-in's form, and the form is left: whether the key was taken off
    /// the clipboard.
    async fn pasted_key_cleared(me: &Person) -> Result<Value, String> {
        me.ask("key_paste_began", json!({})).await?;
        me.ask("key_paste_made", json!({ "text": NSEC })).await?;
        me.ask("key_form_left", json!({})).await
    }

    async fn a_chat_with_ana(world: &World) -> (Value, Value, Value) {
        let (me, ana) = (&world.page, &world.others[0]);
        let ana_s = ana.account.clone().expect("Ana's account");
        let created = me
            .ask("create_identity", json!({ "profile": null }))
            .await
            .expect("an account");
        let mine = scope_of(me, &created["account"]["label"]).await;
        let start = json!({
            "scopeId": mine,
            "memberRef": ana_s["npub"],
            "disappearingMessageSecs": 0,
        });
        let group = me
            .ask("start_direct_conversation", start)
            .await
            .expect("a chat");
        let hers = scope_of(ana, &ana_s["label"]).await;
        let invited = json!({ "scopeId": hers, "groupIdHex": group });
        until("Ana accepts the chat", || async {
            let accepted = ana.ask("accept_group_invite", invited.clone()).await;
            accepted.ok()
        })
        .await;
        (mine, hers, group)
    }

    /// The chats of one of the page's views, in the list's order: what each is called, and all of it.
    async fn listed_chats(me: &Person, scope: &Value, view: &str) -> Vec<(String, Value)> {
        let query = json!({ "view": view, "filter": [] });
        let ids = me
            .ask("chat_list_ids", json!({ "scopeId": scope, "query": query }))
            .await
            .expect("the chats");
        let mut chats = Vec::new();
        for id in ids.as_array().expect("ids") {
            let asked = json!({ "scopeId": scope, "groupIdHex": id });
            let chat = me
                .ask("presented_chat_list_row", asked)
                .await
                .expect("a chat");
            let title = chat["presentation"]["title"]["text"].as_str();
            chats.push((title.expect("a title").to_owned(), chat));
        }
        chats
    }

    /// What the scenario `default` is: the page's person has an account, and each of her chats is in the state the
    /// fake's chat of that name starts in. Her scope, and the chat with Ana.
    async fn is_the_fake_s_first_state(world: &World) -> (Value, Value) {
        let me = &world.page;
        // The account is there for the page to open: the scenario's own scope of it is closed.
        assert!(!me.scope.initialized());
        let accounts = me.ask("list_accounts", json!({})).await.expect("accounts");
        let accounts = accounts["accounts"].as_array().expect("accounts");
        // Her device has a second profile, and hers is the one it opens: the first the core lists.
        let names: Vec<_> = accounts.iter().map(|one| &one["displayName"]).collect();
        assert_eq!(names, ["Ava", "Bo Marsh"]);
        assert_eq!(world.me()["npub"], accounts[0]["npub"]);
        // Everybody has a Nostr address at the world's one domain, which names them and nobody else.
        for (name, id) in [("ava", &accounts[0]), ("bo", &accounts[1])] {
            assert_eq!(named(me, name).await, json!({ name: id["accountIdHex"] }));
        }
        assert_eq!(named(me, "nobody").await, json!({}));
        let others = world.people();
        let names: Vec<_> = others.as_array().expect("people").iter().collect();
        assert_eq!(
            names.iter().map(|one| &one["name"]).collect::<Vec<_>>(),
            ["Ana", "Ben", "Carla"]
        );
        let mine = scope_of(me, &accounts[0]["label"]).await;

        // The chat list, in the fake's order: the pinned one, then the latest first.
        let chats = listed_chats(me, &mine, "chats").await;
        let titles: Vec<_> = chats.iter().map(|(title, _)| title.as_str()).collect();
        assert_eq!(
            titles,
            [
                "Weekend trip",
                "Ana",
                "Book club",
                "Ben",
                "Neighbours",
                "Choir"
            ]
        );
        let chat = |title: &str| {
            let found = chats.iter().find(|(known, _)| known == title);
            &found.unwrap_or_else(|| panic!("no chat {title}")).1
        };
        let last = |title: &str| chat(title)["row"]["lastMessage"]["plaintext"].clone();
        let unread = |title: &str| {
            let row = &chat(title)["row"];
            (
                row["unreadCount"].as_u64().expect("a count"),
                row["unreadMentionCount"].as_u64().expect("a count"),
            )
        };
        assert_eq!(chat("Weekend trip")["row"]["pinned"], true);
        assert_eq!(last("Weekend trip"), "Who brings the tent?");
        assert_eq!(unread("Weekend trip"), (0, 0));
        assert_eq!(last("Ana"), "See you at eight");
        assert_eq!(unread("Ana"), (2, 0));
        assert_eq!(chat("Ana")["row"]["conversationKind"], "direct");
        assert_eq!(last("Book club"), "The next one is on Friday");
        assert_eq!(unread("Book club"), (3, 1));
        assert_eq!(last("Ben"), "On my way");
        assert_eq!(unread("Ben"), (0, 0));
        assert_eq!(
            chat("Ben")["preview"],
            json!({
                "type": "draft",
                "draft": {
                    "text": "I will be a bit",
                    "textTruncated": false,
                    "attachmentCount": 0,
                    "attachmentKind": null,
                },
            })
        );
        assert_eq!(last("Neighbours"), "The lift works again");
        assert_eq!(chat("Neighbours")["row"]["muted"], true);
        assert_eq!(chat("Neighbours")["row"]["mutedUntilMs"], Value::Null);
        assert_eq!(unread("Neighbours"), (0, 0));
        assert_eq!(chat("Choir")["row"]["pendingConfirmation"], true);
        assert_eq!(chat("Choir")["preview"], json!({ "type": "invitation" }));
        // An invitation is not counted as unread, nor is a group she has left.
        let unread_ones = listed_chats(me, &mine, "unread").await;
        let titles: Vec<_> = unread_ones
            .iter()
            .map(|(title, _)| title.as_str())
            .collect();
        assert_eq!(titles, ["Ana", "Book club"]);

        let archived = listed_chats(me, &mine, "archived").await;
        assert_eq!(archived.len(), 1);
        assert_eq!(archived[0].0, "Old flat");
        assert_eq!(archived[0].1["row"]["archived"], true);
        assert_eq!(
            archived[0].1["row"]["lastMessage"]["plaintext"],
            "Thanks for everything"
        );
        let left = listed_chats(me, &mine, "left").await;
        assert_eq!(left.len(), 1);
        assert_eq!(left[0].0, "Running group");
        assert_eq!(left[0].1["row"]["selfMembership"], "left");
        // Her leaving is the last that happened there, and before the invitation: a page that lists the group she
        // left among her chats has it last.
        let sorted_at = |chat: &Value| chat["row"]["activitySortAt"].as_u64().expect("a time");
        assert!(sorted_at(&left[0].1) < sorted_at(chat("Choir")));

        // Who manages what, as in the fake: she alone "Weekend trip", she and Ana "Neighbours", Ana "Book club".
        let ana = &others[0]["accountIdHex"];
        let her = &accounts[0]["accountIdHex"];
        for (title, admins) in [
            ("Weekend trip", vec![her]),
            ("Neighbours", vec![her, ana]),
            ("Book club", vec![ana]),
        ] {
            let asked = json!({
                "scopeId": mine,
                "groupIdHex": chat(title)["row"]["groupIdHex"],
            });
            let roster = me.ask("group_roster", asked).await.expect("a roster");
            let members = roster["members"].as_array().expect("members");
            assert_eq!(members.len(), 4, "{title}");
            let managing: Vec<_> = members
                .iter()
                .filter(|member| member["isAdmin"] == true)
                .map(|member| &member["memberIdHex"])
                .collect();
            assert_eq!(managing, admins, "{title}");
        }
        (mine.clone(), chat("Ana")["row"]["groupIdHex"].clone())
    }

    /// The scenario `default` is the fake's first state, made by people.
    #[test]
    fn the_default_scenario_has_the_chats_the_fake_starts_with() {
        crate::host::testing::runtime().block_on(async {
            let _turn = crate::host::testing::default_s_turn().await;
            let world = World::make("default", Options::default())
                .await
                .expect("a world");
            is_the_fake_s_first_state(&world).await;
            world.end().await;
        });
    }

    /// A world from a snapshot is what its scenario built, and its people are alive in it: what one of them does
    /// reaches the page's person. What happens in it is that world's alone, so the snapshot's next world is the
    /// scenario's again, on the same ports.
    #[test]
    fn a_world_from_a_snapshot_is_its_scenario_s_and_its_people_go_on() {
        crate::host::testing::runtime().block_on(async {
            let _turn = crate::host::testing::default_s_turn().await;
            let snapshot = World::frozen("default").await.expect("a snapshot");
            let snapshot = Arc::new(snapshot);
            let mut starts = Vec::new();
            for _ in 0..2 {
                let started = std::time::Instant::now();
                let world = World::of(&snapshot, "default", Options::default())
                    .await
                    .expect("a world");
                starts.push(started.elapsed());
                let ports = world.shared().as_ref().expect("a world").ports();
                assert_eq!(ports, Ok((snapshot.relay_port, snapshot.media_port)));
                let (mine, with_ana) = is_the_fake_s_first_state(&world).await;

                // Ana writes once more: the chat has three unread.
                let (me, ana) = (&world.page, &world.others[0]);
                let hers = scope_of(ana, &ana.account().expect("Ana's account")["label"]).await;
                let said = json!({
                    "scopeId": hers,
                    "groupIdHex": with_ana,
                    "text": "Bring the tickets",
                    "tags": [],
                    "clientToken": "after the snapshot",
                });
                ana.ask("send_text_with_client_token", said)
                    .await
                    .expect("sent");
                let chat = json!({ "scopeId": mine, "groupIdHex": with_ana });
                let row = until("Ana's message arrives", || async {
                    let row = me.ask("presented_chat_list_row", chat.clone()).await;
                    row.ok()
                        .filter(|row| row["row"]["lastMessage"]["plaintext"] == "Bring the tickets")
                })
                .await;
                assert_eq!(row["row"]["unreadCount"], 3);
                world.end().await;
            }
            eprintln!("a world of `default` from its snapshot started in {starts:?}");
        });
    }

    /// The people of a world reach each other's calls: every core has an engine on the world's own network, where no
    /// microphone is opened and nothing is heard.
    #[test]
    fn a_call_between_the_page_and_another_person_of_its_world_connects() {
        crate::host::testing::runtime().block_on(async {
            let world = World::make("new", Options::default())
                .await
                .expect("a world");
            let (me, ana) = (&world.page, &world.others[0]);
            let (mine, hers, group) = a_chat_with_ana(&world).await;
            let my_calls = follow_calls(me, &mine).await;
            let her_calls = follow_calls(ana, &hers).await;

            // The page calls, it rings at Ana's, she takes it, and both are connected.
            let calling = json!({ "scopeId": mine, "groupIdHex": group, "video": false });
            let placed = me.ask("start_call", calling).await.expect("a call");
            let rings = |call: &Value| call["state"]["type"] == "ringing";
            let ringing = call_that(&her_calls, "it rings at Ana's", rings).await;
            assert_eq!(ringing["callId"], placed["callId"]);
            let taken = json!({ "scopeId": hers, "callId": placed["callId"] });
            ana.ask("accept_call", taken).await.expect("Ana takes it");
            let connected = |call: &Value| call["media"] == "connected";
            call_that(&my_calls, "the page is connected", connected).await;
            call_that(&her_calls, "Ana is connected", connected).await;
            world.end().await;
        });
    }

    /// A phone has a call screen of its own, which is told of the page's calls and takes them. Its loudspeaker is the
    /// system's: the page asks for it, and the system says where the sound went.
    #[test]
    fn a_phone_s_own_call_screen_moves_the_sound_of_a_call_and_says_where_it_went() {
        crate::host::testing::runtime().block_on(async {
            let options = Options::read(&json!({ "phone": "" })).expect("options");
            let world = World::make("new", options).await.expect("a world");
            let (me, ana) = (&world.page, &world.others[0]);
            let (mine, hers, group) = a_chat_with_ana(&world).await;
            let my_calls = follow_calls(me, &mine).await;
            let her_calls = follow_calls(ana, &hers).await;
            let calling = json!({ "scopeId": mine, "groupIdHex": group, "video": false });
            let placed = me.ask("start_call", calling).await.expect("a call");
            let rings = |call: &Value| call["state"]["type"] == "ringing";
            call_that(&her_calls, "it rings at Ana's", rings).await;
            let taken = json!({ "scopeId": hers, "callId": placed["callId"] });
            ana.ask("accept_call", taken).await.expect("Ana takes it");
            let connected = |call: &Value| call["media"] == "connected";
            call_that(&my_calls, "the page is connected", connected).await;

            // What the page is told, as a socket of its own hears it.
            let (frames, mut told) = mpsc::unbounded_channel();
            world.sockets.join(frames);
            for (speaker, route) in [(true, "speaker"), (false, "earpiece")] {
                let asking =
                    json!({ "scopeId": mine, "callId": placed["callId"], "speaker": speaker });
                me.ask("set_call_speaker", asking).await.expect("asked");
                let said = async {
                    loop {
                        let frame = told.recv().await.expect("a frame");
                        let frame: Value = serde_json::from_str(&frame).expect("JSON");
                        if frame["event"] == "callAudioChanged" {
                            return frame["payload"]["audio"].clone();
                        }
                    }
                };
                let audio = tokio::time::timeout(Duration::from_secs(30), said)
                    .await
                    .expect("the system says where the sound went");
                assert_eq!(audio["callId"], placed["callId"], "{audio}");
                assert_eq!(audio["route"], route, "{audio}");
            }
            world.end().await;
        });
    }

    /// An Android phone has a service that keeps the app connected while it is away. Its choice is on until it is
    /// turned off, and turning it on needs the owner's leave to notify. No other device has one.
    #[test]
    fn an_android_phone_keeps_the_app_connected_unless_its_owner_turns_that_off() {
        crate::host::testing::runtime().block_on(async {
            let status = |available: bool, enabled: bool, allowed: bool| {
                json!({ "available": available, "enabled": enabled, "notificationsAllowed": allowed })
            };
            for (asked, allowed) in [
                (json!({ "phone": "android" }), false),
                (json!({ "phone": "android", "notifications": "granted" }), true),
            ] {
                let options = Options::read(&asked).expect("options");
                let world = World::make("new", options).await.expect("a world");
                let me = &world.page;
                let now = me.ask("background_connection", json!({})).await;
                assert_eq!(now, Ok(status(true, true, allowed)));
                let created = me
                    .ask("create_identity", json!({ "profile": null }))
                    .await
                    .expect("an account");
                let set = |enabled: bool| {
                    let asking = json!({ "accountRef": created["account"]["label"], "enabled": enabled });
                    me.ask("set_background_connection_enabled", asking)
                };
                assert_eq!(set(false).await, Ok(status(true, false, allowed)));
                let on = set(true).await;
                if allowed {
                    assert_eq!(on, Ok(status(true, true, true)));
                } else {
                    // Nobody was asked whether the app may notify, and this does not ask.
                    let refused = on.expect_err("refused");
                    assert!(refused.contains("notificationPermissionNeeded"), "{refused}");
                }
                world.end().await;
            }
            for other in [json!({ "phone": "ios" }), json!({})] {
                let options = Options::read(&other).expect("options");
                let world = World::make("new", options).await.expect("a world");
                let now = world.page.ask("background_connection", json!({})).await;
                assert_eq!(now, Ok(status(false, false, false)), "{other}");
                world.end().await;
            }
        });
    }

    /// A device has radios near it, none paired. On a Mac the page finds its radio on a USB port and over Bluetooth,
    /// pairs it on the cable, and has it connected; the serial adapter beside it does not answer as a radio.
    #[test]
    fn a_mac_finds_its_radio_on_the_cable_and_over_bluetooth_and_pairs_it() {
        crate::host::testing::runtime().block_on(async {
            let world = World::make("new", Options::default())
                .await
                .expect("a world");
            let me = &world.page;
            let created = me
                .ask("create_identity", json!({ "profile": null }))
                .await
                .expect("an account");
            let mine = scope_of(me, &created["account"]["label"]).await;
            let state = || me.ask("radio_state", json!({ "scopeId": mine }));
            let before = state().await.expect("a state");
            assert_eq!(before["radio"], Value::Null, "{before}");
            assert_eq!(before["canPair"], true);
            assert_eq!(before["pairsBy"], json!(["usb", "bluetooth"]));

            let ports = |link: Value| me.ask("radio_ports", json!({ "scopeId": mine, "link": link }));
            let paths = |listed: Value| -> Vec<String> {
                let listed = listed.as_array().expect("ports").clone();
                let path = |port: Value| port["path"].as_str().expect("a path").to_owned();
                listed.into_iter().map(path).collect()
            };
            let cable = ["/dev/cu.usbmodem1101", "/dev/cu.usbserial-0001"];
            let over_usb = ports(json!("usb")).await.expect("listed");
            assert_eq!(over_usb[0]["description"], "T1000-E", "{over_usb}");
            assert_eq!(over_usb[0]["link"], "usb");
            assert_eq!(paths(over_usb), cable);
            // The nearer one first.
            let scan = ports(json!("bluetooth")).await.expect("listed");
            let found = json!({
                "path": "ble:C8:2B:96:0A:4F:2A", "description": "MeshCore-4F2A", "link": "bluetooth",
                "signalDbm": -58,
            });
            assert_eq!(scan[0], found);
            assert_eq!(scan[1]["description"], "MeshCore-91C7", "{scan}");
            assert_eq!(scan.as_array().map(Vec::len), Some(2));
            let every = paths(ports(Value::Null).await.expect("listed"));
            assert_eq!(every.len(), 4, "{every:?}");

            let pair = |path: &str| me.ask("pair_radio", json!({ "scopeId": mine, "path": path }));
            let refused = pair(cable[1]).await.expect_err("no radio answers there");
            assert!(refused.contains("pair_radio was refused"), "{refused}");
            pair(cable[0]).await.expect("paired");
            let radio = until("the radio is connected", || async {
                let state = state().await.ok()?;
                Some(state["radio"].clone()).filter(|radio| radio["connected"] == true)
            })
            .await;
            assert_eq!(radio["name"], "MeshCore-4F2A", "{radio}");
            assert_eq!(radio["mesh"], "meshcore");
            assert_eq!(radio["port"], cable[0]);
            assert_eq!(radio["link"], "usb");
            assert_eq!(radio["expectedPreset"], true);
            world.end().await;
        });
    }

    /// A phone finds its radios over Bluetooth and pairs one; an Android phone has its own on the cable too, and a
    /// computer that is no Mac has the cable alone.
    #[test]
    fn a_phone_pairs_a_radio_over_bluetooth_and_other_devices_pair_by_what_they_have() {
        crate::host::testing::runtime().block_on(async {
            for (asked, pairs_by, own) in [
                (
                    json!({ "phone": "ios" }),
                    json!(["bluetooth"]),
                    "ble:C8:2B:96:0A:4F:2A",
                ),
                (
                    json!({ "phone": "android" }),
                    json!(["usb", "bluetooth"]),
                    "usb:/dev/bus/usb/001/002",
                ),
                (
                    json!({ "computer": "linux" }),
                    json!(["usb"]),
                    "/dev/cu.usbmodem1101",
                ),
            ] {
                let options = Options::read(&asked).expect("options");
                let world = World::make("new", options).await.expect("a world");
                let me = &world.page;
                let created = me
                    .ask("create_identity", json!({ "profile": null }))
                    .await
                    .expect("an account");
                let mine = scope_of(me, &created["account"]["label"]).await;
                let state = || me.ask("radio_state", json!({ "scopeId": mine }));
                assert_eq!(
                    state().await.expect("a state")["pairsBy"],
                    pairs_by,
                    "{asked}"
                );
                me.ask("pair_radio", json!({ "scopeId": mine, "path": own }))
                    .await
                    .expect("paired");
                let radio = until("the radio is connected", || async {
                    let state = state().await.ok()?;
                    Some(state["radio"].clone()).filter(|radio| radio["connected"] == true)
                })
                .await;
                assert_eq!(radio["name"], "MeshCore-4F2A", "{asked}: {radio}");
                assert_eq!(radio["port"], own, "{asked}");
                me.ask("forget_radio", json!({ "scopeId": mine }))
                    .await
                    .expect("forgotten");
                assert_eq!(state().await.expect("a state")["radio"], Value::Null);
                world.end().await;
            }
        });
    }

    /// What the page sends with its file, and the same as the page gives it to a command.
    const NOTE: &[u8] = b"A note for Ana, kept by the world.";
    const NOTE_BASE64: &str = "QSBub3RlIGZvciBBbmEsIGtlcHQgYnkgdGhlIHdvcmxkLg==";

    /// A file goes from the page to the world's media server, encrypted, and from there to Ana, who reads what the
    /// page sent: the people of a world have a media server, on this machine and theirs alone.
    #[test]
    fn a_file_the_page_sends_reaches_another_person_through_the_world_s_media_server() {
        crate::host::testing::runtime().block_on(async {
            let world = World::make("new", Options::default())
                .await
                .expect("a world");
            let (me, ana) = (&world.page, &world.others[0]);
            let (mine, hers, group) = a_chat_with_ana(&world).await;

            // The page adds the file to its draft, uploads it and sends the draft, as its composer does.
            let chat = json!({ "scopeId": mine, "groupIdHex": group });
            let draft = me
                .ask("selected_message_draft", chat)
                .await
                .expect("a draft");
            let file = json!({
                "attachmentId": "note",
                "source": { "type": "bytes", "base64": NOTE_BASE64 },
                "fileName": "note.txt",
                "mediaType": "text/plain",
            });
            let adding = json!({
                "scopeId": mine, "revision": draft["revision"], "request": file, "transferId": "copy",
            });
            let staged = me
                .ask("stage_draft_attachment", adding)
                .await
                .expect("staged");
            assert_eq!(staged["type"], "staged", "{staged}");
            let revision = &staged["draft"]["revision"];
            let uploading = json!({
                "scopeId": mine, "revision": revision, "attachmentIds": ["note"], "transferId": "up",
            });
            let uploaded = me
                .ask("upload_draft_attachments", uploading)
                .await
                .expect("uploaded");
            assert_eq!(uploaded["type"], "uploaded", "{uploaded}");
            let sending = json!({
                "scopeId": mine, "revision": revision, "uploadId": uploaded["uploadId"], "clientToken": "token",
            });
            me.ask("send_message_draft_with_uploads", sending)
                .await
                .expect("sent");

            // It comes to Ana, who gets the file from the media server and reads it.
            let hers_here = json!({ "scopeId": hers, "groupIdHex": group });
            let (target, asset) = fetched(ana, &hers_here).await;
            let address = address_of(&hers_here, &target, &asset, "text/plain");
            let request = hyper::Request::get(address)
                .body(Vec::new())
                .expect("a request");
            let read = ana.core.attachment(&request).await;
            assert_eq!(read.status(), 200, "{asset}");
            assert!(read.body() == NOTE);
            world.end().await;
        });
    }

    /// `chat` with more beside it, as a command that names a chat takes it.
    fn with_chat(chat: &Value, more: Value) -> Value {
        let mut asked = chat.clone();
        let all = asked.as_object_mut().expect("an object");
        all.extend(more.as_object().expect("an object").clone());
        asked
    }

    /// The first attachment of `chat`, once the person has it from the media server: what names it, and where it is
    /// kept.
    async fn fetched(person: &Person, chat: &Value) -> (Value, Value) {
        let entry = until("the file comes", || async {
            let page = with_chat(chat, json!({ "limit": 10, "cursor": null }));
            let page = person.ask("attachment_history_page", page).await.ok()?;
            page["entries"].get(0).cloned()
        })
        .await;
        let target = json!({
            "messageIdHex": entry["messageIdHex"],
            "sourceMessageIdHex": entry["sourceMessageIdHex"],
            "attachmentIndex": entry["attachment"]["attachmentIndex"],
        });
        let asking = with_chat(chat, json!({ "target": target }));
        person
            .ask("request_explicit_attachment", asking)
            .await
            .expect("asked for");
        let asset = until("the file is here", || async {
            let targets = with_chat(chat, json!({ "targets": [target] }));
            let assets = person.ask("attachment_local_assets", targets).await.ok()?;
            Some(assets[0].clone()).filter(|asset| asset["reference"].is_string())
        })
        .await;
        (target, asset)
    }

    /// The address the page shows or saves an attachment by, once it is kept here (`fetched`).
    fn address_of(chat: &Value, target: &Value, asset: &Value, media_type: &str) -> String {
        format!(
            "attachment://localhost/{}/{}/{}/{}/{}/{}/{media_type}",
            chat["scopeId"].as_str().expect("a scope"),
            chat["groupIdHex"].as_str().expect("a chat"),
            target["messageIdHex"].as_str().expect("an id"),
            target["sourceMessageIdHex"].as_str().expect("an id"),
            target["attachmentIndex"],
            asset["reference"].as_str().expect("a reference"),
        )
    }

    /// The smallest picture: one pixel, as a PNG.
    const PIXEL: &str = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

    /// A world's media server is for what is sent in a chat. MDK takes a group's picture and a profile's only over
    /// HTTPS at a public address, so a world names no server for them, and the page is told that setting one failed.
    #[test]
    fn the_pictures_of_groups_and_profiles_have_no_server_in_a_world() {
        crate::host::testing::runtime().block_on(async {
            let world = World::make("new", Options::default())
                .await
                .expect("a world");
            let me = &world.page;
            let created = me
                .ask("create_identity", json!({ "profile": null }))
                .await
                .expect("an account");
            let label = &created["account"]["label"];
            let mine = scope_of(me, label).await;
            let making =
                json!({ "scopeId": mine, "name": "Trip", "memberRefs": [], "options": {} });
            let group = me.ask("create_group", making).await.expect("a group");
            let group = &group["created"]["groupIdHex"];
            assert!(group.is_string(), "{group}");

            let picture = json!({ "data": PIXEL, "mediaType": "image/png" });
            let with = |more: Value| {
                let mut all = picture.clone();
                let asked = all.as_object_mut().expect("an object");
                asked.extend(more.as_object().expect("an object").clone());
                all
            };
            let asked = with(json!({ "scopeId": mine, "groupIdHex": group }));
            let refused = me
                .ask("update_group_image", asked)
                .await
                .expect_err("no server for it");
            assert!(
                refused.contains("update_group_image was refused"),
                "{refused}"
            );
            let refused = me
                .ask("upload_profile_image", with(json!({ "accountRef": label })))
                .await
                .expect_err("no server for it");
            assert!(
                refused.contains("upload_profile_image was refused"),
                "{refused}"
            );
            world.end().await;
        });
    }

    /// What `choose_attachment_files` or `pick_media` answered, as names, types and sizes.
    fn listed(answer: &Value) -> Vec<(String, String, u64)> {
        let files = answer["files"].as_array().expect("files");
        let text = |value: &Value| value.as_str().expect("a text").to_owned();
        files
            .iter()
            .map(|file| {
                let size = file["byteCount"].as_u64().expect("a size");
                (text(&file["fileName"]), text(&file["mediaType"]), size)
            })
            .collect()
    }

    /// Adds a file the panel gave to the draft of `chat`. What staging answered.
    async fn stage_chosen(me: &Person, chat: &Value, file: &Value) -> Value {
        stage(me, chat, file, "chosen").await
    }

    /// Adds a file to the draft of `chat`, from where it came: `chosen` in the panel, or `picked` in a picker.
    async fn stage(me: &Person, chat: &Value, file: &Value, from: &str) -> Value {
        let draft = me
            .ask("selected_message_draft", chat.clone())
            .await
            .expect("a draft");
        let request = json!({
            "attachmentId": file["handle"],
            "source": { "type": from, "handle": file["handle"] },
            "fileName": file["fileName"],
            "mediaType": file["mediaType"],
        });
        let adding = json!({
            "scopeId": chat["scopeId"], "revision": draft["revision"], "request": request,
            "transferId": file["handle"],
        });
        me.ask("stage_draft_attachment", adding)
            .await
            .expect("an answer")
    }

    /// A computer has an open panel, and nobody is there to choose: it gives the files of the world's user, which are
    /// real, so they go into a draft and out with a message. A Mac's Photos picker gives copies of the same.
    #[test]
    fn a_computer_s_open_panel_gives_its_user_s_files_and_they_are_sent() {
        crate::host::testing::runtime().block_on(async {
            let world = World::make("new", Options::default())
                .await
                .expect("a world");
            let me = &world.page;
            let (mine, _, group) = a_chat_with_ana(&world).await;
            let chat = json!({ "scopeId": mine, "groupIdHex": group });
            let can = me
                .ask("share_capability", json!({}))
                .await
                .expect("what it can");
            let mac = json!({ "share": false, "pickMedia": true, "chooseFiles": true, "pickPhoto": true });
            assert_eq!(can, mac);

            let panel = |kind: &str, filter: &str| json!({ "kind": kind, "filterName": filter });
            let media = me
                .ask("choose_attachment_files", panel("photosAndVideos", "Photos and videos"))
                .await
                .expect("chosen");
            assert_eq!(media["type"], "chosen", "{media}");
            let names = |answer: &Value| -> Vec<String> {
                listed(answer).into_iter().map(|file| file.0).collect()
            };
            assert_eq!(names(&media), ["Harbour.jpg", "Ferry.mov"]);
            assert_eq!(listed(&media)[0].1, "image/jpeg");
            assert_eq!(listed(&media)[1].1, "video/quicktime");
            let documents = me
                .ask("choose_attachment_files", panel("files", "Files"))
                .await
                .expect("chosen");
            assert_eq!(names(&documents), ["Plan.pdf"]);

            // Each goes into the draft, and the draft is sent with all three.
            let mut ids = Vec::new();
            let mut revision = Value::Null;
            for file in [&media["files"][0], &media["files"][1], &documents["files"][0]] {
                let staged = stage_chosen(me, &chat, file).await;
                assert_eq!(staged["type"], "staged", "{}: {staged}", file["fileName"]);
                revision = staged["draft"]["revision"].clone();
                ids.push(file["handle"].clone());
            }
            let uploading = json!({
                "scopeId": mine, "revision": revision, "attachmentIds": ids, "transferId": "up",
            });
            let uploaded = me
                .ask("upload_draft_attachments", uploading)
                .await
                .expect("uploaded");
            assert_eq!(uploaded["type"], "uploaded", "{uploaded}");
            let sending = json!({
                "scopeId": mine, "revision": revision, "uploadId": uploaded["uploadId"], "clientToken": "token",
            });
            me.ask("send_message_draft_with_uploads", sending)
                .await
                .expect("sent");

            // The Mac's Photos picker copies what was picked into the app, as many as were asked for.
            let picked = me
                .ask("pick_media", json!({ "limit": 10 }))
                .await
                .expect("picked");
            assert_eq!(picked["type"], "picked", "{picked}");
            assert_eq!(names(&picked), ["Harbour.jpg", "Ferry.mov"]);
            let one = me
                .ask("pick_media", json!({ "limit": 1 }))
                .await
                .expect("picked");
            assert_eq!(names(&one), ["Harbour.jpg"]);
            world.end().await;
        });
    }

    /// Sends `file`, which a picker gave, to `chat`, and lends a copy of it for something outside the app. The lease.
    async fn lent_once_sent(me: &Person, chat: &Value, file: &Value) -> Value {
        let staged = stage(me, chat, file, "picked").await;
        sent(me, chat, &staged, &file["handle"]).await
    }

    /// Uploads the one attachment of a draft, as staging answered it, and sends the draft; then lends a copy of what
    /// was sent for something outside the app. The lease.
    async fn sent(me: &Person, chat: &Value, staged: &Value, attachment: &Value) -> Value {
        assert_eq!(staged["type"], "staged", "{staged}");
        let revision = &staged["draft"]["revision"];
        let uploading = json!({
            "scopeId": chat["scopeId"], "revision": revision, "attachmentIds": [attachment],
            "transferId": "up",
        });
        let uploaded = me
            .ask("upload_draft_attachments", uploading)
            .await
            .expect("uploaded");
        assert_eq!(uploaded["type"], "uploaded", "{uploaded}");
        let sending = json!({
            "scopeId": chat["scopeId"], "revision": revision, "uploadId": uploaded["uploadId"],
            "clientToken": "token",
        });
        me.ask("send_message_draft_with_uploads", sending)
            .await
            .expect("sent");
        let (target, _) = fetched(me, chat).await;
        let lending = with_chat(chat, json!({ "target": target, "handoffId": "out" }));
        let lent = me
            .ask("open_attachment_handoff", lending)
            .await
            .expect("lent");
        assert_eq!(lent["type"], "opened", "{lent}");
        lent["handoff"]["lease"].clone()
    }

    /// A phone has its photo library, its picker, its share sheet and a library that keeps a picture, and nobody is
    /// there to choose: the strip has the newest twenty, the picker gives a photo and a film, and what was sent goes
    /// to the library and out through the sheet.
    #[test]
    fn a_phone_has_its_photo_library_its_picker_and_its_share_sheet() {
        crate::host::testing::runtime().block_on(async {
            let options = Options::read(&json!({ "phone": "" })).expect("options");
            let world = World::make("new", options).await.expect("a world");
            let me = &world.page;
            let (mine, _, group) = a_chat_with_ana(&world).await;
            let chat = json!({ "scopeId": mine, "groupIdHex": group });
            let can = me
                .ask("share_capability", json!({}))
                .await
                .expect("what it can");
            let phone = json!({ "share": true, "pickMedia": true, "chooseFiles": false, "pickPhoto": false });
            assert_eq!(can, phone);

            // The strip: the newest twenty of the library's 24, every fifth a film.
            let recent = me.ask("recent_media", json!({})).await.expect("recent");
            assert_eq!(recent["type"], "recent", "{recent}");
            assert_eq!(recent["access"], "full");
            let items = recent["items"].as_array().expect("items");
            assert_eq!(items.len(), 20);
            let films: Vec<usize> = (0..20).filter(|at| items[*at]["video"] == true).collect();
            assert_eq!(films, [2, 7, 12, 17]);
            assert_eq!(items[2]["durationMs"], 10_200);
            assert_eq!(items[0]["durationMs"], Value::Null);
            let thumbnail = items[0]["thumbnail"].as_str().expect("a thumbnail");
            assert!(thumbnail.starts_with("data:image/jpeg;base64,/9j/"));
            assert_ne!(items[0]["thumbnail"], items[1]["thumbnail"]);
            let take = |at: usize| json!({ "token": items[at]["token"] });
            let film = me.ask("pick_recent_media", take(2)).await.expect("taken");
            let quicktime = "video/quicktime".to_owned();
            assert_eq!(listed(&film), [("IMG_2398.mov".to_owned(), quicktime, 20_967)]);
            let photo = me.ask("pick_recent_media", take(0)).await.expect("taken");
            assert_eq!(listed(&photo)[0].0, "IMG_2400.jpg");

            // The picker: a photo and a film, as many as were asked for.
            let picked = me
                .ask("pick_media", json!({ "limit": 10 }))
                .await
                .expect("picked");
            assert_eq!(picked["type"], "picked", "{picked}");
            let names: Vec<String> = listed(&picked).into_iter().map(|file| file.0).collect();
            assert_eq!(names, ["IMG_0001.jpg", "IMG_0002.mov"]);
            let one = me
                .ask("pick_media", json!({ "limit": 1 }))
                .await
                .expect("picked");
            assert_eq!(listed(&one).len(), 1);
            // A phone has neither the open panel nor the Mac's picker of one photo.
            let panel = json!({ "kind": "files", "filterName": "Files" });
            let chosen = me
                .ask("choose_attachment_files", panel)
                .await
                .expect("an answer");
            assert_eq!(chosen["type"], "unsupported", "{chosen}");

            // The photo of the strip is sent, and then kept in the library and shared.
            let lease = lent_once_sent(me, &chat, &photo["files"][0]).await;
            let saved = me
                .ask("save_to_photos", json!({ "lease": lease }))
                .await
                .expect("an answer");
            assert_eq!(saved, json!({ "type": "saved" }));
            let sharing = json!({ "text": null, "leases": [lease], "title": "Share" });
            let shared = me
                .ask("share_out", json!({ "request": sharing }))
                .await
                .expect("an answer");
            assert_eq!(shared, json!({ "type": "shared", "completed": true }));
            world.end().await;
        });
    }

    /// The owner of a phone can let the app see only some photos, or none, and can refuse it a picture to keep: a
    /// world's address says which.
    #[test]
    fn a_phone_s_photo_library_is_as_far_open_as_its_world_s_address_says() {
        crate::host::testing::runtime().block_on(async {
            let asked = json!({ "phone": "android", "photos": "limited", "save": "denied" });
            let options = Options::read(&asked).expect("options");
            let world = World::make("new", options).await.expect("a world");
            let me = &world.page;
            let (mine, _, group) = a_chat_with_ana(&world).await;
            let chat = json!({ "scopeId": mine, "groupIdHex": group });
            // Every fourth of the 24 is what the owner chose.
            let recent = me.ask("recent_media", json!({})).await.expect("recent");
            assert_eq!(recent["access"], "limited", "{recent}");
            let items = recent["items"].as_array().expect("items");
            assert_eq!(items.len(), 6);
            let taking = json!({ "token": items[0]["token"] });
            let photo = me.ask("pick_recent_media", taking).await.expect("taken");
            assert_eq!(listed(&photo)[0].0, "IMG_2399.jpg");
            let lease = lent_once_sent(me, &chat, &photo["files"][0]).await;
            let saved = me
                .ask("save_to_photos", json!({ "lease": lease }))
                .await
                .expect("an answer");
            assert_eq!(saved, json!({ "type": "denied" }));
            world.end().await;

            // And one who lets it see none: the strip is empty, and the picker, which needs no leave, still gives.
            let asked = json!({ "phone": "", "photos": "denied", "save": "failed" });
            let options = Options::read(&asked).expect("options");
            let world = World::make("new", options).await.expect("a world");
            let me = &world.page;
            let recent = me.ask("recent_media", json!({})).await.expect("recent");
            assert_eq!(
                recent,
                json!({ "type": "recent", "access": "denied", "items": [] })
            );
            let picked = me
                .ask("pick_media", json!({ "limit": 10 }))
                .await
                .expect("picked");
            assert_eq!(listed(&picked).len(), 2);
            world.end().await;
        });
    }

    /// A device has a clipboard, in memory: a key is copied, and on an Apple system a key that was pasted is taken off
    /// it while nothing else was copied. A computer's save panel saves a key's protected copy where it opened, and its
    /// folder panel gives a folder for downloads.
    #[test]
    fn a_mac_has_a_clipboard_and_panels_whose_user_agrees() {
        crate::host::testing::runtime().block_on(async {
            let world = World::make("new", Options::default())
                .await
                .expect("a world");
            let me = &world.page;
            let created = me
                .ask("create_identity", json!({ "profile": null }))
                .await
                .expect("an account");
            let label = &created["account"]["label"];

            let copy = |text: &str| me.ask("copy_secret_text", json!({ "text": text }));
            let paste = || async {
                me.ask("key_paste_began", json!({})).await.expect("begun");
                me.ask("key_paste_made", json!({ "text": NSEC }))
                    .await
                    .expect("made");
            };
            let leave = || me.ask("key_form_left", json!({}));
            let copied = json!({ "type": "copied", "seconds": 120 });
            assert_eq!(copy(NSEC).await, Ok(copied.clone()));
            paste().await;
            // Something else is copied since the paste: nothing is taken off.
            assert_eq!(copy("nsec1second").await, Ok(copied));
            assert_eq!(leave().await, Ok(json!(false)));
            paste().await;
            assert_eq!(leave().await, Ok(json!(true)));
            // It is empty now, and there is no paste any more.
            assert_eq!(leave().await, Ok(json!(false)));
            paste().await;
            assert_eq!(leave().await, Ok(json!(false)));

            // The shortest password of a key's protected copy is among the limits a page reads.
            let limits = me.ask("limits", json!({})).await;
            assert_eq!(
                limits.map(|limits| limits["keyPasswordMinimum"].clone()),
                Ok(json!(12))
            );
            let saving = json!({
                "accountRef": label, "passphrase": "correct horse battery", "fileName": "My key",
                "title": "Save your key",
            });
            let saved = me.ask("save_account_key", saving).await.expect("saved");
            assert_eq!(saved, json!({ "type": "saved", "fileName": "My key.txt" }));
            let folder = me.folder.path();
            let key = std::fs::read_to_string(folder.join("Documents/My key.txt")).expect("a file");
            assert!(key.starts_with("ncryptsec1"), "{key}");

            let before = me
                .ask("desktop_preferences", json!({}))
                .await
                .expect("its choices");
            assert_eq!(before["saveFolderChosen"], false, "{before}");
            let chosen = me
                .ask(
                    "choose_save_folder",
                    json!({ "title": "Save downloads to" }),
                )
                .await
                .expect("chosen");
            assert_eq!(chosen["saveFolderChosen"], true, "{chosen}");
            let chats = folder.join("Documents/Chats");
            assert_eq!(chosen["saveFolder"], chats.to_string_lossy().as_ref());
            assert!(chats.is_dir());
            world.end().await;
        });
    }

    /// The file a picture was cut from is the core's to keep: a page hands it over with the cut, reads it again, and it
    /// goes with an account that leaves the device.
    #[test]
    fn a_page_s_file_a_picture_was_cut_from_is_kept_by_the_core_and_goes_with_an_account() {
        crate::host::testing::runtime().block_on(async {
            let world = World::make("new", Options::default())
                .await
                .expect("a world");
            let me = &world.page;
            let created = me
                .ask("create_identity", json!({ "profile": null }))
                .await
                .expect("an account");
            let id = &created["account"]["accountIdHex"];
            let picture = json!({
                "data": "b3JpZ2luYWw=", "mediaType": "image/jpeg",
                "crop": { "side": 320.0, "zoom": 1.5, "offset": { "x": -12.0, "y": 4.5 } },
                "src": null, "pending": true,
            });
            let kept = |key: Value| me.ask("original_picture", json!({ "key": key }));
            assert_eq!(kept(id.clone()).await, Ok(Value::Null));
            let keeping = json!({ "key": id, "picture": picture });
            assert_eq!(
                me.ask("keep_original_picture", keeping).await,
                Ok(json!(true))
            );
            assert_eq!(kept(id.clone()).await, Ok(picture.clone()));
            // A key that names no account and no group keeps nothing.
            let elsewhere = json!({ "key": "../elsewhere", "picture": picture });
            assert_eq!(
                me.ask("keep_original_picture", elsewhere).await,
                Ok(json!(false))
            );

            let published = json!({ "key": id, "src": "https://example.com/me.jpg" });
            me.ask("original_picture_published", published)
                .await
                .expect("written");
            let now = kept(id.clone()).await.expect("kept");
            assert_eq!(now["src"], "https://example.com/me.jpg");
            assert_eq!(now["pending"], false);

            let removed = me
                .ask("remove_account_locally", json!({ "accountRef": id }))
                .await
                .expect("removed");
            assert_eq!(removed["removed"], true);
            assert_eq!(kept(id.clone()).await, Ok(Value::Null));
            world.end().await;
        });
    }

    /// The names an account gives to others are the core's to keep: what 0.1.16 kept in the web view is taken over, a
    /// page reads and sets them, and they go with the account.
    #[test]
    fn the_names_given_to_others_are_kept_by_the_core_and_go_with_the_account() {
        crate::host::testing::runtime().block_on(async {
            let world = World::make("new", Options::default())
                .await
                .expect("a world");
            let me = &world.page;
            let created = me
                .ask("create_identity", json!({ "profile": null }))
                .await
                .expect("an account");
            let id = created["account"]["accountIdHex"]
                .as_str()
                .expect("an id")
                .to_owned();
            me.ask("list_accounts", json!({})).await.expect("listed");
            let (ana, bo) = ("aa".repeat(32), "bb".repeat(32));
            assert_eq!(me.ask("nicknames", json!({})).await, Ok(json!({})));

            // Its own account has no nickname, whoever gave it one.
            let kept = json!({
                format!("{id}:{ana}"): " Ana  B ", format!("{id}:{id}"): "Me",
            });
            let entries = json!({ "entries": [
                { "key": "contacts.nicknamesByContactKey", "value": kept.to_string() },
                { "key": "appearance.theme", "value": "dark" },
            ] });
            assert_eq!(
                me.ask("import_web_storage", entries).await,
                Ok(json!(["contacts.nicknamesByContactKey"]))
            );
            let mine = |names: Value| json!({ id.clone(): names });
            assert_eq!(
                me.ask("nicknames", json!({})).await,
                Ok(mine(json!({ ana.clone(): "Ana B" })))
            );

            let named = json!({ "accountIdHex": id, "contactIdHex": bo, "name": "Bo\nfrom work" });
            assert_eq!(
                me.ask("set_nickname", named).await,
                Ok(mine(
                    json!({ ana.clone(): "Ana B", bo.clone(): "Bo from work" })
                ))
            );
            let unnamed = json!({ "accountIdHex": id, "contactIdHex": ana, "name": " " });
            assert_eq!(
                me.ask("set_nickname", unnamed).await,
                Ok(mine(json!({ bo.clone(): "Bo from work" })))
            );

            let removed = me
                .ask("remove_account_locally", json!({ "accountRef": id }))
                .await
                .expect("removed");
            assert_eq!(removed["removed"], true);
            assert_eq!(me.ask("nicknames", json!({})).await, Ok(json!({})));
            world.end().await;
        });
    }

    /// What the device knows of a profile's backup is the core's to keep: what 0.1.16 kept in the web view is taken
    /// over, a page reads it and tells of a backup, and it goes with the account.
    #[test]
    fn what_is_known_of_a_backup_is_kept_by_the_core_and_goes_with_the_account() {
        crate::host::testing::runtime().block_on(async {
            let world = World::make("new", Options::default())
                .await
                .expect("a world");
            let me = &world.page;
            let created = me
                .ask("create_identity", json!({ "profile": null }))
                .await
                .expect("an account");
            let id = created["account"]["accountIdHex"]
                .as_str()
                .expect("an id")
                .to_owned();
            let backup = || me.ask("profile_backup", json!({ "accountIdHex": id }));
            assert_eq!(backup().await, Ok(json!({ "backedUp": null })));

            let kept = json!({ id.clone(): { "backedUp": { "way": "code", "at": 1_800_000_000_000_i64 } } });
            let entries = json!({ "entries": [{ "key": "profile.backup", "value": kept.to_string() }] });
            assert_eq!(
                me.ask("import_web_storage", entries).await,
                Ok(json!(["profile.backup"]))
            );
            let code = json!({ "backedUp": { "way": "code", "atMs": 1_800_000_000_000_i64 } });
            assert_eq!(backup().await, Ok(code));

            let told = json!({ "accountIdHex": id, "way": "file" });
            let answer = me.ask("mark_profile_backed_up", told).await.expect("told");
            assert_eq!(answer["backedUp"]["way"], "file");
            assert_eq!(backup().await, Ok(answer));

            let removed = me
                .ask("remove_account_locally", json!({ "accountRef": id }))
                .await
                .expect("removed");
            assert_eq!(removed["removed"], true);
            assert_eq!(backup().await, Ok(json!({ "backedUp": null })));
            world.end().await;
        });
    }

    /// With "Always ask where to save" the save panel is asked for every file, and its user agrees to the name and the
    /// folder it offers. A computer that is no Mac does not count the changes of its clipboard.
    #[test]
    fn a_computer_s_save_panel_saves_a_file_under_the_name_it_offers() {
        crate::host::testing::runtime().block_on(async {
            let options = Options::read(&json!({ "computer": "windows" })).expect("options");
            let world = World::make("new", options).await.expect("a world");
            let me = &world.page;
            let (mine, _, group) = a_chat_with_ana(&world).await;
            let chat = json!({ "scopeId": mine, "groupIdHex": group });
            let copied = me
                .ask("copy_secret_text", json!({ "text": NSEC }))
                .await
                .expect("an answer");
            assert_eq!(copied["type"], "copied", "{copied}");
            assert_eq!(pasted_key_cleared(me).await, Ok(json!(false)));

            let draft = me
                .ask("selected_message_draft", chat.clone())
                .await
                .expect("a draft");
            let file = json!({
                "attachmentId": "note",
                "source": { "type": "bytes", "base64": NOTE_BASE64 },
                "fileName": "note.txt",
                "mediaType": "text/plain",
            });
            let adding = json!({
                "scopeId": mine, "revision": draft["revision"], "request": file, "transferId": "copy",
            });
            let staged = me
                .ask("stage_draft_attachment", adding)
                .await
                .expect("staged");
            let lease = sent(me, &chat, &staged, &json!("note")).await;
            assert!(lease.is_string());
            let (target, asset) = fetched(me, &chat).await;

            let asking = json!({ "enabled": true });
            me.ask("set_always_ask_where_to_save", asking)
                .await
                .expect("set");
            let saving = json!({
                "url": address_of(&chat, &target, &asset, "text/plain"), "fileName": "note.txt",
                "mediaType": "text/plain", "folderTitle": "Save to",
            });
            let saved = me.ask("save_attachment", saving).await.expect("saved");
            assert_eq!(saved, json!({ "type": "saved", "fileName": "note.txt" }));
            let kept = std::fs::read(me.folder.path().join("Downloads/note.txt")).expect("a file");
            assert!(kept == NOTE);
            world.end().await;
        });
    }

    /// A phone's system keeps a copied key for as long as it is told; an iPhone counts its clipboard's changes and an
    /// Android phone does not. A phone has no save panel: a key's protected copy goes to its share sheet.
    #[test]
    fn a_phone_has_a_clipboard_and_shares_a_key_s_file() {
        crate::host::testing::runtime().block_on(async {
            for (phone, counts) in [("ios", true), ("android", false)] {
                let options = Options::read(&json!({ "phone": phone })).expect("options");
                let world = World::make("new", options).await.expect("a world");
                let me = &world.page;
                let created = me
                    .ask("create_identity", json!({ "profile": null }))
                    .await
                    .expect("an account");
                let copied = me.ask("copy_secret_text", json!({ "text": NSEC })).await;
                assert_eq!(copied, Ok(json!({ "type": "copied", "seconds": 120 })));
                assert_eq!(pasted_key_cleared(me).await, Ok(json!(counts)), "{phone}");
                let saving = json!({
                    "accountRef": created["account"]["label"], "passphrase": "correct horse battery",
                    "fileName": "My key", "title": "Save your key",
                });
                let shared = me.ask("save_account_key", saving).await.expect("shared");
                assert_eq!(shared, json!({ "type": "shared", "completed": true }), "{phone}");
                world.end().await;
            }
        });
    }

    /// With `dialog=long-video` the user of a computer has one film of 120 MB, which is too large to send; and a
    /// computer that is no Mac has no Photos picker.
    #[test]
    fn a_film_too_large_to_send_is_refused_as_the_app_refuses_one() {
        crate::host::testing::runtime().block_on(async {
            let asked = json!({ "computer": "windows", "dialog": "long-video" });
            let options = Options::read(&asked).expect("options");
            let world = World::make("new", options).await.expect("a world");
            let me = &world.page;
            let (mine, _, group) = a_chat_with_ana(&world).await;
            let chat = json!({ "scopeId": mine, "groupIdHex": group });
            let can = me
                .ask("share_capability", json!({}))
                .await
                .expect("what it can");
            assert_eq!(can["pickMedia"], false, "{can}");
            assert_eq!(can["chooseFiles"], true, "{can}");

            let panel = |kind: &str, filter: &str| json!({ "kind": kind, "filterName": filter });
            let media = me
                .ask(
                    "choose_attachment_files",
                    panel("photosAndVideos", "Photos and videos"),
                )
                .await
                .expect("chosen");
            let long = (
                "Long video.mov".to_owned(),
                "video/quicktime".to_owned(),
                120_000_000,
            );
            assert_eq!(listed(&media), [long]);
            let documents = me
                .ask("choose_attachment_files", panel("files", "Files"))
                .await
                .expect("chosen");
            assert!(listed(&documents).is_empty(), "{documents}");

            let staged = stage_chosen(me, &chat, &media["files"][0]).await;
            assert_eq!(staged["type"], "refused", "{staged}");
            assert_eq!(
                staged["refusal"]["reason"], "attachmentTooLarge",
                "{staged}"
            );
            world.end().await;
        });
    }
}
