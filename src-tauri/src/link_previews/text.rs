// SPDX-License-Identifier: AGPL-3.0-only
// Translated from whitenoise-ios/Shared/ContentSanitizer.swift (compactSingleLine, visibleSingleLine),
// whitenoise-mac/whitenoise-mac/Core/PeerDisplayText.swift (sanitize, strippingBidiControls),
// whitenoise-mac/whitenoise-mac/Core/LinkPreview/NostrEventPreview.swift (noteText, singleLine) and
// whitenoise-mac/whitenoise-mac/Models/MarkdownMentionRelabeling.swift (shortBech32)
//! Text other people chose, made safe to show: no control or direction characters, bounded, never blank.

use unicode_segmentation::UnicodeSegmentation;

/// U+061C, U+200E, U+200F, U+202A to U+202E, U+2066 to U+2069: `PeerDisplayText.strippingBidiControls`.
fn is_bidi_control(c: char) -> bool {
    matches!(c, '\u{061C}' | '\u{200E}' | '\u{200F}' | '\u{202A}'..='\u{202E}' | '\u{2066}'..='\u{2069}')
}

/// Unicode's format characters (`Cf`).
fn is_format(c: char) -> bool {
    matches!(c,
        '\u{00AD}' | '\u{0600}'..='\u{0605}' | '\u{061C}' | '\u{06DD}' | '\u{070F}' | '\u{0890}'..='\u{0891}'
        | '\u{08E2}' | '\u{180E}' | '\u{200B}'..='\u{200F}' | '\u{202A}'..='\u{202E}' | '\u{2060}'..='\u{2064}'
        | '\u{2066}'..='\u{206F}' | '\u{FEFF}' | '\u{FFF9}'..='\u{FFFB}' | '\u{110BD}' | '\u{110CD}'
        | '\u{13430}'..='\u{1343F}' | '\u{1BCA0}'..='\u{1BCA3}' | '\u{1D173}'..='\u{1D17A}' | '\u{E0001}'
        | '\u{E0020}'..='\u{E007F}')
}

/// Letters that draw nothing: Hangul fillers and the blank Braille pattern.
fn is_blank_letter(c: char) -> bool {
    matches!(
        c,
        '\u{115F}' | '\u{1160}' | '\u{3164}' | '\u{FFA0}' | '\u{2800}'
    )
}

/// The first `max` characters as the user sees them, and at most eight code points for each.
fn bounded(text: &str, max: usize) -> String {
    let graphemes: String = text.graphemes(true).take(max).collect();
    graphemes.chars().take(max.saturating_mul(8)).collect()
}

/// `ContentSanitizer.compactSingleLine`: one line, nothing invisible, at most `max` characters, no ellipsis. None when
/// nothing is left.
pub(crate) fn single_line(raw: &str, max: usize) -> Option<String> {
    let visible: String = raw
        .chars()
        .filter(|&c| {
            !(c.is_control() && !matches!(c, '\n' | '\t' | '\r'))
                && !is_bidi_control(c)
                && !matches!(c, '\u{200B}' | '\u{FEFF}' | '\u{2028}' | '\u{2029}')
        })
        .collect();
    let line = visible.split_whitespace().collect::<Vec<_>>().join(" ");
    let line: String = line
        .chars()
        .filter(|&c| !is_format(c) && !is_blank_letter(c))
        .collect();
    let line = line.trim();
    (!line.is_empty()).then(|| bounded(line, max))
}

/// `PeerDisplayText.sanitize`: without direction, control and line-separator characters, and never blank.
pub(crate) fn peer_text(raw: &str) -> Option<String> {
    let text: String = raw
        .chars()
        .filter(|&c| {
            !is_bidi_control(c) && !c.is_control() && !matches!(c, '\u{2028}' | '\u{2029}')
        })
        .collect();
    (!text.trim().is_empty()).then_some(text)
}

/// `NostrEventPreview.singleLine`: whitespace made single spaces, then `peer_text`, then at most `max` characters.
pub(crate) fn peer_line(raw: &str, max: usize) -> Option<String> {
    let collapsed = raw.split_whitespace().collect::<Vec<_>>().join(" ");
    peer_text(&collapsed).map(|text| text.graphemes(true).take(max).collect())
}

/// `MarkdownMentionText.shortBech32`: `npub1abcdefg...wxyz` for anything longer than 16.
pub(crate) fn short_bech32(bech32: &str) -> String {
    let chars: Vec<char> = bech32.chars().collect();
    if chars.len() <= 16 {
        return bech32.to_owned();
    }
    let head: String = chars[..10].iter().collect();
    let tail: String = chars[chars.len() - 4..].iter().collect();
    format!("{head}...{tail}")
}

/// Shortens every `nostr:npub1…`, `nprofile1…`, `note1…`, `nevent1…` and `naddr1…`, without its `nostr:`.
fn shorten_references(text: &str) -> String {
    const PREFIXES: &[&str] = &["npub1", "nprofile1", "note1", "nevent1", "naddr1"];
    const DATA: &str = "023456789acdefghjklmnpqrstuvwxyz";
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(at) = rest.find("nostr:") {
        out.push_str(&rest[..at]);
        let after = &rest[at + "nostr:".len()..];
        let reference = PREFIXES.iter().find_map(|prefix| {
            let data = after.strip_prefix(prefix)?;
            let length = data.find(|c: char| !DATA.contains(c)).unwrap_or(data.len());
            (length > 0).then(|| &after[..prefix.len() + length])
        });
        match reference {
            Some(reference) => {
                out.push_str(&short_bech32(reference));
                rest = &after[reference.len()..];
            }
            None => {
                out.push_str("nostr:");
                rest = after;
            }
        }
    }
    out.push_str(rest);
    out
}

/// `NostrEventPreview.noteText`: a note as its card draws it. Newlines stay, at most one empty line in a row, every
/// `nostr:` reference short, and at most 600 characters, with `…` when it is cut.
pub(crate) fn note_text(content: &str, max: usize) -> String {
    let filtered: String = content
        .chars()
        .filter(|&c| {
            c == '\n'
                || !(is_bidi_control(c) || c.is_control() || matches!(c, '\u{2028}' | '\u{2029}'))
        })
        .collect();
    let shortened = shorten_references(&filtered);
    let mut collapsed = String::with_capacity(shortened.len());
    let mut newlines = 0;
    for c in shortened.chars() {
        newlines = if c == '\n' { newlines + 1 } else { 0 };
        if newlines <= 2 {
            collapsed.push(c);
        }
    }
    let collapsed = collapsed.trim();
    if collapsed.graphemes(true).count() <= max {
        return collapsed.to_owned();
    }
    let cut: String = collapsed.graphemes(true).take(max).collect();
    format!("{}…", cut.trim())
}

/// How a link's host is shown: without `www.`, safe, and at most 64 characters (`LinkPreviewCardContent.host`).
pub(crate) fn display_host(host: &str) -> Option<String> {
    let shown = if host.to_lowercase().starts_with("www.") {
        &host[4..]
    } else {
        host
    };
    single_line(shown, 64)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_single_line_has_nothing_invisible_and_no_ellipsis() {
        assert_eq!(
            single_line("  A\u{202E}b\n\n c\u{200B}d\u{2800} ", 200).as_deref(),
            Some("Ab cd")
        );
        assert_eq!(single_line("\u{200B}\u{3164} \n", 200), None);
        assert_eq!(single_line("abcdef", 3).as_deref(), Some("abc"));
        // A flag is one character. A joiner is a format character, and goes.
        assert_eq!(single_line("🇩🇰x", 1).as_deref(), Some("🇩🇰"));
        assert_eq!(single_line("👨\u{200D}👩", 1).as_deref(), Some("👨"));
    }

    #[test]
    fn a_note_keeps_its_lines_shortens_references_and_is_cut_at_600() {
        let npub = "npub1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqq";
        assert_eq!(
            note_text(
                &format!(" hi\u{202E}\n\n\n\nsee nostr:{npub} and nostr:x\u{7}\n"),
                600
            ),
            "hi\n\nsee npub1qqqqq...qqqq and nostr:x"
        );
        let long = "a".repeat(700);
        assert_eq!(note_text(&long, 600), format!("{}…", "a".repeat(600)));
        assert_eq!(note_text(&"a".repeat(600), 600), "a".repeat(600));
    }

    #[test]
    fn short_bech32_keeps_ten_and_four() {
        assert_eq!(short_bech32("note1abcdefghijklmnop"), "note1abcde...mnop");
        assert_eq!(short_bech32("note1abcdefghijk"), "note1abcdefghijk");
    }

    #[test]
    fn a_host_is_shown_without_www() {
        assert_eq!(
            display_host("WWW.Example.com").as_deref(),
            Some("Example.com")
        );
        assert_eq!(
            display_host("news.example.com").as_deref(),
            Some("news.example.com")
        );
        assert_eq!(display_host(&"a".repeat(80)).map(|h| h.len()), Some(64));
    }

    #[test]
    fn peer_lines_are_single_and_bounded() {
        assert_eq!(
            peer_line(" A \n title\u{202E} ", 200).as_deref(),
            Some("A title")
        );
        assert_eq!(peer_line(" \n ", 200), None);
        assert_eq!(peer_line("abcd", 2).as_deref(), Some("ab"));
    }
}
