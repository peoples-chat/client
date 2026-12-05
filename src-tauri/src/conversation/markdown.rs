// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise's MDK v0.19.0: crates/marmot-uniffi/src/markdown.rs and conversions/common.rs
// (markdown_content_tokens).
//! The Markdown of a message, parsed. A destination's classification is for the renderer's policy and no permission: check
//! it before opening a link, and never load an image. The destination itself is kept as it was written.

use marmot_markdown as md;
use serde::Serialize;
use specta::Type;

use crate::ipc::redact;

const MAX_DEPTH: usize = 128;
/// Bounds the parse of what others wrote.
const MAX_INPUT_BYTES: usize = 65_519;

#[derive(Clone, Default, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct MarkdownDocument {
    pub blocks: Vec<MarkdownBlock>,
    /// The text was longer than the cap, and `blocks` are those of its beginning.
    pub truncated: bool,
    /// Blank lines in the source before each block.
    pub blank_lines_before: Vec<u8>,
}
redact!(MarkdownDocument);

#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum MarkdownBlock {
    Paragraph {
        inlines: Vec<MarkdownInline>,
    },
    Heading {
        level: u8,
        inlines: Vec<MarkdownInline>,
    },
    ThematicBreak,
    CodeBlock {
        kind: MarkdownCodeBlockKind,
        info: String,
        content: String,
    },
    BlockQuote {
        blocks: Vec<MarkdownBlock>,
        blank_lines_before: Vec<u8>,
    },
    ListBlock {
        kind: MarkdownListKind,
        tight: bool,
        items: Vec<MarkdownListItem>,
    },
    Table {
        alignments: Vec<MarkdownAlignment>,
        header: Vec<MarkdownTableCell>,
        rows: Vec<Vec<MarkdownTableCell>>,
    },
    MathBlock {
        content: String,
    },
    Details {
        summary: Vec<MarkdownInline>,
        open: bool,
        body: Vec<MarkdownBlock>,
        blank_lines_before: Vec<u8>,
    },
}
redact!(MarkdownBlock);

from_native! {
    MarkdownCodeBlockKind from md::CodeBlockKind { Indented, Fenced }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Type)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum MarkdownListKind {
    /// `marker` is "-", "*" or "+".
    Bullet { marker: String },
    /// `delimiter` is "." or ")".
    Ordered { start: u32, delimiter: String },
}

#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct MarkdownListItem {
    pub blocks: Vec<MarkdownBlock>,
    /// Absent for an item that is no task.
    pub checked: Option<bool>,
    pub blank_lines_before: Vec<u8>,
}
redact!(MarkdownListItem);

from_native! {
    MarkdownAlignment from md::Alignment { None, Left, Center, Right }
}

#[derive(Clone, PartialEq, Eq, Serialize, Type)]
pub struct MarkdownTableCell {
    pub inlines: Vec<MarkdownInline>,
}
redact!(MarkdownTableCell);

#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum MarkdownInline {
    Text {
        content: String,
    },
    SoftBreak,
    HardBreak,
    Code {
        content: String,
    },
    Emph {
        children: Vec<MarkdownInline>,
    },
    Strong {
        children: Vec<MarkdownInline>,
    },
    Strikethrough {
        children: Vec<MarkdownInline>,
    },
    Link {
        dest: String,
        title: Option<String>,
        children: Vec<MarkdownInline>,
        classification: MarkdownLinkDestinationKind,
    },
    Image {
        dest: String,
        title: Option<String>,
        alt: Vec<MarkdownInline>,
        classification: MarkdownLinkDestinationKind,
    },
    Autolink {
        url: String,
        kind: MarkdownAutolinkKind,
        classification: MarkdownLinkDestinationKind,
    },
    Math {
        content: String,
    },
    NostrMention {
        entity: MarkdownNostrEntity,
    },
    NostrUri {
        entity: MarkdownNostrEntity,
    },
    /// The screens write it in the user's language and time zone.
    Timestamp {
        /// Text: it can be any 64-bit number.
        unix_seconds: String,
        style: MarkdownTimestampStyle,
    },
}
redact!(MarkdownInline);

from_native! {
    MarkdownTimestampStyle from md::TimestampStyle {
        ShortTime,
        LongTime,
        ShortDate,
        LongDate,
        /// The style of a timestamp that names none.
        ShortDateTime,
        LongDateTime,
        CompactDateTime,
        CompactDateTimeSeconds,
        /// Relative to now: refresh it while it is visible.
        Relative,
    }
}

from_native! {
    MarkdownAutolinkKind from md::AutolinkKind {
        Uri,
        Email,
        /// Text that starts with `www.`: opens as `https://`.
        Www,
    }
}

from_native! {
    MarkdownLinkDestinationKind from md::LinkDestinationKind {
        Web,
        Contact,
        App,
        Nostr,
        Relative,
        Unknown,
        Dangerous,
        Sensitive,
    }
}

#[derive(Clone, PartialEq, Eq, Serialize, Type)]
pub struct MarkdownNostrEntity {
    pub hrp: MarkdownNostrHrp,
    pub bech32: String,
}
redact!(MarkdownNostrEntity);

from_native! {
    MarkdownNostrHrp from md::NostrHrp { Npub, Note, Nevent, Nprofile, Naddr, Nrelay }
}

/// The Markdown of chat text: kind 9 and thread messages. Other kinds show their own content and have none.
pub fn markdown_content_tokens(
    kind: u64,
    tags: &[Vec<String>],
    plaintext: &str,
) -> MarkdownDocument {
    if cgka_traits::is_chat_message(kind, tags) {
        parse_markdown_document(plaintext)
    } else {
        MarkdownDocument::default()
    }
}

pub fn parse_markdown_document(text: &str) -> MarkdownDocument {
    let input = capped(text);
    let document = md::parse(input);
    MarkdownDocument {
        blocks: blocks(document.blocks, 0),
        truncated: input.len() < text.len(),
        blank_lines_before: document.blank_lines_before,
    }
}

fn capped(text: &str) -> &str {
    let mut end = text.len().min(MAX_INPUT_BYTES);
    while !text.is_char_boundary(end) {
        end -= 1;
    }
    &text[..end]
}

fn blocks(values: Vec<md::Block>, depth: usize) -> Vec<MarkdownBlock> {
    values
        .into_iter()
        .map(|value| block(value, depth))
        .collect()
}

fn block(value: md::Block, depth: usize) -> MarkdownBlock {
    use MarkdownBlock as Out;
    use md::Block as In;
    if depth >= MAX_DEPTH {
        return Out::Paragraph {
            inlines: Vec::new(),
        };
    }
    match value {
        In::Paragraph { inlines: values } => Out::Paragraph {
            inlines: inlines(values, 0),
        },
        In::Heading {
            level,
            inlines: values,
        } => Out::Heading {
            level,
            inlines: inlines(values, 0),
        },
        In::ThematicBreak => Out::ThematicBreak,
        In::CodeBlock {
            kind,
            info,
            content,
        } => Out::CodeBlock {
            kind: kind.into(),
            info,
            content,
        },
        In::BlockQuote {
            blocks: values,
            blank_lines_before,
        } => Out::BlockQuote {
            blocks: blocks(values, depth + 1),
            blank_lines_before,
        },
        In::List { kind, tight, items } => Out::ListBlock {
            kind: list_kind(kind),
            tight,
            items: items
                .into_iter()
                .map(|item| MarkdownListItem {
                    blocks: blocks(item.blocks, depth + 1),
                    checked: item.checked,
                    blank_lines_before: item.blank_lines_before,
                })
                .collect(),
        },
        In::Table {
            alignments,
            header,
            rows,
        } => Out::Table {
            alignments: alignments.into_iter().map(Into::into).collect(),
            header: cells(header),
            rows: rows.into_iter().map(cells).collect(),
        },
        In::MathBlock { content } => Out::MathBlock { content },
        In::Details {
            summary,
            open,
            body,
            blank_lines_before,
        } => Out::Details {
            summary: inlines(summary, 0),
            open,
            body: blocks(body, depth + 1),
            blank_lines_before,
        },
    }
}

fn list_kind(value: md::ListKind) -> MarkdownListKind {
    match value {
        md::ListKind::Bullet { marker } => MarkdownListKind::Bullet {
            marker: (marker as char).to_string(),
        },
        md::ListKind::Ordered { start, delimiter } => MarkdownListKind::Ordered {
            start,
            delimiter: (delimiter as char).to_string(),
        },
    }
}

fn cells(values: Vec<md::TableCell>) -> Vec<MarkdownTableCell> {
    values
        .into_iter()
        .map(|cell| MarkdownTableCell {
            inlines: inlines(cell.inlines, 0),
        })
        .collect()
}

fn inlines(values: Vec<md::Inline>, depth: usize) -> Vec<MarkdownInline> {
    values
        .into_iter()
        .map(|value| inline(value, depth))
        .collect()
}

fn inline(value: md::Inline, depth: usize) -> MarkdownInline {
    use MarkdownInline as Out;
    use md::Inline as In;
    if depth >= MAX_DEPTH {
        return Out::Text {
            content: String::new(),
        };
    }
    let nested = |children| inlines(children, depth + 1);
    match value {
        In::Text(content) => Out::Text { content },
        In::SoftBreak => Out::SoftBreak,
        In::HardBreak => Out::HardBreak,
        In::Code(content) => Out::Code { content },
        In::Emph(children) => Out::Emph {
            children: nested(children),
        },
        In::Strong(children) => Out::Strong {
            children: nested(children),
        },
        In::Strikethrough(children) => Out::Strikethrough {
            children: nested(children),
        },
        In::Link {
            dest,
            title,
            children,
            classification,
        } => Out::Link {
            dest,
            title,
            children: nested(children),
            classification: classification.into(),
        },
        In::Image {
            dest,
            title,
            alt,
            classification,
        } => Out::Image {
            dest,
            title,
            alt: nested(alt),
            classification: classification.into(),
        },
        In::Autolink {
            url,
            kind,
            classification,
        } => Out::Autolink {
            url,
            kind: kind.into(),
            classification: classification.into(),
        },
        In::Math(content) => Out::Math { content },
        In::NostrMention(value) => Out::NostrMention {
            entity: entity(value),
        },
        In::NostrUri(value) => Out::NostrUri {
            entity: entity(value),
        },
        In::Timestamp {
            unix_seconds,
            style,
        } => Out::Timestamp {
            unix_seconds: unix_seconds.to_string(),
            style: style.into(),
        },
    }
}

fn entity(value: md::NostrEntity) -> MarkdownNostrEntity {
    MarkdownNostrEntity {
        hrp: value.hrp.into(),
        bech32: value.bech32,
    }
}

#[cfg(test)]
mod tests {
    use serde_json::{Value, json};

    use super::*;

    fn wire(text: &str) -> Value {
        serde_json::to_value(parse_markdown_document(text).blocks).expect("serialise")
    }

    fn paragraph(inlines: Value) -> Value {
        json!([{ "type": "paragraph", "inlines": inlines }])
    }

    fn text(content: &str) -> Value {
        json!({ "type": "text", "content": content })
    }

    #[test]
    fn timestamps_keep_their_seconds_and_style() {
        for (suffix, style) in [
            ("t", "shortTime"),
            ("T", "longTime"),
            ("d", "shortDate"),
            ("D", "longDate"),
            ("f", "shortDateTime"),
            ("F", "longDateTime"),
            ("s", "compactDateTime"),
            ("S", "compactDateTimeSeconds"),
            ("R", "relative"),
        ] {
            assert_eq!(
                wire(&format!("<t:-42:{suffix}>")),
                paragraph(json!([{ "type": "timestamp", "unixSeconds": "-42", "style": style }]))
            );
        }
    }

    #[test]
    fn every_block_keeps_its_content() {
        for (input, expected) in [
            (
                "### title",
                json!({ "type": "heading", "level": 3, "inlines": [text("title")] }),
            ),
            ("---", json!({ "type": "thematicBreak" })),
            (
                "    code",
                json!({ "type": "codeBlock", "kind": "indented", "info": "", "content": "code\n" }),
            ),
            (
                "```rust\nlet x = 1;\n```",
                json!({ "type": "codeBlock", "kind": "fenced", "info": "rust", "content": "let x = 1;\n" }),
            ),
            (
                "$$\nx+y\n$$",
                json!({ "type": "mathBlock", "content": "x+y\n" }),
            ),
            (
                "> ## nested",
                json!({
                    "type": "blockQuote",
                    "blocks": [{ "type": "heading", "level": 2, "inlines": [text("nested")] }],
                    "blankLinesBefore": [0],
                }),
            ),
        ] {
            assert_eq!(wire(input), json!([expected]), "{input}");
        }
        assert_eq!(wire(""), json!([]));
    }

    #[test]
    fn every_inline_keeps_its_content() {
        for (input, expected) in [
            (
                "a\nb",
                json!([text("a"), { "type": "softBreak" }, text("b")]),
            ),
            (
                "a  \nb",
                json!([text("a"), { "type": "hardBreak" }, text("b")]),
            ),
            ("`code`", json!([{ "type": "code", "content": "code" }])),
            (
                "*em*",
                json!([{ "type": "emph", "children": [text("em")] }]),
            ),
            ("$x+y$", json!([{ "type": "math", "content": "x+y" }])),
            (
                "**bold** ~~gone~~",
                json!([
                    { "type": "strong", "children": [text("bold")] },
                    text(" "),
                    { "type": "strikethrough", "children": [text("gone")] },
                ]),
            ),
            (
                "<a@example.com>",
                json!([{ "type": "autolink", "url": "a@example.com", "kind": "email", "classification": "contact" }]),
            ),
            (
                "See www.example.com/path.",
                json!([
                    text("See "),
                    { "type": "autolink", "url": "www.example.com/path", "kind": "www", "classification": "web" },
                    text("."),
                ]),
            ),
            (
                "<javascript:alert(1)>",
                json!([{ "type": "autolink", "url": "javascript:alert(1)", "kind": "uri", "classification": "dangerous" }]),
            ),
        ] {
            assert_eq!(wire(input), paragraph(expected), "{input}");
        }
    }

    #[test]
    fn destinations_are_classified_and_kept() {
        for (dest, classification) in [
            ("https://example.com", "web"),
            ("mailto:a@example.com", "contact"),
            ("marmot://group/abc", "app"),
            ("nostr:npub1qqqqqq", "nostr"),
            ("/relative/path", "relative"),
            ("custom:payload", "unknown"),
            ("javascript:alert(1)", "dangerous"),
            ("nostr:ncryptsec1qqqqqq", "sensitive"),
        ] {
            assert_eq!(
                wire(&format!(
                    "[**label**]({dest} \"title\") ![alt]({dest} \"image\")"
                )),
                paragraph(json!([
                    {
                        "type": "link",
                        "dest": dest,
                        "title": "title",
                        "children": [{ "type": "strong", "children": [text("label")] }],
                        "classification": classification,
                    },
                    text(" "),
                    {
                        "type": "image",
                        "dest": dest,
                        "title": "image",
                        "alt": [text("alt")],
                        "classification": classification,
                    },
                ])),
                "{dest}"
            );
        }
    }

    #[test]
    fn nostr_mentions_and_uris_name_what_they_point_at() {
        let body = "qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqq";
        let npub = format!("npub1{body}");
        assert_eq!(
            wire(&format!("@{npub}")),
            paragraph(
                json!([{ "type": "nostrMention", "entity": { "hrp": "npub", "bech32": npub } }])
            )
        );
        for hrp in ["npub", "note", "nevent", "nprofile", "naddr", "nrelay"] {
            let bech32 = format!("{hrp}1{body}");
            assert_eq!(
                wire(&format!("nostr:{bech32}")),
                paragraph(
                    json!([{ "type": "nostrUri", "entity": { "hrp": hrp, "bech32": bech32 } }])
                )
            );
        }
    }

    #[test]
    fn tables_and_lists_keep_their_shape() {
        let cell = |content: &str| json!({ "inlines": [text(content)] });
        assert_eq!(
            wire("| a | b | c | d |\n| :- | :-: | -: | -- |\n| 1 | 2 | 3 | 4 |"),
            json!([{
                "type": "table",
                "alignments": ["left", "center", "right", "none"],
                "header": [cell("a"), cell("b"), cell("c"), cell("d")],
                "rows": [[cell("1"), cell("2"), cell("3"), cell("4")]],
            }])
        );
        let item = |content: &str, checked: Value| {
            json!({
                "blocks": paragraph(json!([text(content)])),
                "checked": checked,
                "blankLinesBefore": [0],
            })
        };
        for marker in ["-", "*", "+"] {
            assert_eq!(
                wire(&format!("{marker} [ ] a\n{marker} [x] b")),
                json!([{
                    "type": "listBlock",
                    "kind": { "type": "bullet", "marker": marker },
                    "tight": true,
                    "items": [item("a", json!(false)), item("b", json!(true))],
                }])
            );
        }
        for delimiter in [".", ")"] {
            assert_eq!(
                wire(&format!("7{delimiter} a\n\n8{delimiter} b")),
                json!([{
                    "type": "listBlock",
                    "kind": { "type": "ordered", "start": 7, "delimiter": delimiter },
                    "tight": false,
                    "items": [item("a", Value::Null), item("b", Value::Null)],
                }])
            );
        }
    }

    #[test]
    fn details_have_a_summary_and_a_body_and_fall_back_to_text() {
        for (attribute, open) in [("", false), (" open", true)] {
            assert_eq!(
                wire(&format!(
                    "<details{attribute}>\n<summary>Tap</summary>\nHidden\n</details>"
                )),
                json!([{
                    "type": "details",
                    "summary": [text("Tap")],
                    "open": open,
                    "body": paragraph(json!([text("Hidden")])),
                    "blankLinesBefore": [0],
                }])
            );
        }
        let unclosed = wire("<details>\n<summary>KEEP</summary>\nbody").to_string();
        assert!(unclosed.contains("KEEP") && !unclosed.contains("\"details\""));
    }

    #[test]
    fn blank_lines_are_counted_for_every_owner_of_blocks() {
        let document =
            parse_markdown_document("first\n\n> quoted\n>\n> again\n\n- item\n\n  continuation");
        assert_eq!(document.blank_lines_before, [0, 1, 1]);
        let blocks = serde_json::to_value(&document.blocks).expect("serialise");
        assert_eq!(blocks[1]["blankLinesBefore"], json!([0, 1]));
        assert_eq!(blocks[2]["items"][0]["blankLinesBefore"], json!([0, 1]));
    }

    #[test]
    fn long_text_is_cut_between_characters_and_says_so() {
        let exact = "a".repeat(MAX_INPUT_BYTES);
        assert!(!parse_markdown_document(&exact).truncated);
        let cut = format!("{}🦫", "a".repeat(MAX_INPUT_BYTES - 1));
        let document = parse_markdown_document(&cut);
        assert!(document.truncated);
        assert_eq!(
            serde_json::to_value(&document.blocks).expect("serialise"),
            paragraph(json!([text(&"a".repeat(MAX_INPUT_BYTES - 1))]))
        );
    }

    #[test]
    fn hostile_nesting_stays_bounded() {
        fn depth(value: &Value) -> usize {
            match value {
                Value::Array(values) => values.iter().map(depth).max().unwrap_or(0),
                Value::Object(fields) => {
                    let nested = fields.values().map(depth).max().unwrap_or(0);
                    nested + usize::from(fields.contains_key("type"))
                }
                _ => 0,
            }
        }
        assert!(depth(&wire(&">".repeat(2_000))) <= MAX_DEPTH + 1);
        assert!(depth(&wire(&format!("{}x", "*".repeat(4_000)))) <= 2 * MAX_DEPTH);
    }

    #[test]
    fn only_chat_text_is_parsed() {
        let tokens = |kind, tags: &[&[&str]]| {
            let tags: Vec<Vec<String>> = tags
                .iter()
                .map(|tag| tag.iter().map(|value| (*value).to_owned()).collect())
                .collect();
            markdown_content_tokens(kind, &tags, "**bold**")
        };
        assert_eq!(tokens(9, &[]).blocks.len(), 1);
        assert!(tokens(1, &[]).blocks.is_empty());
        let thread = cgka_traits::NIP22_COMMENT_KIND;
        assert_eq!(tokens(thread, &[&["e", "parent"]]).blocks.len(), 1);
        assert!(
            tokens(thread, &[&["E", "root"]]).blocks.is_empty(),
            "kind 1111 without a parent is a custom event"
        );
    }

    #[test]
    fn nothing_a_message_says_is_in_debug_output() {
        let document = parse_markdown_document("# PRIVATE\n\n- PRIVATE\n\n| PRIVATE |\n| - |");
        assert_eq!(
            format!("{document:?} {:?}", document.blocks[0]),
            "MarkdownDocument { .. } MarkdownBlock { .. }"
        );
    }
}
