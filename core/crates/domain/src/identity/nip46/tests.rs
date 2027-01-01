// SPDX-License-Identifier: AGPL-3.0-only
// Partly translated from whitenoise-android/app/src/test/java/dev/ipf/whitenoise/android/ui/onboarding/remotesigner/
// RemoteSignerPairingTest.kt and RemoteSignerPresentationTest.kt
//! Remote signers over a real runtime. The signer is a fake in this process, on a relay in this process: nothing public is
//! contacted.

use std::{
    sync::{Arc, Mutex as StdMutex},
    time::Duration,
};

use nostr::{nips::nip44, prelude::*};
use nostr_sdk::{
    local_relay::MockRelay,
    prelude::{Client, ClientNotification, StreamExt},
};
use serde_json::{Value, json};
use tempfile::TempDir;
use tokio::sync::Notify;

use super::*;
use crate::{
    runtime::{
        MarmotHost, RuntimeOwner,
        testing::{self, MemorySecretStore},
    },
    subscriptions::SubscriptionRegistry,
};

const NOBODY: &str = "ws://127.0.0.1:9";
const APPROVAL_PAGE: &str = "https://signer.example/approve?request=1";

/// What the fake signer does besides answering.
#[derive(Clone, Default)]
struct Behaviour {
    /// Declines this method.
    decline: Option<&'static str>,
    /// Asks for a check at this page before it answers the first `get_public_key`, and answers once released.
    challenge: Option<&'static str>,
}

/// A remote signer, as a signer app would be one: it holds `user`'s key and answers NIP-46 requests on one relay.
struct Signer {
    keys: Keys,
    relay: String,
    client: Client,
    release: Arc<Notify>,
    methods: Arc<StdMutex<Vec<String>>>,
}

impl Signer {
    async fn start(relay: &str, user: Keys, behaviour: Behaviour) -> Self {
        let keys = Keys::generate();
        let client = Client::builder().build();
        client.add_relay(relay).await.expect("a relay address");
        client.connect().and_wait(Duration::from_secs(5)).await;
        let mut notifications = client.notifications();
        client
            .subscribe(
                Filter::new()
                    .kind(Kind::NostrConnect)
                    .pubkey(keys.public_key()),
            )
            .await
            .expect("subscribe");
        let release = Arc::new(Notify::new());
        let methods: Arc<StdMutex<Vec<String>>> = Arc::default();
        let serving = Serving {
            keys: keys.clone(),
            user: user.clone(),
            client: client.clone(),
            behaviour,
            release: release.clone(),
            challenged: Arc::default(),
            methods: methods.clone(),
        };
        tokio::spawn(async move {
            while let Some(notification) = notifications.next().await {
                match notification {
                    ClientNotification::Event { event, .. } => {
                        let serving = serving.clone();
                        tokio::spawn(async move { serving.answer(*event).await });
                    }
                    ClientNotification::Shutdown => break,
                    ClientNotification::Message { .. } => {}
                }
            }
        });
        Self {
            keys,
            relay: relay.to_owned(),
            client,
            release,
            methods,
        }
    }

    fn bunker_link(&self) -> String {
        format!(
            "bunker://{}?relay={}&secret=one-use",
            self.keys.public_key().to_hex(),
            self.relay
        )
    }

    /// Scans a connection code: answers the app that offered it with its secret.
    async fn scan(&self, offer: &str) {
        let url = url::Url::parse(offer).expect("a nostrconnect link");
        assert_eq!(url.scheme(), "nostrconnect");
        let app = PublicKey::from_hex(url.host_str().expect("the app's key")).expect("a key");
        let secret = url
            .query_pairs()
            .find(|(field, _)| field == "secret")
            .expect("a secret")
            .1
            .into_owned();
        send(
            &self.client,
            &self.keys,
            app,
            json!({ "id": "pairing", "result": secret }),
        )
        .await;
    }

    fn methods(&self) -> Vec<String> {
        self.methods.lock().expect("methods").clone()
    }

    async fn stop(self) {
        self.client.shutdown().await;
    }
}

#[derive(Clone)]
struct Serving {
    keys: Keys,
    user: Keys,
    client: Client,
    behaviour: Behaviour,
    release: Arc<Notify>,
    challenged: Arc<StdMutex<bool>>,
    methods: Arc<StdMutex<Vec<String>>>,
}

impl Serving {
    async fn answer(&self, event: Event) {
        let Ok(text) = nip44::decrypt(self.keys.secret_key(), &event.pubkey, &event.content) else {
            return;
        };
        let request: Value = serde_json::from_str(&text).expect("a request");
        let id = request["id"].clone();
        let method = request["method"].as_str().unwrap_or_default().to_owned();
        let params: Vec<String> = request["params"]
            .as_array()
            .map(|params| {
                params
                    .iter()
                    .filter_map(|param| param.as_str().map(str::to_owned))
                    .collect()
            })
            .unwrap_or_default();
        self.methods.lock().expect("methods").push(method.clone());
        let to = event.pubkey;
        if self.behaviour.decline == Some(method.as_str()) {
            let declined = json!({ "id": id, "error": "the user declined" });
            return send(&self.client, &self.keys, to, declined).await;
        }
        if let Some(page) = self.behaviour.challenge
            && method == "get_public_key"
            && !std::mem::replace(&mut *self.challenged.lock().expect("challenged"), true)
        {
            let challenge = json!({ "id": id, "result": "auth_url", "error": page });
            send(&self.client, &self.keys, to, challenge).await;
            self.release.notified().await;
        }
        let user = self.user.secret_key();
        let result = match method.as_str() {
            "connect" | "logout" => json!("ack"),
            "get_public_key" => json!(self.user.public_key().to_hex()),
            "switch_relays" => Value::Null,
            "ping" => json!("pong"),
            "sign_event" => {
                let unsigned: Value = serde_json::from_str(&params[0]).expect("an event");
                let tags = unsigned["tags"]
                    .as_array()
                    .expect("tags")
                    .iter()
                    .map(|tag| {
                        let values: Vec<String> =
                            serde_json::from_value(tag.clone()).expect("a tag");
                        Tag::parse(values).expect("a tag")
                    })
                    .collect::<Vec<_>>();
                let kind = unsigned["kind"].as_u64().expect("a kind");
                let signed = EventBuilder::new(
                    Kind::from(u16::try_from(kind).expect("a kind")),
                    unsigned["content"].as_str().expect("content"),
                )
                .tags(tags)
                .custom_created_at(Timestamp::from(
                    unsigned["created_at"].as_u64().expect("a time"),
                ))
                .finalize(&self.user)
                .expect("sign");
                json!(signed.as_json())
            }
            "nip44_encrypt" => {
                let peer = PublicKey::from_hex(&params[0]).expect("a key");
                json!(nip44::encrypt(user, &peer, &params[1], nip44::Version::V2).expect("encrypt"))
            }
            "nip44_decrypt" => {
                let peer = PublicKey::from_hex(&params[0]).expect("a key");
                json!(nip44::decrypt(user, &peer, &params[1]).expect("decrypt"))
            }
            _ => {
                let unsupported = json!({ "id": id, "error": "unsupported method" });
                return send(&self.client, &self.keys, to, unsupported).await;
            }
        };
        send(
            &self.client,
            &self.keys,
            to,
            json!({ "id": id, "result": result }),
        )
        .await;
    }
}

async fn send(client: &Client, keys: &Keys, to: PublicKey, payload: Value) {
    let content = nip44::encrypt(
        keys.secret_key(),
        &to,
        payload.to_string(),
        nip44::Version::V2,
    )
    .expect("encrypt");
    let event = EventBuilder::new(Kind::NostrConnect, content)
        .tag(Tag::public_key(to))
        .finalize(keys)
        .expect("sign");
    client.send_event(&event).await.expect("publish");
}

struct Fixture {
    _turn: tokio::sync::MutexGuard<'static, ()>,
    _app_data: TempDir,
    runtime: AppRuntime,
    session: SessionState,
    accounts: Accounts,
    signers: RemoteSigners,
}

impl Fixture {
    async fn new(relay: &str) -> Self {
        let turn = crate::accounts::testing::TURN.lock().await;
        let app_data = tempfile::tempdir().expect("temporary directory");
        let runtime = RuntimeOwner::new(MarmotHost::new(
            Some(app_data.path().to_owned()),
            testing::config(vec![relay.to_owned()], MemorySecretStore::default()),
        ));
        runtime.start().await.expect("start");
        Self {
            _turn: turn,
            _app_data: app_data,
            session: SessionState::new(SubscriptionRegistry::new(runtime.subscribe())),
            runtime,
            accounts: Accounts::new(Arc::new(|_| {})),
            signers: RemoteSigners::new(vec![relay.to_owned()]),
        }
    }

    async fn open(&self) -> crate::runtime::RuntimeLease<OpenRuntime> {
        self.runtime.lease_for_user().await.expect("lease")
    }

    async fn start(&self, method: RemoteSignerMethod) -> Result<RemoteSignerPairing, CommandError> {
        self.signers.start(&*self.open().await, method).await
    }

    /// Starts a pairing with a bunker link, and approves what MDK asks for.
    async fn approved(&self, link: String) -> u32 {
        let pairing = self
            .start(RemoteSignerMethod::BunkerLink { link })
            .await
            .expect("start");
        let session = self.signers.pairing(pairing.pairing_id).expect("pairing");
        approve(&session, pairing.permissions)
            .await
            .expect("approve");
        pairing.pairing_id
    }

    async fn connect(&self, pairing_id: u32) -> Result<String, CommandError> {
        let session = self.signers.pairing(pairing_id)?;
        Ok(session.connect_async().await?)
    }

    async fn sign_in(&self, pairing_id: u32) -> Result<SignedInAccount, OpenError> {
        let Self {
            runtime,
            session,
            accounts,
            signers,
            ..
        } = self;
        signers
            .sign_in(runtime, session, accounts, pairing_id)
            .await
    }

    async fn status(&self, account: &str) -> Option<RemoteSignerAccountStatus> {
        account_status(&*self.open().await, account)
            .await
            .expect("status")
    }

    /// Pairs `signer` with a bunker link, and signs in with it.
    async fn signed_in(&self, signer: &Signer) -> String {
        let pairing = self.approved(signer.bunker_link()).await;
        self.connect(pairing).await.expect("connect");
        let account = self.sign_in(pairing).await.expect("sign in").account;
        account.account_id_hex
    }

    fn active(&self) -> Option<String> {
        let scope = self.session.active_scope()?;
        Some(scope.account().account_id_hex.clone())
    }
}

fn nip46(reason: Nip46Error) -> CommandError {
    CommandError::Nip46 { reason }
}

fn status(
    state: marmot_app::Nip46State,
    last_error: Option<marmot_app::Nip46Error>,
) -> marmot_app::Nip46Status {
    marmot_app::Nip46Status {
        state,
        last_error,
        auth_url: None,
        request_id: None,
        generation: 3,
    }
}

#[test]
fn an_account_status_is_what_white_noise_shows_for_mdks() {
    use RemoteSignerHealth as Health;
    use marmot_app::{Nip46Error as Error, Nip46State as State};
    for (state, error, health) in [
        (State::Ready, None, Health::Paired),
        (State::Connecting, None, Health::Connecting),
        (State::Listening, None, Health::Connecting),
        (State::Reconnecting, None, Health::Reconnecting),
        // A check without its page or request is not actionable.
        (State::Approval, None, Health::Connecting),
        (State::PermissionApproval, None, Health::PermissionReview),
        (State::Disconnected, None, Health::Disconnected),
        (State::Cancelled, None, Health::PairingEnded),
        (State::LoggedOut, None, Health::PairingEnded),
        // An idle restored session connects on the next request.
        (State::Unavailable, None, Health::Paired),
        (State::Unavailable, Some(Error::Rejected), Health::Declined),
        (
            State::Unavailable,
            Some(Error::PermissionApprovalRequired),
            Health::PermissionReview,
        ),
        (
            State::Unavailable,
            Some(Error::LoggedOut),
            Health::PairingEnded,
        ),
        (
            State::Unavailable,
            Some(Error::Cancelled),
            Health::PairingEnded,
        ),
        (
            State::Unavailable,
            Some(Error::Disconnected),
            Health::Disconnected,
        ),
        (
            State::Unavailable,
            Some(Error::Mismatch),
            Health::Disconnected,
        ),
        (
            State::Unavailable,
            Some(Error::Timeout),
            Health::Unreachable,
        ),
        (
            State::Unavailable,
            Some(Error::RelayPublish),
            Health::Unreachable,
        ),
        (
            State::Unavailable,
            Some(Error::Storage),
            Health::Unreachable,
        ),
    ] {
        let shown = RemoteSignerAccountStatus::from(status(state, error.clone()));
        assert_eq!(shown.health, health, "{state:?} {error:?}");
        assert_eq!(shown.generation, U64Text(3));
        assert!(shown.approval.is_none());
    }
}

#[test]
fn only_a_signer_that_cannot_sign_without_the_user_needs_attention() {
    use RemoteSignerHealth as Health;
    for health in [Health::Paired, Health::Connecting, Health::Reconnecting] {
        assert!(!health.needs_attention(), "{health:?}");
    }
    for health in [
        Health::ApprovalNeeded,
        Health::PermissionReview,
        Health::Unreachable,
        Health::Declined,
        Health::Disconnected,
        Health::PairingEnded,
    ] {
        assert!(health.needs_attention(), "{health:?}");
        let shown = RemoteSignerAccountStatus::without_session(health);
        assert!(shown.needs_attention);
        assert_eq!(shown.can_disconnect, health != Health::PairingEnded);
    }
}

#[test]
fn a_browser_check_is_offered_for_its_https_page_only() {
    let mut asked = status(marmot_app::Nip46State::Approval, None);
    asked.auth_url = Some(APPROVAL_PAGE.to_owned());
    asked.request_id = Some("request-1".to_owned());
    let shown = RemoteSignerAccountStatus::from(asked.clone());
    assert_eq!(shown.health, RemoteSignerHealth::ApprovalNeeded);
    let approval = shown.approval.expect("an approval");
    assert_eq!(approval.host.as_deref(), Some("signer.example"));
    assert_eq!(approval.request_id, "request-1");
    assert_eq!(approval.url, APPROVAL_PAGE);
    let pairing = Nip46Status::from(asked.clone());
    assert_eq!(pairing.state, Nip46State::Approval);
    assert!(pairing.approval.is_some());

    for page in [
        "http://signer.example/approve",
        "file:///tmp/approve",
        "javascript:alert(1)",
        "not a page",
    ] {
        asked.auth_url = Some(page.to_owned());
        let refused = Nip46Status::from(asked.clone()).approval.expect("asked");
        assert_eq!(refused.host, None, "{page}");
    }
    // Once the check is over, nothing is left to open.
    asked.state = marmot_app::Nip46State::Connecting;
    assert!(Nip46Status::from(asked).approval.is_none());
}

#[test]
fn a_bunker_link_is_told_from_a_key() {
    assert!(is_bunker_link("bunker://abc"));
    assert!(is_bunker_link("  BUNKER://abc "));
    assert!(!is_bunker_link("nostrconnect://abc"));
    assert!(!is_bunker_link("nsec1abc"));
    assert!(!is_bunker_link("bunker:/"));
    assert!(!is_bunker_link(""));
}

#[test]
fn a_status_says_nothing_secret_in_debug_output() {
    let mut asked = status(marmot_app::Nip46State::Approval, None);
    asked.auth_url = Some(APPROVAL_PAGE.to_owned());
    asked.request_id = Some("request-1".to_owned());
    let texts = [
        format!("{:?}", Nip46Status::from(asked.clone())),
        format!("{:?}", RemoteSignerAccountStatus::from(asked)),
        format!(
            "{:?}",
            RemoteSignerMethod::BunkerLink {
                link: "bunker://key?secret=one-use".to_owned()
            }
        ),
    ];
    for text in texts {
        assert!(!text.contains("signer.example"), "{text}");
        assert!(!text.contains("request-1"), "{text}");
        assert!(!text.contains("one-use"), "{text}");
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn a_pairing_starts_offline_and_asks_for_mdks_grants() {
    let fixture = Fixture::new(NOBODY).await;
    let not_a_link = fixture
        .start(RemoteSignerMethod::BunkerLink {
            link: "nsec1abc".to_owned(),
        })
        .await;
    assert_eq!(not_a_link.err(), Some(nip46(Nip46Error::Invalid)));
    let broken = fixture
        .start(RemoteSignerMethod::BunkerLink {
            link: "bunker://not-a-key?relay=ws://127.0.0.1:9".to_owned(),
        })
        .await;
    assert_eq!(broken.err(), Some(nip46(Nip46Error::Invalid)));

    let pairing = fixture
        .start(RemoteSignerMethod::ConnectionCode)
        .await
        .expect("start");
    let expected: Nip46Permissions = marmot_app::Nip46Session::permissions().into();
    assert_eq!(pairing.permissions, expected);
    assert_eq!(pairing.permissions.version, 2);
    assert!(
        pairing
            .permissions
            .grants
            .contains(&"sign_event:13".to_owned())
    );
    let session = fixture
        .signers
        .pairing(pairing.pairing_id)
        .expect("pairing");
    let shown = Nip46Status::from(session.status());
    assert_eq!(shown.state, Nip46State::PermissionApproval);
    assert_eq!(
        shown.last_error,
        Some(Nip46Error::PermissionApprovalRequired)
    );

    // Nothing is offered or connected before the grants are approved, and only the reviewed set is.
    assert_eq!(
        offer(&session).await.err(),
        Some(nip46(Nip46Error::PermissionApprovalRequired))
    );
    assert_eq!(
        fixture.connect(pairing.pairing_id).await.err(),
        Some(nip46(Nip46Error::PermissionApprovalRequired))
    );
    let mut fewer = pairing.permissions.clone();
    fewer.grants.pop();
    assert_eq!(
        approve(&session, fewer).await.err(),
        Some(nip46(Nip46Error::PermissionApprovalRequired))
    );
    approve(&session, pairing.permissions)
        .await
        .expect("approve");
    assert_eq!(session.status().state, marmot_app::Nip46State::Unavailable);

    // A pairing that is not ready is not signed in with, and stays.
    assert!(matches!(
        fixture.sign_in(pairing.pairing_id).await,
        Err(OpenError::Command(error)) if error == nip46(Nip46Error::Unavailable)
    ));
    assert!(fixture.signers.pairing(pairing.pairing_id).is_ok());

    fixture.signers.cancel(pairing.pairing_id);
    assert_eq!(session.status().state, marmot_app::Nip46State::Cancelled);
    assert_eq!(
        fixture.signers.pairing(pairing.pairing_id).err(),
        Some(nip46(Nip46Error::Cancelled))
    );
    // Ended already.
    fixture.signers.cancel(pairing.pairing_id);
    fixture.runtime.shut_down().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_bunker_link_signs_in_and_the_account_keeps_its_signer() {
    let relay = MockRelay::run().await.expect("relay");
    let url = relay.url().await.to_string();
    let fixture = Fixture::new(&url).await;
    let user = Keys::generate();
    let signer = Signer::start(&url, user.clone(), Behaviour::default()).await;

    let pairing = fixture.approved(signer.bunker_link()).await;
    let connected = fixture.connect(pairing).await.expect("connect");
    assert_eq!(connected, user.public_key().to_hex());
    assert_eq!(
        &signer.methods()[..3],
        ["connect", "get_public_key", "switch_relays"]
    );
    let session = fixture.signers.pairing(pairing).expect("pairing");
    assert_eq!(Nip46Status::from(session.status()).state, Nip46State::Ready);

    let entered = fixture.sign_in(pairing).await.expect("sign in");
    let account = entered.account;
    assert_eq!(account.account_id_hex, user.public_key().to_hex());
    assert!(account.external_signing && !account.local_signing);
    assert_eq!(fixture.active(), Some(account.account_id_hex.clone()));
    // The account has the session now: the pairing is over, and is not cancelled with it.
    assert!(fixture.signers.pairing(pairing).is_err());
    fixture.signers.cancel(pairing);
    assert_ne!(session.status().state, marmot_app::Nip46State::Cancelled);
    // MDK signed the account's setup with the signer.
    assert!(signer.methods().iter().any(|method| method == "sign_event"));

    let shown = fixture
        .status(&account.account_id_hex)
        .await
        .expect("a remote-signer account");
    assert_eq!(shown.health, RemoteSignerHealth::Paired);
    assert!(!shown.needs_attention && shown.can_disconnect);

    let open = fixture.open().await;
    let again = reconnect(&open, &account.label).await.expect("reconnect");
    assert_eq!(again.health, RemoteSignerHealth::Paired);
    let reviewed = review_permissions(&open, &account.label)
        .await
        .expect("review");
    assert_eq!(reviewed.version, 2);
    let approved = approve_permissions(&open, &account.label, reviewed)
        .await
        .expect("approve");
    assert_eq!(approved.health, RemoteSignerHealth::Paired);

    // Disconnecting asks the signer to forget this device, and keeps the account.
    let ended = disconnect(&open, &account.label).await.expect("disconnect");
    assert_eq!(ended.health, RemoteSignerHealth::PairingEnded);
    assert!(!ended.can_disconnect);
    assert!(signer.methods().iter().any(|method| method == "logout"));
    let after = fixture
        .status(&account.account_id_hex)
        .await
        .expect("listed");
    assert_eq!(after.health, RemoteSignerHealth::PairingEnded);
    assert!(accounts::resolve(&open, &account.label).await.is_ok());
    assert_eq!(
        review_permissions(&open, &account.label).await.err(),
        Some(nip46(Nip46Error::Unavailable))
    );

    drop(open);
    signer.stop().await;
    fixture.runtime.shut_down().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_connection_code_pairs_once_the_signer_scans_it() {
    let relay = MockRelay::run().await.expect("relay");
    let url = relay.url().await.to_string();
    let fixture = Fixture::new(&url).await;
    let user = Keys::generate();
    let signer = Signer::start(&url, user.clone(), Behaviour::default()).await;

    let pairing = fixture
        .start(RemoteSignerMethod::ConnectionCode)
        .await
        .expect("start");
    let session = fixture
        .signers
        .pairing(pairing.pairing_id)
        .expect("pairing");
    approve(&session, pairing.permissions)
        .await
        .expect("approve");
    let offered = offer(&session).await.expect("offer").0;
    assert!(offered.starts_with("nostrconnect://"), "a connection code");
    assert!(offered.contains("secret="));
    assert!(offered.contains("name=peoples.chat"));
    assert_eq!(
        Nip46Status::from(session.status()).state,
        Nip46State::Listening
    );

    let connecting = tokio::spawn({
        let session = session.clone();
        async move { session.connect_async().await }
    });
    signer.scan(&offered).await;
    let connected = connecting.await.expect("join").expect("connect");
    assert_eq!(connected, user.public_key().to_hex());
    let account = fixture
        .sign_in(pairing.pairing_id)
        .await
        .expect("sign in")
        .account;
    assert_eq!(account.account_id_hex, user.public_key().to_hex());
    signer.stop().await;
    fixture.runtime.shut_down().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_browser_check_is_shown_until_the_user_is_back() {
    let relay = MockRelay::run().await.expect("relay");
    let url = relay.url().await.to_string();
    let fixture = Fixture::new(&url).await;
    let user = Keys::generate();
    let behaviour = Behaviour {
        challenge: Some(APPROVAL_PAGE),
        ..Behaviour::default()
    };
    let signer = Signer::start(&url, user.clone(), behaviour).await;

    let pairing = fixture.approved(signer.bunker_link()).await;
    let session = fixture.signers.pairing(pairing).expect("pairing");
    let connecting = tokio::spawn({
        let session = session.clone();
        async move { session.connect_async().await }
    });
    let approval = tokio::time::timeout(Duration::from_secs(30), async {
        loop {
            if let Some(approval) = Nip46Status::from(session.status()).approval {
                return approval;
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
    })
    .await
    .expect("the signer asks for a check");
    assert_eq!(approval.host.as_deref(), Some("signer.example"));
    assert_eq!(approval.url, APPROVAL_PAGE);

    // A stale request changes nothing; the current one clears the prompt, and the request waits on.
    assert!(session.complete_auth("another request").is_err());
    assert!(Nip46Status::from(session.status()).approval.is_some());
    session
        .complete_auth(&approval.request_id)
        .expect("complete");
    assert!(Nip46Status::from(session.status()).approval.is_none());
    assert!(!connecting.is_finished());

    signer.release.notify_one();
    let connected = connecting.await.expect("join").expect("connect");
    assert_eq!(connected, user.public_key().to_hex());
    fixture.signers.cancel(pairing);
    signer.stop().await;
    fixture.runtime.shut_down().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_signer_that_declines_stops_the_pairing() {
    let relay = MockRelay::run().await.expect("relay");
    let url = relay.url().await.to_string();
    let fixture = Fixture::new(&url).await;
    let behaviour = Behaviour {
        decline: Some("connect"),
        ..Behaviour::default()
    };
    let signer = Signer::start(&url, Keys::generate(), behaviour).await;

    let pairing = fixture.approved(signer.bunker_link()).await;
    assert_eq!(
        fixture.connect(pairing).await.err(),
        Some(nip46(Nip46Error::Rejected))
    );
    let session = fixture.signers.pairing(pairing).expect("still there");
    let shown = Nip46Status::from(session.status());
    assert_eq!(shown.state, Nip46State::Unavailable);
    assert_eq!(shown.last_error, Some(Nip46Error::Rejected));
    assert_eq!(
        RemoteSignerAccountStatus::from(session.status()).health,
        RemoteSignerHealth::Declined
    );
    fixture.signers.cancel(pairing);
    signer.stop().await;
    fixture.runtime.shut_down().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn an_account_is_paired_again_with_its_own_signer_only() {
    let relay = MockRelay::run().await.expect("relay");
    let url = relay.url().await.to_string();
    let fixture = Fixture::new(&url).await;
    let user = Keys::generate();
    let signer = Signer::start(&url, user.clone(), Behaviour::default()).await;
    let account = fixture.signed_in(&signer).await;
    let open = fixture.open().await;
    disconnect(&open, &account).await.expect("disconnect");

    // A signer for somebody else is refused, and the pairing stays.
    let stranger = Signer::start(&url, Keys::generate(), Behaviour::default()).await;
    let wrong = fixture.approved(stranger.bunker_link()).await;
    fixture.connect(wrong).await.expect("connect");
    let refused = fixture
        .signers
        .pair_again(&open, &fixture.accounts, wrong, &account)
        .await;
    assert_eq!(refused.err(), Some(nip46(Nip46Error::Mismatch)));
    assert!(fixture.signers.pairing(wrong).is_ok());
    fixture.signers.cancel(wrong);

    let pairing = fixture.approved(signer.bunker_link()).await;
    fixture.connect(pairing).await.expect("connect");
    fixture
        .signers
        .pair_again(&open, &fixture.accounts, pairing, &account)
        .await
        .expect("pair again");
    assert!(fixture.signers.pairing(pairing).is_err());
    let shown = fixture.status(&account).await.expect("listed");
    assert_eq!(shown.health, RemoteSignerHealth::Paired);

    // An account with a key of its own has no signer to pair.
    let local = fixture
        .accounts
        .login(
            &fixture.runtime,
            &fixture.session,
            Zeroizing::new(Keys::generate().secret_key().to_bech32().expect("nsec")),
        )
        .await
        .expect("log in")
        .account;
    assert_eq!(fixture.status(&local.account_id_hex).await, None);
    assert_eq!(
        reconnect(&open, &local.account_id_hex).await.err(),
        Some(nip46(Nip46Error::Unavailable))
    );

    drop(open);
    stranger.stop().await;
    signer.stop().await;
    fixture.runtime.shut_down().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_session_is_resumed_after_a_restart_and_removed_here_only() {
    let relay = MockRelay::run().await.expect("relay");
    let url = relay.url().await.to_string();
    let fixture = Fixture::new(&url).await;
    let user = Keys::generate();
    let signer = Signer::start(&url, user.clone(), Behaviour::default()).await;
    let account = fixture.signed_in(&signer).await;

    // MDK is closed, and opened again over the same storage: the session is read back from there.
    fixture.runtime.suspend().await;
    fixture.runtime.resume().await.expect("open again");
    let shown = fixture.status(&account).await.expect("listed");
    assert!(
        matches!(
            shown.health,
            RemoteSignerHealth::Paired | RemoteSignerHealth::Connecting
        ),
        "{:?}",
        shown.health
    );
    let open = fixture.open().await;
    let again = reconnect(&open, &account).await.expect("reconnect");
    assert_eq!(again.health, RemoteSignerHealth::Paired);

    let asked = signer.methods().len();
    remove(&open, &account).await.expect("remove");
    // The signer is not asked.
    assert!(
        !signer.methods()[asked..]
            .iter()
            .any(|method| method == "logout")
    );
    let after = fixture.status(&account).await.expect("listed");
    assert_eq!(after.health, RemoteSignerHealth::PairingEnded);
    assert!(accounts::resolve(&open, &account).await.is_ok());

    drop(open);
    signer.stop().await;
    fixture.runtime.shut_down().await;
}

/// As White Noise offers them (RemoteSignerAccountSection.kt); from what was the page's RemoteSigner.test.tsx.
#[test]
fn what_the_user_can_do_fits_the_signers_state() {
    use RemoteSignerHealth as Health;
    use SignerAction::*;
    let offered = |health| RemoteSignerAccountStatus::without_session(health).actions;
    for health in [Health::Paired, Health::Connecting, Health::Reconnecting] {
        assert_eq!(offered(health), [Disconnect], "{health:?}");
    }
    assert_eq!(offered(Health::PermissionReview), [Review, Disconnect]);
    for health in [Health::Unreachable, Health::Declined, Health::Disconnected] {
        assert_eq!(
            offered(health),
            [Retry, PairAgain, Disconnect],
            "{health:?}"
        );
    }
    assert_eq!(offered(Health::PairingEnded), [PairAgain]);

    let mut asked = status(marmot_app::Nip46State::Approval, None);
    asked.auth_url = Some(APPROVAL_PAGE.to_owned());
    asked.request_id = Some("request-1".to_owned());
    assert_eq!(
        RemoteSignerAccountStatus::from(asked.clone()).actions,
        [OpenApproval, FinishApproval, Disconnect]
    );
    // A page that is not https is never opened: retrying asks the signer again instead.
    asked.auth_url = Some("http://signer.example/check".to_owned());
    assert_eq!(
        RemoteSignerAccountStatus::from(asked).actions,
        [Retry, Disconnect]
    );
}
