// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise's MDK v0.19.0: crates/marmot-uniffi/src/commands/user_blocks.rs (the subscription), and the
// rule about revisions of whitenoise-mac/whitenoise-mac/Features/Safety/BlockedUsersViewModel.swift
//! The live block list.

use marmot_app::{BlockListSnapshot, RuntimeBlockListSubscription};

use crate::subscriptions::{Received, Revision, SubscriptionSource};

impl SubscriptionSource for RuntimeBlockListSubscription {
    type Item = BlockListSnapshot;
    const IN_FLIGHT: usize = 1;

    async fn recv(&mut self) -> Received<BlockListSnapshot> {
        Self::recv(self)
            .await
            .map_or(Received::Ended(None), Received::Item)
    }

    /// The list is the account's own, so there is one generation.
    fn revision(item: &BlockListSnapshot) -> Option<Revision> {
        Some(Revision {
            generation: String::new(),
            sequence: item.revision,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_list_with_the_same_revision_is_the_same_replacement() {
        let list = |revision| BlockListSnapshot {
            revision,
            users: Vec::new(),
        };
        let of = |revision| RuntimeBlockListSubscription::revision(&list(revision));
        assert_eq!(of(3), of(3));
        assert_eq!(of(3).map(|revision| revision.sequence), Some(3));
    }
}
