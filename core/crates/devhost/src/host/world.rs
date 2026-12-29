// SPDX-License-Identifier: AGPL-3.0-only
//! A world: everything one page talks to. The page's own core, the other people of its scenario with a core each,
//! and the relay they share, which is in this process and the only one any of them knows. Worlds share nothing.

use std::{
    sync::{
        Arc, Mutex, PoisonError,
        atomic::{AtomicU64, Ordering},
    },
    time::Duration,
};

use pc_domain::{
    Core,
    api::app::AppInfo,
    calls::fake_media::FakeMedia,
    ports::{CoreEvent, EventSink},
};
use pc_marmot::runtime::{
    AppRuntime, MarmotHost, RuntimeOwner,
    testing::{self, MemorySecretStore},
};
use pc_testkit::two_clients::TestRelay;
use serde_json::{Value, json};
use tempfile::TempDir;
use tokio::sync::mpsc;

use super::{
    events,
    platform::{self, Options, Wires},
    reach, scenarios,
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

/// One person's app: a core over a runtime with its own folder and its own secrets, kept in memory. The page's own, or
/// somebody else's, which has no page.
pub(crate) struct Person {
    pub(crate) name: String,
    pub(crate) core: Core,
    owner: AppRuntime,
    /// The account, once the person has one: what the scenario says of it to the page's test.
    account: Option<Value>,
    _wires: Wires,
    _folder: TempDir,
}

impl Person {
    async fn start(
        name: &str,
        relay: &str,
        events: Arc<dyn EventSink>,
        options: Options,
        media: &FakeMedia,
    ) -> Result<Self, String> {
        let folder =
            tempfile::tempdir().map_err(|error| format!("a folder for {name}: {error}"))?;
        // What the app has from its system: a folder for its data, one for what it can make again, and its user's.
        let [data, cache] = ["data", "cache"].map(|part| folder.path().join(part));
        for made in [&data, &cache]
            .into_iter()
            .cloned()
            .chain(platform::USER_FOLDERS.map(|part| folder.path().join(part)))
        {
            std::fs::create_dir(&made).map_err(|error| format!("a folder for {name}: {error}"))?;
        }
        // Nothing but the world's relay, and never the system's keychain.
        let config = testing::config(vec![relay.to_owned()], MemorySecretStore::default());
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
        let builder = reach::within(builder, relay);
        let (core, wires) = platform::equip(builder, options, folder.path(), relay, media).build();
        core.start();
        Ok(Self {
            name: name.to_owned(),
            core,
            owner,
            account: None,
            _wires: wires,
            _folder: folder,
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
        let profile = json!({ "name": self.name, "displayName": self.name });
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

fn about() -> AppInfo {
    AppInfo {
        version: env!("CARGO_PKG_VERSION").to_owned(),
        mdk_version: "dev host".to_owned(),
        mdk_commit: "dev host".to_owned(),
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
    _relay: TestRelay,
}

/// A world while its scenario fills it.
pub(crate) struct Empty {
    relay: TestRelay,
    /// What carries the calls of the world's people to each other: nothing is heard, and no microphone is opened.
    media: FakeMedia,
    others: Vec<Person>,
}

impl Empty {
    /// One more person, with an app and no account yet.
    pub(crate) async fn person(&mut self, name: &str) -> Result<&mut Person, String> {
        // Nobody listens to what another person's core tells: they have no page.
        let nobody: Arc<dyn EventSink> = Arc::new(|_: CoreEvent| {});
        // On a Mac, as a world's page is unless it says otherwise.
        let person = Person::start(
            name,
            self.relay.url(),
            nobody,
            Options::default(),
            &self.media,
        )
        .await?;
        self.others.push(person);
        Ok(self.others.last_mut().expect("just added"))
    }
}

impl World {
    /// A new world of that scenario. Its relay is on this machine, on a port of its own.
    pub(crate) async fn make(scenario: &str, options: Options) -> Result<Self, String> {
        let mut empty = Empty {
            relay: TestRelay::start().await,
            media: FakeMedia::network(),
            others: Vec::new(),
        };
        scenarios::fill(scenario, &mut empty).await?;
        let sockets = Arc::new(Sockets::default());
        let told: Arc<dyn EventSink> = Arc::new(ToThePage(sockets.clone()));
        let page =
            Person::start("me", empty.relay.url(), told, options.clone(), &empty.media).await?;
        Ok(Self {
            scenario: scenario.to_owned(),
            options,
            page,
            sockets,
            others: empty.others,
            _relay: empty.relay,
        })
    }

    /// The other people, for the page's test.
    pub(crate) fn people(&self) -> Value {
        self.others.iter().map(Person::about).collect()
    }

    /// Closes every runtime of the world. Its folders go when it is dropped.
    pub(crate) async fn end(&self) {
        for person in std::iter::once(&self.page).chain(&self.others) {
            person.owner.shut_down().await;
        }
    }
}

#[cfg(test)]
mod tests {
    use pc_domain::chats::people::{FetchError, FetchRequest};

    use super::*;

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

    /// The account's scope, and its calls as they change.
    async fn follow_calls(person: &Person, account: &Value) -> (Value, Sent) {
        let scope = person
            .ask("activate_account_scope", json!({ "accountRef": account }))
            .await
            .expect("a scope")["scopeId"]
            .clone();
        let (outbox, sent) = collecting(&person.core);
        let asked = json!({ "scopeId": scope, "channel": "calls" });
        call(&person.core, "open_call_changes", asked, &outbox)
            .expect("the command")
            .await
            .expect("the calls");
        (scope, sent)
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
            let ana_s = ana.account.clone().expect("Ana's account");

            // The page signs up and starts a chat with Ana, who accepts it.
            let created = me
                .ask("create_identity", json!({ "profile": null }))
                .await
                .expect("an account");
            let (mine, my_calls) = follow_calls(me, &created["account"]["label"]).await;
            let start = json!({
                "scopeId": mine,
                "memberRef": ana_s["npub"],
                "disappearingMessageSecs": 0,
            });
            let group = me
                .ask("start_direct_conversation", start)
                .await
                .expect("a chat");
            let (hers, her_calls) = follow_calls(ana, &ana_s["label"]).await;
            let invited = json!({ "scopeId": hers, "groupIdHex": group });
            let accepted = async {
                while ana
                    .ask("accept_group_invite", invited.clone())
                    .await
                    .is_err()
                {
                    tokio::time::sleep(Duration::from_millis(50)).await;
                }
            };
            tokio::time::timeout(Duration::from_secs(60), accepted)
                .await
                .expect("Ana accepts the chat");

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
}
