// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/Shared/ContentSanitizer.swift (the parts notifications use),
// IdentityPresentation.swift, IdentityFormatter.swift, RemoteGiphyMedia.swift (envelopePreviewText) and
// MarkdownTimestampTokenText.swift.
//! Text from other people, made safe for one line of a notification.

use std::net::{Ipv4Addr, Ipv6Addr};

use nostr::prelude::{PublicKey, ToBech32};
use url::{Host, Url};

use crate::chars::is_invisible;
use crate::hosts::is_non_public_v4;
use crate::shown_text::{SCALAR_BUDGET, grapheme_prefix, scalar_prefix, text_run as strip_unsafe};

pub const MAX_NAME_LENGTH: usize = 80;
pub const MAX_GROUP_NAME_LENGTH: usize = 100;
pub const MAX_REACTION_LENGTH: usize = 8;
pub const MAX_IMAGE_URL_LENGTH: usize = 2048;
pub const MAX_ABOUT_LENGTH: usize = 1000;

/// At most `max` characters as a reader sees them, and no more than eight code points for each, as White Noise counts.
fn bounded_prefix(value: &str, max: usize) -> String {
    let seen = grapheme_prefix(value, max).text;
    scalar_prefix(seen, max.saturating_mul(SCALAR_BUDGET))
        .0
        .to_owned()
}

/// One line: unsafe characters gone, all white space one space, trimmed, capped. None when nothing shows.
pub fn single_line(raw: Option<&str>, max: usize) -> Option<String> {
    let collapsed = strip_unsafe(raw?)
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ");
    (!collapsed.is_empty()).then(|| bounded_prefix(&collapsed, max))
}

/// One line without the invisible characters either: for previews, names and other short chrome.
pub fn compact_single_line(raw: Option<&str>, max: usize) -> Option<String> {
    let collapsed = single_line(raw, max)?;
    let stripped: String = collapsed.chars().filter(|c| !is_invisible(*c)).collect();
    (!stripped.is_empty()).then(|| bounded_prefix(&stripped, max))
}

/// Text of several lines, as a profile's about: unsafe characters gone, every line break a newline, at most one blank
/// line in a row, trimmed, capped. None when nothing shows.
pub fn multiline_text(raw: Option<&str>, max: usize) -> Option<String> {
    let lines = strip_unsafe(raw?).replace("\r\n", "\n").replace('\r', "\n");
    let mut clean = String::with_capacity(lines.len());
    let mut breaks = 0;
    for c in lines.chars() {
        breaks = if c == '\n' { breaks + 1 } else { 0 };
        if breaks <= 2 {
            clean.push(c);
        }
    }
    let clean = clean.trim();
    (!clean.is_empty()).then(|| bounded_prefix(clean, max))
}

pub fn display_name(raw: Option<&str>) -> Option<String> {
    compact_single_line(raw, MAX_NAME_LENGTH)
}

/// A group's name in a notification: 100 characters. `address::group_name` is the one for the screens, which cut it
/// themselves.
pub fn group_name(raw: Option<&str>) -> Option<String> {
    compact_single_line(raw, MAX_GROUP_NAME_LENGTH)
}

/// A reaction from a peer may be anything: unsafe characters go, joined emoji stay, eight characters at most.
pub fn reaction_emoji(raw: &str) -> String {
    bounded_prefix(strip_unsafe(raw).trim(), MAX_REACTION_LENGTH)
}

/// Only an `https` address of a public host on the standard port. Anything else is no picture.
///
/// This is the check of the picture a sign-up publishes, and not `address::image_url`, the check before a fetch, which
/// refuses more: the test `the_sign_ups_check_of_a_picture_is_not_the_fetchs` lists where the two answer differently.
/// A notification's picture is checked as before a fetch (docs/core-split/README.md, question Q5).
pub fn image_url(raw: Option<&str>) -> Option<String> {
    let trimmed = raw?.trim();
    if trimmed.is_empty() || trimmed.len() > MAX_IMAGE_URL_LENGTH {
        return None;
    }
    let url = Url::parse(trimmed).ok()?;
    let public = url.scheme() == "https"
        && url.username().is_empty()
        && url.password().is_none()
        && url.port().is_none_or(|port| port == 443)
        && match url.host()? {
            Host::Domain(domain) => !is_non_public_domain(domain),
            Host::Ipv4(address) => !is_non_public_v4(address),
            Host::Ipv6(address) => !is_non_public_ipv6(address),
        };
    public.then(|| url.to_string())
}

fn is_non_public_domain(domain: &str) -> bool {
    let canonical = domain.trim_end_matches('.').to_ascii_lowercase();
    if canonical.is_empty() || canonical == "localhost" {
        return true;
    }
    // Spellings of an address that some resolvers still read as one: `0x7f.1`, `2130706433`.
    let number = |piece: &str| {
        !piece.is_empty()
            && match piece.strip_prefix("0x") {
                Some(hex) => !hex.is_empty() && hex.chars().all(|c| c.is_ascii_hexdigit()),
                None => piece.chars().all(|c| c.is_ascii_digit()),
            }
    };
    canonical.split('.').all(number)
}

fn is_non_public_ipv6(address: Ipv6Addr) -> bool {
    let bytes = address.octets();
    let v4 = |range: std::ops::Range<usize>| {
        let piece: [u8; 4] = bytes[range].try_into().expect("four bytes");
        is_non_public_v4(Ipv4Addr::from(piece))
    };
    if address.is_unspecified() || address.is_loopback() {
        return true;
    }
    // Documentation, benchmarking and other blocks that are not routed.
    let segments = address.segments();
    if segments[0] == 0x2001 && segments[1] == 0x0db8 || (segments[0] & 0xffc0) == 0xfec0 {
        return true;
    }
    if bytes[..10].iter().all(|b| *b == 0) && bytes[10] == 0xff && bytes[11] == 0xff {
        return v4(12..16);
    }
    if bytes[..8].iter().all(|b| *b == 0)
        && bytes[8] == 0xff
        && bytes[9] == 0xff
        && bytes[10] == 0
        && bytes[11] == 0
    {
        return v4(12..16);
    }
    if bytes[..4] == [0x00, 0x64, 0xff, 0x9b] && bytes[4..12].iter().all(|b| *b == 0) {
        return v4(12..16);
    }
    if bytes[..12].iter().all(|b| *b == 0) {
        return v4(12..16);
    }
    if bytes[0] == 0xff {
        return true;
    }
    if bytes[0] == 0x20 && bytes[1] == 0x02 {
        return v4(2..6);
    }
    if bytes[..4] == [0x20, 0x01, 0x00, 0x00] {
        let client: [u8; 4] = std::array::from_fn(|i| bytes[12 + i] ^ 0xff);
        return v4(4..8) || is_non_public_v4(Ipv4Addr::from(client));
    }
    (bytes[0] & 0xfe) == 0xfc || (bytes[0] == 0xfe && (bytes[1] & 0xc0) == 0x80)
}

/// A long identifier with an ellipsis in the middle.
pub fn short_identifier(value: &str, head: usize, tail: usize) -> String {
    let chars: Vec<char> = value.chars().collect();
    if chars.len() <= head + tail + 3 {
        return value.to_owned();
    }
    let prefix: String = chars[..head].iter().collect();
    let suffix: String = chars[chars.len() - tail..].iter().collect();
    format!("{prefix}…{suffix}")
}

/// How a person is named in a notification: never raw hex.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum PersonName {
    /// Their name, or the user's own nickname for them.
    Name(String),
    /// A shortened npub, when they have no name.
    Npub(String),
    /// No usable key: "Someone".
    Someone,
}

/// A name a person may be shown under: made safe, and not a key, which names nobody.
pub fn usable_name(raw: Option<&str>) -> Option<String> {
    display_name(raw).filter(|name| !is_32_byte_hex(name))
}

/// The name first, unless it is itself a key; then the short npub; then "Someone".
pub fn person_name(account_id_hex: &str, known_name: Option<&str>) -> PersonName {
    if let Some(name) = usable_name(known_name) {
        return PersonName::Name(name);
    }
    let npub = is_32_byte_hex(account_id_hex.trim())
        .then(|| PublicKey::from_hex(&account_id_hex.trim().to_ascii_lowercase()).ok())
        .flatten()
        .and_then(|key| key.to_bech32().ok());
    match npub {
        Some(npub) => PersonName::Npub(short_identifier(&npub, 8, 6)),
        None => PersonName::Someone,
    }
}

fn is_32_byte_hex(value: &str) -> bool {
    value.len() == 64 && value.chars().all(|c| c.is_ascii_hexdigit())
}

/// The longest text a GIF message can be.
const GIPHY_MAX_WIRE_TEXT: usize = 2_304;

/// Whether a message is a GIPHY envelope: its first line is a GIPHY media address. Such a message never shows its
/// address; it reads "GIF via GIPHY".
pub fn is_giphy_envelope(text: &str) -> bool {
    if text.chars().nth(GIPHY_MAX_WIRE_TEXT).is_some() {
        return false;
    }
    let first_line = text.split('\n').next().unwrap_or_default().trim();
    if first_line.len() > MAX_IMAGE_URL_LENGTH {
        return false;
    }
    let Ok(url) = Url::parse(first_line) else {
        return false;
    };
    let Some(Host::Domain(host)) = url.host() else {
        return false;
    };
    let host = host.to_ascii_lowercase();
    url.scheme() == "https"
        && url.username().is_empty()
        && url.password().is_none()
        && url.port().is_none()
        && host.strip_suffix(".giphy.com").is_some_and(|label| {
            label == "media"
                || label == "i"
                || label
                    .strip_prefix("media")
                    .is_some_and(|n| !n.is_empty() && n.chars().all(|c| c.is_ascii_digit()))
        })
}

/// How many `<t:…>` tokens one text has replaced at most.
pub const MAX_TIMESTAMP_REPLACEMENTS: usize = 32;
const TIMESTAMP_STYLES: &str = "tTdDfFsSR";
/// The instants a four-digit year can show.
const RENDERABLE_SECONDS: std::ops::RangeInclusive<i64> = -62_135_510_400..=253_402_214_399;

/// Replaces `<t:SECONDS>` and `<t:SECONDS:STYLE>` with a time. Escaped tokens and those in code spans stay as they are.
pub fn replacing_timestamp_tokens(raw: &str) -> String {
    if !raw.contains("<t:") {
        return raw.to_owned();
    }
    let chars: Vec<char> = raw.chars().collect();
    let mut out = String::with_capacity(raw.len());
    let mut replacements = 0;
    let mut index = 0;
    while index < chars.len() {
        let c = chars[index];
        if c == '\\' && index + 1 < chars.len() {
            out.push(c);
            out.push(chars[index + 1]);
            index += 2;
            continue;
        }
        if c == '`' {
            let end = code_span_end(&chars, index);
            out.extend(&chars[index..end]);
            index = end;
            continue;
        }
        if c == '<'
            && replacements < MAX_TIMESTAMP_REPLACEMENTS
            && let Some((seconds, style, end)) = timestamp_token(&chars, index)
        {
            out.push_str(&timestamp_text(seconds, style));
            replacements += 1;
            index = end;
            continue;
        }
        out.push(c);
        index += 1;
    }
    out
}

fn code_span_end(chars: &[char], start: usize) -> usize {
    let mut open_end = start;
    while open_end < chars.len() && chars[open_end] == '`' {
        open_end += 1;
    }
    let width = open_end - start;
    let mut cursor = open_end;
    while cursor < chars.len() {
        if chars[cursor] != '`' {
            cursor += 1;
            continue;
        }
        let mut run_end = cursor;
        while run_end < chars.len() && chars[run_end] == '`' {
            run_end += 1;
        }
        if run_end - cursor == width {
            return run_end;
        }
        cursor = run_end;
    }
    open_end
}

fn timestamp_token(chars: &[char], start: usize) -> Option<(i64, char, usize)> {
    if start + 2 >= chars.len() || chars[start + 1] != 't' || chars[start + 2] != ':' {
        return None;
    }
    let mut cursor = start + 3;
    let mut number = String::new();
    if chars.get(cursor) == Some(&'-') {
        number.push('-');
        cursor += 1;
    }
    let digits = cursor;
    while cursor < chars.len() && chars[cursor].is_ascii_digit() {
        number.push(chars[cursor]);
        cursor += 1;
    }
    if cursor == digits {
        return None;
    }
    let seconds: i64 = number.parse().ok()?;
    let mut style = 'f';
    if chars.get(cursor) == Some(&':') {
        let letter = *chars.get(cursor + 1)?;
        if !TIMESTAMP_STYLES.contains(letter) {
            return None;
        }
        style = letter;
        cursor += 2;
    }
    (chars.get(cursor) == Some(&'>')).then_some((seconds, style, cursor + 1))
}

/// The back end knows no language or time zone, so every style reads as a date and time in UTC. A time no calendar
/// can show stays as its token.
fn timestamp_text(seconds: i64, style: char) -> String {
    if !RENDERABLE_SECONDS.contains(&seconds) {
        return format!("<t:{seconds}:{style}>");
    }
    let days = seconds.div_euclid(86_400);
    let of_day = seconds.rem_euclid(86_400);
    let (year, month, day) = civil_from_days(days);
    format!(
        "{year:04}-{month:02}-{day:02} {:02}:{:02} UTC",
        of_day / 3600,
        (of_day % 3600) / 60
    )
}

/// Howard Hinnant's days-to-date for the proleptic Gregorian calendar.
fn civil_from_days(days: i64) -> (i64, u32, u32) {
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = (doy - (153 * mp + 2) / 5 + 1) as u32;
    let month = if mp < 10 { mp + 3 } else { mp - 9 } as u32;
    let year = yoe + era * 400 + i64::from(month <= 2);
    (year, month, day)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Where this file's `image_url` and `address::image_url` answer differently, so that a change to either shows
    /// here.
    #[test]
    fn the_sign_ups_check_of_a_picture_is_not_the_fetchs() {
        let both = |raw: &str| {
            (
                image_url(Some(raw)).is_some(),
                crate::address::image_url(raw).is_some(),
            )
        };
        for agreed in [
            "https://cdn.example/a.png",
            "https://cdn.example:443/a.png",
            "https://[2001:4860:4860::8888]/a.png",
        ] {
            assert_eq!(both(agreed), (true, true), "{agreed}");
        }
        for agreed in [
            "http://cdn.example/a.png",
            "https://cdn.example:8443/a.png",
            "https://user@cdn.example/a.png",
            "https://127.0.0.1/a.png",
            "https://2130706433/a.png",
            "https://[::1]/a.png",
            "https://[2001:db8::1]/a.png",
            "https://[fec0::1]/a.png",
        ] {
            assert_eq!(both(agreed), (false, false), "{agreed}");
        }
        // Special-purpose IPv6 blocks only the fetch's table has, and spellings only the fetch refuses as written.
        for looser_here in [
            "https://[100::1]/a.png",
            "https://[3fff::1]/a.png",
            "https://[5f00::1]/a.png",
            "https://[64:ff9b:1::1]/a.png",
            "https://[2001:2::1]/a.png",
            "https://cdn.example\\@127.0.0.1/a.png",
            "https://cdn.example/a b.png",
        ] {
            assert_eq!(both(looser_here), (true, false), "{looser_here}");
        }
    }

    #[test]
    fn one_line_collapses_white_space_drops_spoofing_characters_and_caps() {
        assert_eq!(
            compact_single_line(Some("  hi\n\nthere\u{202E}\u{200B}  you "), 240).as_deref(),
            Some("hi there you")
        );
        assert_eq!(compact_single_line(Some(" \u{200B}\u{2060} "), 240), None);
        assert_eq!(compact_single_line(None, 240), None);
        assert_eq!(
            compact_single_line(Some(&"a".repeat(300)), 240).map(|s| s.chars().count()),
            Some(240)
        );
    }

    #[test]
    fn names_are_capped_at_eighty_and_group_names_at_a_hundred() {
        let long = "n".repeat(150);
        assert_eq!(display_name(Some(&long)).unwrap().len(), 80);
        assert_eq!(group_name(Some(&long)).unwrap().len(), 100);
    }

    #[test]
    fn reactions_keep_joined_emoji_and_are_capped_at_eight() {
        assert_eq!(reaction_emoji(" 👍🏽\u{202E} "), "👍🏽");
        assert_eq!(
            reaction_emoji("👨\u{200D}👩\u{200D}👧"),
            "👨\u{200D}👩\u{200D}👧"
        );
        assert_eq!(reaction_emoji("abcdefghijk"), "abcdefgh");
    }

    #[test]
    fn only_public_https_pictures_are_kept() {
        assert_eq!(
            image_url(Some(" https://example.com/a.png ")).as_deref(),
            Some("https://example.com/a.png")
        );
        for bad in [
            "http://example.com/a.png",
            "https://localhost/a.png",
            "https://127.0.0.1/a.png",
            "https://10.0.0.1/a.png",
            "https://192.168.1.1/a.png",
            "https://100.64.0.1/a.png",
            "https://[::1]/a.png",
            "https://[fd00::1]/a.png",
            "https://[::ffff:10.0.0.1]/a.png",
            "https://example.com:8443/a.png",
            "https://user:pw@example.com/a.png",
            "data:image/png;base64,AAAA",
            "javascript:alert(1)",
        ] {
            assert_eq!(image_url(Some(bad)), None, "{bad}");
        }
        assert_eq!(
            image_url(Some(&format!("https://e.com/{}", "a".repeat(2100)))),
            None
        );
    }

    #[test]
    fn a_person_is_named_by_name_then_short_npub_then_someone_and_never_by_hex() {
        let hex = "79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798";
        assert_eq!(
            person_name(hex, Some(" Alice ")),
            PersonName::Name("Alice".into())
        );
        let PersonName::Npub(short) = person_name(hex, Some(hex)) else {
            panic!("a name that is a key is not a name");
        };
        assert!(short.starts_with("npub1") && short.contains('…'));
        assert_eq!(short.chars().count(), 8 + 1 + 6);
        assert_eq!(person_name("nothex", None), PersonName::Someone);
        assert_eq!(person_name("", Some("\u{200B}")), PersonName::Someone);
    }

    #[test]
    fn giphy_envelopes_are_recognised_by_their_first_line() {
        assert!(is_giphy_envelope(
            "https://media.giphy.com/media/x/giphy.gif\nvia GIPHY"
        ));
        assert!(is_giphy_envelope("https://media2.giphy.com/media/x"));
        assert!(is_giphy_envelope("https://i.giphy.com/x.webp"));
        assert!(!is_giphy_envelope("https://giphy.com/x.gif"));
        assert!(!is_giphy_envelope("https://media.giphy.com:8443/x.gif"));
        assert!(!is_giphy_envelope("look https://media.giphy.com/x.gif"));
        assert!(!is_giphy_envelope("hello"));
    }

    #[test]
    fn timestamp_tokens_become_times_except_escaped_or_in_code() {
        assert_eq!(
            replacing_timestamp_tokens("at <t:0> and <t:86400:R>"),
            "at 1970-01-01 00:00 UTC and 1970-01-02 00:00 UTC"
        );
        assert_eq!(
            replacing_timestamp_tokens("`<t:0>` \\<t:0> <t:0:x> <t:>"),
            "`<t:0>` \\<t:0> <t:0:x> <t:>"
        );
        assert_eq!(
            replacing_timestamp_tokens("<t:1798761600:d>"),
            "2027-01-01 00:00 UTC"
        );
        assert_eq!(
            replacing_timestamp_tokens("<t:-99999999999999:t>"),
            "<t:-99999999999999:t>"
        );
        let many = "<t:0>".repeat(40);
        assert_eq!(
            replacing_timestamp_tokens(&many).matches("<t:0>").count(),
            40 - MAX_TIMESTAMP_REPLACEMENTS
        );
    }
}
