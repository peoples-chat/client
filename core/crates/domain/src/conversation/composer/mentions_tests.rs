// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-iosTests/ComposerMentionQueryTests.swift (the rules)

use nostr::prelude::{Keys, ToBech32};

use super::*;

fn npub() -> String {
    Keys::generate().public_key().to_bech32().expect("npub")
}

fn member(display_name: &str, npub: &str) -> MentionMember {
    MentionMember {
        account_id_hex: format!("id-{display_name}"),
        npub: npub.to_owned(),
        display_name: display_name.to_owned(),
    }
}

fn plain(text: &str) -> MentionText {
    MentionText {
        text: text.to_owned(),
        mentions: Vec::new(),
    }
}

struct People {
    ana: MentionMember,
    ben: MentionMember,
}

fn people() -> People {
    People {
        ana: member("Ana", &npub()),
        ben: member("Ben", &npub()),
    }
}

#[test]
fn a_key_is_one_only_with_its_checksum() {
    let key = npub();
    assert!(is_npub(&key));
    let last = if key.ends_with('q') { "p" } else { "q" };
    assert!(!is_npub(&format!("{}{last}", &key[..key.len() - 1])));
    assert!(!is_npub(&key[..key.len() - 1]));
    assert!(!is_npub(&format!("npub1{}", "b".repeat(58))));
}

#[test]
fn what_is_being_typed() {
    for (text, query) in [("@", ""), ("hi @an", "an"), ("line\n@an", "an")] {
        assert_eq!(
            active_query(text).map(|(_, query)| query).as_deref(),
            Some(query),
            "{text:?}"
        );
    }
    let key = format!("@{}", npub());
    for text in ["", "hi", "me@example", "@ana hi", "@ana\n", &key] {
        assert_eq!(active_query(text), None, "{text:?}");
    }
}

#[test]
fn somebody_picked_is_sent_as_their_key() {
    let People { ana, ben } = people();
    let text = picked(&plain("hi @an"), &ana);
    assert_eq!(text.text, "hi @Ana ");
    let sent = format!("hi @{} ", ana.npub);
    assert_eq!(canonical(&text, Some(&[ana.clone(), ben.clone()])), sent);
    // Before the members are known too, and after a new name.
    assert_eq!(canonical(&text, None), sent);
    assert_eq!(canonical(&text, Some(&[member("Anna", &ana.npub)])), sent);
    // Not once they left.
    assert_eq!(canonical(&text, Some(&[ben])), "hi @Ana ");
}

#[test]
fn a_typed_name_is_a_mention_when_one_member_has_it() {
    let People { ana, ben } = people();
    let both = [ana.clone(), ben.clone()];
    assert_eq!(
        canonical(&plain("@Ben, look"), Some(&both)),
        format!("@{}, look", ben.npub)
    );
    assert_eq!(
        canonical(&plain("@Benno and a@Ben"), Some(&both)),
        "@Benno and a@Ben"
    );
    let twins = [ben.clone(), member("Ben", &ana.npub)];
    assert_eq!(canonical(&plain("@Ben"), Some(&twins)), "@Ben");
    assert_eq!(canonical(&plain("@Ben"), None), "@Ben");
    // The longer name wins.
    let longer = [ana.clone(), member("Ana Maria", &ben.npub)];
    assert_eq!(
        canonical(&plain("@Ana Maria"), Some(&longer)),
        format!("@{}", ben.npub)
    );
    // Picked is picked, whoever else has the name.
    let other = member("Ana", &ben.npub);
    let text = picked(&plain("@"), &other);
    assert_eq!(
        canonical(&text, Some(&[ana, other])),
        format!("@{} ", ben.npub)
    );
}

#[test]
fn a_key_that_was_typed_stays() {
    let People { ana, .. } = people();
    let typed = format!("@{}!", ana.npub);
    assert_eq!(
        canonical(&plain(&typed), Some(std::slice::from_ref(&ana))),
        typed
    );
    let longer = format!("@{}x", ana.npub);
    assert_eq!(canonical(&plain(&longer), Some(&[])), longer);
}

#[test]
fn stored_text_is_shown_with_names_and_stored_the_same_again() {
    let People { ana, ben } = people();
    let unknown = npub();
    let name_of = |npub: &str| {
        [&ana, &ben]
            .into_iter()
            .find(|member| member.npub == npub)
            .map(|member| member.display_name.clone())
    };
    let stored = format!("@{} and @{}: hi, @{unknown}", ana.npub, ben.npub);
    let shown = displayed(&stored, name_of);
    assert_eq!(shown.text, format!("@Ana and @Ben: hi, @{unknown}"));
    let names: Vec<_> = shown
        .mentions
        .iter()
        .map(|mention| mention.display_name.as_str())
        .collect();
    assert_eq!(names, ["Ana", "Ben"]);
    assert_eq!(canonical(&shown, None), stored);
    assert!(
        displayed(&format!("a@{}", ana.npub), name_of)
            .mentions
            .is_empty()
    );
}

#[test]
fn edits_outside_move_them_and_inside_take_them_away() {
    let People { ana, ben } = people();
    let name_of = |npub: &str| {
        [&ana, &ben]
            .into_iter()
            .find(|member| member.npub == npub)
            .map(|member| member.display_name.clone())
    };
    let start = displayed(&format!("@{} and @{}", ana.npub, ben.npub), name_of);
    let after = |text: &str| -> Vec<(String, usize)> {
        reconciled(&start.mentions, &start.text, text)
            .into_iter()
            .map(|mention| (mention.display_name, mention.start))
            .collect()
    };
    let at = |pairs: &[(&str, usize)]| -> Vec<(String, usize)> {
        pairs
            .iter()
            .map(|(name, start)| ((*name).to_owned(), *start))
            .collect()
    };
    assert_eq!(after("hi @Ana and @Ben"), at(&[("Ana", 3), ("Ben", 12)]));
    assert_eq!(after("@Ana or @Ben"), at(&[("Ana", 0), ("Ben", 8)]));
    assert_eq!(after("@Ana and @Ben!"), at(&[("Ana", 0), ("Ben", 9)]));
    assert_eq!(after("@Ama and @Ben"), at(&[("Ben", 9)]));
    assert_eq!(after(""), at(&[]));

    // One that leaves it open which of two same names went takes both away.
    let twice = displayed(&format!("@{} @{}", ana.npub, ana.npub), name_of);
    assert!(reconciled(&twice.mentions, &twice.text, "@Ana").is_empty());
}

#[test]
fn trimming_keeps_them() {
    let People { ana, .. } = people();
    let shown = MentionText {
        text: "  @Ana ".to_owned(),
        mentions: vec![Mention {
            start: 2,
            display_name: "Ana".to_owned(),
            npub: ana.npub.clone(),
        }],
    };
    let expected = MentionText {
        text: "@Ana".to_owned(),
        mentions: vec![Mention {
            start: 0,
            display_name: "Ana".to_owned(),
            npub: ana.npub,
        }],
    };
    assert_eq!(trimmed(&shown), expected);
}

#[test]
fn places_are_characters_also_beyond_the_first_plane() {
    let People { ana, .. } = people();
    let text = picked(&plain("🎉 hi @a"), &ana);
    assert_eq!(text.text, "🎉 hi @Ana ");
    assert_eq!(
        canonical(&text, Some(std::slice::from_ref(&ana))),
        format!("🎉 hi @{} ", ana.npub)
    );
    let typed = reconciled(&text.mentions, &text.text, "🎉🎉 hi @Ana ");
    assert_eq!(typed.first().map(|mention| mention.start), Some(6));
}
