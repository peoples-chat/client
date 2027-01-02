// SPDX-License-Identifier: AGPL-3.0-only
// Not translated: White Noise has no note to self (docs/ui-decisions.md, item 11).
//! Which chats are an account's note to self (#395): an ordinary group with the account alone in it and "Note to self"
//! its stored name, as the sign-up makes it. Other apps show it as a group of that name. A row of that name is marked
//! once its members were read, which is done before a window or a row is sent: it never arrives unmarked.

use std::{
    collections::HashMap,
    sync::{Mutex, PoisonError},
};

use marmot_app as app;

use crate::subscriptions::{Received, Revision, SubscriptionSource};

/// The name it is stored with, in English on every device: the app shows it translated.
pub const NOTE_TO_SELF_NAME: &str = "Note to self";

/// Whether a group of `name` with these members is `own`'s note to self.
pub fn is_note_to_self(name: &str, members_hex: &[String], own_hex: &str) -> bool {
    name == NOTE_TO_SELF_NAME
        && matches!(members_hex, [member] if member.eq_ignore_ascii_case(own_hex))
}

/// What is known of the rows of that name, by account and group, lowercase. Kept while the app runs: a few ids.
#[derive(Default)]
pub struct NotesToSelf(Mutex<HashMap<(String, String), bool>>);

impl NotesToSelf {
    fn known(&self) -> std::sync::MutexGuard<'_, HashMap<(String, String), bool>> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Those of `rows` (id and stored name) whose members are still to be read.
    pub fn unknown<'a>(
        &self,
        account_hex: &str,
        rows: impl IntoIterator<Item = (&'a str, &'a str)>,
    ) -> Vec<String> {
        let known = self.known();
        let account = account_hex.to_lowercase();
        let mut ids: Vec<String> = rows
            .into_iter()
            .filter(|(_, name)| *name == NOTE_TO_SELF_NAME)
            .map(|(id, _)| id.to_lowercase())
            .filter(|id| !known.contains_key(&(account.clone(), id.clone())))
            .collect();
        ids.sort_unstable();
        ids.dedup();
        ids
    }

    pub fn learn(&self, account_hex: &str, group_id_hex: &str, note: bool) {
        self.known().insert(
            (account_hex.to_lowercase(), group_id_hex.to_lowercase()),
            note,
        );
    }

    /// Whether the row `group_id_hex` of that name is the account's note to self. False while its members are not known.
    pub fn is(&self, account_hex: &str, group_id_hex: &str, name: &str) -> bool {
        name == NOTE_TO_SELF_NAME
            && self
                .known()
                .get(&(account_hex.to_lowercase(), group_id_hex.to_lowercase()))
                .copied()
                .unwrap_or(false)
    }
}

/// The ids and stored names of a window's rows.
pub fn names(snapshot: &app::ChatListWindowSnapshot) -> Vec<(String, String)> {
    snapshot
        .rows
        .iter()
        .map(|row| (row.row.group_id_hex.clone(), row.row.group_name.clone()))
        .collect()
}

/// MDK's window, each state given on once the members of its rows of that name were read (`settle`).
pub struct Settled<S, C> {
    native: S,
    settle: C,
}

impl<S, C> Settled<S, C> {
    pub fn new(native: S, settle: C) -> Self {
        Self { native, settle }
    }
}

impl<S, C, F> SubscriptionSource for Settled<S, C>
where
    S: SubscriptionSource<Item = app::ChatListWindowSnapshot>,
    C: FnMut(Vec<(String, String)>) -> F + Send + 'static,
    F: Future<Output = ()> + Send,
{
    type Item = app::ChatListWindowSnapshot;
    const IN_FLIGHT: usize = S::IN_FLIGHT;

    async fn recv(&mut self) -> Received<Self::Item> {
        let received = self.native.recv().await;
        if let Received::Item(snapshot) = &received {
            (self.settle)(names(snapshot)).await;
        }
        received
    }

    fn revision(item: &Self::Item) -> Option<Revision> {
        S::revision(item)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const OWN: &str = "aa";

    #[test]
    fn a_note_to_self_is_that_name_with_the_account_alone() {
        assert!(is_note_to_self(NOTE_TO_SELF_NAME, &["AA".to_owned()], OWN));
        assert!(!is_note_to_self("Notes", &["aa".to_owned()], OWN));
        assert!(!is_note_to_self(
            NOTE_TO_SELF_NAME,
            &["aa".to_owned(), "bb".to_owned()],
            OWN
        ));
        assert!(!is_note_to_self(NOTE_TO_SELF_NAME, &["bb".to_owned()], OWN));
        assert!(!is_note_to_self(NOTE_TO_SELF_NAME, &[], OWN));
    }

    #[test]
    fn only_rows_of_that_name_are_read_and_each_once() {
        let notes = NotesToSelf::default();
        let rows = [
            ("G1", NOTE_TO_SELF_NAME),
            ("g2", "Climbing"),
            ("g1", NOTE_TO_SELF_NAME),
            ("g3", NOTE_TO_SELF_NAME),
        ];
        assert_eq!(notes.unknown(OWN, rows), ["g1", "g3"]);
        notes.learn(OWN, "g1", true);
        notes.learn(OWN, "g3", false);
        assert!(notes.unknown(OWN, rows).is_empty());
        // Another account knows nothing of them.
        assert_eq!(notes.unknown("bb", rows), ["g1", "g3"]);
    }

    #[test]
    fn a_row_is_marked_once_known_and_while_it_has_the_name() {
        let notes = NotesToSelf::default();
        assert!(!notes.is(OWN, "g1", NOTE_TO_SELF_NAME));
        notes.learn(OWN, "G1", true);
        assert!(notes.is("AA", "g1", NOTE_TO_SELF_NAME));
        assert!(!notes.is(OWN, "g1", "Renamed"));
        assert!(!notes.is("bb", "g1", NOTE_TO_SELF_NAME));
    }
}
