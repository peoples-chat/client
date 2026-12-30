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
#[derive(Clone, Debug, PartialEq)]
pub enum Shared {
    Location(Coordinates),
    /// The person, as their account id in hex.
    Contact(String),
}

/// Where a shared location is, in degrees.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Coordinates {
    pub latitude: f64,
    pub longitude: f64,
}

impl Coordinates {
    /// Always a dot and six decimals: a locale's comma would break a link.
    pub fn text(value: f64) -> String {
        format!("{value:.6}")
    }
}

/// Longer texts are not read as a location.
const MAX_LOCATION_LENGTH: usize = 2048;

/// What `text` shares, or None for any other message.
pub fn shared(text: &str) -> Option<Shared> {
    if let Some(at) = location(text) {
        return Some(Shared::Location(at));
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

fn in_range(latitude: &str, longitude: &str) -> Option<Coordinates> {
    if !is_decimal(latitude) || !is_decimal(longitude) {
        return None;
    }
    let (latitude, longitude) = (
        latitude.parse::<f64>().ok()?,
        longitude.parse::<f64>().ok()?,
    );
    (latitude.is_finite()
        && longitude.is_finite()
        && latitude.abs() <= 90.0
        && longitude.abs() <= 180.0)
        .then_some(Coordinates {
            latitude,
            longitude,
        })
}

/// `lat,lng`, exactly two parts.
fn pair(value: &str) -> Option<Coordinates> {
    let parts: Vec<&str> = value.split(',').collect();
    if parts.len() == 2 {
        in_range(parts[0], parts[1])
    } else {
        None
    }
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
fn ios_location(text: &str) -> Option<Coordinates> {
    if !starts_with_ignoring_case(text, "https://") {
        return None;
    }
    let url = Url::parse(text).ok()?;
    if !url.username().is_empty() || url.password().is_some() || url.port().is_some() {
        return None;
    }
    match url.host_str().map(str::to_ascii_lowercase).as_deref() {
        Some("www.google.com") => {
            if !matches!(url.path(), "/maps/search/" | "/maps/search")
                || unique(&url, "api").as_deref() != Some("1")
            {
                return None;
            }
            pair(&unique(&url, "query")?)
        }
        Some("maps.apple.com") if matches!(url.path(), "/" | "") => pair(&unique(&url, "ll")?),
        _ => None,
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
fn android_location(text: &str) -> Option<Coordinates> {
    let mut rest = text;
    if starts_with_ignoring_case(rest, "location:") {
        rest = rest["location:".len()..].trim_start();
    }
    if !starts_with_ignoring_case(rest, "https://maps.google.com/") {
        return None;
    }
    rest = &rest["https://maps.google.com/".len()..];
    if starts_with_ignoring_case(rest, "maps") {
        rest = &rest["maps".len()..];
    }
    if !starts_with_ignoring_case(rest, "?q=") {
        return None;
    }
    let (latitude, rest) = android_number(&rest[3..])?;
    let rest = if let Some(rest) = rest.strip_prefix(',') {
        rest
    } else if starts_with_ignoring_case(rest, "%2c") {
        &rest[3..]
    } else {
        return None;
    };
    match android_number(rest) {
        Some((longitude, "")) => in_range(latitude, longitude),
        _ => None,
    }
}

/// Where the whole message is a location, or None.
pub fn location(text: &str) -> Option<Coordinates> {
    let trimmed = text.trim();
    // Counted in UTF-16 units, as White Noise counts them.
    if trimmed.is_empty() || trimmed.encode_utf16().count() > MAX_LOCATION_LENGTH {
        return None;
    }
    ios_location(trimmed).or_else(|| android_location(trimmed))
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

/// A GIF at GIPHY, as a message sends it: its address, and a line of credit.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct RemoteGif {
    pub url: String,
    /// Who made it.
    pub attribution: Option<String>,
}

impl RemoteGif {
    /// Films and WebP of old messages need GIPHY's search service to find the GIF, which needs a key.
    pub fn playable(&self) -> bool {
        Url::parse(&self.url).is_ok_and(|url| url.path().to_ascii_lowercase().ends_with(".gif"))
    }
}

/// The longest text a GIF message can be.
const MAX_GIF_TEXT: usize = 2_304;
const MAX_GIF_URL: usize = 2_048;
const MAX_ATTRIBUTION: usize = 80;
const CREDIT: &str = "via GIPHY";
const ATTRIBUTED: &str = "via GIPHY · ";

/// `media.giphy.com`, `i.giphy.com`, and `media` with a number.
fn is_giphy_media_host(host: &str) -> bool {
    let Some(label) = host.strip_suffix(".giphy.com") else {
        return false;
    };
    label == "i"
        || label
            .strip_prefix("media")
            .is_some_and(|digits| digits.bytes().all(|byte| byte.is_ascii_digit()))
}

fn gif_media_url(raw: &str) -> Option<Url> {
    if raw.len() > MAX_GIF_URL || raw.chars().any(char::is_whitespace) {
        return None;
    }
    let url = Url::parse(raw).ok()?;
    // A colon in the authority is a port, also an empty one.
    let authority = raw
        .get("https://".len()..)
        .and_then(|rest| rest.split(['/', '?', '#']).next())
        .unwrap_or_default();
    let plain = url.scheme() == "https"
        && url.username().is_empty()
        && url.password().is_none()
        && !authority.contains(':');
    (plain && url.host_str().is_some_and(is_giphy_media_host)).then_some(url)
}

/// The GIF a message is, when its text is exactly one: the address of a film, GIF or WebP at GIPHY's media hosts, and a
/// line that credits GIPHY and perhaps who made it.
pub fn remote_gif(text: &str) -> Option<RemoteGif> {
    if text.chars().nth(MAX_GIF_TEXT).is_some() {
        return None;
    }
    let mut lines = text.split('\n');
    let url = gif_media_url(lines.next().unwrap_or_default())?;
    let credit = lines.next()?;
    if lines.next().is_some() {
        return None;
    }
    let path = url.path().to_ascii_lowercase();
    if ![".mp4", ".gif", ".webp"]
        .iter()
        .any(|extension| path.ends_with(extension))
    {
        return None;
    }
    let attribution = if credit == CREDIT {
        None
    } else {
        let attribution = credit.strip_prefix(ATTRIBUTED)?;
        // What would have to be changed to be safe is not shown as a credit.
        if crate::text::single_line(Some(attribution), MAX_ATTRIBUTION).as_deref()
            != Some(attribution)
        {
            return None;
        }
        Some(attribution.to_owned())
    };
    Some(RemoteGif {
        url: url.to_string(),
        attribution,
    })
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
            assert!(matches!(shared(text), Some(Shared::Location(_))), "{text}");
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
    fn a_location_says_where_it_is() {
        let at = location("https://www.google.com/maps/search/?api=1&query=52.520008%2C13.404954")
            .unwrap();
        assert_eq!(
            (
                Coordinates::text(at.latitude),
                Coordinates::text(at.longitude)
            ),
            ("52.520008".into(), "13.404954".into())
        );
        let at = location("Location: https://maps.google.com/maps?q=-33.8,151.2").unwrap();
        assert_eq!(
            (
                Coordinates::text(at.latitude),
                Coordinates::text(at.longitude)
            ),
            ("-33.800000".into(), "151.200000".into())
        );
    }

    #[test]
    fn a_gif_is_its_address_and_a_credit_and_nothing_else() {
        assert_eq!(
            remote_gif("https://media.giphy.com/media/abc/giphy.gif\nvia GIPHY"),
            Some(RemoteGif {
                url: "https://media.giphy.com/media/abc/giphy.gif".into(),
                attribution: None
            })
        );
        let gif =
            remote_gif("https://media2.giphy.com/media/abc/giphy.MP4\nvia GIPHY · Ana").unwrap();
        assert_eq!(gif.attribution.as_deref(), Some("Ana"));
        assert!(!gif.playable());
        assert!(
            remote_gif("https://i.giphy.com/abc.gif\nvia GIPHY")
                .unwrap()
                .playable()
        );
        for text in [
            "https://media.giphy.com/media/abc/giphy.gif",
            "https://media.giphy.com/media/abc/giphy.gif\nvia GIPHY\nmore",
            "https://media.giphy.com/media/abc/giphy.gif\nvia somebody",
            "https://media.giphy.com/media/abc/giphy.gif\nvia GIPHY · two\u{200b}words",
            "https://media.giphy.com:443/media/abc/giphy.gif\nvia GIPHY",
            "https://media.giphy.com:/media/abc/giphy.gif\nvia GIPHY",
            "http://media.giphy.com/media/abc/giphy.gif\nvia GIPHY",
            "https://giphy.com/media/abc/giphy.gif\nvia GIPHY",
            "https://mediax.giphy.com/media/abc/giphy.gif\nvia GIPHY",
            "https://media.giphy.com/media/abc/giphy.png\nvia GIPHY",
            " https://media.giphy.com/media/abc/giphy.gif\nvia GIPHY",
        ] {
            assert_eq!(remote_gif(text), None, "{text}");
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
