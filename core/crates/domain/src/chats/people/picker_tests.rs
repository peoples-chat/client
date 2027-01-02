// SPDX-License-Identifier: AGPL-3.0-only

use std::sync::Mutex;

use tokio::sync::mpsc;

use super::*;
use crate::{
    accounts::UserProfile,
    error::CommandError,
    ids::MemberRef,
    people::{KnownPerson, MatchQuality, MatchedField, UserSearchResult},
};

const ME: &str = "ee";

fn key(seed: char) -> String {
    seed.to_string().repeat(64)
}

fn profile(nip05: Option<&str>) -> Option<UserProfile> {
    Some(UserProfile {
        nip05: nip05.map(str::to_owned),
        ..UserProfile::default()
    })
}

fn contact(id: &str, name: Option<&str>, followed: bool) -> Contact {
    Contact {
        person: KnownPerson {
            account_id_hex: id.to_owned(),
            npub: format!("npub1{id}"),
            last_activity_at: 0,
            direct_chat_group_id_hex: None,
            shared_chat_count: 2,
            display_name: name.map(str::to_owned),
            profile: name.and_then(|_| profile(None)),
            picture_url: None,
        },
        followed,
    }
}

fn result(id: &str, name: &str, nip05: Option<&str>, followed: bool) -> UserSearchResult {
    UserSearchResult {
        account_id_hex: id.to_owned(),
        npub: format!("npub1{id}"),
        radius: 2,
        is_followed_by_searcher: followed,
        matched_field: MatchedField::DisplayName,
        match_quality: MatchQuality::Prefix,
        profile: profile(nip05),
        display_name: Some(name.to_owned()),
        picture_url: Some(format!("https://pictures.example/{id}")),
    }
}

fn searched(results: Vec<UserSearchResult>, is_searching: bool) -> UserSearchState {
    UserSearchState {
        results,
        is_searching,
        is_incomplete: false,
        did_fail: false,
    }
}

fn profile_of(id: &str, name: &str, nip05: Option<&str>) -> PersonProfile {
    PersonProfile {
        account_id_hex: id.to_owned(),
        npub: format!("npub1{id}"),
        display_name: Some(name.to_owned()),
        pseudonym: "Quiet Heron".to_owned(),
        profile: profile(nip05),
        picture_url: None,
        website: None,
        address: nip05.map(str::to_owned),
        about: None,
    }
}

fn member(id: &str) -> MemberRef {
    MemberRef {
        member_ref: id.to_owned(),
        account_id_hex: id.to_owned(),
        npub: format!("npub1{id}"),
    }
}

/// A search the test feeds.
struct Search(mpsc::UnboundedReceiver<Received<UserSearchState>>);

impl SubscriptionSource for Search {
    type Item = UserSearchState;
    const IN_FLIGHT: usize = 1;

    async fn recv(&mut self) -> Received<UserSearchState> {
        match self.0.recv().await {
            Some(received) => received,
            None => std::future::pending().await,
        }
    }
}

/// The account, the relays and the domains as a test has them, and what the picker asked of them.
#[derive(Default)]
struct Fake {
    people: Mutex<Option<Result<Vec<Contact>, OpenError>>>,
    reads: Mutex<usize>,
    searches: Mutex<Vec<(String, mpsc::UnboundedSender<Received<UserSearchState>>)>>,
    resolved: Mutex<HashMap<String, RecipientResolution>>,
    resolves: Mutex<Vec<String>>,
    /// What this device knows, and what the relays have.
    device: Mutex<HashMap<String, PersonProfile>>,
    relays: Mutex<HashMap<String, PersonProfile>>,
    fetched: Mutex<Vec<String>>,
    nicknames: Mutex<BTreeMap<String, String>>,
}

impl Fake {
    fn with(contacts: Vec<Contact>) -> Arc<Self> {
        let fake = Self::default();
        *fake.people.lock().expect("people") = Some(Ok(contacts));
        Arc::new(fake)
    }

    fn searched_for(&self) -> Vec<String> {
        let searches = self.searches.lock().expect("searches");
        searches.iter().map(|(query, _)| query.clone()).collect()
    }

    fn feed(&self, received: Received<UserSearchState>) {
        let searches = self.searches.lock().expect("searches");
        let (_, search) = searches.last().expect("a search");
        search.send(received).expect("the search is followed");
    }
}

impl Effects for Fake {
    type Search = Search;

    async fn people(&self) -> Result<Vec<Candidate>, OpenError> {
        *self.reads.lock().expect("reads") += 1;
        let people = self.people.lock().expect("people").clone().expect("people");
        people.map(|contacts| known(&contacts))
    }

    async fn search(&self, query: String) -> Result<Search, OpenError> {
        let (sender, receiver) = mpsc::unbounded_channel();
        self.searches
            .lock()
            .expect("searches")
            .push((query, sender));
        Ok(Search(receiver))
    }

    async fn resolve(&self, text: String) -> RecipientResolution {
        self.resolves.lock().expect("resolves").push(text.clone());
        let resolved = self.resolved.lock().expect("resolved");
        resolved
            .get(&text)
            .cloned()
            .unwrap_or(RecipientResolution::Failed)
    }

    async fn person(&self, account_id_hex: String, fetch: bool) -> Option<PersonProfile> {
        if !fetch {
            return self
                .device
                .lock()
                .expect("device")
                .get(&account_id_hex)
                .cloned();
        }
        self.fetched
            .lock()
            .expect("fetched")
            .push(account_id_hex.clone());
        self.relays
            .lock()
            .expect("relays")
            .get(&account_id_hex)
            .cloned()
    }

    fn nicknames(&self) -> BTreeMap<String, String> {
        self.nicknames.lock().expect("nicknames").clone()
    }
}

struct Opened {
    source: PickerSource<Fake>,
    first: PeoplePicker,
    renames: broadcast::Sender<String>,
    texts: PickerTexts,
}

async fn open(fake: &Arc<Fake>, text: &str, excluded: &[&str]) -> Opened {
    let renames = broadcast::channel(4).0;
    let picking = Picking {
        owner: ME.to_owned(),
        text: text.to_owned(),
        excluded: excluded.iter().map(|id| (*id).to_owned()).collect(),
    };
    let (texts, typed) = PickerTexts::channel();
    let (source, first) =
        PickerSource::new(Arc::clone(fake), picking, renames.subscribe(), typed).await;
    Opened {
        source,
        first,
        renames,
        texts,
    }
}

/// What the picker says next, or none when it has nothing more to say for a long while.
async fn next(source: &mut PickerSource<Fake>) -> Option<PeoplePicker> {
    match tokio::time::timeout(Duration::from_secs(60), source.recv()).await {
        Ok(Received::Item(picker)) => Some(picker),
        Ok(_) => panic!("it ended"),
        Err(_) => None,
    }
}

async fn settled(source: &mut PickerSource<Fake>, mut last: PeoplePicker) -> PeoplePicker {
    while let Some(picker) = next(source).await {
        last = picker;
    }
    last
}

fn names(picker: &PeoplePicker) -> Vec<&str> {
    picker
        .people
        .iter()
        .map(|person| {
            person
                .name
                .as_deref()
                .unwrap_or(person.account_id_hex.as_str())
        })
        .collect()
}

#[test]
fn a_text_is_a_key_a_link_an_address_or_a_name() {
    let web = format!("https://{WEB_HOST}/npub1abc");
    let hex = key('a');
    let cases = [
        (hex.as_str(), Some(Shape::Reference)),
        ("nostr:npub1abc", Some(Shape::Reference)),
        ("Marmot://profile/x", Some(Shape::Reference)),
        (web.as_str(), Some(Shape::Reference)),
        ("NPUB1abc", Some(Shape::Reference)),
        ("nprofile1abc", Some(Shape::Reference)),
        ("https://example.com/npub1abc", None),
        (
            " https://ON.peoples.chat/npub1abc\n",
            Some(Shape::Reference),
        ),
        ("https://on.peoples.chat/", None),
        (" bob@example.com ", Some(Shape::Address)),
        ("bob@.example.com", Some(Shape::Address)),
        ("bob@example.", None),
        ("bob@example", None),
        ("@example.com", None),
        ("a@b@c.d", None),
        ("bob", None),
    ];
    for (text, shape_of_it) in cases {
        assert_eq!(shape(text), shape_of_it, "{text}");
    }
}

#[test]
fn only_a_plain_name_is_offered_as_somebody_to_invite() {
    assert_eq!(invite_name("  Ana Lopez "), Some("Ana Lopez".to_owned()));
    assert_eq!(invite_name("  "), None);
    assert_eq!(invite_name("@mikkel"), Some("@mikkel".to_owned()));
    assert_eq!(
        invite_name("Mikkel Østergaard"),
        Some("Mikkel Østergaard".to_owned())
    );
    let hex = key('b');
    let texts = [
        "ana@example.com",
        "npub1abc",
        "nostr:npub1abc",
        "ana/lopez",
        "on.peoples.chat/ana",
        "WWW.ana",
        "ana@home",
        hex.as_str(),
    ];
    for text in texts {
        assert_eq!(invite_name(text), None, "{text}");
    }
    assert_eq!(invite_name("ana @ home"), Some("ana @ home".to_owned()));
}

fn candidate(id: &str, name: Option<&str>, nip05: Option<&str>, followed: bool) -> Candidate {
    Candidate {
        account_id_hex: id.to_owned(),
        npub: format!("npub1{id}"),
        name: name.map(str::to_owned),
        nip05: nip05.map(str::to_owned),
        picture_url: None,
        shared_chat_count: 1,
        followed,
        nickname: None,
    }
}

#[test]
fn names_that_start_with_a_query_come_before_those_that_contain_it_and_then_addresses_and_keys() {
    let mut nicknamed = candidate("d4", Some("Zed"), None, false);
    nicknamed.nickname = Some("Émile".to_owned());
    let people = vec![
        candidate("a1", Some("Bob Emilson"), None, false),
        candidate("b2", None, Some("emil@example.com"), false),
        candidate("c3", Some("Émilie"), None, false),
        nicknamed,
        candidate("e5", Some("Carl"), None, false),
        candidate("e5", Some("Carl again"), None, false),
        candidate("emil", None, None, false),
    ];
    let none = HashSet::new();
    let ids = |found: Vec<Candidate>| -> Vec<String> {
        found.into_iter().map(|c| c.account_id_hex).collect()
    };
    assert_eq!(
        ids(browse(&people, " EMIL ", &none)),
        ["c3", "d4", "a1", "b2", "emil"]
    );
    assert_eq!(
        ids(browse(&people, "", &none)),
        ["a1", "b2", "c3", "d4", "e5", "emil"]
    );
    // A key is only matched from four characters on.
    assert_eq!(ids(browse(&people, "npub1em", &none)), ["emil"]);
    assert_eq!(
        ids(browse(&people, "emi", &HashSet::from(["emil".to_owned()]))),
        ["c3", "d4", "a1", "b2"]
    );
    assert!(
        browse(&people, "em", &none)
            .iter()
            .all(|c| c.account_id_hex != "emil")
    );
}

#[test]
fn whom_a_search_also_found_keeps_the_accounts_name_and_gets_the_searchs_address() {
    let known_people = vec![
        candidate("a1", Some("Ana"), None, false),
        candidate("b2", Some("Bea"), Some("old@example.com"), false),
        candidate("c3", Some("Cy"), None, true),
    ];
    let mut bea = candidate("b2", Some("Beatrice"), Some("bea@example.com"), true);
    bea.picture_url = Some("https://pictures.example/b2".to_owned());
    let found = vec![
        bea,
        candidate("d4", Some("Dan"), None, true),
        candidate("e5", Some("Eve"), None, false),
    ];
    let merged = merge(known_people, found, &HashSet::from(["e5".to_owned()]));
    let shown: Vec<_> = merged
        .iter()
        .map(|c| {
            (
                c.account_id_hex.as_str(),
                c.name.as_deref(),
                c.nip05.as_deref(),
                c.followed,
            )
        })
        .collect();
    assert_eq!(
        shown,
        [
            ("b2", Some("Bea"), Some("bea@example.com"), true),
            ("c3", Some("Cy"), None, true),
            ("d4", Some("Dan"), None, true),
            ("a1", Some("Ana"), None, false),
        ]
    );
    assert_eq!(
        merged[0].picture_url.as_deref(),
        Some("https://pictures.example/b2")
    );
}

#[tokio::test(start_paused = true)]
async fn with_nothing_typed_it_lists_the_accounts_people_and_fetches_the_names_it_lacks_one_at_a_time()
 {
    let fake = Fake::with(vec![
        contact("a1", Some("Ana"), true),
        contact("b2", None, false),
        contact("c3", None, false),
        contact(ME, Some("Me"), false),
    ]);
    fake.relays.lock().expect("relays").insert(
        "b2".to_owned(),
        profile_of("b2", "Bea", Some("bea@example.com")),
    );
    let Opened {
        mut source, first, ..
    } = open(&fake, "", &[ME]).await;
    assert_eq!(first.mode, PickerMode::Browse);
    assert_eq!(first.shows, PickerShows::People);
    assert_eq!(names(&first), ["Ana", "b2", "c3"]);
    assert_eq!(first.invite_name, None);
    let last = settled(&mut source, first).await;
    assert_eq!(names(&last), ["Ana", "Bea", "c3"]);
    assert_eq!(
        last.people[1].distinction.address.as_deref(),
        Some("bea@example.com")
    );
    assert_eq!(*fake.fetched.lock().expect("fetched"), ["b2", "c3"]);
    assert!(fake.searched_for().is_empty());
}

#[tokio::test(start_paused = true)]
async fn the_accounts_people_that_cannot_be_read_are_a_failure_to_show() {
    let fake = Arc::new(Fake::default());
    *fake.people.lock().expect("people") = Some(Err(OpenError::Command(CommandError::Io {
        details: "closed".to_owned(),
    })));
    let Opened { first, .. } = open(&fake, "", &[]).await;
    assert_eq!(first.shows, PickerShows::Failed);
    assert!(first.load_error.is_some());
}

#[tokio::test(start_paused = true)]
async fn a_name_is_searched_for_when_the_typing_stops_and_what_is_found_joins_the_accounts_people()
{
    let fake = Fake::with(vec![
        contact("a1", Some("Ana"), false),
        contact("b2", Some("Bob"), false),
    ]);
    let Opened {
        mut source, first, ..
    } = open(&fake, " an ", &[]).await;
    assert_eq!(first.mode, PickerMode::Search);
    assert_eq!(names(&first), ["Ana"]);
    assert!(first.search.is_searching);
    assert_eq!(first.invite_name.as_deref(), Some("an"));

    let started = tokio::time::Instant::now();
    assert_eq!(
        next(&mut source).await.map(|picker| picker.people.len()),
        None
    );
    assert_eq!(fake.searched_for(), ["an"]);
    assert!(started.elapsed() >= SEARCH_WAIT);

    fake.feed(Received::Item(searched(
        vec![result("c3", "Annie", None, true)],
        true,
    )));
    let found = next(&mut source).await.expect("what was found");
    assert_eq!(names(&found), ["Annie", "Ana"]);
    assert!(found.search.is_searching);

    fake.feed(Received::Item(searched(
        vec![result("c3", "Annie", None, true)],
        false,
    )));
    let done = next(&mut source).await.expect("the end of the search");
    assert!(!done.search.is_searching);
}

#[tokio::test(start_paused = true)]
async fn nobody_is_a_match_only_once_the_search_is_over() {
    let fake = Fake::with(vec![contact("a1", Some("Ana"), false)]);
    let Opened {
        mut source, first, ..
    } = open(&fake, "zed", &[]).await;
    assert_eq!(first.shows, PickerShows::AwaitingSearch);
    assert_eq!(next(&mut source).await, None);
    fake.feed(Received::Item(searched(Vec::new(), true)));
    fake.feed(Received::Ended(None));
    let over = settled(&mut source, first).await;
    assert_eq!(over.shows, PickerShows::NoMatches);
    assert!(!over.search.did_fail);
}

#[tokio::test(start_paused = true)]
async fn a_search_that_fails_keeps_what_it_found_and_says_so() {
    let fake = Fake::with(Vec::new());
    let Opened {
        mut source, first, ..
    } = open(&fake, "ann", &[]).await;
    assert_eq!(next(&mut source).await, None);
    fake.feed(Received::Item(searched(
        vec![result("c3", "Annie", None, false)],
        true,
    )));
    fake.feed(Received::Failed(CommandError::Io {
        details: "relays".to_owned(),
    }));
    let failed = settled(&mut source, first).await;
    assert_eq!(names(&failed), ["Annie"]);
    assert!(failed.search.did_fail);
    assert!(!failed.search.is_searching);
}

#[tokio::test(start_paused = true)]
async fn a_key_names_one_person_at_once_and_then_what_the_relays_have_of_them() {
    let id = key('c');
    let fake = Fake::with(vec![contact("a1", Some("Ana"), false)]);
    fake.resolved.lock().expect("resolved").insert(
        id.clone(),
        RecipientResolution::Resolved {
            member: member(&id),
            queried_nip05: None,
        },
    );
    fake.device
        .lock()
        .expect("device")
        .insert(id.clone(), profile_of(&id, "Cy", None));
    fake.relays
        .lock()
        .expect("relays")
        .insert(id.clone(), profile_of(&id, "Cyrus", Some("cy@example.com")));
    let Opened {
        mut source, first, ..
    } = open(&fake, &id, &[]).await;
    assert_eq!(first.mode, PickerMode::Resolve);
    assert_eq!(first.resolution, Some(PickerResolution::Resolving));
    assert!(!first.search.is_searching);

    let started = tokio::time::Instant::now();
    let Some(PickerResolution::Resolved { person, verified }) =
        next(&mut source).await.and_then(|p| p.resolution)
    else {
        panic!("named");
    };
    assert_eq!(started.elapsed(), Duration::ZERO);
    assert_eq!((person.name.as_deref(), verified), (Some("Cy"), false));
    let last = settled(&mut source, first).await;
    let Some(PickerResolution::Resolved { person, .. }) = last.resolution else {
        panic!("named");
    };
    assert_eq!(person.name.as_deref(), Some("Cyrus"));
    assert_eq!(
        person.distinction.address.as_deref(),
        Some("cy@example.com")
    );
    assert!(fake.searched_for().is_empty());
}

#[tokio::test(start_paused = true)]
async fn an_address_is_looked_up_when_the_typing_stops_and_is_verified_when_the_profile_declares_it()
 {
    let fake = Fake::with(vec![contact("a1", Some("Ana"), false)]);
    fake.resolved.lock().expect("resolved").insert(
        "ana@example.com".to_owned(),
        RecipientResolution::Resolved {
            member: member("a1"),
            queried_nip05: Some("ana@example.com".to_owned()),
        },
    );
    fake.relays.lock().expect("relays").insert(
        "a1".to_owned(),
        profile_of("a1", "Ana B", Some("Ana@Example.com ")),
    );
    let Opened {
        mut source, first, ..
    } = open(&fake, " ana@example.com", &[]).await;
    let started = tokio::time::Instant::now();
    let last = settled(&mut source, first).await;
    assert!(started.elapsed() >= RESOLVE_WAIT);
    let Some(PickerResolution::Resolved { person, verified }) = last.resolution else {
        panic!("named");
    };
    // The account's name for them wins over their profile's.
    assert_eq!((person.name.as_deref(), verified), (Some("Ana"), true));
    assert_eq!(person.distinction.shared_chats, 2);
}

#[tokio::test(start_paused = true)]
async fn whom_a_key_names_but_who_is_never_offered_is_excluded() {
    let id = key('d');
    let fake = Fake::with(Vec::new());
    fake.resolved.lock().expect("resolved").insert(
        id.clone(),
        RecipientResolution::Resolved {
            member: member(&id),
            queried_nip05: None,
        },
    );
    let Opened {
        mut source, first, ..
    } = open(&fake, &id, &[&id.to_uppercase()]).await;
    let last = settled(&mut source, first).await;
    assert_eq!(
        last.resolution,
        Some(PickerResolution::Excluded { account_id_hex: id })
    );
}

#[tokio::test(start_paused = true)]
async fn a_lookup_that_fails_or_finds_nobody_says_so() {
    let fake = Fake::with(Vec::new());
    fake.resolved.lock().expect("resolved").insert(
        "nobody@example.com".to_owned(),
        RecipientResolution::NoProfile,
    );
    let Opened {
        mut source, first, ..
    } = open(&fake, "nobody@example.com", &[]).await;
    assert_eq!(
        settled(&mut source, first).await.resolution,
        Some(PickerResolution::NoProfile)
    );
    let Opened {
        mut source, first, ..
    } = open(&fake, "npub1broken", &[]).await;
    assert_eq!(
        settled(&mut source, first).await.resolution,
        Some(PickerResolution::Failed)
    );
}

#[tokio::test(start_paused = true)]
async fn what_looks_like_an_address_but_the_lookup_says_is_none_is_searched_for() {
    let fake = Fake::with(Vec::new());
    fake.resolved
        .lock()
        .expect("resolved")
        .insert("a@b.c".to_owned(), RecipientResolution::None);
    let Opened {
        mut source, first, ..
    } = open(&fake, "a@b.c", &[]).await;
    let last = settled(&mut source, first).await;
    assert_eq!(last.mode, PickerMode::Search);
    assert_eq!(last.resolution, None);
    assert_eq!(fake.searched_for(), ["a@b.c"]);
}

#[tokio::test(start_paused = true)]
async fn the_accounts_own_names_for_people_are_shown_and_found_and_follow_a_rename() {
    let fake = Fake::with(vec![
        contact("a1", Some("Ana"), false),
        contact("b2", Some("Bob"), false),
    ]);
    fake.nicknames
        .lock()
        .expect("nicknames")
        .insert("b2".to_owned(), "Grandpa".to_owned());
    let Opened {
        mut source,
        first,
        renames,
        ..
    } = open(&fake, "", &[]).await;
    assert_eq!(names(&first), ["Ana", "Grandpa"]);

    fake.nicknames
        .lock()
        .expect("nicknames")
        .insert("a1".to_owned(), "Mum".to_owned());
    renames.send("someone else".to_owned()).expect("followed");
    assert_eq!(next(&mut source).await, None);
    renames.send(ME.to_uppercase()).expect("followed");
    let renamed = next(&mut source).await.expect("renamed");
    assert_eq!(names(&renamed), ["Mum", "Grandpa"]);

    let Opened { first, .. } = open(&fake, "grand", &[]).await;
    assert_eq!(names(&first), ["Grandpa"]);
}

#[tokio::test(start_paused = true)]
async fn typing_on_searches_again_but_reads_the_accounts_people_once() {
    let id = key('f');
    let fake = Fake::with(vec![
        contact("a1", Some("Ana"), false),
        contact("b2", Some("Bob"), false),
    ]);
    fake.resolved.lock().expect("resolved").insert(
        id.clone(),
        RecipientResolution::Resolved {
            member: member(&id),
            queried_nip05: None,
        },
    );
    let Opened {
        mut source,
        first,
        texts,
        ..
    } = open(&fake, "a", &[]).await;
    assert_eq!(names(&first), ["Ana"]);
    assert_eq!(next(&mut source).await, None);
    fake.feed(Received::Item(searched(
        vec![result("c3", "Abe", None, false)],
        false,
    )));
    assert_eq!(
        names(&next(&mut source).await.expect("found")),
        ["Ana", "Abe"]
    );

    // Only the spaces around it: what was found stays.
    assert!(texts.typed(" a ".to_owned()));
    assert_eq!(next(&mut source).await, None);

    // What is typed meanwhile is passed over.
    assert!(texts.typed("bo".to_owned()));
    assert!(texts.typed("b".to_owned()));
    let typed = next(&mut source).await.expect("typed");
    assert_eq!(
        (names(&typed), typed.search.is_searching),
        (vec!["Bob"], true)
    );
    assert_eq!(next(&mut source).await, None);
    assert_eq!(fake.searched_for(), ["a", "b"]);

    assert!(texts.typed(id.clone()));
    let named = settled(&mut source, typed).await;
    assert_eq!(named.mode, PickerMode::Resolve);
    assert!(matches!(
        named.resolution,
        Some(PickerResolution::Resolved { .. })
    ));

    assert!(texts.typed(String::new()));
    let blank = next(&mut source).await.expect("blank");
    assert_eq!(
        (blank.mode, names(&blank)),
        (PickerMode::Browse, vec!["Ana", "Bob"])
    );
    assert_eq!(*fake.reads.lock().expect("reads"), 1);
    assert_eq!(fake.searched_for(), ["a", "b"]);
}
