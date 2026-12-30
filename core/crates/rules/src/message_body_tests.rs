// SPDX-License-Identifier: AGPL-3.0-only
// After whitenoise-ios: MarkdownMessageBuilderTests, and the previews' tests of whitenoise-mac (LinkPreviewMetadataTests,
// NostrEventPreviewTests).

use super::*;
use crate::{link_policy::LinkAction, markdown::MarkdownLinkDestinationKind as Kind};

const NPUB: &str = "npub10elfcs4fr0l0r8af98jlmgdh9c8tcxjvz9qkw038js35mp4dma8qzvjptg";
const NOTE: &str = "note1fakepqst0qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqsx0fgx";
const ARTICLE: &str = "naddr1fakeartcle0qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqq7m4ay";

fn text(content: &str) -> MarkdownInline {
    MarkdownInline::Text {
        content: content.to_owned(),
    }
}

fn para(inlines: Vec<MarkdownInline>) -> MarkdownBlock {
    MarkdownBlock::Paragraph { inlines }
}

fn document(blocks: Vec<MarkdownBlock>) -> MarkdownDocument {
    MarkdownDocument {
        blocks,
        ..MarkdownDocument::default()
    }
}

fn build(blocks: Vec<MarkdownBlock>) -> MessageBody {
    message_body(&document(blocks))
}

fn runs_of(inlines: Vec<MarkdownInline>) -> Vec<BodyRun> {
    match build(vec![para(inlines)]).blocks.into_iter().next() {
        Some(BodyBlock::Paragraph { runs }) => runs,
        _ => Vec::new(),
    }
}

fn said(runs: &[BodyRun]) -> String {
    runs.iter().map(|run| run.text.as_str()).collect()
}

fn link_as(dest: &str, label: &str, classification: Kind) -> MarkdownInline {
    MarkdownInline::Link {
        dest: dest.to_owned(),
        title: None,
        children: vec![text(label)],
        classification,
    }
}

fn link(dest: &str) -> MarkdownInline {
    link_as(dest, "label", Kind::Web)
}

fn image(dest: &str, alt: Vec<MarkdownInline>) -> MarkdownInline {
    MarkdownInline::Image {
        dest: dest.to_owned(),
        title: None,
        alt,
        classification: Kind::Web,
    }
}

fn autolink(url: &str, kind: MarkdownAutolinkKind, classification: Kind) -> MarkdownInline {
    MarkdownInline::Autolink {
        url: url.to_owned(),
        kind,
        classification,
    }
}

fn entity(hrp: MarkdownNostrHrp, bech32: &str) -> MarkdownNostrEntity {
    MarkdownNostrEntity {
        hrp,
        bech32: bech32.to_owned(),
    }
}

fn uri(hrp: MarkdownNostrHrp, bech32: &str) -> MarkdownInline {
    MarkdownInline::NostrUri {
        entity: entity(hrp, bech32),
    }
}

fn plain(text: &str) -> BodyRun {
    BodyRun {
        text: text.to_owned(),
        ..BodyRun::default()
    }
}

/// The text of each line that stands alone, as the page joins them.
fn body_text(blocks: &[BodyBlock]) -> String {
    fn fields(blocks: &[BodyBlock], out: &mut Vec<String>) {
        for block in blocks {
            match block {
                BodyBlock::Paragraph { runs } | BodyBlock::Heading { runs, .. } => {
                    out.push(said(runs));
                }
                BodyBlock::Code { text, .. } => out.push(text.clone()),
                BodyBlock::Quote { blocks } => fields(blocks, out),
                BodyBlock::List { items, .. } => {
                    for item in items {
                        fields(&item.blocks, out);
                    }
                }
                BodyBlock::Rule => out.push("\u{fffc}".to_owned()),
            }
        }
    }
    let mut out = Vec::new();
    fields(blocks, &mut out);
    out.join("\n")
}

fn ends_cut(body: &MessageBody) {
    assert!(body.truncated);
    assert_eq!(
        body.blocks.last(),
        Some(&BodyBlock::Paragraph {
            runs: vec![plain("…")]
        })
    );
}

#[test]
fn the_looks_of_text_add_up() {
    let runs = runs_of(vec![
        text("a"),
        MarkdownInline::Strong {
            children: vec![
                text("b"),
                MarkdownInline::Emph {
                    children: vec![text("c")],
                },
            ],
        },
        MarkdownInline::Strikethrough {
            children: vec![text("d")],
        },
        MarkdownInline::Code {
            content: "e".to_owned(),
        },
        MarkdownInline::Math {
            content: "f".to_owned(),
        },
    ]);
    let code = |text: &str| BodyRun {
        mono: true,
        shaded: true,
        ..plain(text)
    };
    assert_eq!(
        runs,
        vec![
            plain("a"),
            BodyRun {
                bold: true,
                ..plain("b")
            },
            BodyRun {
                bold: true,
                italic: true,
                ..plain("c")
            },
            BodyRun {
                strike: true,
                ..plain("d")
            },
            code("e"),
            code("f"),
        ]
    );
}

#[test]
fn a_soft_break_is_a_space_and_hard_ones_are_at_most_a_blank_line() {
    let soft = runs_of(vec![text("a"), MarkdownInline::SoftBreak, text("b")]);
    assert_eq!(said(&soft), "a b");
    let mut broken = vec![text("a")];
    broken.extend(std::iter::repeat_n(MarkdownInline::HardBreak, 10));
    broken.push(text("b"));
    assert_eq!(said(&runs_of(broken)), "a\n\nb");
    let first = runs_of(vec![MarkdownInline::HardBreak, text("b")]);
    assert_eq!(said(&first), "b");
}

#[test]
fn nothing_in_the_text_hides_or_turns_text_around() {
    let runs = runs_of(vec![text("user\u{202e}txt.exe\u{200b}")]);
    assert_eq!(said(&runs), "usertxt.exe");
    let code = build(vec![MarkdownBlock::CodeBlock {
        kind: MarkdownCodeBlockKind::Fenced,
        info: String::new(),
        content: "safe()\u{202e}\u{7}\n".to_owned(),
    }]);
    assert_eq!(
        code.blocks,
        vec![BodyBlock::Code {
            text: "safe()".to_owned(),
            language: None
        }]
    );
}

#[test]
fn links_are_those_that_may_be_opened() {
    let body = build(vec![para(vec![link("https://example.com/x")])]);
    let BodyBlock::Paragraph { runs } = &body.blocks[0] else {
        panic!("a paragraph");
    };
    assert_eq!(
        runs,
        &vec![BodyRun {
            link: Some(0),
            ..plain("label")
        }]
    );
    assert_eq!(body.links.len(), 1);
    assert_eq!(body.links[0].url, "https://example.com/x");
    assert!(matches!(
        body.links[0].action,
        LinkAction::ConfirmExternal { .. }
    ));
    for dest in [
        "javascript:alert(1)",
        "data:text/html,<b>x</b>",
        "file:///etc/passwd",
        "ftp://host/x",
        "/a",
        "",
    ] {
        assert_eq!(runs_of(vec![link(dest)]), vec![plain("label")], "{dest}");
    }
    let dangerous = link_as("https://example.com", "label", Kind::Dangerous);
    assert_eq!(runs_of(vec![dangerous]), vec![plain("label")]);
}

#[test]
fn links_are_made_of_bare_addresses() {
    let mail = build(vec![para(vec![autolink(
        "a@b.com",
        MarkdownAutolinkKind::Email,
        Kind::Contact,
    )])]);
    assert_eq!(body_text(&mail.blocks), "a@b.com");
    assert_eq!(mail.links[0].url, "mailto:a@b.com");
    let www = build(vec![para(vec![autolink(
        "www.example.com/p",
        MarkdownAutolinkKind::Www,
        Kind::Web,
    )])]);
    assert_eq!(body_text(&www.blocks), "www.example.com/p");
    assert_eq!(www.links[0].url, "https://www.example.com/p");
}

#[test]
fn a_link_is_among_the_body_s_once_however_often_it_is_shown() {
    let chat = format!("marmot://chat/{}", "ab".repeat(16));
    let body = build(vec![
        para(vec![
            link("https://a.example/"),
            text(" and "),
            link(&chat),
            link("https://a.example/"),
        ]),
        MarkdownBlock::BlockQuote {
            blocks: vec![para(vec![link("https://b.example/")])],
            blank_lines_before: Vec::new(),
        },
        MarkdownBlock::CodeBlock {
            kind: MarkdownCodeBlockKind::Fenced,
            info: String::new(),
            content: "https://c.example/".to_owned(),
        },
    ]);
    let urls: Vec<&str> = body.links.iter().map(|link| link.url.as_str()).collect();
    assert_eq!(
        urls,
        ["https://a.example/", chat.as_str(), "https://b.example/"]
    );
    let BodyBlock::Paragraph { runs } = &body.blocks[0] else {
        panic!("a paragraph");
    };
    let places: Vec<Option<u32>> = runs.iter().map(|run| run.link).collect();
    assert_eq!(places, [Some(0), None, Some(1), Some(0)]);
}

#[test]
fn a_link_that_leads_nowhere_is_still_named_and_is_drawn_as_text() {
    let body = build(vec![para(vec![link("marmot://unknown/route")])]);
    assert_eq!(body.links.len(), 1);
    assert_eq!(body.links[0].action, LinkAction::Blocked);
}

#[test]
fn links_stand_in_for_images_which_are_never_loaded() {
    let address = "https://example.com/pic.png";
    let described = build(vec![para(vec![image(address, vec![text("a cat")])])]);
    let BodyBlock::Paragraph { runs } = &described.blocks[0] else {
        panic!("a paragraph");
    };
    assert_eq!(
        runs,
        &vec![BodyRun {
            link: Some(0),
            image_link: true,
            ..plain("a cat")
        }]
    );
    assert_eq!(described.links[0].url, address);
    // Without a description the page writes its word for a picture, also when the description shows nothing.
    let hidden = MarkdownInline::Emph {
        children: vec![text("\u{202e}\u{200b}")],
    };
    for alt in [Vec::new(), vec![hidden]] {
        let runs = runs_of(vec![image(address, alt)]);
        assert_eq!(runs.len(), 1);
        assert_eq!(runs[0].part, BodyPart::ImageLabel);
        assert!(runs[0].image_link);
    }
    let local = runs_of(vec![image("file:///etc/passwd", vec![text("alt")])]);
    assert_eq!(local, vec![plain("alt")]);
    // Inside a link its own destination wins.
    let outer = MarkdownInline::Link {
        dest: "https://outer.com/".to_owned(),
        title: None,
        children: vec![image(address, vec![text("a")])],
        classification: Kind::Web,
    };
    let body = build(vec![para(vec![outer])]);
    assert_eq!(body.links.len(), 1);
    assert_eq!(body.links[0].url, "https://outer.com/");
}

#[test]
fn a_mention_has_the_ends_of_its_key_and_leads_to_the_person() {
    let mention = MarkdownInline::NostrMention {
        entity: entity(MarkdownNostrHrp::Npub, NPUB),
    };
    let body = build(vec![para(vec![mention])]);
    let BodyBlock::Paragraph { runs } = &body.blocks[0] else {
        panic!("a paragraph");
    };
    assert_eq!(
        runs,
        &vec![BodyRun {
            link: Some(0),
            part: BodyPart::Mention {
                entity: entity(MarkdownNostrHrp::Npub, NPUB),
                at: true,
            },
            ..plain("@npub10el…jptg")
        }]
    );
    assert_eq!(body.links[0].url, format!("nostr:{NPUB}"));
    assert_eq!(
        body.links[0].action,
        LinkAction::OpenProfile {
            npub: NPUB.to_owned()
        }
    );

    let written = runs_of(vec![uri(MarkdownNostrHrp::Npub, NPUB)]);
    assert_eq!(written[0].text, "npub10el…jptg");
    assert_eq!(written[0].link, Some(0));
    // What is no person leads nowhere.
    let note = format!("note1{}", "q".repeat(58));
    let named = runs_of(vec![uri(MarkdownNostrHrp::Note, &note)]);
    assert_eq!(named[0].text, "note1qqq…qqqq");
    assert_eq!(named[0].link, None);
}

#[test]
fn a_moment_is_the_page_s_to_write_and_is_kept_as_the_message_has_it() {
    let moment = MarkdownInline::Timestamp {
        unix_seconds: "1767272709".to_owned(),
        style: MarkdownTimestampStyle::Relative,
    };
    let runs = runs_of(vec![text("at "), moment]);
    assert_eq!(runs[1].text, "<t:1767272709:R>");
    assert_eq!(
        runs[1].part,
        BodyPart::Moment {
            unix_seconds: "1767272709".to_owned(),
            style: MarkdownTimestampStyle::Relative,
        }
    );
}

#[test]
fn blocks_keep_their_shapes() {
    let item = |checked| crate::markdown::MarkdownListItem {
        blocks: vec![para(vec![text("item")])],
        checked,
        blank_lines_before: Vec::new(),
    };
    let body = build(vec![
        MarkdownBlock::Heading {
            level: 2,
            inlines: vec![text("Title")],
        },
        para(vec![
            text("Hello "),
            link_as("https://example.com/", "this", Kind::Web),
        ]),
        MarkdownBlock::CodeBlock {
            kind: MarkdownCodeBlockKind::Fenced,
            info: "swift extra".to_owned(),
            content: "print(1)\n".to_owned(),
        },
        MarkdownBlock::ThematicBreak,
        MarkdownBlock::ListBlock {
            kind: MarkdownListKind::Ordered {
                start: 3,
                delimiter: ")".to_owned(),
            },
            tight: true,
            items: vec![item(None), item(None), item(Some(true))],
        },
        MarkdownBlock::MathBlock {
            content: "x".to_owned(),
        },
        MarkdownBlock::Heading {
            level: 6,
            inlines: vec![text("Small")],
        },
    ]);
    let [heading, paragraph, code, rule, list, math, small] = body.blocks.as_slice() else {
        panic!("seven blocks");
    };
    assert!(matches!(heading, BodyBlock::Heading { level: 2, .. }));
    assert!(matches!(paragraph, BodyBlock::Paragraph { .. }));
    assert_eq!(
        code,
        &BodyBlock::Code {
            text: "print(1)".to_owned(),
            language: Some("swift".to_owned())
        }
    );
    assert_eq!(rule, &BodyBlock::Rule);
    let BodyBlock::List { items, tight: true } = list else {
        panic!("a tight list");
    };
    let markers: Vec<&BodyMarker> = items.iter().map(|item| &item.marker).collect();
    let ordered = |label: &str| BodyMarker::Ordered {
        label: label.to_owned(),
    };
    assert_eq!(
        markers,
        [
            &ordered("3)"),
            &ordered("4)"),
            &BodyMarker::Task { done: true }
        ]
    );
    assert!(matches!(math, BodyBlock::Code { language: None, .. }));
    assert!(matches!(small, BodyBlock::Heading { level: 3, .. }));
}

#[test]
fn a_table_is_written_as_lines_and_what_is_folded_is_shown() {
    let cell = |content: &str| MarkdownTableCell {
        inlines: vec![text(content)],
    };
    let body = build(vec![
        MarkdownBlock::Table {
            alignments: Vec::new(),
            header: vec![cell("h1"), cell("h2")],
            rows: vec![vec![cell("a"), cell("b")]],
        },
        MarkdownBlock::Details {
            summary: vec![text("Spoiler")],
            open: false,
            body: vec![para(vec![text("hidden")])],
            blank_lines_before: Vec::new(),
        },
    ]);
    assert_eq!(body_text(&body.blocks), "h1  h2\na  b\nSpoiler\nhidden");
    let [header, row, summary, folded] = body.blocks.as_slice() else {
        panic!("four blocks");
    };
    let bold = |block: &BodyBlock| match block {
        BodyBlock::Paragraph { runs } => runs.iter().any(|run| run.bold),
        _ => panic!("a paragraph"),
    };
    assert!(bold(header) && !bold(row) && bold(summary));
    assert!(matches!(folded, BodyBlock::Quote { .. }));
}

#[test]
fn there_are_no_blocks_when_there_is_nothing_to_see() {
    assert!(build(Vec::new()).blocks.is_empty());
    assert!(!build(Vec::new()).parsed);
    for nothing in ["\u{202e}\u{200b}", "   "] {
        let body = build(vec![para(vec![text(nothing)])]);
        assert!(body.blocks.is_empty(), "{nothing:?}");
        // MDK found a paragraph: the message is one of a chat, and its text is shown as it is.
        assert!(body.parsed);
    }
}

#[test]
fn the_number_of_characters_is_bounded() {
    let long = || para(vec![text(&"a".repeat(4000))]);
    let body = build(vec![long(), long(), long()]);
    let letters = body_text(&body.blocks)
        .chars()
        .filter(|c| *c == 'a')
        .count();
    assert_eq!(letters, MAX_CHARACTERS);
    ends_cut(&body);
}

#[test]
fn the_number_of_nodes_is_bounded_also_of_empty_cells() {
    let many = (0..5000).map(|_| text("a")).collect();
    ends_cut(&build(vec![para(many)]));
    let mut header: Vec<MarkdownTableCell> = (0..2000)
        .map(|_| MarkdownTableCell {
            inlines: Vec::new(),
        })
        .collect();
    header.push(MarkdownTableCell {
        inlines: vec![text("late")],
    });
    let body = build(vec![
        para(vec![text("intro")]),
        MarkdownBlock::Table {
            alignments: Vec::new(),
            header,
            rows: Vec::new(),
        },
    ]);
    assert_eq!(body_text(&body.blocks), "intro\n…");
}

#[test]
fn how_deep_blocks_are_is_bounded() {
    let mut block = para(vec![text("core")]);
    for _ in 0..30 {
        block = MarkdownBlock::BlockQuote {
            blocks: vec![para(vec![text("q")]), block],
            blank_lines_before: Vec::new(),
        };
    }
    fn depth_of(blocks: &[BodyBlock]) -> usize {
        blocks
            .iter()
            .map(|block| match block {
                BodyBlock::Quote { blocks } => 1 + depth_of(blocks),
                _ => 0,
            })
            .max()
            .unwrap_or(0)
    }
    let body = build(vec![block]);
    assert!(depth_of(&body.blocks) <= MAX_DEPTH);
    ends_cut(&body);
}

#[test]
fn it_is_said_when_mdk_cut_the_text() {
    let cut = MarkdownDocument {
        blocks: vec![para(vec![text("a")])],
        truncated: true,
        ..MarkdownDocument::default()
    };
    let body = message_body(&cut);
    assert!(body.truncated);
    // The bounds here were not met: nothing is added to what MDK kept.
    assert_eq!(body_text(&body.blocks), "a");
}

#[test]
fn a_message_previews_its_web_links_in_reading_order_never_in_code_or_a_picture() {
    let cell = |inline: MarkdownInline| MarkdownTableCell {
        inlines: vec![inline],
    };
    let uri_link = |url: &str| autolink(url, MarkdownAutolinkKind::Uri, Kind::Web);
    let body = build(vec![
        MarkdownBlock::CodeBlock {
            kind: MarkdownCodeBlockKind::Fenced,
            info: String::new(),
            content: "https://code.example.com".to_owned(),
        },
        para(vec![
            MarkdownInline::Code {
                content: "https://inline.example.com".to_owned(),
            },
            image("https://picture.example.com/a.png", vec![text("a")]),
            autolink(
                "a@mail.example.com",
                MarkdownAutolinkKind::Email,
                Kind::Contact,
            ),
            link("mailto:b@mail.example.com"),
            MarkdownInline::Strong {
                children: vec![uri_link("http://plain.example.com")],
            },
        ]),
        MarkdownBlock::BlockQuote {
            blocks: vec![para(vec![link("https://quoted.example.com/")])],
            blank_lines_before: Vec::new(),
        },
        MarkdownBlock::Table {
            alignments: Vec::new(),
            header: vec![cell(autolink(
                "www.table.example.com",
                MarkdownAutolinkKind::Www,
                Kind::Web,
            ))],
            rows: Vec::new(),
        },
    ]);
    // Which of them may be fetched is the link previews' to say: only HTTPS, at a public host.
    assert_eq!(
        body.preview_links,
        [
            "http://plain.example.com/",
            "https://quoted.example.com/",
            "https://www.table.example.com/",
        ]
    );
    assert!(build(Vec::new()).preview_links.is_empty());
}

#[test]
fn a_message_previews_at_most_64_links() {
    let many = (0..70)
        .map(|at| {
            let url = format!("https://site{at}.example.com");
            autolink(&url, MarkdownAutolinkKind::Uri, Kind::Web)
        })
        .collect();
    let body = build(vec![para(many)]);
    assert_eq!(body.preview_links.len(), MAX_PREVIEW_LINKS);
}

#[test]
fn a_message_previews_the_first_note_nevent_or_naddr_not_a_profile() {
    let mention = MarkdownInline::NostrMention {
        entity: entity(MarkdownNostrHrp::Npub, NPUB),
    };
    let body = build(vec![para(vec![
        mention,
        uri(MarkdownNostrHrp::Npub, NPUB),
        uri(MarkdownNostrHrp::Naddr, ARTICLE),
        uri(MarkdownNostrHrp::Note, NOTE),
    ])]);
    let named = body.preview_reference.expect("an event");
    assert_eq!(named.reference, ARTICLE);
    // It opens on njump.me, after asking.
    assert_eq!(named.viewer.url, format!("https://njump.me/{ARTICLE}"));
    assert!(matches!(
        named.viewer.action,
        LinkAction::ConfirmExternal { .. }
    ));

    let linked = build(vec![para(vec![link(&format!("nostr:{NOTE}"))])]);
    let reference = linked.preview_reference.map(|named| named.reference);
    assert_eq!(reference.as_deref(), Some(NOTE));
    let in_code = build(vec![MarkdownBlock::CodeBlock {
        kind: MarkdownCodeBlockKind::Fenced,
        info: String::new(),
        content: format!("nostr:{NOTE}"),
    }]);
    assert!(in_code.preview_reference.is_none());
}

#[test]
fn a_reference_is_taken_only_in_bech32_s_letters() {
    let shouted = format!(" NOSTR:{} ", NOTE.to_uppercase());
    assert_eq!(event_reference(&shouted).as_deref(), Some(NOTE));
    for none in ["note1@evil.example", "note1abio", "note1", NPUB] {
        assert_eq!(event_reference(none), None, "{none}");
    }
}
