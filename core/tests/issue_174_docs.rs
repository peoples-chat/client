//! Issue #174: `docs/core-interface.md` describes the shared link on `on.peoples.chat`, the forms
//! the parser reads, and the older link it still reads.

const CORE_INTERFACE: &str = include_str!("../../docs/core-interface.md");

/// The section of `text` that starts at the heading `heading` and ends at the next heading of any
/// level.
fn section<'a>(text: &'a str, heading: &str) -> &'a str {
    let start = text
        .find(heading)
        .unwrap_or_else(|| panic!("no heading {heading:?}"));
    let body = &text[start + heading.len()..];
    let end = body.find("\n#").unwrap_or(body.len());
    &body[..end]
}

/// `text` with every run of whitespace, line breaks included, as one space.
fn flat(text: &str) -> String {
    text.split_whitespace().collect::<Vec<_>>().join(" ")
}

#[test]
fn issue_174_docs_give_the_shared_link_on_on_peoples_chat() {
    let links = flat(section(CORE_INTERFACE, "## Links that open the app"));
    assert!(
        links.contains("`shareLink`: `https://on.peoples.chat/npub1…`"),
        "{links}"
    );
    assert!(
        !links.contains("`shareLink`: `https://peoples.chat/i#"),
        "{links}"
    );
    assert!(links.contains("The older shared link"), "{links}");
    assert!(
        links.contains("`https://on.peoples.chat/npub1…#<token>`"),
        "{links}"
    );
}

#[test]
fn issue_174_docs_list_the_new_and_old_forms_add_contact_reads() {
    let contacts = flat(section(CORE_INTERFACE, "## Contacts and invitations"));
    for form in [
        "`https://on.peoples.chat/npub1…` or `/nprofile1…`, with an invitation's token after the `#`",
        "the older web link `https://peoples.chat/i#nprofile1…`, with a personal invitation's token after a `/`",
        "`marmot://profile/<key>`",
    ] {
        assert!(contacts.contains(form), "{form}\n{contacts}");
    }
}
