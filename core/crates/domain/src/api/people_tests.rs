// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise's MDK v0.19.0: the tests of crates/marmot-uniffi/src/commands/directory.rs and avatar.rs
//! The commands over a real runtime and a relay in this process.

use std::{sync::Arc, time::Duration};

use crate::Core;
use cgka_traits::TransportEndpoint;
use marmot_app::{AccountRelayListBootstrap, AccountSetupRequest, GroupMemberResult};
use serde_json::{Value, json};
use tokio::sync::mpsc;

use super::*;
use crate::{
    api::chats::command_tests::{Sent, TURN, about, core, relay},
    people::{self, testing},
    runtime::{
        AppRuntime, MarmotHost, RuntimeOwner,
        testing::{self as runtime_testing, MemorySecretStore},
    },
    scope::{AccountScope, ScopeAccount},
};

const STRANGER: &str = "c6047f9441ed7d6d3045406e95c07cd85c778e4b8cef3ca7abac09b95c709ee5";

/// An account on a relay, and the core around it.
struct Kit {
    _app_data: tempfile::TempDir,
    relay: relay::TestRelay,
    _turn: tokio::sync::MutexGuard<'static, ()>,
    owner: AppRuntime,
    core: Core,
    scope: Arc<AccountScope>,
}

impl Kit {
    async fn new() -> Self {
        Self::with(testing::serving(json!({}))).await
    }

    async fn with(transport: testing::Transport) -> Self {
        let turn = TURN.lock().await;
        let relay = relay::TestRelay::start().await;
        let app_data = tempfile::tempdir().expect("temporary directory");
        let owner = open(app_data.path(), relay.url()).await;
        let told = Arc::new(|_: crate::ports::CoreEvent| {});
        let core = Core::builder(owner.clone(), about(), told)
            .people(testing::people(transport))
            .build();
        let account = create(&owner, relay.url()).await;
        let session = core.session();
        let scope = session
            .activate(session.request(), account)
            .await
            .expect("activate");
        Self {
            _app_data: app_data,
            relay,
            _turn: turn,
            owner,
            core,
            scope,
        }
    }

    fn scope(&self) -> U64Text {
        self.scope.id().wire()
    }

    fn me(&self) -> String {
        self.scope.account().account_id_hex.clone()
    }

    fn core(&self) -> &Core {
        &self.core
    }

    async fn publish(&self, profile: UserProfile) -> UserProfile {
        publish_user_profile(self.core(), self.me(), profile)
            .await
            .expect("publish")
    }

    async fn picture(&self, path: &str) -> http::Response<Vec<u8>> {
        let set = percent_encoding::NON_ALPHANUMERIC;
        let path = percent_encoding::utf8_percent_encode(path, set);
        let path = format!("/{path}");
        self.core.avatar(&path).await
    }

    async fn search(
        &self,
        query: &str,
    ) -> Result<
        (
            OpenedSubscription<UserSearchState>,
            mpsc::UnboundedReceiver<Value>,
        ),
        OpenError,
    > {
        let (sender, messages) = mpsc::unbounded_channel();
        let channel = Sent(sender);
        let opened = open_user_search(
            self.core(),
            self.scope(),
            query.to_owned(),
            Box::new(channel),
        )
        .await?;
        Ok((opened, messages))
    }
}

async fn open(app_data: &std::path::Path, relay: &str) -> AppRuntime {
    let config = runtime_testing::config(vec![relay.to_owned()], MemorySecretStore::default());
    let owner = RuntimeOwner::new(MarmotHost::new(Some(app_data.to_owned()), config));
    owner.start().await.expect("start");
    owner
}

/// An account that is published.
async fn create(owner: &AppRuntime, relay: &str) -> ScopeAccount {
    create_with(owner, relay, relay).await
}

async fn create_with(owner: &AppRuntime, relay: &str, bootstrap: &str) -> ScopeAccount {
    let relays = vec![TransportEndpoint(relay.to_owned())];
    let runtime = owner.lease().expect("lease").runtime.clone();
    let account = runtime
        .create_identity(AccountSetupRequest {
            default_relays: relays.clone(),
            bootstrap_relays: vec![TransportEndpoint(bootstrap.to_owned())],
            inbox_relays: relays,
            publish_missing_relay_lists: true,
            publish_initial_key_package: true,
            ..Default::default()
        })
        .await
        .expect("create an account")
        .account;
    ScopeAccount {
        account_ref: account.label,
        account_id_hex: account.account_id_hex,
    }
}

fn named(name: &str) -> UserProfile {
    UserProfile {
        name: Some(name.to_owned()),
        display_name: Some(name.to_owned()),
        ..Default::default()
    }
}

fn code<T>(result: Result<T, impl serde::Serialize>) -> Value {
    let error = result.err().expect("refused");
    serde_json::to_value(error).expect("serialise")["code"].clone()
}

/// The updates until one that `wanted` accepts. Every one is answered, as the front end does.
async fn until(
    kit: &Kit,
    messages: &mut mpsc::UnboundedReceiver<Value>,
    wanted: impl Fn(&Value) -> bool,
) -> Value {
    tokio::time::timeout(Duration::from_secs(60), async {
        loop {
            let message = messages.recv().await.expect("a message");
            assert_eq!(message["type"], "update", "{message}");
            let sub_id: U64Text = serde_json::from_value(message["subId"].clone()).expect("an id");
            kit.core.registry().acknowledge(sub_id.into());
            if wanted(&message["data"]) {
                return message["data"].clone();
            }
        }
    })
    .await
    .expect("the update in time")
}

#[tokio::test(flavor = "multi_thread")]
async fn a_published_profile_is_known_here_and_to_others() {
    let kit = Kit::new().await;
    let before = person_profile(kit.core(), STRANGER.into())
        .await
        .expect("nothing is known");
    assert!(before.profile.is_none() && before.display_name.is_none());
    assert!(!before.pseudonym.is_empty());

    let profile = UserProfile {
        about: Some("first\n\nsecond".into()),
        picture: Some("https://cdn.example/a.png".into()),
        nip05: Some("alice@example.com".into()),
        ..named("Alice")
    };
    let published = kit.publish(profile.clone()).await;
    assert!(published == profile, "what was asked for is published");
    let known = person_profile(kit.core(), kit.me()).await.expect("read");
    assert_eq!(known.display_name.as_deref(), Some("Alice"));
    assert_eq!(
        known.picture_url.as_deref(),
        Some("https://cdn.example/a.png")
    );

    // Another device that has never heard of the account.
    let other_data = tempfile::tempdir().expect("temporary directory");
    let other = open(other_data.path(), kit.relay.url()).await;
    let core = signed_out(&other);
    let fetched = refresh(&core, &format!("nostr:{}", known.npub))
        .await
        .expect("refresh");
    let fetched = fetched.profile.expect("a profile");
    assert_eq!(fetched.about.as_deref(), Some("first\n\nsecond"));
    assert_eq!(fetched.name.as_deref(), Some("Alice"));
    let nobody = refresh(&core, STRANGER).await.expect("asked");
    assert!(nobody.profile.is_none());
    other.shut_down().await;
}

/// The core around a runtime, with no account active.
fn signed_out(owner: &AppRuntime) -> Core {
    core(owner)
}

async fn refresh(core: &Core, person: &str) -> Result<PersonProfile, OpenError> {
    refresh_profile(core, person.to_owned()).await
}

/// Somebody on another device whose profile is on `home`, and whose relay list is also on `lists`.
async fn publish_elsewhere(home: &str, lists: &str) -> String {
    let data = tempfile::tempdir().expect("temporary directory");
    let owner = open(data.path(), home).await;
    let core = signed_out(&owner);
    let person = create_with(&owner, home, lists).await.account_id_hex;
    publish_user_profile(&core, person.clone(), named("Elsewhere"))
        .await
        .expect("publish");
    owner.shut_down().await;
    person
}

#[tokio::test(flavor = "multi_thread")]
async fn a_profile_is_fetched_from_the_active_accounts_relays() {
    let _turn = TURN.lock().await;
    let runtimes = relay::TestRelay::start().await;
    let accounts = relay::TestRelay::start().await;
    let person = publish_elsewhere(accounts.url(), accounts.url()).await;

    let data = tempfile::tempdir().expect("temporary directory");
    let owner = open(data.path(), runtimes.url()).await;
    let core = signed_out(&owner);
    let account = create(&owner, accounts.url()).await;
    // The runtime's relay has never heard of the person.
    let unknown = refresh(&core, &person).await.expect("asked");
    assert!(unknown.profile.is_none());

    let session = core.session();
    session
        .activate(session.request(), account)
        .await
        .expect("activate");
    let found = refresh(&core, &person).await.expect("asked");
    assert_eq!(found.display_name.as_deref(), Some("Elsewhere"));
    owner.shut_down().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_profile_is_fetched_from_the_relays_the_persons_list_names() {
    let _turn = TURN.lock().await;
    let ours = relay::TestRelay::start().await;
    let theirs = relay::TestRelay::start().await;
    let person = publish_elsewhere(theirs.url(), ours.url()).await;

    let data = tempfile::tempdir().expect("temporary directory");
    let owner = open(data.path(), ours.url()).await;
    let core = signed_out(&owner);
    // Our relay has the list only.
    let lease = owner.lease().expect("lease");
    let at_ours = vec![TransportEndpoint(ours.url().to_owned())];
    lease
        .app
        .directory()
        .refresh_profile_for_account_id(&person, at_ours)
        .await
        .expect("asked");
    drop(lease);
    let before = person_profile(&core, person.clone()).await.expect("read");
    assert!(before.profile.is_none());

    let found = refresh(&core, &person).await.expect("asked");
    assert_eq!(found.display_name.as_deref(), Some("Elsewhere"));
    owner.shut_down().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn without_an_allowed_relay_no_profile_is_fetched() {
    let _turn = TURN.lock().await;
    let data = tempfile::tempdir().expect("temporary directory");
    let owner = open(data.path(), "ws://10.0.0.1:1").await;
    let core = signed_out(&owner);
    assert_eq!(code(refresh(&core, STRANGER).await), "NoUsableRelay");
    owner.shut_down().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn identities_are_read_in_pages_of_100_in_order() {
    let kit = Kit::new().await;
    kit.publish(named("Alice")).await;
    let me = kit.me();
    let asked = vec![me.clone(), "nobody".into(), STRANGER.into(), me.clone()];
    let rows = cached_identities(kit.core(), asked.clone())
        .await
        .expect("read");
    let requested: Vec<&str> = rows.iter().map(|row| row.requested_id.as_str()).collect();
    assert_eq!(requested, asked);
    assert_eq!(rows[0].resolved_name.as_deref(), Some("Alice"));
    assert!(rows[0].local_label.is_some() && rows[0].profile.is_some());
    assert_eq!(rows[1].account_id_hex, None);
    assert_eq!(rows[2].account_id_hex.as_deref(), Some(STRANGER));
    assert!(rows[2].profile.is_none() && rows[2].resolved_name.is_none());
    assert!(rows[3] == rows[0]);
    let page = vec![STRANGER.to_owned(); 100];
    let full = cached_identities(kit.core(), page).await.expect("read");
    assert_eq!(full.len(), 100);
    let too_many = cached_identities(kit.core(), vec![STRANGER.into(); 101]).await;
    let error = serde_json::to_value(too_many.expect_err("refused")).expect("serialise");
    assert_eq!(
        error,
        json!({ "code": "InvalidCachedIdentityPage", "maxAccounts": 100 })
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn a_search_streams_what_it_finds_and_stays_open_when_it_ends() {
    let kit = Kit::new().await;
    // A search never finds the searcher.
    kit.publish(named("needle of mine")).await;
    let bo = create(&kit.owner, kit.relay.url()).await.account_id_hex;
    publish_user_profile(kit.core(), bo.clone(), named("needle"))
        .await
        .expect("publish");
    let cached = search_cached_users(kit.core(), kit.scope(), "needle".into(), 20)
        .await
        .expect("search");
    let cached: Vec<_> = cached
        .iter()
        .map(|row| (row.account_id_hex.clone(), row.match_quality))
        .collect();
    assert_eq!(
        cached,
        [
            (kit.me(), people::MatchQuality::Prefix),
            (bo.clone(), people::MatchQuality::Exact),
        ]
    );
    let none = search_cached_users(kit.core(), kit.scope(), "needle".into(), 0);
    assert!(none.await.expect("search").is_empty());

    let (opened, mut messages) = kit.search("needle").await.expect("open");
    assert!(opened.snapshot.is_searching && opened.snapshot.results.is_empty());
    let done = until(&kit, &mut messages, |state| state["isSearching"] == false).await;
    assert_eq!(done["didFail"], false);
    let only = |state: &Value| -> Value {
        let results = state["results"].as_array().expect("results");
        assert_eq!(results.len(), 1, "{results:?}");
        assert_eq!(results[0]["accountIdHex"], bo);
        results[0].clone()
    };
    let row = only(&done);
    assert_eq!(row["matchedField"], "name");
    assert_eq!(row["radius"], 255);
    assert_eq!(row["isFollowedBySearcher"], false);

    // It is over but open: the front end would open one that ended again.
    tokio::time::sleep(Duration::from_millis(100)).await;
    assert!(messages.try_recv().is_err());
    assert_eq!(kit.core.registry().count(), 1);
    set_user_search_follow_status(kit.core(), opened.sub_id, bo.clone(), true);
    let moved = until(&kit, &mut messages, |_| true).await;
    assert_eq!(only(&moved)["isFollowedBySearcher"], true);
    kit.core.registry().close(opened.sub_id.into()).await;
    assert_eq!(kit.core.registry().count(), 0);
    // A search that is closed hears nothing.
    set_user_search_follow_status(kit.core(), opened.sub_id, bo.clone(), false);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_search_belongs_to_its_account_and_never_carries_a_key() {
    let kit = Kit::new().await;
    let nsec = "nsec1vl029mgpspedva04g90vltkh6fvh240zqtv9k0t9af8935ke9laqsnlfe5";
    assert_eq!(code(kit.search(nsec).await), "InvalidIdentity");
    let cached = search_cached_users(kit.core(), kit.scope(), format!(" {nsec} "), 5);
    assert_eq!(code(cached.await), "InvalidIdentity");
    kit.core.session().deactivate().await;
    assert_eq!(code(kit.search("needle").await), "scopeClosed");
    let people = known_people(kit.core(), kit.scope()).await;
    assert_eq!(code(people), "scopeClosed");
}

#[tokio::test(flavor = "multi_thread")]
async fn the_people_of_chats_are_known_with_what_they_share() {
    let kit = Kit::new().await;
    let runtime = kit.owner.lease().expect("lease").runtime.clone();
    let bo = create(&kit.owner, kit.relay.url()).await.account_id_hex;
    let bo_profile = named("Bo");
    publish_user_profile(kit.core(), bo.clone(), bo_profile)
        .await
        .expect("publish");
    let me = kit.me();
    let club = runtime
        .create_group(&me, "Club", std::slice::from_ref(&bo), None)
        .await
        .expect("create a group");
    let mine = runtime
        .create_group(&me, "Mine", &[], None)
        .await
        .expect("create a group");
    let direct = runtime
        .create_group(&me, "", std::slice::from_ref(&bo), None)
        .await
        .expect("create a group");
    let hex = |group: &GroupMemberResult<cgka_traits::GroupId>| {
        let id = group.operation.as_ref().expect("a group");
        hex::encode(id.as_slice())
    };

    let people = known_people(kit.core(), kit.scope()).await.expect("read");
    assert_eq!(people.len(), 1, "the account itself is not listed");
    assert_eq!(people[0].account_id_hex, bo);
    assert_eq!(people[0].shared_chat_count, 2);
    assert_eq!(people[0].display_name.as_deref(), Some("Bo"));
    assert_eq!(
        people[0].direct_chat_group_id_hex.as_deref(),
        Some(hex(&direct).as_str())
    );

    let groups = |person: &str| groups_with_person(kit.core(), kit.scope(), person.to_owned());
    let with_bo = groups(&bo).await.expect("read");
    let mut shared: Vec<_> = with_bo.shared.iter().map(|g| &g.group_id_hex).collect();
    shared.sort();
    let (club_id, direct_id) = (hex(&club), hex(&direct));
    let mut expected = vec![&club_id, &direct_id];
    expected.sort();
    assert_eq!(shared, expected);
    assert_eq!(with_bo.direct_chat_group_id_hex, Some(direct_id.clone()));
    assert_eq!(with_bo.conversations.len(), 2);
    let addable: Vec<_> = with_bo.addable.iter().map(|g| &g.group_id_hex).collect();
    assert_eq!(addable, [&hex(&mine)]);
    let with_stranger = groups(STRANGER).await.expect("read");
    assert!(with_stranger.shared.is_empty() && with_stranger.conversations.is_empty());
    assert_eq!(with_stranger.addable.len(), 2);
    assert_eq!(code(groups("nobody").await), "InvalidIdentity");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_follow_keeps_the_rest_of_the_published_list() {
    let kit = Kit::new().await;
    // Who is followed, as the page reads it: in `contacts`.
    let followed = || async {
        let listed = contacts(kit.core(), kit.scope()).await.expect("read");
        let ids = listed.into_iter().filter(|contact| contact.followed);
        ids.map(|contact| contact.person.account_id_hex)
            .collect::<Vec<_>>()
    };
    assert!(followed().await.is_empty());
    let following = |person: &str| is_following(kit.core(), kit.scope(), person.to_owned());
    assert_eq!(following(STRANGER).await, Ok(false));
    assert_eq!(code(following("nobody").await), "InvalidIdentity");
    let state = |person: String| follow_state(kit.core(), kit.scope(), person);
    assert_eq!(
        state(STRANGER.to_owned()).await,
        Ok(FollowState::NotFollowing)
    );
    // One of this device's own accounts, whatever the case of its id, as the page was last told which they are.
    crate::api::accounts::list_accounts(kit.core())
        .await
        .expect("list");
    assert_eq!(state(kit.me().to_uppercase()).await, Ok(FollowState::Own));
    let follow = || follow_user(kit.core(), kit.scope(), STRANGER.into());
    // The list another app of the account published.
    let other = "f9308a019258c31049344f85f89d5229b531c845836f99b08601f113bce036f9";
    let relays = vec![TransportEndpoint(kit.relay.url().to_owned())];
    let lease = kit.owner.lease().expect("lease");
    lease
        .app
        .publish_account_follow_list(
            &kit.scope.account().account_ref,
            &[other],
            AccountRelayListBootstrap::new(relays.clone(), relays),
        )
        .await
        .expect("publish a list");
    assert_eq!(
        follow().await,
        Ok(vec![STRANGER.to_owned(), other.to_owned()])
    );
    assert_eq!(following(STRANGER).await, Ok(true));
    assert_eq!(state(STRANGER.to_owned()).await, Ok(FollowState::Following));
    let left = unfollow_user(kit.core(), kit.scope(), STRANGER.into());
    assert_eq!(left.await, Ok(vec![other.to_owned()]));
    assert_eq!(following(STRANGER).await, Ok(false));
    assert_eq!(followed().await, [other.to_owned()]);
}

/// The page asks once for whom a picker lists, and gets them in order with the name each is shown under.
#[tokio::test(flavor = "multi_thread")]
async fn contacts_are_those_followed_first_and_then_the_rest_of_the_chats() {
    let kit = Kit::new().await;
    let runtime = kit.owner.lease().expect("lease").runtime.clone();
    let listed = || async {
        let contacts = contacts(kit.core(), kit.scope()).await.expect("read");
        let row = |contact: &Contact| {
            let person = &contact.person;
            let name = person.display_name.clone();
            (person.account_id_hex.clone(), name, contact.followed)
        };
        contacts.iter().map(row).collect::<Vec<_>>()
    };
    assert_eq!(listed().await, []);
    // Bo and Cy are in a chat with the account; it follows Cy, and a stranger it has no chat with.
    let bo = create(&kit.owner, kit.relay.url()).await.account_id_hex;
    let cy = create(&kit.owner, kit.relay.url()).await.account_id_hex;
    for (person, name) in [(&bo, "Bo"), (&cy, "Cy")] {
        publish_user_profile(kit.core(), person.clone(), named(name))
            .await
            .expect("publish");
    }
    let members = [bo.clone(), cy.clone()];
    let me = kit.me();
    let club = runtime.create_group(&me, "Club", &members, None);
    club.await.expect("create a group");
    for person in [&cy, STRANGER] {
        follow_user(kit.core(), kit.scope(), person.to_owned())
            .await
            .expect("follow");
    }
    assert_eq!(
        listed().await,
        [
            (cy, Some("Cy".to_owned()), true),
            (STRANGER.to_owned(), None, true),
            (bo, Some("Bo".to_owned()), false),
        ]
    );
    kit.core.session().deactivate().await;
    let closed = contacts(kit.core(), kit.scope()).await;
    assert_eq!(code(closed), "scopeClosed");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_follow_changes_nothing_when_the_list_cannot_be_read() {
    let mut kit = Kit::new().await;
    // The account's relay goes away: from MDK v0.24.0, a failed relay connection returns RelayDirectory (Runtime)
    // rather than FollowListUnavailable, and still changes nothing.
    kit.relay = relay::TestRelay::start().await;
    let followed = follow_user(kit.core(), kit.scope(), STRANGER.into());
    assert_eq!(code(followed.await), "Runtime");
    let following = is_following(kit.core(), kit.scope(), STRANGER.into());
    assert_eq!(following.await, Ok(false));
}

#[tokio::test(flavor = "multi_thread")]
async fn the_availability_of_nobody_is_complete_and_then_throttled() {
    let kit = Kit::new().await;
    let status = || follow_availability_status(kit.core(), kit.scope());
    let refresh = || refresh_follow_availability(kit.core(), kit.scope());
    use people::FollowAvailabilityRefreshPhase as Phase;
    let idle = status().await.expect("read");
    assert_eq!((idle.operation_id, idle.phase), (None, Phase::Idle));
    let page = follow_availability_page(kit.core(), kit.scope(), None, 100);
    let page = page.await.expect("read");
    assert!(page.rows.is_empty() && page.next_cursor.is_none());
    let done = refresh().await.expect("refresh");
    assert_eq!((done.phase, done.total), (Phase::Complete, 0));
    assert_eq!(refresh().await.expect("refresh").phase, Phase::Throttled);
    let cancelled = cancel_follow_availability(
        kit.core(),
        kit.scope(),
        done.operation_id.expect("an operation"),
    );
    assert_eq!(cancelled.await, Ok(false));
}

#[tokio::test(flavor = "multi_thread")]
async fn addresses_are_resolved_and_verified_over_the_areas_transport() {
    let kit = Kit::with(testing::serving(json!({ "names": { "bo": STRANGER } }))).await;
    let resolved = resolve_recipient(kit.core(), "bo@example.com".into()).await;
    let wire = serde_json::to_value(resolved.expect("answer")).expect("serialise");
    assert_eq!(wire["type"], "resolved");
    assert_eq!(wire["member"]["accountIdHex"], STRANGER);
    assert_eq!(wire["queriedNip05"], "bo@example.com");
    let none = resolve_recipient(kit.core(), "Bo".into()).await;
    let wire = serde_json::to_value(none.expect("answer")).expect("serialise");
    assert_eq!(wire, json!({ "type": "none" }));
    let verify =
        |person: &str| verify_nip05(kit.core(), "bo@example.com".into(), person.to_owned());
    assert_eq!(verify(STRANGER).await, Ok(Nip05Verification::Verified));
    assert_eq!(verify(&kit.me()).await, Ok(Nip05Verification::Mismatch));
    assert_eq!(code(verify("nobody").await), "InvalidIdentity");
}

#[tokio::test(flavor = "multi_thread")]
async fn pictures_are_served_to_the_active_account_only() {
    let kit = Kit::with(testing::answering(Ok(testing::PNG.to_vec()))).await;
    let path = format!("{}/picture/https://cdn.example/a.png", kit.scope());
    let response = kit.picture(&path).await;
    assert_eq!(response.status(), 200);
    assert_eq!(response.headers()["content-type"], "image/png");
    assert_eq!(response.body(), testing::PNG);
    for other in [
        format!("{}/picture/https://127.0.0.1/a.png", kit.scope()),
        format!("{}/asset/1/not-a-reference", kit.scope()),
        "999/picture/https://cdn.example/a.png".into(),
        "".into(),
    ] {
        assert_eq!(kit.picture(&other).await.status(), 404, "{other}");
    }
    kit.core.session().deactivate().await;
    assert_eq!(kit.picture(&path).await.status(), 404);
}

#[tokio::test(flavor = "multi_thread")]
async fn avatars_are_asked_for_16_at_a_time() {
    let kit = Kit::new().await;
    let request = |targets: Vec<String>| request_avatar_assets(kit.core(), kit.scope(), targets);
    assert!(request(vec![]).await.expect("none").is_empty());
    let too_many = request(vec!["x".into(); 17]).await;
    assert_eq!(code(too_many), "InvalidMediaReference");
    assert!(request(vec!["x".into()]).await.is_err());
    // A chat whose picture is at a name that never resolves (RFC 6761).
    let runtime = kit.owner.lease().expect("lease").runtime.clone();
    let bo = create(&kit.owner, kit.relay.url()).await.account_id_hex;
    let profile = UserProfile {
        picture: Some("https://picture.invalid/a.png".into()),
        ..named("Bo")
    };
    publish_user_profile(kit.core(), bo.clone(), profile)
        .await
        .expect("publish");
    let direct = runtime
        .create_group(&kit.me(), "", &[bo], None)
        .await
        .expect("create a group")
        .operation
        .expect("a group");
    let id = hex::encode(direct.as_slice());
    let asset = tokio::time::timeout(Duration::from_secs(30), async {
        loop {
            let row = runtime.presented_chat_list_row(&kit.me(), &id).await;
            if let Ok(Some(row)) = row
                && let Some(asset) = row.avatar_asset
            {
                return asset;
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    })
    .await
    .expect("the chat has a picture");
    let target = asset.target.to_opaque();
    let assets = request(vec![target.clone()]).await.expect("request");
    assert_eq!(assets.len(), 1);
    assert_eq!(assets[0].target, target);
    assert_eq!(
        assets[0].availability,
        crate::chats::list::AvatarAvailability::Missing
    );
    if let Some(reference) = &assets[0].reference {
        let path = format!("{}/asset/0/{reference}", kit.scope());
        assert_eq!(kit.picture(&path).await.status(), 404);
    }
    clear_avatar_cache(kit.core(), kit.scope())
        .await
        .expect("clear");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_picture_that_is_not_base64_is_not_uploaded() {
    let kit = Kit::new().await;
    let upload =
        |data: &str| upload_profile_image(kit.core(), kit.me(), data.into(), "image/png".into());
    assert_eq!(code(upload("not base64!").await), "InvalidMediaReference");
    // MDK refuses what is no picture before it asks a server.
    assert!(upload("AAAA").await.is_err());
    assert!(!random_profile_pseudonym(kit.core()).is_empty());
}

#[test]
fn both_outcomes_cross_as_the_front_end_expects_them() {
    let account = "79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798";
    let core = crate::api::chats::command_tests::unopened_core();
    let member = normalize_member_ref(&core, account.into()).expect("member");
    assert_eq!(
        serde_json::to_value(member).expect("serialise"),
        json!({
            "memberRef": account,
            "accountIdHex": account,
            "npub": "npub10xlxvlhemja6c4dqv22uapctqupfhlxm9h8z3k2e72q4k9hcz7vqpkge6d",
        })
    );
    let refused = normalize_member_ref(&core, "nobody".into());
    assert_eq!(code(refused), "InvalidIdentity");
}

#[test]
fn a_private_key_is_not_repeated_when_it_is_refused() {
    let nsec = "nsec1vl029mgpspedva04g90vltkh6fvh240zqtv9k0t9af8935ke9laqsnlfe5";
    for query in [
        format!(" {nsec} "),
        nsec.to_uppercase(),
        format!("nostr:{nsec}"),
        format!("\tNOSTR: {nsec}\n"),
    ] {
        let error = public_query(query).expect_err("refused");
        assert!(!format!("{error} {error:?}").contains("vl029"));
    }
    for query in ["Bo", "nostr:", "nostr:Bo", "ééé", "nostré"] {
        assert_eq!(public_query(query.into()), Ok(query.into()));
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn the_other_person_of_a_direct_chat_that_mdk_cannot_name_is_fetched() {
    let _turn = TURN.lock().await;
    let relay = relay::TestRelay::start().await;
    let person = publish_elsewhere(relay.url(), relay.url()).await;
    let data = tempfile::tempdir().expect("temporary directory");
    let owner = open(data.path(), relay.url()).await;
    let core = signed_out(&owner);
    let before = person_profile(&core, person.clone()).await.expect("read");
    assert!(before.profile.is_none());

    let mut row = crate::chats::list::presented_row("d1");
    row.row.conversation_kind = marmot_app::ChatConversationKind::Direct;
    row.presentation.title_source = marmot_app::PresentationSource::PeerFallback;
    row.presentation.peer_id = Some(person.to_uppercase());
    people::warmup::warm(&core, &[row]);
    let named = async {
        loop {
            let known = person_profile(&core, person.clone()).await.expect("read");
            if let Some(name) = known.display_name {
                return name;
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
    };
    let named = tokio::time::timeout(Duration::from_secs(20), named).await;
    assert_eq!(named.expect("fetched"), "Elsewhere");
    owner.shut_down().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_list_and_a_profiles_screen_show_what_is_known_then_what_the_relays_have() {
    let kit = Kit::new().await;
    let elsewhere = publish_elsewhere(kit.relay.url(), kit.relay.url()).await;

    let (sender, mut messages) = mpsc::unbounded_channel();
    let refs = vec![
        elsewhere.clone(),
        "not somebody".to_owned(),
        elsewhere.to_uppercase(),
    ];
    let opened = open_people(kit.core(), refs, Box::new(Sent(sender)))
        .await
        .expect("open");
    let known: Vec<_> = opened
        .snapshot
        .iter()
        .map(|person| person.display_name.clone())
        .collect();
    assert_eq!(known, [None], "once, without what names nobody");
    let fetched = until(&kit, &mut messages, |people| {
        people[0]["displayName"] == "Elsewhere"
    })
    .await;
    assert_eq!(fetched.as_array().map(Vec::len), Some(1));
    kit.core.registry().close(opened.sub_id.into()).await;

    let (sender, mut messages) = mpsc::unbounded_channel();
    let opened = open_person(kit.core(), elsewhere.clone(), Box::new(Sent(sender)))
        .await
        .expect("open");
    assert_eq!(opened.snapshot.display_name.as_deref(), Some("Elsewhere"));
    // Asked for again all the same, and the same: nothing is told.
    tokio::time::sleep(Duration::from_millis(500)).await;
    assert!(messages.try_recv().is_err());
    kit.core.registry().close(opened.sub_id.into()).await;
    let refused = open_person(
        kit.core(),
        "nobody".to_owned(),
        Box::new(Sent(mpsc::unbounded_channel().0)),
    );
    assert_eq!(code(refused.await), "InvalidIdentity");
}
