// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-android's core/ChatLinkTest.kt and whitenoise-ios/whitenoise-iosTests/
// DeepLinkTests.swift. The schemes, the web address and the invite's token are ours.

use super::*;

// The test vectors of NIP-19.
const NPUB: &str = "npub10elfcs4fr0l0r8af98jlmgdh9c8tcxjvz9qkw038js35mp4dma8qzvjptg";
const HEX: &str = "7e7e9c42a91bfef19fa929e5fda1b72e0ebc1a4c1141673e2794234d86addf4e";
const NPROFILE: &str = "nprofile1qqsrhuxx8l9ex335q7he0f09aej04zpazpl0ne2cgukyawd24mayt8gpp4mhxue69uhhytnc9e3k7mgpz4mhxue69uhkg6nzv9ejuumpv34kytnrdaksjlyr9p";
const OF_NPROFILE: &str = "3bf0c63fcb93463407af97a5e5ee64fa883d107ef9e558472c4eb9aaaefa459d";
const NSEC: &str = "nsec1vl029mgpspedva04g90vltkh6fvh240zqtv9k0t9af8935ke9laqsnlfe5";
const GROUP: &str = "0123456789abcdef0123456789abcdef";
const TOKEN: &str = "Ab-_0123456789abcdefgh";

fn person(npub: &str) -> Option<AppLink> {
    Some(AppLink::Profile {
        npub: npub.to_owned(),
        token: None,
    })
}

fn invited(npub: &str, token: &str) -> Option<AppLink> {
    Some(AppLink::Profile {
        npub: npub.to_owned(),
        token: Some(token.to_owned()),
    })
}

fn chat(group_id_hex: &str) -> Option<AppLink> {
    Some(AppLink::Chat {
        group_id_hex: group_id_hex.to_owned(),
    })
}

#[test]
fn a_person_is_named_by_a_link_a_reference_or_a_key() {
    for link in [
        format!("https://on.peoples.chat/{NPUB}"),
        format!("https://on.peoples.chat/{NPUB}/"),
        format!("https://on.peoples.chat/{NPUB}?from=qr#top"),
        format!("HTTPS://ON.PEOPLES.CHAT/{NPUB}"),
        format!("peopleschat://profile/{NPUB}"),
        format!("peopleschat://{NPUB}"),
        format!("marmot://profile/{NPUB}"),
        format!("marmot://profile/{NPUB}?from=qr"),
        format!("marmot://profile/{HEX}"),
        format!("MARMOT://PROFILE/{NPUB}"),
        format!("marmot:profile/{NPUB}"),
        format!("marmot://{NPUB}"),
        format!("nostr:{NPUB}"),
        format!("NOSTR:{}", NPUB.to_uppercase()),
        NPUB.to_owned(),
        NPUB.to_uppercase(),
        HEX.to_uppercase(),
        format!("  {NPUB} \n"),
        format!("\u{feff}{NPUB}"),
    ] {
        assert_eq!(parse_link(&link), person(NPUB), "{link}");
    }
}

#[test]
fn the_relays_somebody_put_into_an_nprofile_are_left_out() {
    let named = profile_npub(OF_NPROFILE).expect("a key");
    for link in [
        NPROFILE.to_owned(),
        format!("nostr:{NPROFILE}"),
        format!("https://on.peoples.chat/{NPROFILE}"),
        format!("marmot://profile/{NPROFILE}"),
        format!("peopleschat://profile/{NPROFILE}"),
    ] {
        assert_eq!(parse_link(&link), person(&named), "{link}");
    }
}

// docs/invite-protocol.md, section 2: the `#` part is a token only when it is exactly 22 characters of base64url.
#[test]
fn a_web_link_carries_an_invite_s_token() {
    for link in [
        format!("https://on.peoples.chat/{NPUB}#{TOKEN}"),
        format!("https://on.peoples.chat/{NPUB}/?from=qr#{TOKEN}"),
        format!("https://on.peoples.chat/{NPUB}?from=qr#{TOKEN}"),
        format!(" https://on.peoples.chat/{NPUB}#{TOKEN}\n"),
    ] {
        assert_eq!(parse_link(&link), invited(NPUB, TOKEN), "{link}");
    }
    let named = profile_npub(OF_NPROFILE).expect("a key");
    assert_eq!(
        parse_link(&format!("https://on.peoples.chat/{NPROFILE}#{TOKEN}")),
        invited(&named, TOKEN)
    );
}

#[test]
fn a_link_is_the_profile_s_when_its_hash_part_is_no_token() {
    let short = &TOKEN[1..];
    for link in [
        format!("https://on.peoples.chat/{NPUB}#"),
        format!("https://on.peoples.chat/{NPUB}#{TOKEN}x"),
        format!("https://on.peoples.chat/{NPUB}#{short}"),
        format!("https://on.peoples.chat/{NPUB}#{short}="),
        format!("https://on.peoples.chat/{NPUB}#{short}+"),
        format!("https://on.peoples.chat/{NPUB}#{short}é"),
        format!("https://on.peoples.chat/{NPUB}##{TOKEN}"),
        format!("https://on.peoples.chat/{NPUB}#{TOKEN}#{TOKEN}"),
    ] {
        assert_eq!(parse_link(&link), person(NPUB), "{link}");
    }
}

// docs/invite-protocol.md, section 11.1: `#g.<token>` will name a group. An app of today opens the admin's profile.
#[test]
fn a_group_link_of_later_is_read_as_a_profile_link_today() {
    assert_eq!(
        parse_link(&format!("https://on.peoples.chat/{NPUB}#g.{TOKEN}")),
        person(NPUB)
    );
}

#[test]
fn an_invite_comes_only_on_the_web_link() {
    for link in [
        format!("peopleschat://profile/{NPUB}#{TOKEN}"),
        format!("marmot://profile/{NPUB}#{TOKEN}"),
        format!("marmot://{NPUB}#{TOKEN}"),
    ] {
        assert_eq!(parse_link(&link), person(NPUB), "{link}");
    }
    for link in [
        format!("nostr:{NPUB}#{TOKEN}"),
        format!("https://example.com/{NPUB}#{TOKEN}"),
    ] {
        assert_eq!(parse_link(&link), None, "{link}");
    }
}

#[test]
fn the_token_is_not_in_what_is_logged() {
    let link = parse_link(&format!("https://on.peoples.chat/{NPUB}#{TOKEN}")).expect("a link");
    assert!(!format!("{link:?}").contains(TOKEN));
}

#[test]
fn nothing_else_names_a_person() {
    let cut = &NPUB[..NPUB.len() - 1];
    for link in [
        String::new(),
        "not a link".to_owned(),
        format!("{cut}q"),
        format!("marmot://profile/{cut}"),
        "marmot://profile/".to_owned(),
        "marmot://profile".to_owned(),
        "marmot://".to_owned(),
        "marmot:".to_owned(),
        format!("marmot://profile/{NSEC}"),
        format!("nostr:{NSEC}"),
        "nostr:note1fntxtkcy9pjwucqwa9mddn7v03wwwsu9j330jj350nvhpky2tuaspk6nqc".to_owned(),
        format!("marmot://user@profile/{NPUB}"),
        format!("marmot://profile:80/{NPUB}"),
        format!("marmot://{NPUB}/more"),
        format!("marmot://profile/{NPUB}/anything"),
        format!("marmot://profile/{NPUB}/{NPUB}"),
        format!("peopleschat://profile/{NPUB}/more?from=qr"),
        format!("marmot:profile/{NPUB}/more"),
        format!("darkmatter://profile/{NPUB}"),
        format!("javascript:{NPUB}"),
        format!("http://on.peoples.chat/{NPUB}"),
        format!("https://on.peoples.chat/{HEX}"),
        format!("https://on.peoples.chat/profile/{NPUB}"),
        "https://on.peoples.chat/".to_owned(),
        format!("https://peoples.chat/{NPUB}"),
        format!("https://on.peoples.chat.example.com/{NPUB}"),
        format!("https://example.com/on.peoples.chat/{NPUB}"),
        format!("https://on.peoples.chat@example.com/{NPUB}"),
        format!("https://example.com@on.peoples.chat/{NPUB}"),
        format!("https://on.peoples.chat:8443/{NPUB}"),
        format!("https://on.peoples.chat/chat/{GROUP}"),
        format!(" {}{NPUB}", " ".repeat(4096)),
    ] {
        assert_eq!(parse_link(&link), None, "{link}");
    }
}

#[test]
fn a_chat_is_named_by_a_link_of_the_app_s_schemes() {
    for link in [
        format!("marmot://chat/{GROUP}"),
        format!("peopleschat://chat/{GROUP}"),
        format!("MARMOT://CHAT/{}", GROUP.to_uppercase()),
        format!("marmot:chat/{GROUP}"),
        format!("marmot://chat/{GROUP}?source=share"),
        format!("marmot://chat/{GROUP}#top"),
        format!("marmot://chat/{GROUP}/"),
        format!("  marmot://chat/{GROUP} \n"),
        format!("marmot:chat/{GROUP}?source=share"),
    ] {
        assert_eq!(parse_link(&link), chat(GROUP), "{link}");
    }
    // The longest group id MDK has.
    let longest = "ab".repeat(255);
    assert_eq!(
        parse_link(&format!("marmot://chat/{longest}")),
        chat(&longest)
    );
}

#[test]
fn a_link_that_names_a_chat_wrongly_never_opens_another_one() {
    for link in [
        "marmot://chat".to_owned(),
        "marmot://chat/".to_owned(),
        "marmot:chat".to_owned(),
        "marmot://chat/abc".to_owned(),
        format!("marmot://chat/zz{GROUP}"),
        format!("marmot://chat/{}", "ab".repeat(256)),
        format!("marmot://chat/{GROUP}/extra"),
        format!("marmot://chat/{GROUP}/{GROUP}"),
        format!("marmot://chat/0x{GROUP}"),
        "marmot://chat/%30%31".to_owned(),
        format!("marmot://chat/{GROUP} space"),
        format!("marmot://user@chat/{GROUP}"),
        format!("marmot://chat:80/{GROUP}"),
        "peopleschat:chat/not-hex".to_owned(),
    ] {
        assert_eq!(parse_link(&link), Some(AppLink::MalformedChat), "{link}");
    }
}

#[test]
fn nothing_else_names_a_chat() {
    for link in [
        format!("marmot://chats/{GROUP}"),
        format!("marmot://chatroom/{GROUP}"),
        format!("https://chat/{GROUP}"),
        format!("chat/{GROUP}"),
    ] {
        assert_eq!(parse_link(&link), None, "{link}");
    }
}

#[test]
fn public_keys_are_read_with_their_checksum() {
    assert_eq!(profile_npub(NPUB).as_deref(), Some(NPUB));
    assert_eq!(profile_npub(&NPUB.to_uppercase()).as_deref(), Some(NPUB));
    assert_eq!(profile_npub(HEX).as_deref(), Some(NPUB));
    assert_eq!(profile_npub(&HEX.to_uppercase()).as_deref(), Some(NPUB));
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
    assert_eq!(profile_npub(NPROFILE), profile_npub(OF_NPROFILE));
    assert!(profile_npub(NPROFILE).is_some());
}

#[test]
fn only_the_apps_schemes_are_links() {
    assert!(is_app_link("marmot://profile/npub1abc"));
    assert!(is_app_link("PeoplesChat://chat/abcd"));
    assert!(!is_app_link("https://on.peoples.chat/npub1abc"));
    assert!(!is_app_link("nostr:npub1abc"));
    assert!(!is_app_link("--hidden"));
    assert!(!is_app_link(&format!(
        "marmot://{}",
        "a".repeat(MAX_LENGTH)
    )));
}

#[test]
fn the_last_link_of_a_launch_is_taken_and_the_program_is_skipped() {
    assert_eq!(link_in_args(&["marmot://profile/a"]), None);
    assert_eq!(
        link_in_args(&[
            "/app",
            "marmot://profile/a",
            "--x",
            " peopleschat://chat/bb "
        ])
        .as_deref(),
        Some("peopleschat://chat/bb")
    );
    assert_eq!(link_in_args(&["/app", "--flag"]), None);
}
