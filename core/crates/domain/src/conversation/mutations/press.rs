// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Conversation/ConversationReactionPolicy.swift and
// MessageBubble.swift (ReactionPillPresentation, by whitenoise-iosTests/MessageClusterAndReactionLayoutTests.swift)
//! What a press on a reaction under a bubble does. MDK takes back all of the account's reactions to a message at once, so
//! a press takes one back only when it is the account's only one there; another's reaction is added only when it is one
//! emoji as it would be sent. Anything else shows who reacted.

use marmot_app::conversation_presentation as presentation;
use pc_rules::{emoji::single_emoji, text::reaction_emoji};
use serde::Serialize;
use specta::Type;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum ReactionPress {
    /// The account reacts with it too (`reactToMessage`).
    Add,
    /// It is the account's only reaction: all of them go (`unreactFromMessage`).
    RemoveAll,
    /// Who reacted, by emoji.
    Details,
}

/// What a press on `item`, one of `reactions`, does.
pub fn press(
    item: &presentation::ConversationReaction,
    reactions: &presentation::ConversationReactions,
) -> ReactionPress {
    if item.viewer_reacted {
        let alone = reactions.omitted_kinds == 0
            && reactions
                .items
                .iter()
                .all(|other| !other.viewer_reacted || other.emoji == item.emoji);
        return if alone {
            ReactionPress::RemoveAll
        } else {
            ReactionPress::Details
        };
    }
    let emoji = item.emoji.as_str();
    if single_emoji(emoji) == Some(emoji) && reaction_emoji(emoji) == emoji {
        ReactionPress::Add
    } else {
        ReactionPress::Details
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const SELF: &str = "self";

    fn tally(
        items: &[(&str, &[&str])],
        omitted_kinds: usize,
    ) -> presentation::ConversationReactions {
        presentation::ConversationReactions {
            total_count: items.iter().map(|(_, reactors)| reactors.len()).sum(),
            total_kinds: items.len() + omitted_kinds,
            items: items
                .iter()
                .map(|(emoji, reactors)| presentation::ConversationReaction {
                    emoji: (*emoji).to_owned(),
                    count: reactors.len(),
                    reactors: reactors.iter().map(|one| (*one).to_owned()).collect(),
                    viewer_reacted: reactors.contains(&SELF),
                    reaction_message_id_hex: None,
                })
                .collect(),
            omitted_kinds,
        }
    }

    fn first(reactions: &presentation::ConversationReactions) -> ReactionPress {
        press(&reactions.items[0], reactions)
    }

    #[test]
    fn the_own_reaction_goes_only_when_nothing_else_goes_with_it() {
        assert_eq!(
            first(&tally(&[("🥾", &[SELF]), ("🎉", &["ana"])], 0)),
            ReactionPress::RemoveAll
        );
        assert_eq!(first(&tally(&[("🥾", &[SELF])], 1)), ReactionPress::Details);
        assert_eq!(
            first(&tally(&[("🥾", &[SELF]), ("🎉", &[SELF])], 0)),
            ReactionPress::Details
        );
    }

    #[test]
    fn anothers_reaction_is_added_when_it_is_one_emoji() {
        let pressed = |emoji: &str, mine: bool, omitted: usize| {
            let reactors: &[&str] = if mine { &[SELF] } else { &["ana"] };
            first(&tally(&[(emoji, reactors)], omitted))
        };
        assert_eq!(pressed("❤️", false, 0), ReactionPress::Add);
        assert_eq!(pressed("1", false, 0), ReactionPress::Details);
        assert_eq!(pressed("©", false, 0), ReactionPress::Details);
        assert_eq!(
            pressed(&format!("😀{}", "\u{301}".repeat(100)), false, 0),
            ReactionPress::Details
        );
        assert_eq!(pressed(":party:", false, 0), ReactionPress::Details);
        assert_eq!(pressed(":party:", true, 0), ReactionPress::RemoveAll);
        assert_eq!(pressed(":party:", true, 1), ReactionPress::Details);
    }
}
