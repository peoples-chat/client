// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-linux/app/main.odin (the link in the arguments),
// whitenoise-mac/whitenoise-mac/Core/MarmotProfileLink.swift (inbound links are untrusted; one part after "profile"),
// whitenoise-android's core/ChatLink.kt, whitenoise-ios/Shared/DeepLink.swift and Shared/NostrProfileReference.swift
// (what a reference may be). The schemes and the web address are ours; White Noise has no invite links
// (docs/invite-protocol.md).
//! Links to people and chats, as the system, a QR code or a paste brings them: what one names (`parse_link`), and which
//! arguments of a launch are one. They are untrusted, and nothing else reads them.

use nostr::prelude::{FromBech32, Nip19Profile, PublicKey, ToBech32};

/// The schemes the app registers on a computer.
pub const SCHEMES: [&str; 2] = ["peopleschat", "marmot"];
/// Where the profile page is, for people without the app (docs/invite-links.md).
pub const WEB_HOST: &str = "on.peoples.chat";
/// Characters of an invite's token: 16 bytes in unpadded base64url (docs/invite-protocol.md, section 2).
pub const INVITE_TOKEN_LENGTH: usize = 22;
/// A longer text is no link of ours, and is not read.
const MAX_LENGTH: usize = 4096;

/// What a link names.
#[derive(Clone, PartialEq, Eq)]
pub enum AppLink {
    Profile {
        npub: String,
        /// The one-time invite of an `on.peoples.chat` link: its `#` part. A secret.
        token: Option<String>,
    },
    Chat {
        group_id_hex: String,
    },
    /// It names a chat, but none that can be. It never opens another one.
    MalformedChat,
}

/// Without the token.
impl std::fmt::Debug for AppLink {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Profile { npub, token } => formatter
                .debug_struct("Profile")
                .field("npub", npub)
                .field("invite", &token.is_some())
                .finish(),
            Self::Chat { group_id_hex } => formatter
                .debug_struct("Chat")
                .field("group_id_hex", group_id_hex)
                .finish(),
            Self::MalformedChat => formatter.write_str("MalformedChat"),
        }
    }
}

/// What a link or a scanned or pasted text names; None when it is nothing of ours.
pub fn parse_link(raw: &str) -> Option<AppLink> {
    if raw.len() > MAX_LENGTH {
        return None;
    }
    let text = raw.trim_matches(|letter: char| letter.is_whitespace() || letter == '\u{feff}');
    let Some((scheme, rest)) = text.split_once(':').filter(|(scheme, _)| is_scheme(scheme)) else {
        return profile(text);
    };
    let is = |name: &str| scheme.eq_ignore_ascii_case(name);
    if SCHEMES.iter().any(|ours| is(ours)) {
        app_link(rest)
    } else if is("nostr") {
        profile(rest)
    } else if is("https") {
        web_link(rest)
    } else {
        None
    }
}

/// Whether a `#` part is an invite's token: exactly 22 characters of `A`–`Z`, `a`–`z`, `0`–`9`, `-` and `_`.
pub fn is_invite_token(text: &str) -> bool {
    text.len() == INVITE_TOKEN_LENGTH
        && text
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'_')
}

/// The `npub` of whom a reference names: hex, an `npub` or an `nprofile`. Relays it names are left out: nobody chose
/// them. A wrong checksum names nobody.
pub fn profile_npub(reference: &str) -> Option<String> {
    let text = reference.trim();
    if text.len() > MAX_LENGTH {
        return None;
    }
    let lower = text.to_ascii_lowercase();
    let key = if lower.len() == 64 && lower.bytes().all(|byte| byte.is_ascii_hexdigit()) {
        PublicKey::from_hex(&lower).ok()?
    } else if text != lower && text != text.to_ascii_uppercase() {
        // In one case or the other, never in both.
        return None;
    } else if lower.starts_with("npub1") {
        PublicKey::from_bech32(&lower).ok()?
    } else if lower.starts_with("nprofile1") {
        Nip19Profile::from_bech32(&lower).ok()?.public_key
    } else {
        return None;
    };
    key.to_bech32().ok()
}

/// MDK takes group ids of up to 255 bytes; those it makes have 16. In lowercase.
pub fn is_group_id(id: &str) -> bool {
    let hex = id
        .bytes()
        .all(|byte| matches!(byte, b'0'..=b'9' | b'a'..=b'f'));
    hex && id.len().is_multiple_of(2) && (2..=510).contains(&id.len())
}

fn is_scheme(text: &str) -> bool {
    let mut letters = text.bytes();
    letters
        .next()
        .is_some_and(|first| first.is_ascii_alphabetic())
        && letters.all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'+' | b'.' | b'-'))
}

fn profile(reference: &str) -> Option<AppLink> {
    profile_npub(reference).map(|npub| AppLink::Profile { npub, token: None })
}

/// The parts of what follows a scheme, before `?` and `#`: `//host/path` or, without the slashes, `host/path`.
struct Route<'a> {
    /// The path's parts, the host first.
    parts: Vec<&'a str>,
    /// Whether the host stands alone. With somebody's name before it or a port after it, it could be read as another.
    plain: bool,
}

fn route(rest: &str) -> Route<'_> {
    let path = rest.split(['?', '#']).next().unwrap_or_default();
    let named = |part: &&str| !part.is_empty();
    let Some(path) = path.strip_prefix("//") else {
        return Route {
            parts: path.split('/').filter(named).collect(),
            plain: true,
        };
    };
    let (authority, more) = path.split_once('/').unwrap_or((path, ""));
    let host = authority
        .rsplit_once('@')
        .map_or(authority, |(_, host)| host);
    let host = match host.rsplit_once(':') {
        Some((name, port)) if port.bytes().all(|byte| byte.is_ascii_digit()) => name,
        _ => host,
    };
    Route {
        parts: [host]
            .into_iter()
            .chain(more.split('/'))
            .filter(named)
            .collect(),
        plain: host.len() == authority.len(),
    }
}

/// `marmot://profile/<reference>`, `marmot://<reference>` and `marmot://chat/<group id>`, and the same of our scheme.
fn app_link(rest: &str) -> Option<AppLink> {
    let Route { parts, plain } = route(rest);
    let (first, others) = parts.split_first()?;
    if first.eq_ignore_ascii_case("chat") {
        return Some(chat(others, plain));
    }
    if !plain {
        return None;
    }
    match others {
        // Exactly one part after it, as whitenoise-mac's MarmotProfileLink.swift asks.
        [reference] if first.eq_ignore_ascii_case("profile") => profile(reference),
        // `marmot://npub1…` is tolerated.
        [] if !first.eq_ignore_ascii_case("profile") => profile(first),
        _ => None,
    }
}

fn chat(parts: &[&str], plain: bool) -> AppLink {
    match parts {
        [id] if plain && is_group_id(&id.to_ascii_lowercase()) => AppLink::Chat {
            group_id_hex: id.to_ascii_lowercase(),
        },
        _ => AppLink::MalformedChat,
    }
}

/// `https://on.peoples.chat/npub1…` or `/nprofile1…`, and nothing else there. A `#` part that is a token is the
/// invite's; any other is ignored, and the link is the profile's.
fn web_link(rest: &str) -> Option<AppLink> {
    let Route { parts, plain } = route(rest);
    let [host, reference] = parts[..] else {
        return None;
    };
    let named = reference.to_ascii_lowercase();
    if !plain
        || !host.eq_ignore_ascii_case(WEB_HOST)
        || !(named.starts_with("npub1") || named.starts_with("nprofile1"))
    {
        return None;
    }
    let token = rest
        .split_once('#')
        .map(|(_, token)| token)
        .filter(|token| is_invite_token(token));
    Some(AppLink::Profile {
        npub: profile_npub(reference)?,
        token: token.map(str::to_owned),
    })
}

/// Whether `text` is a link of one of the app's schemes.
pub fn is_app_link(text: &str) -> bool {
    let text = text.trim();
    if text.len() > MAX_LENGTH {
        return false;
    }
    text.split_once(':')
        .is_some_and(|(scheme, _)| SCHEMES.iter().any(|ours| scheme.eq_ignore_ascii_case(ours)))
}

/// The link among a launch's arguments: the last one, as a newer link replaces an older one. The program's own path is
/// never one.
pub fn link_in_args<S: AsRef<str>>(args: &[S]) -> Option<String> {
    args.iter()
        .skip(1)
        .map(AsRef::as_ref)
        .rfind(|arg| is_app_link(arg))
        .map(|link| link.trim().to_owned())
}

#[cfg(test)]
#[path = "links_tests.rs"]
mod tests;
