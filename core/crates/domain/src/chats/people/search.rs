// SPDX-License-Identifier: AGPL-3.0-only
// Translated from whitenoise-ios/whitenoise-ios/Recipients/RecipientUserSearch.swift, and MDK v0.19.0's
// crates/marmot-uniffi/src/conversions/directory_search.rs and subscriptions.rs (UserSearchSubscription)
//! A live search for people: what was found so far, in the order it is shown.

use std::{
    cmp::Ordering,
    collections::{HashMap, HashSet},
};

use marmot_app as app;
use serde::Serialize;
use specta::Type;

use super::types::{picture_url, shown_name};
use crate::{
    accounts::UserProfile,
    ipc::redact,
    subscriptions::{Received, SubscriptionSource},
};

/// The searcher's follows and the people of shared groups, and whom those follow.
pub const RADIUS_START: u8 = 1;
pub const RADIUS_END: u8 = 2;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum MatchQuality {
    Exact,
    Prefix,
    Contains,
}

impl From<app::MatchQuality> for MatchQuality {
    fn from(value: app::MatchQuality) -> Self {
        match value {
            app::MatchQuality::Exact => Self::Exact,
            app::MatchQuality::Prefix => Self::Prefix,
            app::MatchQuality::Contains => Self::Contains,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum MatchedField {
    Name,
    Nip05,
    DisplayName,
    About,
    Npub,
    Pubkey,
}

impl From<app::MatchedField> for MatchedField {
    fn from(value: app::MatchedField) -> Self {
        match value {
            app::MatchedField::Name => Self::Name,
            app::MatchedField::Nip05 => Self::Nip05,
            app::MatchedField::DisplayName => Self::DisplayName,
            app::MatchedField::About => Self::About,
            app::MatchedField::Npub => Self::Npub,
            app::MatchedField::Pubkey => Self::Pubkey,
        }
    }
}

/// Somebody a search found. Not kept anywhere: a stranger who was found is not in the directory.
#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct UserSearchResult {
    pub account_id_hex: String,
    pub npub: String,
    /// 1: followed, or in a shared group. 255: not known.
    pub radius: u8,
    /// The radius does not say it.
    pub is_followed_by_searcher: bool,
    pub matched_field: MatchedField,
    pub match_quality: MatchQuality,
    pub profile: Option<UserProfile>,
    /// The name to show them under (`types::shown_name`), after the account's own name for them.
    pub display_name: Option<String>,
    /// The profile's picture, when its address may be fetched from.
    pub picture_url: Option<String>,
}
redact!(UserSearchResult);

impl UserSearchResult {
    fn new(result: &app::UserDirectorySearchResult, is_followed_by_searcher: bool) -> Self {
        let profile: Option<UserProfile> = result.profile.clone().map(Into::into);
        Self {
            account_id_hex: result.account_id_hex.to_lowercase(),
            npub: result.npub.clone(),
            radius: result.radius,
            is_followed_by_searcher,
            matched_field: result.matched_field.into(),
            match_quality: result.match_quality.into(),
            picture_url: picture_url(profile.as_ref()),
            display_name: shown_name(profile.as_ref(), None),
            profile,
        }
    }
}

impl From<app::UserDirectorySearchResult> for UserSearchResult {
    fn from(value: app::UserDirectorySearchResult) -> Self {
        Self::new(&value, value.is_followed_by_searcher)
    }
}

#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct UserSearchState {
    /// Everybody found so far, once each: those followed first, then by distance and match.
    pub results: Vec<UserSearchResult>,
    pub is_searching: bool,
    /// A part of the search ran out of time or room. What was found is right.
    pub is_incomplete: bool,
    pub did_fail: bool,
}
redact!(UserSearchState);

pub enum SearchItem {
    /// It was opened.
    Started,
    Updates(Vec<app::UserSearchUpdate>),
    /// The stream is over.
    Finished,
    /// The user followed or unfollowed somebody.
    Follow {
        account_id_hex: String,
        is_following: bool,
    },
}

/// A search ends, but its subscription stays open: the front end would open one that ended again.
pub struct UserSearchSource(Option<app::UserSearchSubscription>);

impl UserSearchSource {
    pub fn new(subscription: app::UserSearchSubscription) -> Self {
        Self(Some(subscription))
    }
}

impl SubscriptionSource for UserSearchSource {
    type Item = SearchItem;
    /// What comes meanwhile is sent together.
    const IN_FLIGHT: usize = 1;

    async fn recv(&mut self) -> Received<SearchItem> {
        let Some(subscription) = &mut self.0 else {
            return std::future::pending().await;
        };
        let Some(first) = subscription.next_update().await else {
            self.0 = None;
            return Received::Item(SearchItem::Finished);
        };
        let mut updates = vec![first];
        loop {
            tokio::select! {
                biased;
                update = subscription.next_update() => match update {
                    Some(update) => updates.push(update),
                    None => break,
                },
                () = std::future::ready(()) => break,
            }
        }
        let completed = |update: &app::UserSearchUpdate| {
            update.trigger == app::SearchUpdateTrigger::SearchCompleted
        };
        if updates.iter().any(completed) {
            self.0 = None;
        }
        Received::Item(SearchItem::Updates(updates))
    }
}

/// A search as what it found so far.
pub struct Aggregated {
    source: UserSearchSource,
    aggregate: SearchAggregate,
}

impl Aggregated {
    pub fn new(source: UserSearchSource, aggregate: SearchAggregate) -> Self {
        Self { source, aggregate }
    }
}

impl SubscriptionSource for Aggregated {
    type Item = UserSearchState;
    const IN_FLIGHT: usize = 1;

    async fn recv(&mut self) -> Received<UserSearchState> {
        match self.source.recv().await {
            Received::Item(item) => Received::Item(self.aggregate.apply(item)),
            Received::Failed(error) => Received::Failed(error),
            Received::Ended(error) => Received::Ended(error),
        }
    }
}

/// What a search found so far.
pub struct SearchAggregate {
    results: Vec<app::UserDirectorySearchResult>,
    follows: HashSet<String>,
    /// What the user changed since the search began.
    overrides: HashMap<String, bool>,
    is_searching: bool,
    is_incomplete: bool,
    did_fail: bool,
}

impl SearchAggregate {
    /// `follows` only orders the rows.
    pub fn new(follows: impl IntoIterator<Item = String>) -> Self {
        Self {
            results: Vec::new(),
            follows: follows.into_iter().map(|id| id.to_lowercase()).collect(),
            overrides: HashMap::new(),
            is_searching: true,
            is_incomplete: false,
            did_fail: false,
        }
    }

    pub fn apply(&mut self, item: SearchItem) -> UserSearchState {
        match item {
            SearchItem::Started => {}
            SearchItem::Finished => self.is_searching = false,
            SearchItem::Follow {
                account_id_hex,
                is_following,
            } => {
                self.overrides
                    .insert(account_id_hex.to_lowercase(), is_following);
            }
            SearchItem::Updates(updates) => {
                for update in updates {
                    self.update(update);
                }
            }
        }
        self.state()
    }

    fn update(&mut self, update: app::UserSearchUpdate) {
        use app::SearchUpdateTrigger as Trigger;
        if !self.is_searching {
            return;
        }
        self.results.extend(update.new_results);
        for replacement in update.updated_results {
            let id = replacement.account_id_hex.to_lowercase();
            let mut known = false;
            for result in &mut self.results {
                if result.account_id_hex.to_lowercase() == id {
                    *result = replacement.clone();
                    known = true;
                }
            }
            if !known {
                self.results.push(replacement);
            }
        }
        match update.trigger {
            Trigger::RadiusTimeout { .. } | Trigger::RadiusTruncated { .. } => {
                self.is_incomplete = true;
            }
            Trigger::Error { .. } => self.did_fail = true,
            Trigger::SearchCompleted => self.is_searching = false,
            Trigger::RadiusStarted { .. }
            | Trigger::ResultsFound { .. }
            | Trigger::DiscoveryResultsFound
            | Trigger::CachedResultsFound
            | Trigger::RadiusCompleted { .. } => {}
        }
    }

    fn is_followed(&self, result: &app::UserDirectorySearchResult) -> bool {
        let id = result.account_id_hex.to_lowercase();
        self.overrides
            .get(&id)
            .copied()
            .unwrap_or_else(|| result.is_followed_by_searcher || self.follows.contains(&id))
    }

    fn state(&self) -> UserSearchState {
        let mut sorted: Vec<_> = self
            .results
            .iter()
            .map(|result| (self.is_followed(result), result))
            .collect();
        sorted.sort_by(|(a_followed, a), (b_followed, b)| {
            b_followed.cmp(a_followed).then_with(|| by_match(a, b))
        });
        let mut seen = HashSet::new();
        UserSearchState {
            results: sorted
                .into_iter()
                .filter(|(_, result)| seen.insert(result.account_id_hex.to_lowercase()))
                .map(|(followed, result)| UserSearchResult::new(result, followed))
                .collect(),
            is_searching: self.is_searching,
            is_incomplete: self.is_incomplete,
            did_fail: self.did_fail,
        }
    }
}

fn by_match(a: &app::UserDirectorySearchResult, b: &app::UserDirectorySearchResult) -> Ordering {
    let rank =
        |result: &app::UserDirectorySearchResult| result.provider_rank.unwrap_or(f64::NEG_INFINITY);
    a.radius
        .cmp(&b.radius)
        .then_with(|| rank(b).total_cmp(&rank(a)))
        .then_with(|| a.match_quality.cmp(&b.match_quality))
        .then_with(|| a.matched_field.cmp(&b.matched_field))
        .then_with(|| a.account_id_hex.cmp(&b.account_id_hex))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn found(id: &str, radius: u8) -> app::UserDirectorySearchResult {
        app::UserDirectorySearchResult {
            is_followed_by_searcher: false,
            account_id_hex: id.to_owned(),
            npub: format!("npub of {id}"),
            radius,
            matched_field: app::MatchedField::Name,
            match_quality: app::MatchQuality::Exact,
            provider_rank: None,
            profile: None,
        }
    }

    fn update(
        trigger: app::SearchUpdateTrigger,
        new: Vec<app::UserDirectorySearchResult>,
        updated: Vec<app::UserDirectorySearchResult>,
    ) -> SearchItem {
        SearchItem::Updates(vec![app::UserSearchUpdate {
            trigger,
            total_result_count: new.len(),
            new_results: new,
            updated_results: updated,
        }])
    }

    fn results(new: Vec<app::UserDirectorySearchResult>) -> SearchItem {
        update(app::SearchUpdateTrigger::CachedResultsFound, new, vec![])
    }

    fn ids(state: &UserSearchState) -> Vec<&str> {
        state
            .results
            .iter()
            .map(|result| result.account_id_hex.as_str())
            .collect()
    }

    #[test]
    fn rows_are_ordered_by_follow_distance_rank_quality_field_and_id() {
        let mut followed = found("h", 255);
        followed.is_followed_by_searcher = true;
        let mut ranked = found("g", 2);
        ranked.provider_rank = Some(0.5);
        let mut low = found("f", 2);
        low.provider_rank = Some(0.1);
        let mut prefix = found("c", 2);
        prefix.match_quality = app::MatchQuality::Prefix;
        let mut about = found("b", 2);
        about.matched_field = app::MatchedField::About;
        let all = vec![
            prefix,
            about,
            low,
            found("e", 2),
            found("d", 2),
            ranked,
            found("a", 1),
            followed,
            found("i", 1),
        ];
        let state = SearchAggregate::new(["I".to_owned()]).apply(results(all));
        assert_eq!(ids(&state), ["i", "h", "a", "g", "f", "d", "e", "b", "c"]);
        assert!(state.results[0].is_followed_by_searcher);
    }

    #[test]
    fn somebody_found_twice_is_shown_once_and_replaced_by_what_is_newer() {
        let mut aggregate = SearchAggregate::new([]);
        assert!(aggregate.apply(SearchItem::Started).is_searching);
        let state = aggregate.apply(results(vec![
            found("a", 255),
            found("A", 2),
            found("b", 255),
        ]));
        assert_eq!(ids(&state), ["a", "b"]);
        assert_eq!(state.results[0].radius, 2);
        let mut newer = found("B", 1);
        newer.profile = Some(app::UserProfileMetadata {
            name: Some("Bo".into()),
            picture: Some("https://cdn.example/b.png".into()),
            ..Default::default()
        });
        let state = aggregate.apply(update(
            app::SearchUpdateTrigger::ResultsFound { radius: 1 },
            vec![],
            vec![newer, found("c", 2)],
        ));
        assert_eq!(ids(&state), ["b", "a", "c"]);
        assert_eq!(
            state.results[0].picture_url.as_deref(),
            Some("https://cdn.example/b.png")
        );
    }

    #[test]
    fn a_picture_on_a_private_address_has_no_url() {
        let mut person = found("a", 1);
        person.profile = Some(app::UserProfileMetadata {
            picture: Some("https://10.0.0.1/a.png".into()),
            ..Default::default()
        });
        let state = SearchAggregate::new([]).apply(results(vec![person]));
        assert_eq!(state.results[0].picture_url, None);
    }

    #[test]
    fn following_somebody_moves_them() {
        let mut aggregate = SearchAggregate::new(["b".to_owned()]);
        aggregate.apply(results(vec![found("a", 1), found("b", 1), found("c", 1)]));
        let follow = |id: &str, is_following| SearchItem::Follow {
            account_id_hex: id.into(),
            is_following,
        };
        let state = aggregate.apply(follow("C", true));
        assert_eq!(ids(&state), ["b", "c", "a"]);
        let state = aggregate.apply(follow("b", false));
        assert_eq!(ids(&state), ["c", "a", "b"]);
        let mut again = found("b", 1);
        again.is_followed_by_searcher = true;
        let state = aggregate.apply(results(vec![again]));
        assert_eq!(ids(&state), ["c", "a", "b"], "what the user did is newer");
    }

    #[test]
    fn partial_and_failed_searches_keep_what_they_found() {
        use app::SearchUpdateTrigger as Trigger;
        for trigger in [
            Trigger::RadiusTimeout { radius: 2 },
            Trigger::RadiusTruncated { radius: 1 },
        ] {
            let mut aggregate = SearchAggregate::new([]);
            aggregate.apply(results(vec![found("a", 1)]));
            let state = aggregate.apply(update(trigger, vec![], vec![]));
            assert!(state.is_incomplete && state.is_searching && !state.did_fail);
            assert_eq!(ids(&state), ["a"]);
        }
        let mut aggregate = SearchAggregate::new([]);
        let error = Trigger::Error {
            message: "PRIVATE".into(),
        };
        let state = aggregate.apply(update(error, vec![found("a", 1)], vec![]));
        assert!(state.did_fail && state.is_searching);
        let wire = serde_json::to_string(&state).expect("serialise");
        assert!(!wire.contains("PRIVATE"));
        let state = aggregate.apply(update(Trigger::SearchCompleted, vec![], vec![]));
        assert!(state.did_fail && !state.is_searching);
        assert_eq!(ids(&state), ["a"]);
    }

    #[test]
    fn nothing_is_added_after_the_end() {
        let mut aggregate = SearchAggregate::new([]);
        assert!(!aggregate.apply(SearchItem::Finished).is_searching);
        let state = aggregate.apply(results(vec![found("a", 1)]));
        assert!(state.results.is_empty());
    }
}
