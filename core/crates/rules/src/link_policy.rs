// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Core/MessageLinkPolicy.swift, Shared/DeepLink.swift,
// Shared/NostrProfileReference.swift, Conversation/MessageBubble.swift (MessageExternalLinkConfirmation),
// Conversation/MarkdownMessageModel.swift (allowedLinkURL), Conversation/MessageLinkTarget.swift and
// whitenoise-android/.../core/ChatLink.kt
//! What a link in a message may be, what it does, and what a person is shown of it before it opens. The page draws a
//! link and asks; it decides nothing about one.

use nostr::prelude::{FromBech32, Nip19Profile, PublicKey, ToBech32};
use serde::Serialize;
use specta::Type;
use url::Url;

use pc_wire::redact;

use crate::{
    markdown::MarkdownLinkDestinationKind,
    punycode::decode_label,
    shown_text::{
        SCALAR_BUDGET, address_line, elided, grapheme_prefix, grapheme_suffix, scalar_prefix,
        text_run,
    },
};

/// What opens outside the app, after asking.
const EXTERNAL: [&str; 4] = ["http", "https", "mailto", "tel"];
/// Links other Marmot apps make.
const INTEROP: [&str; 4] = [
    "marmot",
    "marmot-staging",
    "whitenoise",
    "whitenoise-staging",
];
const MAX_URL_LENGTH: usize = 2048;
const MAX_REFERENCE_LENGTH: usize = 4096;
/// How much of a link is shown where it is named.
const MAX_DISPLAY: usize = 64;
/// How much of a host and of an address is shown before it opens.
const MAX_HOST: usize = 96;
const MAX_SHOWN_URL: usize = 180;

/// A link of a message: where it leads, what pressing it does, and what it is called where links are listed.
#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct LinkTarget {
    /// The address, as copying the link gives it.
    pub url: String,
    pub action: LinkAction,
    /// Its host with path and query, the middle left out when it is long.
    pub display: String,
}
redact!(LinkTarget);

#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum LinkAction {
    OpenProfile {
        npub: String,
    },
    OpenChat {
        group_id_hex: String,
    },
    /// Leaves the app: the person is asked first, and shown where it leads.
    ConfirmExternal {
        /// None for an address without a host, as of mail.
        host: Option<LinkHost>,
        /// The address, the middle left out when it is long.
        shown_url: String,
    },
    /// Leads nowhere the app goes: it is drawn as text.
    Blocked,
}
redact!(LinkAction);

/// The host a link leads to, as a person is told it.
#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum LinkHost {
    Plain {
        host: String,
    },
    /// In letters of another script, which can look like another host: said so.
    Idn {
        shown: String,
    },
    /// The same, and what is shown is not what the address has: both are said.
    IdnRaw {
        shown: String,
        raw: String,
    },
}
redact!(LinkHost);

/// What a destination in a message is as an address; None when it may not be a link.
pub fn allowed_link(
    raw: &str,
    classification: Option<MarkdownLinkDestinationKind>,
) -> Option<String> {
    use MarkdownLinkDestinationKind::{Dangerous, Sensitive};
    if matches!(classification, Some(Dangerous | Sensitive)) {
        return None;
    }
    // Cut off it would lead somewhere else.
    let (bounded, cut) = scalar_prefix(raw, MAX_URL_LENGTH * SCALAR_BUDGET);
    if cut {
        return None;
    }
    let url = Url::parse(text_run(bounded).trim()).ok()?;
    let scheme = url.scheme();
    let allowed = EXTERNAL.contains(&scheme) || INTEROP.contains(&scheme) || scheme == "nostr";
    allowed.then(|| url.into())
}

/// The link of an address that `allowed_link` let through, or of one the core made itself.
pub fn link_target(url: &str) -> LinkTarget {
    LinkTarget {
        url: url.to_owned(),
        action: link_action(url),
        display: link_display(url),
    }
}

pub fn link_action(raw: &str) -> LinkAction {
    let Ok(url) = Url::parse(raw) else {
        return LinkAction::Blocked;
    };
    let scheme = url.scheme();
    if EXTERNAL.contains(&scheme) {
        return LinkAction::ConfirmExternal {
            host: link_host(url.host_str().unwrap_or_default()),
            shown_url: elided(&text_run(raw), MAX_SHOWN_URL),
        };
    }
    if scheme == "nostr"
        && let Some(npub) = profile_npub(url.path())
    {
        return LinkAction::OpenProfile { npub };
    }
    if INTEROP.contains(&scheme) {
        app_link(&url)
    } else {
        LinkAction::Blocked
    }
}

fn app_link(url: &Url) -> LinkAction {
    let host = url.host_str().unwrap_or_default();
    let parts: Vec<&str> = url
        .path()
        .split('/')
        .filter(|part| !part.is_empty())
        .collect();
    let first = parts.first().copied().unwrap_or_default();
    if host.eq_ignore_ascii_case("chat") {
        let id = first.to_ascii_lowercase();
        let plain = url.username().is_empty()
            && url.password().is_none_or(str::is_empty)
            && url.port().is_none();
        return if plain && parts.len() == 1 && is_group_id(&id) {
            LinkAction::OpenChat { group_id_hex: id }
        } else {
            LinkAction::Blocked
        };
    }
    // `marmot://<npub>` as well.
    let named = host
        .eq_ignore_ascii_case("profile")
        .then(|| profile_npub(first))
        .flatten();
    named
        .or_else(|| profile_npub(host))
        .map_or(LinkAction::Blocked, |npub| LinkAction::OpenProfile { npub })
}

/// MDK takes group ids of up to 255 bytes; those it makes have 16.
fn is_group_id(id: &str) -> bool {
    let hex = id
        .bytes()
        .all(|byte| matches!(byte, b'0'..=b'9' | b'a'..=b'f'));
    hex && id.len().is_multiple_of(2) && (2..=510).contains(&id.len())
}

/// The `npub` of whom a reference names: hex, an `npub` or an `nprofile`. Relays it names are left out: nobody chose
/// them. A wrong checksum names nobody.
pub fn profile_npub(reference: &str) -> Option<String> {
    let text = reference.trim();
    if text.len() > MAX_REFERENCE_LENGTH {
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

/// What copying a link is called: its host with path and query as they read, the middle left out of a long one.
pub fn link_display(raw: &str) -> String {
    let named = Url::parse(raw).ok().and_then(|url| {
        let host = url.host_str().filter(|host| !host.is_empty())?;
        let path = match url.path() {
            "/" => String::new(),
            path => decoded(path),
        };
        let query = url
            .query()
            .filter(|query| !query.is_empty())
            .map_or_else(String::new, |query| format!("?{}", decoded(query)));
        Some(format!("{host}{path}{query}"))
    });
    let text = text_run(named.as_deref().unwrap_or(raw));
    if !grapheme_prefix(&text, MAX_DISPLAY).cut {
        return text;
    }
    let start = (MAX_DISPLAY - 1) / 2;
    format!(
        "{}…{}",
        grapheme_prefix(&text, start).text,
        grapheme_suffix(&text, MAX_DISPLAY - 1 - start)
    )
}

/// Percent-encoded text as it reads. As it was written when it is not well formed.
fn decoded(text: &str) -> String {
    let mut bytes = Vec::with_capacity(text.len());
    let mut rest = text.as_bytes();
    while let [first, tail @ ..] = rest {
        if *first != b'%' {
            bytes.push(*first);
            rest = tail;
            continue;
        }
        let [high, low, after @ ..] = tail else {
            return text.to_owned();
        };
        let (Some(high), Some(low)) = (hex_digit(*high), hex_digit(*low)) else {
            return text.to_owned();
        };
        bytes.push(high << 4 | low);
        rest = after;
    }
    String::from_utf8(bytes).unwrap_or_else(|_| text.to_owned())
}

fn hex_digit(byte: u8) -> Option<u8> {
    char::from(byte)
        .to_digit(16)
        .and_then(|digit| u8::try_from(digit).ok())
}

/// The host as a person is told it before the link opens, with what it reads as when it is in another script.
fn link_host(raw: &str) -> Option<LinkHost> {
    let host = text_run(raw);
    if host.is_empty() {
        return None;
    }
    // It is not shown whole, so it is not decoded either.
    if host.encode_utf16().count() > MAX_HOST {
        return Some(LinkHost::Plain {
            host: elided(&host, MAX_HOST),
        });
    }
    let encoded = |label: &str| label.starts_with("xn--") || !label.is_ascii();
    if !host.split('.').any(encoded) {
        return Some(LinkHost::Plain { host });
    }
    let labels: Vec<String> = host
        .split('.')
        .map(|label| {
            label
                .strip_prefix("xn--")
                .and_then(decode_label)
                .unwrap_or_else(|| label.to_owned())
        })
        .collect();
    // The decoded text is made safe once more: it can hide what the encoded one did not.
    let read = address_line(&labels.join(".")).unwrap_or_else(|| host.clone());
    let shown = elided(&read, MAX_HOST);
    Some(if shown.to_lowercase() == host.to_lowercase() {
        LinkHost::Idn { shown }
    } else {
        LinkHost::IdnRaw { shown, raw: host }
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    const NPUB: &str = "npub10elfcs4fr0l0r8af98jlmgdh9c8tcxjvz9qkw038js35mp4dma8qzvjptg";
    const KEY: &str = "7e7e9c42a91bfef19fa929e5fda1b72e0ebc1a4c1141673e2794234d86addf4e";

    fn opens(npub: &str) -> LinkAction {
        LinkAction::OpenProfile {
            npub: npub.to_owned(),
        }
    }

    fn host_of(url: &str) -> Option<LinkHost> {
        match link_action(url) {
            LinkAction::ConfirmExternal { host, .. } => host,
            _ => panic!("{url} is not asked about"),
        }
    }

    fn plain(host: &str) -> Option<LinkHost> {
        Some(LinkHost::Plain {
            host: host.to_owned(),
        })
    }

    #[test]
    fn public_keys_are_read_with_their_checksum() {
        assert_eq!(profile_npub(NPUB).as_deref(), Some(NPUB));
        assert_eq!(profile_npub(&NPUB.to_uppercase()).as_deref(), Some(NPUB));
        assert_eq!(profile_npub(KEY).as_deref(), Some(NPUB));
        assert_eq!(profile_npub(&KEY.to_uppercase()).as_deref(), Some(NPUB));
        assert_eq!(profile_npub(&format!(" {NPUB}\n")).as_deref(), Some(NPUB));
        let mixed = format!("{}{}", &NPUB[..20], NPUB[20..].to_uppercase());
        for nobody in [
            format!("npub1{}", "q".repeat(58)),
            format!("note1{}", "q".repeat(58)),
            "npub1ü".to_owned(),
            mixed,
            String::new(),
        ] {
            assert_eq!(profile_npub(&nobody), None, "{nobody}");
        }
    }

    #[test]
    fn an_nprofile_s_key_comes_without_the_relays_it_names() {
        let nprofile = "nprofile1qqsrhuxx8l9ex335q7he0f09aej04zpazpl0ne2cgukyawd24mayt8gpp4mhxue69uhhytnc9e3k7mgpz4mhxue69uhkg6nzv9ejuumpv34kytnrdaksjlyr9p";
        let key = "3bf0c63fcb93463407af97a5e5ee64fa883d107ef9e558472c4eb9aaaefa459d";
        assert_eq!(profile_npub(nprofile), profile_npub(key));
        assert!(profile_npub(nprofile).is_some());
    }

    #[test]
    fn a_link_leads_inside_the_app_for_people_and_chats() {
        for address in [
            format!("marmot://profile/{NPUB}"),
            format!("marmot-staging://profile/{NPUB}"),
            format!("marmot://{NPUB}"),
            format!("nostr:{NPUB}"),
        ] {
            assert_eq!(link_action(&address), opens(NPUB), "{address}");
        }
        let short = "ab".repeat(16);
        let chat = |id: &str| LinkAction::OpenChat {
            group_id_hex: id.to_owned(),
        };
        assert_eq!(link_action(&format!("marmot://chat/{short}")), chat(&short));
        let long = "AB".repeat(32);
        assert_eq!(
            link_action(&format!("marmot://chat/{long}")),
            chat(&long.to_lowercase())
        );
    }

    #[test]
    fn a_link_is_asked_about_outside_the_app() {
        for url in [
            "https://example.com/a?b=c",
            "http://example.com/",
            "mailto:a@b.com",
            "tel:+15551234567",
        ] {
            let LinkAction::ConfirmExternal { shown_url, .. } = link_action(url) else {
                panic!("{url} is not asked about");
            };
            assert_eq!(shown_url, url);
        }
    }

    #[test]
    fn a_link_leads_nowhere_for_the_rest() {
        let bad_key = format!("nostr:npub1{}", "q".repeat(58));
        let note = format!("nostr:note1{}", "q".repeat(58));
        for url in [
            "marmot://chat/abc",
            "marmot://chat/abcd/ef",
            "marmot://user@chat/abcd",
            "marmot://chat:8080/abcd",
            "marmot://unknown/route",
            &bad_key,
            &note,
            "javascript:alert(1)",
            "file:///etc/passwd",
            "data:text/html,x",
            "ftp://h/x",
            "ssh://h",
            "x",
        ] {
            assert_eq!(link_action(url), LinkAction::Blocked, "{url}");
        }
    }

    #[test]
    fn a_destination_is_a_link_when_it_may_be_opened() {
        let web = Some(MarkdownLinkDestinationKind::Web);
        assert_eq!(
            allowed_link(" https://example.com/x\u{202e} ", web).as_deref(),
            Some("https://example.com/x")
        );
        assert_eq!(
            allowed_link("HTTPS://Example.com", None).as_deref(),
            Some("https://example.com/")
        );
        for dest in [
            "javascript:alert(1)",
            "data:text/html,<b>x</b>",
            "file:///etc/passwd",
            "ftp://host/x",
            "/a",
            "",
        ] {
            assert_eq!(allowed_link(dest, web), None, "{dest}");
        }
        for kind in [
            MarkdownLinkDestinationKind::Dangerous,
            MarkdownLinkDestinationKind::Sensitive,
        ] {
            assert_eq!(allowed_link("https://example.com", Some(kind)), None);
        }
    }

    #[test]
    fn a_destination_is_whole_or_no_link_when_it_is_too_long() {
        let address = |length: usize| format!("{:a<length$}", "https://example.com/");
        for length in [2048, 2049, 3000, 16_384] {
            assert_eq!(
                allowed_link(&address(length), None),
                Some(address(length)),
                "{length}"
            );
        }
        assert_eq!(allowed_link(&address(16_385), None), None);
    }

    #[test]
    fn a_link_is_called_by_its_host_path_and_query_as_they_read() {
        assert_eq!(link_display("https://a.example/"), "a.example");
        assert_eq!(link_display("http://a.example/"), "a.example");
        assert_eq!(
            link_display("https://b.example/a%20b?q=%C3%A6"),
            "b.example/a b?q=æ"
        );
        assert_eq!(link_display("mailto:a@b.com"), "mailto:a@b.com");
        // Not well formed: as it was written.
        assert_eq!(link_display("https://b.example/%zz"), "b.example/%zz");
        assert_eq!(link_display("https://b.example/%e2%80"), "b.example/%e2%80");
        assert_eq!(link_display("https://b.example/%+f"), "b.example/%+f");
    }

    #[test]
    fn a_long_link_is_called_by_its_ends_made_safe() {
        let long = format!("https://a.example/{}/end%E2%80%AE", "b".repeat(80));
        assert_eq!(
            link_display(&long),
            format!("a.example/{}…{}/end", "b".repeat(21), "b".repeat(28))
        );
    }

    #[test]
    fn before_a_link_opens_its_host_and_address_are_shown_of_a_long_one_the_ends() {
        let run = "a".repeat(260);
        let long = format!("https://example.com/{run}?token={run}");
        let LinkAction::ConfirmExternal { host, shown_url } = link_action(&long) else {
            panic!("asked about");
        };
        assert_eq!(host, plain("example.com"));
        assert_eq!(shown_url.chars().count(), 180);
        assert!(shown_url.contains('…'));
        assert_eq!(host_of("mailto:a@b.com"), None);
    }

    #[test]
    fn a_host_in_another_script_is_said_with_what_the_address_has() {
        assert_eq!(
            host_of("https://xn--bcher-kva.example/path"),
            Some(LinkHost::IdnRaw {
                shown: "bücher.example".to_owned(),
                raw: "xn--bcher-kva.example".to_owned(),
            })
        );
        assert_eq!(
            host_of("https://example.com/xn--bcher-kva"),
            plain("example.com")
        );
    }

    #[test]
    fn a_host_that_is_no_valid_name_is_no_link() {
        // A letter nobody sees between "pay" and "pal", and a label that decodes to nothing. A web view's own reading of
        // an address took some of these and refused others; here none is a link.
        for url in [
            "https://xn--paypal-dm0c.example/path",
            "https://xn--hz767205604493046e.example/path",
        ] {
            assert_eq!(allowed_link(url, None), None, "{url}");
            assert_eq!(link_action(url), LinkAction::Blocked, "{url}");
        }
    }

    #[test]
    fn a_decoded_host_is_made_safe_and_a_bad_label_stays_as_it_is() {
        assert_eq!(
            link_host("xn--paypal-dm0c.example"),
            Some(LinkHost::IdnRaw {
                shown: "paypal.example".to_owned(),
                raw: "xn--paypal-dm0c.example".to_owned(),
            })
        );
        let overflow = "xn--hz767205604493046e.example";
        assert_eq!(
            link_host(overflow),
            Some(LinkHost::Idn {
                shown: overflow.to_owned(),
            })
        );
        // A host too long to show whole is not decoded either: its ends are shown.
        let long = format!("xn--{}.example", "a".repeat(7900));
        let Some(LinkHost::Plain { host }) = link_host(&long) else {
            panic!("shown as it is, cut");
        };
        assert_eq!(host.chars().count(), 96);
        assert!(host.starts_with("xn--aaa") && host.ends_with("aaa.example"));
    }

    #[test]
    fn a_link_has_its_address_its_action_and_its_name() {
        let link = link_target("https://example.com/a");
        assert_eq!(link.url, "https://example.com/a");
        assert_eq!(link.display, "example.com/a");
        assert!(matches!(link.action, LinkAction::ConfirmExternal { .. }));
    }
}
