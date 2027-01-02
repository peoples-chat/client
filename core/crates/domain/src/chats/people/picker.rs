// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Recipients/RecipientSearch.swift,
// RecipientCandidate.swift, RecipientUserSearch.swift, RecipientQueryModel.swift (how long they wait),
// RecipientIdentifierQuery.swift (classify) and RecipientBrowseState.swift
//! A picker of people: the new chat, a new group, adding members, a call, a contact to share. For what is typed it
//! lists the account's people that match, then those a search finds, each once and those followed first; or, for a key,
//! a link or an address, the one person it names. The page shows what it says and words it.

use std::{
    collections::{BTreeMap, HashMap, HashSet, VecDeque},
    future::Future,
    pin::Pin,
    sync::Arc,
    time::Duration,
};

use pc_rules::links::WEB_HOST;
use serde::Serialize;
use specta::Type;
use tokio::sync::{
    broadcast::{self, error::RecvError},
    mpsc,
};
use unicode_normalization::{UnicodeNormalization, char::is_combining_mark};

use super::{Contact, RecipientResolution, UserSearchState, types::PersonProfile};
use crate::{
    ipc::redact,
    subscriptions::{OpenError, Received, SubscriptionSource},
};

/// How long the typing has to stop before a search.
pub const SEARCH_WAIT: Duration = Duration::from_millis(300);
/// How long before an address is looked up, which asks its domain.
pub const RESOLVE_WAIT: Duration = Duration::from_millis(350);
/// How many of the account's first people without a profile get theirs fetched.
pub const FETCHED_AT_MOST: usize = 24;

/// What a text looks like: a key or a link to somebody, or an address. Which it is, the lookup says.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Shape {
    Reference,
    Address,
}

fn is_key(text: &str) -> bool {
    text.len() == 64 && text.bytes().all(|b| b.is_ascii_hexdigit())
}

/// A key, a `nostr:` or `marmot://` link, our web link with a key after the host, or an `npub` or `nprofile`.
pub fn shape(text: &str) -> Option<Shape> {
    let trimmed = text.trim();
    let lower = trimmed.to_ascii_lowercase();
    let web = format!("https://{WEB_HOST}/");
    let after_web = lower.strip_prefix(&web).unwrap_or(&lower);
    let reference = is_key(trimmed)
        || lower.starts_with("nostr:")
        || lower.starts_with("marmot://")
        || after_web.starts_with("npub1")
        || after_web.starts_with("nprofile1");
    if reference {
        return Some(Shape::Reference);
    }
    let mut parts = trimmed.split('@');
    let (Some(name), Some(domain), None) = (parts.next(), parts.next(), parts.next()) else {
        return None;
    };
    let inner = domain
        .char_indices()
        .any(|(at, c)| c == '.' && at > 0 && at + 1 < domain.len());
    (!name.is_empty() && inner).then_some(Shape::Address)
}

/// The typed text as the name of somebody to invite, when it finds nobody (#401); none for a key, a link or an address,
/// which carry no name.
pub fn invite_name(text: &str) -> Option<String> {
    let trimmed = text.trim();
    if trimmed.is_empty() || shape(trimmed).is_some() {
        return None;
    }
    let lower = trimmed.to_lowercase();
    let linkish = trimmed.contains('/') || lower.starts_with("www.") || has_inner_at(trimmed);
    (!linkish).then(|| trimmed.to_owned())
}

fn has_inner_at(text: &str) -> bool {
    let chars: Vec<char> = text.chars().collect();
    chars
        .windows(3)
        .any(|w| w[1] == '@' && !w[0].is_whitespace() && !w[2].is_whitespace())
}

/// What tells somebody from another of the same name, without their key.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct Distinction {
    /// The address (name@domain) their profile names.
    pub address: Option<String>,
    /// In how many of the account's chats they are.
    pub shared_chats: u32,
}

/// Somebody the picker offers.
#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct PickedPerson {
    pub account_id_hex: String,
    pub npub: String,
    /// What to start a chat with or add: their `npub`.
    pub member_ref: String,
    /// The name to show them under, after the account's own name for them. None: their key is shown.
    pub name: Option<String>,
    pub picture_url: Option<String>,
    pub distinction: Distinction,
}
redact!(PickedPerson);

/// What the picker does with the text.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum PickerMode {
    /// Nothing is typed: the account's people.
    Browse,
    /// A name: those of the account's people it matches, then what a search finds.
    Search,
    /// A key, a link or an address: the one person it names.
    Resolve,
}

/// What the list shows while it has nobody to show. It is loading until the picker is opened.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum PickerShows {
    People,
    Failed,
    /// Nobody yet, while a search can still find somebody: "no matches" would only flash.
    AwaitingSearch,
    NoPeople,
    NoMatches,
}

/// The one person a key, a link or an address names.
#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum PickerResolution {
    Resolving,
    /// The address's domain knows nobody of that name.
    NoProfile,
    /// The lookup failed, and may be tried again.
    Failed,
    /// Not one that can be looked up safely.
    Invalid,
    /// Named, but one of those who are never offered.
    Excluded {
        account_id_hex: String,
    },
    /// `verified`: the address it was found through is the one their profile declares.
    Resolved {
        person: PickedPerson,
        verified: bool,
    },
}
redact!(PickerResolution);

/// How the search goes, beside what it found.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct SearchProgress {
    pub is_searching: bool,
    pub is_incomplete: bool,
    pub did_fail: bool,
}

/// Everything the picker shows for the text.
#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct PeoplePicker {
    pub mode: PickerMode,
    pub people: Vec<PickedPerson>,
    pub shows: PickerShows,
    /// Why the account's people could not be read.
    pub load_error: Option<OpenError>,
    pub search: SearchProgress,
    pub resolution: Option<PickerResolution>,
    /// The text as the name of somebody to invite, when it is one.
    pub invite_name: Option<String>,
}
redact!(PeoplePicker);

/// Somebody of the account's people or of a search, before they are offered.
#[derive(Clone, Debug)]
pub struct Candidate {
    pub account_id_hex: String,
    pub npub: String,
    pub name: Option<String>,
    pub nip05: Option<String>,
    pub picture_url: Option<String>,
    pub shared_chat_count: u32,
    pub followed: bool,
    /// The account's own name for them, which is shown and which a query also matches.
    pub nickname: Option<String>,
}

impl Candidate {
    fn offered(self) -> PickedPerson {
        PickedPerson {
            member_ref: self.npub.clone(),
            account_id_hex: self.account_id_hex,
            npub: self.npub,
            name: self.nickname.or(self.name),
            picture_url: self.picture_url,
            distinction: Distinction {
                address: self.nip05,
                shared_chats: self.shared_chat_count,
            },
        }
    }
}

/// The account's people as a picker has them: followed or not.
pub fn known(contacts: &[Contact]) -> Vec<Candidate> {
    contacts
        .iter()
        .map(|Contact { person, followed }| Candidate {
            account_id_hex: person.account_id_hex.to_lowercase(),
            npub: person.npub.clone(),
            name: person.display_name.clone(),
            nip05: person
                .profile
                .as_ref()
                .and_then(|profile| profile.nip05.clone()),
            picture_url: person.picture_url.clone(),
            shared_chat_count: person.shared_chat_count,
            followed: *followed,
            nickname: None,
        })
        .collect()
}

/// Without case and accents.
fn folded(text: &str) -> String {
    text.trim()
        .nfd()
        .filter(|c| !is_combining_mark(*c))
        .collect::<String>()
        .to_lowercase()
}

/// The people a query matches: names that start with it, then names that contain it, then addresses that contain it
/// and keys that start with it. All of them, once each and without those excluded, for a blank query.
pub fn browse(people: &[Candidate], query: &str, excluded: &HashSet<String>) -> Vec<Candidate> {
    let mut seen = excluded.clone();
    let eligible = people
        .iter()
        .filter(|person| seen.insert(person.account_id_hex.to_lowercase()));
    let needle = folded(query);
    if needle.is_empty() {
        return eligible.cloned().collect();
    }
    let (mut starting, mut containing, mut identified) = (Vec::new(), Vec::new(), Vec::new());
    for person in eligible {
        let names: Vec<String> = [&person.name, &person.nickname]
            .into_iter()
            .flatten()
            .map(|name| folded(name))
            .collect();
        if names.iter().any(|name| name.starts_with(&needle)) {
            starting.push(person.clone());
        } else if names.iter().any(|name| name.contains(&needle)) {
            containing.push(person.clone());
        } else if person
            .nip05
            .as_deref()
            .is_some_and(|nip05| folded(nip05).contains(&needle))
            || has_key(person, &needle)
        {
            identified.push(person.clone());
        }
    }
    starting
        .into_iter()
        .chain(containing)
        .chain(identified)
        .collect()
}

fn has_key(person: &Candidate, needle: &str) -> bool {
    needle.chars().count() >= 4
        && (person.npub.to_lowercase().starts_with(needle)
            || person.account_id_hex.to_lowercase().starts_with(needle))
}

/// What a search found, as candidates.
pub fn found(search: &UserSearchState) -> Vec<Candidate> {
    search
        .results
        .iter()
        .map(|result| Candidate {
            account_id_hex: result.account_id_hex.to_lowercase(),
            npub: result.npub.clone(),
            name: result.display_name.clone(),
            nip05: result
                .profile
                .as_ref()
                .and_then(|profile| profile.nip05.clone()),
            picture_url: result.picture_url.clone(),
            shared_chat_count: 0,
            followed: result.is_followed_by_searcher,
            nickname: None,
        })
        .collect()
}

/// The account's people and those a search found, each once: those followed first. Who is both keeps the name and the
/// picture the account knows, and gets the address and whether they are followed from the search.
pub fn merge(
    known: Vec<Candidate>,
    found: Vec<Candidate>,
    excluded: &HashSet<String>,
) -> Vec<Candidate> {
    let by_id: HashMap<&str, &Candidate> = found
        .iter()
        .rev()
        .map(|result| (result.account_id_hex.as_str(), result))
        .collect();
    let enriched: Vec<Candidate> = known
        .into_iter()
        .map(|mut candidate| {
            if let Some(result) = by_id.get(candidate.account_id_hex.as_str()) {
                candidate.followed = result.followed;
                candidate.nip05 = result.nip05.clone().or(candidate.nip05);
                candidate.name = candidate.name.or_else(|| result.name.clone());
                candidate.picture_url =
                    candidate.picture_url.or_else(|| result.picture_url.clone());
            }
            candidate
        })
        .collect();
    let mut seen = excluded.clone();
    let mut merged: Vec<Candidate> = enriched
        .into_iter()
        .chain(found)
        .filter(|candidate| seen.insert(candidate.account_id_hex.clone()))
        .collect();
    // Stable: within each, the order stays.
    merged.sort_by_key(|candidate| !candidate.followed);
    merged
}

/// For whom, for what text, and without whom a picker is opened.
pub struct Picking {
    /// The account's id.
    pub owner: String,
    pub text: String,
    /// Never offered: oneself, and who is in the group already.
    pub excluded: Vec<String>,
}

/// What is known of the person a key, a link or an address named.
#[derive(Clone)]
pub enum Named {
    Resolving,
    Resolution(RecipientResolution),
}

/// What the picker knows, from which it says what it shows.
pub struct Known {
    pub text: String,
    pub excluded: HashSet<String>,
    pub people: Result<Vec<Candidate>, OpenError>,
    pub search: Option<UserSearchState>,
    pub named: Named,
    /// What is known of the one a key, a link or an address named.
    pub person: Option<PersonProfile>,
    /// What the account calls others, by their id in lowercase.
    pub nicknames: BTreeMap<String, String>,
}

impl Known {
    /// A text shaped like a key or an address that the lookup says is neither is searched for.
    fn mode(&self) -> PickerMode {
        let not_one = matches!(self.named, Named::Resolution(RecipientResolution::None));
        if self.text.trim().is_empty() {
            PickerMode::Browse
        } else if shape(&self.text).is_some() && !not_one {
            PickerMode::Resolve
        } else {
            PickerMode::Search
        }
    }

    pub fn present(&self) -> PeoplePicker {
        let mode = self.mode();
        let trimmed = self.text.trim();
        let (mut people, load_error) = match &self.people {
            Ok(people) => (people.clone(), None),
            Err(error) => (Vec::new(), Some(error.clone())),
        };
        self.name(&mut people);
        let progress = match (&self.search, mode) {
            (Some(search), PickerMode::Search) => SearchProgress {
                is_searching: search.is_searching,
                is_incomplete: search.is_incomplete,
                did_fail: search.did_fail,
            },
            // Until the search is opened, it is as good as searching.
            (None, PickerMode::Search) => SearchProgress {
                is_searching: true,
                ..SearchProgress::default()
            },
            _ => SearchProgress::default(),
        };
        let browsed = browse(&people, trimmed, &self.excluded);
        let mut found = match (&self.search, mode) {
            (Some(search), PickerMode::Search) => found(search),
            _ => Vec::new(),
        };
        self.name(&mut found);
        let offered: Vec<PickedPerson> = merge(browsed, found, &self.excluded)
            .into_iter()
            .map(Candidate::offered)
            .collect();
        let count = offered.len();
        let shows = if count > 0 {
            PickerShows::People
        } else if load_error.is_some() {
            PickerShows::Failed
        } else if progress.is_searching {
            PickerShows::AwaitingSearch
        } else if trimmed.is_empty() {
            PickerShows::NoPeople
        } else {
            PickerShows::NoMatches
        };
        let resolution = (mode == PickerMode::Resolve).then(|| self.resolution(&people));
        PeoplePicker {
            mode,
            people: offered,
            shows,
            load_error,
            search: progress,
            resolution,
            invite_name: invite_name(trimmed),
        }
    }

    fn name(&self, people: &mut [Candidate]) {
        for person in people {
            person.nickname = self.nicknames.get(&person.account_id_hex).cloned();
        }
    }

    fn resolution(&self, people: &[Candidate]) -> PickerResolution {
        let (member, queried) = match &self.named {
            Named::Resolving | Named::Resolution(RecipientResolution::None) => {
                return PickerResolution::Resolving;
            }
            Named::Resolution(RecipientResolution::NoProfile) => {
                return PickerResolution::NoProfile;
            }
            Named::Resolution(RecipientResolution::Failed) => return PickerResolution::Failed,
            Named::Resolution(RecipientResolution::Invalid) => return PickerResolution::Invalid,
            Named::Resolution(RecipientResolution::Resolved {
                member,
                queried_nip05,
            }) => (member, queried_nip05),
        };
        let id = member.account_id_hex.to_lowercase();
        if self.excluded.contains(&id) {
            return PickerResolution::Excluded { account_id_hex: id };
        }
        let known = people.iter().find(|person| person.account_id_hex == id);
        let profile = self
            .person
            .as_ref()
            .filter(|person| person.account_id_hex.eq_ignore_ascii_case(&id));
        let declared = profile
            .and_then(|person| person.profile.as_ref())
            .and_then(|profile| profile.nip05.clone())
            .or_else(|| known.and_then(|person| person.nip05.clone()));
        let verified = queried.as_deref().is_some_and(|queried| {
            declared
                .as_deref()
                .is_some_and(|declared| declared.trim().to_lowercase() == queried)
        });
        let person = PickedPerson {
            account_id_hex: member.account_id_hex.clone(),
            npub: member.npub.clone(),
            member_ref: member.member_ref.clone(),
            name: self
                .nicknames
                .get(&id)
                .cloned()
                .or_else(|| known.and_then(|person| person.name.clone()))
                .or_else(|| profile.and_then(|person| person.display_name.clone())),
            picture_url: known
                .and_then(|person| person.picture_url.clone())
                .or_else(|| profile.and_then(|person| person.picture_url.clone())),
            distinction: Distinction {
                address: declared,
                shared_chats: known.map_or(0, |person| person.shared_chat_count),
            },
        };
        PickerResolution::Resolved { person, verified }
    }
}

type Boxed<T> = Pin<Box<dyn Future<Output = T> + Send>>;

/// What the picker asks of the account, the relays and the domains. A port, so that its tests need neither.
pub trait Effects: Send + Sync + 'static {
    type Search: SubscriptionSource<Item = UserSearchState>;
    /// The account's people, as `contacts` has them.
    fn people(&self) -> impl Future<Output = Result<Vec<Candidate>, OpenError>> + Send;
    fn search(&self, query: String)
    -> impl Future<Output = Result<Self::Search, OpenError>> + Send;
    fn resolve(&self, text: String) -> impl Future<Output = RecipientResolution> + Send;
    /// What this device knows of somebody, then with `fetch` what the relays have. None when that failed.
    fn person(
        &self,
        account_id_hex: String,
        fetch: bool,
    ) -> impl Future<Output = Option<PersonProfile>> + Send;
    /// What the account calls others now, by their id in lowercase.
    fn nicknames(&self) -> BTreeMap<String, String>;
}

/// What the page says to an open picker: what is typed now.
#[derive(Clone)]
pub struct PickerTexts(mpsc::UnboundedSender<String>);

impl PickerTexts {
    pub fn channel() -> (Self, mpsc::UnboundedReceiver<String>) {
        let (sender, receiver) = mpsc::unbounded_channel();
        (Self(sender), receiver)
    }

    /// False when the picker is closed.
    pub fn typed(&self, text: String) -> bool {
        self.0.send(text).is_ok()
    }
}

/// A picker: what it knows at once, then the people it fetched, and for each text what the search found and who was
/// named. The account's people are read once, however often the text changes.
pub struct PickerSource<E: Effects> {
    effects: Arc<E>,
    known: Known,
    last: Option<PeoplePicker>,
    texts: Option<mpsc::UnboundedReceiver<String>>,
    search_wait: Option<Pin<Box<tokio::time::Sleep>>>,
    search: Option<E::Search>,
    /// Who was named, with what this device knows of them.
    resolving: Option<Boxed<(RecipientResolution, Option<PersonProfile>)>>,
    /// What the relays have of the one who was named: a key was typed on purpose.
    person: Option<Boxed<Option<PersonProfile>>>,
    fetching: Option<Boxed<Option<PersonProfile>>>,
    to_fetch: VecDeque<String>,
    /// Which account changed a name: followed before the names were read, so that none falls between.
    renames: Option<broadcast::Receiver<String>>,
    owner: String,
}

impl<E: Effects> PickerSource<E> {
    /// Reads the account's people, and answers with what it shows at once. `renames` says which account changed a
    /// name; `texts` what is typed later.
    pub async fn new(
        effects: Arc<E>,
        picking: Picking,
        renames: broadcast::Receiver<String>,
        texts: mpsc::UnboundedReceiver<String>,
    ) -> (Self, PeoplePicker) {
        let Picking {
            owner,
            text,
            excluded,
        } = picking;
        let nicknames = effects.nicknames();
        let people = effects.people().await;
        let to_fetch = match &people {
            Ok(people) => people
                .iter()
                .take(FETCHED_AT_MOST)
                .filter(|person| person.name.is_none())
                .map(|person| person.account_id_hex.clone())
                .collect(),
            Err(_) => VecDeque::new(),
        };
        let mut source = Self {
            effects,
            known: Known {
                text: String::new(),
                excluded: excluded.iter().map(|id| id.to_lowercase()).collect(),
                people,
                search: None,
                named: Named::Resolving,
                person: None,
                nicknames,
            },
            last: None,
            texts: Some(texts),
            search_wait: None,
            search: None,
            resolving: None,
            person: None,
            fetching: None,
            to_fetch,
            renames: Some(renames),
            owner: owner.to_lowercase(),
        };
        source.typed(text);
        let first = source.known.present();
        source.last = Some(first.clone());
        (source, first)
    }

    /// Another text: what was searched for or named before goes, unless only the spaces around it changed.
    fn typed(&mut self, text: String) {
        let before = std::mem::replace(&mut self.known.text, text);
        let trimmed = self.known.text.trim().to_owned();
        if self.last.is_some() && before.trim() == trimmed {
            return;
        }
        self.known.search = None;
        self.known.named = Named::Resolving;
        self.known.person = None;
        (self.search_wait, self.search, self.resolving, self.person) = (None, None, None, None);
        match self.known.mode() {
            PickerMode::Browse => {}
            PickerMode::Search => {
                self.search_wait = Some(Box::pin(tokio::time::sleep(SEARCH_WAIT)))
            }
            PickerMode::Resolve => {
                let wait = if shape(&trimmed) == Some(Shape::Address) {
                    RESOLVE_WAIT
                } else {
                    Duration::ZERO
                };
                let effects = Arc::clone(&self.effects);
                self.resolving = Some(Box::pin(async move {
                    tokio::time::sleep(wait).await;
                    let resolution = effects.resolve(trimmed).await;
                    let person = match &resolution {
                        RecipientResolution::Resolved { member, .. } => {
                            effects.person(member.account_id_hex.clone(), false).await
                        }
                        _ => None,
                    };
                    (resolution, person)
                }));
            }
        }
    }

    fn next_fetch(&mut self) {
        if self.fetching.is_some() {
            return;
        }
        if let Some(id) = self.to_fetch.pop_front() {
            let effects = Arc::clone(&self.effects);
            self.fetching = Some(Box::pin(async move { effects.person(id, true).await }));
        }
    }

    fn fetched(&mut self, person: Option<PersonProfile>) {
        let (Some(person), Ok(people)) = (person, &mut self.known.people) else {
            return;
        };
        let id = person.account_id_hex.to_lowercase();
        for candidate in people
            .iter_mut()
            .filter(|candidate| candidate.account_id_hex == id)
        {
            candidate.name = candidate
                .name
                .take()
                .or_else(|| person.display_name.clone());
            candidate.picture_url = candidate
                .picture_url
                .take()
                .or_else(|| person.picture_url.clone());
            let declared = person
                .profile
                .as_ref()
                .and_then(|profile| profile.nip05.clone());
            candidate.nip05 = candidate.nip05.take().or(declared);
        }
    }

    fn named(&mut self, resolution: RecipientResolution, person: Option<PersonProfile>) {
        if resolution == RecipientResolution::None {
            self.search_wait = Some(Box::pin(tokio::time::sleep(SEARCH_WAIT)));
        }
        if let RecipientResolution::Resolved { member, .. } = &resolution {
            let (effects, id) = (Arc::clone(&self.effects), member.account_id_hex.clone());
            self.person = Some(Box::pin(async move { effects.person(id, true).await }));
        }
        self.known.person = person;
        self.known.named = Named::Resolution(resolution);
    }
}

/// A future in a slot, or none: then it never ends, and its branch is off.
async fn finish<T>(slot: &mut Option<Boxed<T>>) -> T {
    match slot {
        Some(future) => future.await,
        None => std::future::pending().await,
    }
}

async fn wait(slot: &mut Option<Pin<Box<tokio::time::Sleep>>>) {
    match slot {
        Some(sleep) => sleep.await,
        None => std::future::pending().await,
    }
}

/// The latest text: those typed meanwhile are passed over.
async fn typed(slot: &mut Option<mpsc::UnboundedReceiver<String>>) -> Option<String> {
    let Some(texts) = slot else {
        return std::future::pending().await;
    };
    let mut latest = texts.recv().await?;
    while let Ok(text) = texts.try_recv() {
        latest = text;
    }
    Some(latest)
}

async fn renamed(slot: &mut Option<broadcast::Receiver<String>>) -> Result<String, RecvError> {
    match slot {
        Some(changes) => changes.recv().await,
        None => std::future::pending().await,
    }
}

async fn next<S: SubscriptionSource>(slot: &mut Option<S>) -> Received<S::Item> {
    match slot {
        Some(source) => source.recv().await,
        None => std::future::pending().await,
    }
}

/// A search that is over, or could not go on: what it found stays.
fn over(search: Option<UserSearchState>, failed: bool) -> UserSearchState {
    let mut state = search.unwrap_or(UserSearchState {
        results: Vec::new(),
        is_searching: false,
        is_incomplete: false,
        did_fail: false,
    });
    state.is_searching = false;
    state.did_fail |= failed;
    state
}

impl<E: Effects> SubscriptionSource for PickerSource<E> {
    type Item = PeoplePicker;
    const IN_FLIGHT: usize = 1;

    async fn recv(&mut self) -> Received<PeoplePicker> {
        loop {
            self.next_fetch();
            tokio::select! {
                () = wait(&mut self.search_wait), if self.search_wait.is_some() => {
                    self.search_wait = None;
                    let query = self.known.text.trim().to_owned();
                    match self.effects.search(query).await {
                        Ok(search) => self.search = Some(search),
                        Err(_) => self.known.search = Some(over(None, true)),
                    }
                }
                received = next(&mut self.search), if self.search.is_some() => match received {
                    Received::Item(state) => self.known.search = Some(state),
                    Received::Ended(None) => {
                        self.search = None;
                        self.known.search = Some(over(self.known.search.take(), false));
                    }
                    Received::Failed(_) | Received::Ended(Some(_)) => {
                        self.search = None;
                        self.known.search = Some(over(self.known.search.take(), true));
                    }
                },
                (resolution, person) = finish(&mut self.resolving), if self.resolving.is_some() => {
                    self.resolving = None;
                    self.named(resolution, person);
                }
                person = finish(&mut self.person), if self.person.is_some() => {
                    self.person = None;
                    self.known.person = person.or(self.known.person.take());
                }
                person = finish(&mut self.fetching), if self.fetching.is_some() => {
                    self.fetching = None;
                    self.fetched(person);
                }
                text = typed(&mut self.texts), if self.texts.is_some() => match text {
                    Some(text) => self.typed(text),
                    None => self.texts = None,
                },
                change = renamed(&mut self.renames), if self.renames.is_some() => match change {
                    Ok(owner) if !owner.eq_ignore_ascii_case(&self.owner) => {}
                    Ok(_) | Err(RecvError::Lagged(_)) => self.known.nicknames = self.effects.nicknames(),
                    Err(RecvError::Closed) => self.renames = None,
                },
                // Nothing more to do: it waits until it is closed.
                () = std::future::pending::<()>() => {}
            }
            let state = self.known.present();
            if self.last.as_ref() != Some(&state) {
                self.last = Some(state.clone());
                return Received::Item(state);
            }
        }
    }
}

#[cfg(test)]
#[path = "picker_tests.rs"]
mod tests;
