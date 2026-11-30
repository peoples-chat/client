//! Issue #188: `docs/core-interface.md` describes personal invitations on the share link, and the
//! older form that still opens.

const CORE_INTERFACE: &str = include_str!("../../docs/core-interface.md");

/// The section of `text` that starts at the heading `heading` and ends at the next heading of any
/// level, with every run of whitespace as one space.
fn section(text: &str, heading: &str) -> String {
    let start = text
        .find(heading)
        .unwrap_or_else(|| panic!("no heading {heading:?}"));
    let body = &text[start + heading.len()..];
    let end = body.find("\n#").unwrap_or(body.len());
    body[..end].split_whitespace().collect::<Vec<_>>().join(" ")
}

#[test]
fn issue_188_docs_give_the_invitation_link_and_its_older_form() {
    let personal = section(CORE_INTERFACE, "\n## Personal invitations\n");
    for text in [
        "`createInvite(name)` makes one: the shared link followed by `#` and a random token, \
         `https://on.peoples.chat/npub1…#<token>`",
        "Its older link, `https://peoples.chat/i#nprofile1…/<token>`, still opens.",
    ] {
        assert!(personal.contains(text), "{text}\n{personal}");
    }
    let links = section(CORE_INTERFACE, "\n## Links that open the app\n");
    assert!(!links.contains("Personal invitations still make it"));
}
