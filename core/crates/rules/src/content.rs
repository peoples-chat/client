// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Conversation/SharedLocationPresentation.swift
// (SharedLocation.parse), whitenoise-android/app/src/main/java/dev/ipf/whitenoise/android/ui/conversation/share/
// LocationShare.kt (isBareLocationShare) and UserShare.kt (parseSharedUserFromText), as src/features/location/location.ts
// and src/features/conversation/contact/rules.ts read them.
//! A message that is nothing but a shared location or a shared person. A notification says what it is, not the maps link
//! or the key (design audit P3), as the chat list does.

use nostr::prelude::{FromBech32, PublicKey};
use url::Url;

/// What a message shares.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Shared {
    Location,
    /// The person, as their account id in hex.
    Contact(String),
}

/// Longer texts are not read as a location.
const MAX_LOCATION_LENGTH: usize = 2048;

/// What `text` shares, or None for any other message.
pub fn shared(text: &str) -> Option<Shared> {
    if is_location(text) {
        return Some(Shared::Location);
    }
    shared_contact(text).map(Shared::Contact)
}

/// A plain decimal, as Swift's `Double()` reads one: no hex, no blanks, no infinity.
fn is_decimal(text: &str) -> bool {
    let text = text.strip_prefix(['+', '-']).unwrap_or(text);
    let (mantissa, exponent) = match text.find(['e', 'E']) {
        Some(at) => (&text[..at], Some(&text[at + 1..])),
        None => (text, None),
    };
    let digits = |part: &str| part.bytes().all(|byte| byte.is_ascii_digit());
    let mantissa_ok = match mantissa.split_once('.') {
        Some((whole, fraction)) => {
            digits(whole) && digits(fraction) && !(whole.is_empty() && fraction.is_empty())
        }
        None => !mantissa.is_empty() && digits(mantissa),
    };
    let exponent_ok = exponent.is_none_or(|exponent| {
        let exponent = exponent.strip_prefix(['+', '-']).unwrap_or(exponent);
        !exponent.is_empty() && digits(exponent)
    });
    mantissa_ok && exponent_ok
}

fn in_range(latitude: &str, longitude: &str) -> bool {
    if !is_decimal(latitude) || !is_decimal(longitude) {
        return false;
    }
    match (latitude.parse::<f64>(), longitude.parse::<f64>()) {
        (Ok(latitude), Ok(longitude)) => {
            latitude.is_finite()
                && longitude.is_finite()
                && latitude.abs() <= 90.0
                && longitude.abs() <= 180.0
        }
        _ => false,
    }
}

/// `lat,lng`, exactly two parts.
fn is_pair(value: &str) -> bool {
    let parts: Vec<&str> = value.split(',').collect();
    parts.len() == 2 && in_range(parts[0], parts[1])
}

/// The one value of `name` in the query; a repeated or missing one is none.
fn unique(url: &Url, name: &str) -> Option<String> {
    let mut values = url
        .query_pairs()
        .filter(|(key, _)| key == name)
        .map(|(_, value)| value.into_owned());
    let first = values.next()?;
    values.next().is_none().then_some(first)
}

fn starts_with_ignoring_case(text: &str, prefix: &str) -> bool {
    text.get(..prefix.len())
        .is_some_and(|head| head.eq_ignore_ascii_case(prefix))
}

/// iOS's two forms: a Google Maps search link with `api=1`, or an Apple Maps link with `ll`.
fn is_ios_location(text: &str) -> bool {
    if !starts_with_ignoring_case(text, "https://") {
        return false;
    }
    let Ok(url) = Url::parse(text) else {
        return false;
    };
    if !url.username().is_empty() || url.password().is_some() || url.port().is_some() {
        return false;
    }
    match url.host_str().map(str::to_ascii_lowercase).as_deref() {
        Some("www.google.com") => {
            matches!(url.path(), "/maps/search/" | "/maps/search")
                && unique(&url, "api").as_deref() == Some("1")
                && unique(&url, "query").is_some_and(|query| is_pair(&query))
        }
        Some("maps.apple.com") => {
            matches!(url.path(), "/" | "") && unique(&url, "ll").is_some_and(|ll| is_pair(&ll))
        }
        _ => false,
    }
}

/// `-?\d+(\.\d+)?` at the start of `text`, and what follows it.
fn android_number(text: &str) -> Option<(&str, &str)> {
    let unsigned = text.strip_prefix('-').unwrap_or(text);
    let sign = text.len() - unsigned.len();
    let whole = unsigned.bytes().take_while(u8::is_ascii_digit).count();
    if whole == 0 {
        return None;
    }
    let mut end = sign + whole;
    if let Some(fraction) = text[end..].strip_prefix('.') {
        let digits = fraction.bytes().take_while(u8::is_ascii_digit).count();
        if digits > 0 {
            end += 1 + digits;
        }
    }
    Some((&text[..end], &text[end..]))
}

/// Android's form: `Location: https://maps.google.com/maps?q=lat,lng`, the prefix optional.
fn is_android_location(text: &str) -> bool {
    let mut rest = text;
    if starts_with_ignoring_case(rest, "location:") {
        rest = rest["location:".len()..].trim_start();
    }
    if !starts_with_ignoring_case(rest, "https://maps.google.com/") {
        return false;
    }
    rest = &rest["https://maps.google.com/".len()..];
    if starts_with_ignoring_case(rest, "maps") {
        rest = &rest["maps".len()..];
    }
    if !starts_with_ignoring_case(rest, "?q=") {
        return false;
    }
    let Some((latitude, rest)) = android_number(&rest[3..]) else {
        return false;
    };
    let rest = if let Some(rest) = rest.strip_prefix(',') {
        rest
    } else if starts_with_ignoring_case(rest, "%2c") {
        &rest[3..]
    } else {
        return false;
    };
    match android_number(rest) {
        Some((longitude, "")) => in_range(latitude, longitude),
        _ => false,
    }
}

/// Whether the whole message is a location.
pub fn is_location(text: &str) -> bool {
    let trimmed = text.trim();
    // The front end counts UTF-16 units.
    if trimmed.is_empty() || trimmed.encode_utf16().count() > MAX_LOCATION_LENGTH {
        return false;
    }
    is_ios_location(trimmed) || is_android_location(trimmed)
}

/// The account id a message shares, when its whole text is one `npub1…` or `nostr:npub1…` on one line.
pub fn shared_contact(text: &str) -> Option<String> {
    let mut lines = text
        .split("\r\n")
        .flat_map(|line| line.split(['\r', '\n']))
        .map(str::trim)
        .filter(|line| !line.is_empty());
    let line = lines.next()?;
    if lines.next().is_some() {
        return None;
    }
    let reference = if starts_with_ignoring_case(line, "nostr:") {
        &line["nostr:".len()..]
    } else {
        line
    };
    if !starts_with_ignoring_case(reference, "npub1") {
        return None;
    }
    PublicKey::from_bech32(&reference.to_ascii_lowercase())
        .ok()
        .map(|key| key.to_hex())
}

#[cfg(test)]
mod tests {
    use nostr::prelude::ToBech32;

    use super::*;

    const HEX: &str = "3bf0c63fcb93463407af97a5e5ee64fa883d107ef9e558472c4eb9aaaefa459d";

    fn npub() -> String {
        PublicKey::from_hex(HEX).unwrap().to_bech32().unwrap()
    }

    #[test]
    fn the_links_white_noise_sends_are_locations() {
        for text in [
            "https://www.google.com/maps/search/?api=1&query=52.520008%2C13.404954",
            "https://maps.apple.com/?ll=52.520008,13.404954",
            "Location: https://maps.google.com/maps?q=52.520008,13.404954",
            "  https://maps.google.com/?q=-33.8%2C151.2  ",
        ] {
            assert_eq!(shared(text), Some(Shared::Location), "{text}");
        }
    }

    #[test]
    fn a_link_among_words_or_out_of_range_is_text() {
        for text in [
            "Meet me here: https://maps.google.com/maps?q=52.5,13.4",
            "https://www.google.com/maps/search/?api=1&query=91%2C13.4",
            "https://www.google.com/maps/search/?query=52.5%2C13.4",
            "https://www.google.com/maps/search/?api=1&query=0x1%2C13.4",
            "https://maps.apple.com/?ll=52.5,13.4&ll=1,2",
            "http://maps.apple.com/?ll=52.5,13.4",
            "https://maps.google.com/maps?q=52.5,13.4 now",
            "",
        ] {
            assert_eq!(shared(text), None, "{text}");
        }
    }

    #[test]
    fn a_reference_alone_is_a_contact() {
        let npub = npub();
        for text in [
            npub.clone(),
            format!("nostr:{npub}"),
            format!("\n  NOSTR:{}  \r\n", npub.to_uppercase()),
        ] {
            assert_eq!(
                shared(&text),
                Some(Shared::Contact(HEX.to_owned())),
                "{text}"
            );
        }
    }

    #[test]
    fn a_reference_with_anything_else_is_text() {
        let npub = npub();
        for text in [
            format!("Say hi to nostr:{npub}"),
            format!("nostr:{npub}\nthis is Alice"),
            "npub1notakey".to_owned(),
            format!("nostr:{}", &npub[..npub.len() - 1]),
        ] {
            assert_eq!(shared(&text), None, "{text}");
        }
    }
}
