// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Core/ProfileStore.swift (knownDisplayName: what this device
// knows of somebody, and on a miss one refresh from the relays) and Profile/ProfileViewModel.swift (resolve: what is
// known at once, then what the relays have)
//! What a screen shows of some people: what this device knows of them at once, then what the relays have, one person
//! after the other so that a large group does not ask the relays all at once. A profile's own screen asks for the latest;
//! a list asks only for the people it has no name for. A fetch that fails changes nothing.

use std::{collections::VecDeque, future::Future, pin::Pin, sync::Arc};

use super::types::PersonProfile;
use crate::subscriptions::{Received, SubscriptionSource};

/// Asks the relays for somebody by their id; none when that failed.
pub type Fetch = Arc<
    dyn Fn(String) -> Pin<Box<dyn Future<Output = Option<PersonProfile>> + Send>> + Send + Sync,
>;

/// Whom the relays are asked for.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Asked {
    /// Everybody: a profile's screen shows the latest.
    Everybody,
    /// Those this device has no name for: a list names them, as `knownDisplayName` asks on a miss.
    Unknown,
}

/// The people, as they are fetched.
pub struct Followed {
    people: Vec<PersonProfile>,
    queue: VecDeque<usize>,
    fetch: Fetch,
}

impl Followed {
    /// `people` as this device knows them, once each, in their order.
    pub fn new(people: Vec<PersonProfile>, asked: Asked, fetch: Fetch) -> Self {
        let mut seen = std::collections::HashSet::new();
        let people: Vec<PersonProfile> = people
            .into_iter()
            .filter(|person| seen.insert(person.account_id_hex.to_ascii_lowercase()))
            .collect();
        let queue = people
            .iter()
            .enumerate()
            .filter(|(_, person)| asked == Asked::Everybody || person.display_name.is_none())
            .map(|(at, _)| at)
            .collect();
        Self {
            people,
            queue,
            fetch,
        }
    }

    pub fn people(&self) -> &[PersonProfile] {
        &self.people
    }
}

impl SubscriptionSource for Followed {
    type Item = Vec<PersonProfile>;
    const IN_FLIGHT: usize = 1;

    async fn recv(&mut self) -> Received<Self::Item> {
        while let Some(at) = self.queue.pop_front() {
            let Some(person) = self.people.get(at) else {
                continue;
            };
            let fetched = (self.fetch)(person.account_id_hex.clone()).await;
            if let Some(fetched) = fetched
                && self.people.get(at) != Some(&fetched)
            {
                self.people[at] = fetched;
                return Received::Item(self.people.clone());
            }
        }
        // All were asked for: the subscription stays, with nothing more to tell, until it is closed.
        std::future::pending().await
    }
}

#[cfg(test)]
#[path = "followed_tests.rs"]
mod tests;
