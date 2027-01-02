// SPDX-License-Identifier: AGPL-3.0-only

use super::*;

fn published() -> UserProfile {
    UserProfile {
        name: Some("old".to_owned()),
        display_name: Some("Emil".to_owned()),
        about: Some("Hi".to_owned()),
        picture: Some("https://a.example/p.jpg".to_owned()),
        banner: Some("http://not/kept/safe".to_owned()),
        nip05: Some("emil@example.com".to_owned()),
        lud16: Some("emil@pay.example".to_owned()),
    }
}

fn typed(change: impl FnOnce(&mut ProfileDraft)) -> ProfileDraft {
    let mut draft = ProfileDraft::default();
    change(&mut draft);
    draft
}

#[test]
fn it_starts_as_what_is_published_the_display_name_before_the_other() {
    let draft = draft_of(Some(&published()));
    assert_eq!(draft.display_name, "Emil");
    assert_eq!(draft.about, "Hi");
    assert_eq!(draft.nip05, "emil@example.com");
    let blank = UserProfile {
        display_name: Some(" ".to_owned()),
        ..published()
    };
    assert_eq!(draft_of(Some(&blank)).display_name, "old");
    let nameless = UserProfile {
        display_name: None,
        name: None,
        ..published()
    };
    assert_eq!(draft_of(Some(&nameless)).display_name, "");
    let bare = UserProfile {
        banner: Some(String::new()),
        lud16: None,
        ..published()
    };
    let bare = draft_of(Some(&bare));
    assert_eq!((bare.banner, bare.lud16), (None, None));
    assert!(draft_of(None) == ProfileDraft::default());
}

#[test]
fn it_is_published_with_one_name_and_with_what_the_form_does_not_show() {
    let draft = ProfileDraft {
        display_name: "  Emil \u{202E} Dahl ".to_owned(),
        about: "a\n\n\n\nb ".to_owned(),
        nip05: "EMIL@example.com".to_owned(),
        ..draft_of(Some(&published()))
    };
    let check = check(&draft);
    assert!(check.named);
    assert_eq!(check.invalid, None);
    let expected = UserProfile {
        name: Some("Emil Dahl".to_owned()),
        display_name: Some("Emil Dahl".to_owned()),
        about: Some("a\n\nb".to_owned()),
        picture: Some("https://a.example/p.jpg".to_owned()),
        banner: Some("http://not/kept/safe".to_owned()),
        nip05: Some("emil@example.com".to_owned()),
        lud16: Some("emil@pay.example".to_owned()),
    };
    assert!(check.profile == Some(expected));
    assert_eq!(check.picture.as_deref(), Some("https://a.example/p.jpg"));
}

#[test]
fn without_a_name_it_cannot_be_saved() {
    let check = check(&typed(|draft| {
        draft.display_name = "\u{3164}\u{2800} \n".to_owned()
    }));
    assert!(!check.named);
    assert!(check.profile.is_none());
}

#[test]
fn a_picture_or_an_address_that_cannot_be_used_is_not_published_the_picture_first() {
    let both = check(&typed(|draft| {
        draft.display_name = "Emil".to_owned();
        draft.picture = "http://a.example/p.jpg".to_owned();
        draft.nip05 = "x".to_owned();
    }));
    assert_eq!(both.invalid, Some(ProfileField::Picture));
    assert!(both.profile.is_none() && both.picture.is_none());
    let address = check(&typed(|draft| {
        draft.display_name = "Emil".to_owned();
        draft.nip05 = "x".to_owned();
    }));
    assert_eq!(address.invalid, Some(ProfileField::Nip05));
    assert!(address.profile.is_none());
    let blank = check(&typed(|draft| {
        draft.display_name = "Emil".to_owned();
        draft.picture = "  ".to_owned();
        draft.nip05 = "  ".to_owned();
    }));
    assert_eq!(blank.invalid, None);
    let profile = blank.profile.expect("published");
    assert_eq!(
        (profile.picture, profile.nip05, profile.about),
        (None, None, None)
    );
}

#[test]
fn an_address_is_a_name_at_a_public_host() {
    assert_eq!(
        profile_address(Some(" Emil@Example.COM ")).as_deref(),
        Some("emil@example.com")
    );
    assert_eq!(
        profile_address(Some("_@example.com")).as_deref(),
        Some("_@example.com")
    );
    let long_name = format!("{}@example.com", "a".repeat(65));
    let long_label = format!("emil@{}.com", "a".repeat(64));
    let long_domain = format!("emil@{}com", "a.".repeat(130));
    for raw in [
        "",
        "emil",
        "emil@",
        "@example.com",
        "a@b@example.com",
        "emil@localhost",
        "emil@127.0.0.1",
        "emil@10.1.1.1",
        "emil@example.1",
        "emil@-a.com",
        "emil@a..com",
        "em il@example.com",
        &long_name,
        &long_label,
        &long_domain,
    ] {
        assert_eq!((raw, profile_address(Some(raw))), (raw, None));
    }
    assert_eq!(profile_address(None), None);
}

#[test]
fn a_picture_is_an_https_address_of_a_public_host_at_the_usual_port() {
    for url in [
        "https://example.com/a.jpg",
        "https://example.com:443/a.jpg",
        "HTTPS://1.1.1.1/a.jpg",
    ] {
        assert!(picture_of(&format!(" {url} ")).is_some(), "{url}");
    }
    let long = format!("https://example.com/{}", "a".repeat(2048));
    for url in [
        "",
        "http://example.com/a.jpg",
        "data:image/png;base64,AA",
        "javascript:alert(1)",
        "https:///a.jpg",
        "https://user:pass@example.com/a",
        "https://example.com:8443/a",
        "https://localhost/a",
        "https://localhost./a",
        "https://127.0.0.1/a",
        "https://10.1.2.3/a",
        "https://172.20.0.1/a",
        "https://192.168.1.1/a",
        "https://169.254.1.1/a",
        "https://100.64.0.1/a",
        "https://198.18.0.1/a",
        "https://203.0.113.9/a",
        "https://224.0.0.1/a",
        "https://2130706433/a",
        "https://0x7f.1/a",
        "https://127.0.0.01/a",
        "https://134744072/a",
        "https://%31%32%37.0.0.1/a",
        "https://[::1]/a",
        &long,
    ] {
        assert_eq!((url, picture_of(url)), (url, None));
    }
}

#[test]
fn a_text_keeps_at_most_one_blank_line_in_a_row() {
    let about = |raw: &str| {
        let check = check(&typed(|draft| {
            draft.display_name = "Emil".to_owned();
            draft.about = raw.to_owned();
        }));
        check.profile.expect("published").about
    };
    assert_eq!(
        about(" Hi \r\n\r\n\r\n\r\nthere ").as_deref(),
        Some("Hi \n\nthere")
    );
    assert_eq!(about("a\rb").as_deref(), Some("a\nb"));
    assert_eq!(about(" \n\t"), None);
    assert_eq!(about(&"y".repeat(1001)), Some("y".repeat(1000)));
}

#[test]
fn it_goes_on_the_wire_as_the_page_reads_it() {
    let check = check(&typed(|draft| draft.nip05 = "x".to_owned()));
    let wire = serde_json::to_value(&check).expect("serialise");
    assert_eq!(
        wire,
        serde_json::json!({ "named": false, "invalid": "nip05", "picture": null, "profile": null })
    );
    let draft: ProfileDraft = serde_json::from_value(serde_json::json!({
        "displayName": "Emil", "about": "", "picture": "", "nip05": "", "banner": null, "lud16": null
    }))
    .expect("read");
    assert_eq!(draft.display_name, "Emil");
}
