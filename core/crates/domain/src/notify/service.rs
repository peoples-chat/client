// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/Shared/NotificationServiceProjection.swift
//! The budget and the reads of a wake: how long it may wait, and how it learns which chats are archived.

use std::{
    cell::RefCell,
    collections::{BTreeSet, HashMap},
    time::Duration,
};

use serde::{Deserialize, Serialize};
use specta::Type;

use super::policy::ServiceDecision;

/// The longest a wake waits for relays: room is left for starting and for the generic fallback.
pub const MAX_WAKE_WAIT_MS: u32 = 8_000;
/// How long a wake may take before it stops, closes its databases and delivers what it has.
pub const PROACTIVE_EXPIRATION: Duration = Duration::from_secs(18);
/// What a wake still waits for local records when its budget is nearly spent.
pub const MINIMUM_COLLECTION_WAIT_MS: u32 = 250;
/// The badge is read only with this much of the budget left.
pub const MINIMUM_BADGE_SCAN_REMAINING: Duration = Duration::from_secs(6);

/// How a wake ended, for diagnostics. Never with any text of a message.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum WakeOutcome {
    Decorated,
    Quiet,
    Fallback,
    Failed,
    RuntimeOwnershipContention,
    Expired,
}

impl From<&ServiceDecision> for WakeOutcome {
    fn from(decision: &ServiceDecision) -> Self {
        match decision {
            ServiceDecision::Decorate { .. } => Self::Decorated,
            ServiceDecision::DeliverQuietly => Self::Quiet,
            ServiceDecision::Fallback => Self::Fallback,
        }
    }
}

/// How long to wait for notifications: what is left of the budget after opening, at least 250 ms, at most what was
/// asked for.
pub fn effective_collection_wait_ms(
    configured_max_wait_ms: u32,
    budget: Duration,
    elapsed: Duration,
) -> u32 {
    let remaining = budget.saturating_sub(elapsed).as_millis();
    let bounded = u32::try_from(remaining)
        .unwrap_or(u32::MAX)
        .max(MINIMUM_COLLECTION_WAIT_MS);
    configured_max_wait_ms.min(bounded)
}

/// The key of an archived chat in [`archived_chat_keys`].
pub fn archived_chat_key(account_ref: &str, group_id_hex: &str) -> String {
    format!("{account_ref}\u{0}{group_id_hex}")
}

/// Every archived chat of the accounts read. An account whose list could not be read adds none: archiving is about
/// attention, not privacy, so it fails open.
pub fn archived_chat_keys<'a>(
    rows_by_account: impl IntoIterator<Item = (&'a str, Vec<(String, bool)>)>,
) -> BTreeSet<String> {
    rows_by_account
        .into_iter()
        .flat_map(|(account, rows)| {
            rows.into_iter()
                .filter(|(_, archived)| *archived)
                .map(move |(group, _)| archived_chat_key(account, &group))
        })
        .collect()
}

/// Reads each account's switch once per wake, however many of its notifications there are. A read that fails is on:
/// the switch is the user's, and failing would lose a notification they asked for.
pub fn memoizing_local_notifications_enabled<E>(
    read: impl Fn(&str) -> Result<bool, E>,
) -> impl Fn(&str) -> bool {
    let cache = RefCell::new(HashMap::<String, bool>::new());
    move |account_ref| {
        if let Some(known) = cache.borrow().get(account_ref) {
            return *known;
        }
        let enabled = read(account_ref).unwrap_or(true);
        cache.borrow_mut().insert(account_ref.to_owned(), enabled);
        enabled
    }
}

#[cfg(test)]
mod tests {
    use std::cell::Cell;

    use super::*;

    #[test]
    fn the_wait_is_what_is_left_of_the_budget_but_never_under_250_ms() {
        let budget = PROACTIVE_EXPIRATION;
        assert_eq!(
            effective_collection_wait_ms(MAX_WAKE_WAIT_MS, budget, Duration::ZERO),
            8_000
        );
        assert_eq!(
            effective_collection_wait_ms(MAX_WAKE_WAIT_MS, budget, Duration::from_millis(15_000)),
            3_000
        );
        assert_eq!(
            effective_collection_wait_ms(MAX_WAKE_WAIT_MS, budget, Duration::from_secs(30)),
            MINIMUM_COLLECTION_WAIT_MS
        );
        assert_eq!(
            effective_collection_wait_ms(100, budget, Duration::from_secs(30)),
            100
        );
    }

    #[test]
    fn archived_keys_name_account_and_chat_and_skip_the_others() {
        let keys = archived_chat_keys([
            (
                "me",
                vec![("g1".to_owned(), true), ("g2".to_owned(), false)],
            ),
            ("other", vec![("g1".to_owned(), false)]),
        ]);
        assert_eq!(
            keys.into_iter().collect::<Vec<_>>(),
            [archived_chat_key("me", "g1")]
        );
        assert_ne!(archived_chat_key("a", "bc"), archived_chat_key("ab", "c"));
    }

    #[test]
    fn each_account_s_switch_is_read_once_and_a_failed_read_is_on() {
        let reads = Cell::new(0);
        let enabled = memoizing_local_notifications_enabled(|account: &str| {
            reads.set(reads.get() + 1);
            match account {
                "off" => Ok(false),
                "broken" => Err(()),
                _ => Ok(true),
            }
        });
        for _ in 0..5 {
            assert!(!enabled("off"));
            assert!(enabled("broken"));
            assert!(enabled("me"));
        }
        assert_eq!(reads.get(), 3);
    }

    #[test]
    fn the_outcome_follows_the_decision() {
        assert_eq!(
            WakeOutcome::from(&ServiceDecision::DeliverQuietly),
            WakeOutcome::Quiet
        );
        assert_eq!(
            WakeOutcome::from(&ServiceDecision::Fallback),
            WakeOutcome::Fallback
        );
    }
}
