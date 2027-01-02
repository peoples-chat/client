// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-mac/whitenoise-mac/Features/Conversation/ConversationViewModel.swift (votePoll: the
// selection after a press)
//! What the account votes for after it pressed an option: in a poll of one choice the option, or nothing when it was the
//! one chosen; in one of several, the option taken in or out, in the poll's order.

use crate::conversation::{PollType, timeline::PollProjection};

/// The selection after a press on `option`, from `current`. None when nothing would be chosen, or the option is not the
/// poll's: a vote has at least one option, and MDK takes no vote back.
pub fn toggled(current: &[String], option: &str, poll: &PollProjection) -> Option<Vec<String>> {
    if !poll.options.iter().any(|one| one.id == option) {
        return None;
    }
    if poll.poll_type == PollType::SingleChoice {
        let only = current.len() == 1 && current[0] == option;
        return (!only).then(|| vec![option.to_owned()]);
    }
    let chosen = |id: &str| current.iter().any(|one| one == id) != (id == option);
    let next: Vec<String> = poll
        .options
        .iter()
        .filter(|one| chosen(&one.id))
        .map(|one| one.id.clone())
        .collect();
    (!next.is_empty()).then_some(next)
}

/// Whether two selections have the same options, in any order.
pub fn same(a: &[String], b: &[String]) -> bool {
    a.len() == b.len() && a.iter().all(|id| b.contains(id))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::conversation::timeline::PollOptionResult;

    fn poll(poll_type: PollType) -> PollProjection {
        PollProjection {
            question: "When?".to_owned(),
            options: ["a", "b", "c"]
                .into_iter()
                .map(|id| PollOptionResult {
                    id: id.to_owned(),
                    label: id.to_uppercase(),
                    votes: 0,
                })
                .collect(),
            poll_type,
            participants: 0,
            local_selection: Vec::new(),
            pending_selection: None,
            creator: String::new(),
            ends_at: None,
            open: true,
        }
    }

    fn ids(all: &[&str]) -> Vec<String> {
        all.iter().map(|id| (*id).to_owned()).collect()
    }

    #[test]
    fn one_choice_is_the_option_pressed_and_a_second_press_changes_nothing() {
        let single = poll(PollType::SingleChoice);
        assert_eq!(toggled(&[], "b", &single), Some(ids(&["b"])));
        assert_eq!(toggled(&ids(&["a"]), "b", &single), Some(ids(&["b"])));
        assert_eq!(toggled(&ids(&["b"]), "b", &single), None);
        assert_eq!(toggled(&[], "z", &single), None);
    }

    #[test]
    fn several_choices_take_the_option_in_or_out_in_the_polls_order() {
        let multiple = poll(PollType::MultipleChoice);
        assert_eq!(
            toggled(&ids(&["c"]), "a", &multiple),
            Some(ids(&["a", "c"]))
        );
        assert_eq!(
            toggled(&ids(&["a", "c"]), "a", &multiple),
            Some(ids(&["c"]))
        );
        // Nothing chosen is no vote.
        assert_eq!(toggled(&ids(&["c"]), "c", &multiple), None);
    }

    #[test]
    fn the_same_options_in_another_order_are_the_same_vote() {
        assert!(same(&ids(&["a", "c"]), &ids(&["c", "a"])));
        assert!(!same(&ids(&["a"]), &ids(&["a", "c"])));
    }
}
