// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Conversation/MarkdownMessageModel.swift,
// whitenoise-ios/whitenoise-ios/Conversation/LinkPreviewMetadata.swift (previewURL),
// whitenoise-mac/whitenoise-mac/Core/LinkPreview/NostrEventPreview.swift (previewReference) and
// Core/MarkdownLinkPolicy.swift (eventReference, eventViewerURL)
//! From the Markdown MDK parsed to what a bubble draws. The text is made safe here and the whole is bounded: how many
//! characters, how many nodes, how deep. A link has what pressing it does. The page draws the runs as they are, and
//! writes three things itself: the name of somebody mentioned, a moment in the reader's language and time zone, and the
//! word for a picture without a description.

use serde::Serialize;
use specta::Type;

use pc_wire::redact;

use crate::{
    link_policy::{LinkTarget, allowed_link, link_target},
    markdown::{
        MarkdownAutolinkKind, MarkdownBlock, MarkdownCodeBlockKind, MarkdownDocument,
        MarkdownInline, MarkdownListKind, MarkdownNostrEntity, MarkdownNostrHrp, MarkdownTableCell,
        MarkdownTimestampStyle,
    },
    shown_text::{SCALAR_BUDGET, grapheme_prefix, grapheme_suffix, scalar_prefix, text_run},
};

/// How many characters of a message are shown, as a reader counts them.
pub const MAX_CHARACTERS: usize = 8000;
pub const MAX_NODES: usize = 2000;
pub const MAX_DEPTH: usize = 24;
/// As many links as the back end reads for a preview.
pub const MAX_PREVIEW_LINKS: usize = 64;
/// What a picture without a description counts as: the page writes the word.
const IMAGE_LABEL_CHARACTERS: usize = 5;
/// The public viewer an event opens in: the app has no view of its own for a public note.
const VIEWER_BASE: &str = "https://njump.me/";
const ELLIPSIS: &str = "…";

/// What a bubble draws of a message's text.
#[derive(Clone, Default, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct MessageBody {
    /// None of them: there is nothing of Markdown to see, and the text is shown as it is.
    pub blocks: Vec<BodyBlock>,
    /// Not everything is shown: the text was cut, by MDK or by the bounds here.
    pub truncated: bool,
    /// MDK read the text as a chat message's and found something in it.
    pub parsed: bool,
    /// The links of the runs, each once, in the order they are first shown. A run names its link by its place here.
    pub links: Vec<LinkTarget>,
    /// The web links that may get a preview, in reading order. Nothing in code is one, and no picture's address.
    pub preview_links: Vec<String>,
    /// The first public event the message names.
    pub preview_reference: Option<PreviewReference>,
}
redact!(MessageBody);

/// A `note`, `nevent` or `naddr` a message names, and where it opens.
#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct PreviewReference {
    /// Bare and in lower case.
    pub reference: String,
    pub viewer: LinkTarget,
}
redact!(PreviewReference);

#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum BodyBlock {
    Paragraph {
        runs: Vec<BodyRun>,
    },
    /// `level` is 1, 2 or 3.
    Heading {
        level: u8,
        runs: Vec<BodyRun>,
    },
    Code {
        text: String,
        language: Option<String>,
    },
    Quote {
        blocks: Vec<BodyBlock>,
    },
    List {
        items: Vec<BodyListItem>,
        tight: bool,
    },
    Rule,
}
redact!(BodyBlock);

#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct BodyListItem {
    pub marker: BodyMarker,
    pub blocks: Vec<BodyBlock>,
}
redact!(BodyListItem);

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Type)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum BodyMarker {
    Bullet,
    /// `label` is the number with its "." or ")".
    Ordered {
        label: String,
    },
    Task {
        done: bool,
    },
}

/// A piece of text with one look.
#[derive(Clone, Default, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct BodyRun {
    pub text: String,
    pub bold: bool,
    pub italic: bool,
    pub strike: bool,
    pub mono: bool,
    /// Behind it, as of code.
    pub shaded: bool,
    /// The link is a picture's: it is named and never loaded.
    pub image_link: bool,
    /// Its place in the body's `links`.
    pub link: Option<u32>,
    pub part: BodyPart,
}
redact!(BodyRun);

/// What the text of a run is.
#[derive(Clone, Default, PartialEq, Eq, Serialize, Type)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum BodyPart {
    /// The text as it is.
    #[default]
    Text,
    /// Somebody or something named by a key. The text is the beginning and end of the key, for when the page knows no
    /// name. `at`: written as a mention, with "@" before it.
    Mention {
        entity: MarkdownNostrEntity,
        at: bool,
    },
    /// A moment, which the page writes. The text is the moment as the message has it.
    Moment {
        unix_seconds: String,
        style: MarkdownTimestampStyle,
    },
    /// A picture without a description: the page writes its word for one. The text is empty.
    ImageLabel,
}
redact!(BodyPart);

/// The look that the runs inside something share.
#[derive(Clone, Default)]
struct Style {
    bold: bool,
    italic: bool,
    strike: bool,
    mono: bool,
    shaded: bool,
    image_link: bool,
    /// Inside a link its own destination wins.
    link: Option<String>,
}

impl Style {
    fn linked(&self, link: Option<String>) -> Self {
        let mut style = self.clone();
        if style.link.is_none() {
            style.link = link;
        }
        style
    }
}

/// The body of a message's parsed Markdown.
pub fn message_body(document: &MarkdownDocument) -> MessageBody {
    let mut builder = Builder::default();
    let mut blocks = builder.blocks(&document.blocks, 0);
    let truncated = builder.truncated || document.truncated;
    let parsed = !document.blocks.is_empty();
    let (preview_links, preview_reference) = previews(document);
    if blocks.is_empty() {
        return MessageBody {
            truncated,
            parsed,
            preview_links,
            preview_reference,
            ..MessageBody::default()
        };
    }
    if builder.truncated {
        blocks.push(BodyBlock::Paragraph {
            runs: vec![BodyRun {
                text: ELLIPSIS.to_owned(),
                ..BodyRun::default()
            }],
        });
    }
    MessageBody {
        blocks,
        truncated,
        parsed,
        links: builder.links,
        preview_links,
        preview_reference,
    }
}

struct Builder {
    truncated: bool,
    characters: usize,
    nodes: usize,
    links: Vec<LinkTarget>,
}

impl Default for Builder {
    fn default() -> Self {
        Self {
            truncated: false,
            characters: MAX_CHARACTERS,
            nodes: MAX_NODES,
            links: Vec::new(),
        }
    }
}

fn bounded_run(raw: &str, max: usize) -> (String, bool) {
    let (bounded, cut) = scalar_prefix(raw, max.saturating_mul(SCALAR_BUDGET));
    (text_run(bounded), cut)
}

fn shows(text: &str) -> bool {
    text.chars().any(|c| !c.is_whitespace())
}

fn has_text(runs: &[BodyRun]) -> bool {
    runs.iter()
        .any(|run| run.part == BodyPart::ImageLabel || shows(&run.text))
}

/// The beginning and the end of a key.
pub fn short_bech32(bech32: &str) -> String {
    let (clean, _) = bounded_run(bech32, 64);
    if !grapheme_prefix(&clean, 16).cut {
        return clean;
    }
    format!(
        "{}{ELLIPSIS}{}",
        grapheme_prefix(&clean, 8).text,
        grapheme_suffix(&clean, 4)
    )
}

fn is_profile(entity: &MarkdownNostrEntity) -> bool {
    matches!(
        entity.hrp,
        MarkdownNostrHrp::Npub | MarkdownNostrHrp::Nprofile
    )
}

fn profile_link(entity: &MarkdownNostrEntity) -> Option<String> {
    let (bech32, _) = bounded_run(&entity.bech32, 512);
    is_profile(entity)
        .then(|| allowed_link(&format!("nostr:{bech32}"), None))
        .flatten()
}

/// A moment as a message has it: what is shown of one that no calendar can show.
fn moment_token(unix_seconds: &str, style: MarkdownTimestampStyle) -> String {
    use MarkdownTimestampStyle as S;
    let letter = match style {
        S::ShortTime => 't',
        S::LongTime => 'T',
        S::ShortDate => 'd',
        S::LongDate => 'D',
        S::ShortDateTime => 'f',
        S::LongDateTime => 'F',
        S::CompactDateTime => 's',
        S::CompactDateTimeSeconds => 'S',
        S::Relative => 'R',
    };
    format!("<t:{unix_seconds}:{letter}>")
}

impl Builder {
    fn take_node(&mut self) -> bool {
        if self.nodes > 0 {
            self.nodes -= 1;
            return true;
        }
        self.truncated = true;
        false
    }

    /// As much of text that is safe as there is room for.
    fn take(&mut self, text: &str) -> String {
        let kept = grapheme_prefix(text, self.characters);
        if kept.cut {
            self.truncated = true;
        }
        self.characters -= kept.count;
        kept.text.to_owned()
    }

    /// As much of what somebody wrote as there is room for, made safe.
    fn take_safe(&mut self, raw: &str) -> String {
        if self.characters == 0 {
            if !raw.is_empty() {
                self.truncated = true;
            }
            return String::new();
        }
        let (run, cut) = bounded_run(raw, self.characters);
        if cut {
            self.truncated = true;
        }
        self.take(&run)
    }

    fn blocks(&mut self, source: &[MarkdownBlock], depth: usize) -> Vec<BodyBlock> {
        if depth >= MAX_DEPTH {
            self.truncated = true;
            return Vec::new();
        }
        let mut out = Vec::new();
        for block in source {
            if !self.take_node() {
                break;
            }
            self.block(block, depth, &mut out);
        }
        out
    }

    fn block(&mut self, block: &MarkdownBlock, depth: usize, out: &mut Vec<BodyBlock>) {
        match block {
            MarkdownBlock::Paragraph { inlines } => {
                let runs = self.line(inlines, &Style::default(), 0);
                paragraph(runs, out);
            }
            MarkdownBlock::Heading { level, inlines } => {
                let runs = self.line(inlines, &Style::default(), 0);
                if has_text(&runs) {
                    let level = (*level).clamp(1, 3);
                    out.push(BodyBlock::Heading { level, runs });
                }
            }
            MarkdownBlock::ThematicBreak => out.push(BodyBlock::Rule),
            MarkdownBlock::CodeBlock {
                kind,
                info,
                content,
            } => {
                let language = (*kind == MarkdownCodeBlockKind::Fenced)
                    .then(|| bounded_run(info, 40).0)
                    .and_then(|info| info.split_whitespace().next().map(str::to_owned))
                    .map(|word| grapheme_prefix(&word, 40).text.to_owned());
                self.code(content, language, out);
            }
            MarkdownBlock::MathBlock { content } => self.code(content, None, out),
            MarkdownBlock::BlockQuote { blocks, .. } => {
                let blocks = self.blocks(blocks, depth + 1);
                quote(blocks, out);
            }
            MarkdownBlock::ListBlock { kind, tight, items } => {
                let mut shown = Vec::new();
                for (index, item) in items.iter().enumerate() {
                    if !self.take_node() {
                        break;
                    }
                    let blocks = self.blocks(&item.blocks, depth + 1);
                    if blocks.is_empty() {
                        continue;
                    }
                    let marker = match (item.checked, kind) {
                        (Some(done), _) => BodyMarker::Task { done },
                        (None, MarkdownListKind::Bullet { .. }) => BodyMarker::Bullet,
                        (None, MarkdownListKind::Ordered { start, delimiter }) => {
                            let number = u64::from(*start) + index as u64;
                            let closes = if delimiter == ")" { ")" } else { "." };
                            BodyMarker::Ordered {
                                label: format!("{number}{closes}"),
                            }
                        }
                    };
                    shown.push(BodyListItem { marker, blocks });
                }
                if !shown.is_empty() {
                    out.push(BodyBlock::List {
                        items: shown,
                        tight: *tight,
                    });
                }
            }
            // A bubble is too narrow for a table: a line for each row.
            MarkdownBlock::Table { header, rows, .. } => {
                if !self.take_node() {
                    return;
                }
                let runs = self.row(header, true);
                paragraph(runs, out);
                for row in rows {
                    if !self.take_node() {
                        return;
                    }
                    let runs = self.row(row, false);
                    paragraph(runs, out);
                }
            }
            MarkdownBlock::Details { summary, body, .. } => {
                let bold = Style {
                    bold: true,
                    ..Style::default()
                };
                let runs = self.line(summary, &bold, depth);
                paragraph(runs, out);
                // What is folded is shown too.
                let blocks = self.blocks(body, depth + 1);
                quote(blocks, out);
            }
        }
    }

    fn code(&mut self, content: &str, language: Option<String>, out: &mut Vec<BodyBlock>) {
        let text = self.take_safe(content);
        let text = text.trim_end_matches('\n');
        if shows(text) {
            out.push(BodyBlock::Code {
                text: text.to_owned(),
                language,
            });
        }
    }

    fn row(&mut self, cells: &[MarkdownTableCell], bold: bool) -> Vec<BodyRun> {
        let mut out = Vec::new();
        let style = Style {
            bold,
            ..Style::default()
        };
        for (index, cell) in cells.iter().enumerate() {
            if !self.take_node() {
                break;
            }
            if index > 0 && !out.is_empty() {
                let text = self.take("  ");
                self.push(&mut out, text, &Style::default(), BodyPart::Text);
            }
            self.inlines(&cell.inlines, &mut out, &style, 0);
        }
        out
    }

    fn line(&mut self, inlines: &[MarkdownInline], style: &Style, depth: usize) -> Vec<BodyRun> {
        let mut out = Vec::new();
        self.inlines(inlines, &mut out, style, depth);
        out
    }

    /// Whether there is text of it.
    fn inlines(
        &mut self,
        source: &[MarkdownInline],
        out: &mut Vec<BodyRun>,
        style: &Style,
        depth: usize,
    ) -> bool {
        if depth >= MAX_DEPTH {
            self.truncated = true;
            return false;
        }
        let mut emitted = false;
        for inline in source {
            if !self.take_node() {
                break;
            }
            emitted = self.inline(inline, out, style, depth) || emitted;
        }
        emitted
    }

    fn inline(
        &mut self,
        inline: &MarkdownInline,
        out: &mut Vec<BodyRun>,
        style: &Style,
        depth: usize,
    ) -> bool {
        match inline {
            MarkdownInline::Text { content } => self.append(content, out, style),
            MarkdownInline::SoftBreak => self.space(" ", out),
            MarkdownInline::HardBreak => self.space("\n", out),
            MarkdownInline::Code { content } | MarkdownInline::Math { content } => {
                let code = Style {
                    mono: true,
                    shaded: true,
                    ..style.clone()
                };
                self.append(content, out, &code)
            }
            MarkdownInline::Emph { children } => {
                let italic = Style {
                    italic: true,
                    ..style.clone()
                };
                self.inlines(children, out, &italic, depth + 1)
            }
            MarkdownInline::Strong { children } => {
                let bold = Style {
                    bold: true,
                    ..style.clone()
                };
                self.inlines(children, out, &bold, depth + 1)
            }
            MarkdownInline::Strikethrough { children } => {
                let strike = Style {
                    strike: true,
                    ..style.clone()
                };
                self.inlines(children, out, &strike, depth + 1)
            }
            MarkdownInline::Link {
                dest,
                children,
                classification,
                ..
            } => {
                let linked = style.linked(allowed_link(dest, Some(*classification)));
                self.inlines(children, out, &linked, depth + 1)
            }
            // Never loaded: that would tell its host who reads this.
            MarkdownInline::Image {
                dest,
                alt,
                classification,
                ..
            } => {
                let mut look = style.clone();
                if look.link.is_none()
                    && let Some(link) = allowed_link(dest, Some(*classification))
                {
                    look.link = Some(link);
                    look.image_link = true;
                }
                self.inlines(alt, out, &look, depth + 1) || self.image_label(out, &look)
            }
            MarkdownInline::Autolink {
                url,
                kind,
                classification,
            } => {
                let address = match kind {
                    MarkdownAutolinkKind::Email if !starts_with_mailto(url) => {
                        format!("mailto:{url}")
                    }
                    MarkdownAutolinkKind::Www => format!("https://{url}"),
                    _ => url.clone(),
                };
                let linked = style.linked(allowed_link(&address, Some(*classification)));
                self.append(url, out, &linked)
            }
            MarkdownInline::NostrMention { entity } => self.entity(entity, true, out, style),
            MarkdownInline::NostrUri { entity } => self.entity(entity, false, out, style),
            MarkdownInline::Timestamp {
                unix_seconds,
                style: written,
            } => {
                let text = self.take(&text_run(&moment_token(unix_seconds, *written)));
                let part = BodyPart::Moment {
                    unix_seconds: unix_seconds.clone(),
                    style: *written,
                };
                self.push(out, text, style, part)
            }
        }
    }

    fn entity(
        &mut self,
        entity: &MarkdownNostrEntity,
        at: bool,
        out: &mut Vec<BodyRun>,
        style: &Style,
    ) -> bool {
        let look = style.linked(profile_link(entity));
        let prefix = if at { "@" } else { "" };
        let text = self.take_safe(&format!("{prefix}{}", short_bech32(&entity.bech32)));
        let part = BodyPart::Mention {
            entity: entity.clone(),
            at,
        };
        self.push(out, text, &look, part)
    }

    fn image_label(&mut self, out: &mut Vec<BodyRun>, style: &Style) -> bool {
        if self.characters < IMAGE_LABEL_CHARACTERS {
            self.truncated = true;
            return false;
        }
        self.characters -= IMAGE_LABEL_CHARACTERS;
        out.push(self.run(String::new(), style, BodyPart::ImageLabel));
        true
    }

    fn append(&mut self, raw: &str, out: &mut Vec<BodyRun>, style: &Style) -> bool {
        let text = self.take_safe(raw);
        self.push(out, text, style, BodyPart::Text)
    }

    /// At most one blank line, and nothing before the text.
    fn space(&mut self, piece: &str, out: &mut Vec<BodyRun>) -> bool {
        let before: String = out
            .iter()
            .rev()
            .take(2)
            .rev()
            .map(|run| match run.part {
                // The page writes its word there.
                BodyPart::ImageLabel => "x",
                _ => run.text.as_str(),
            })
            .collect();
        let already = if piece == "\n" {
            before.ends_with("\n\n")
        } else {
            before.ends_with([' ', '\n'])
        };
        if before.is_empty() || already {
            return false;
        }
        let text = self.take(piece);
        self.push(out, text, &Style::default(), BodyPart::Text)
    }

    fn push(
        &mut self,
        out: &mut Vec<BodyRun>,
        text: String,
        style: &Style,
        part: BodyPart,
    ) -> bool {
        if text.is_empty() {
            return false;
        }
        out.push(self.run(text, style, part));
        true
    }

    fn run(&mut self, text: String, style: &Style, part: BodyPart) -> BodyRun {
        BodyRun {
            text,
            bold: style.bold,
            italic: style.italic,
            strike: style.strike,
            mono: style.mono,
            shaded: style.shaded,
            image_link: style.image_link,
            link: style.link.as_deref().map(|url| self.link(url)),
            part,
        }
    }

    /// The place of a link among the body's, where it is put when it is new.
    fn link(&mut self, url: &str) -> u32 {
        let at = self
            .links
            .iter()
            .position(|link| link.url == url)
            .unwrap_or_else(|| {
                self.links.push(link_target(url));
                self.links.len() - 1
            });
        u32::try_from(at).unwrap_or(u32::MAX)
    }
}

fn paragraph(runs: Vec<BodyRun>, out: &mut Vec<BodyBlock>) {
    if has_text(&runs) {
        out.push(BodyBlock::Paragraph { runs });
    }
}

fn quote(blocks: Vec<BodyBlock>, out: &mut Vec<BodyBlock>) {
    if !blocks.is_empty() {
        out.push(BodyBlock::Quote { blocks });
    }
}

fn starts_with_mailto(url: &str) -> bool {
    url.get(..7)
        .is_some_and(|start| start.eq_ignore_ascii_case("mailto:"))
}

/// What a message may preview: its web links in reading order, and the first `note`, `nevent` or `naddr` it names.
fn previews(document: &MarkdownDocument) -> (Vec<String>, Option<PreviewReference>) {
    let mut found = Found::default();
    found.blocks(&document.blocks);
    let reference = found.reference.map(|reference| PreviewReference {
        viewer: link_target(&format!("{VIEWER_BASE}{reference}")),
        reference,
    });
    (found.links, reference)
}

#[derive(Default)]
struct Found {
    links: Vec<String>,
    reference: Option<String>,
}

impl Found {
    fn link(&mut self, link: String) {
        let web = ["http:", "https:"]
            .iter()
            .any(|scheme| link.starts_with(scheme));
        if web && self.links.len() < MAX_PREVIEW_LINKS {
            self.links.push(link);
        }
    }

    fn names(&mut self, raw: &str) {
        if self.reference.is_none() {
            self.reference = event_reference(raw);
        }
    }

    fn blocks(&mut self, blocks: &[MarkdownBlock]) {
        for block in blocks {
            match block {
                MarkdownBlock::Paragraph { inlines } | MarkdownBlock::Heading { inlines, .. } => {
                    self.inlines(inlines);
                }
                MarkdownBlock::BlockQuote { blocks, .. } => self.blocks(blocks),
                MarkdownBlock::ListBlock { items, .. } => {
                    for item in items {
                        self.blocks(&item.blocks);
                    }
                }
                MarkdownBlock::Table { header, rows, .. } => {
                    for cell in header.iter().chain(rows.iter().flatten()) {
                        self.inlines(&cell.inlines);
                    }
                }
                MarkdownBlock::Details { summary, body, .. } => {
                    self.inlines(summary);
                    self.blocks(body);
                }
                MarkdownBlock::ThematicBreak
                | MarkdownBlock::CodeBlock { .. }
                | MarkdownBlock::MathBlock { .. } => {}
            }
        }
    }

    fn inlines(&mut self, inlines: &[MarkdownInline]) {
        for inline in inlines {
            match inline {
                MarkdownInline::Emph { children }
                | MarkdownInline::Strong { children }
                | MarkdownInline::Strikethrough { children } => self.inlines(children),
                MarkdownInline::Link {
                    dest,
                    classification,
                    ..
                } => {
                    if let Some(link) = allowed_link(dest, Some(*classification)) {
                        if link.starts_with("nostr:") {
                            self.names(&link);
                        } else {
                            self.link(link);
                        }
                    }
                }
                MarkdownInline::Autolink {
                    url,
                    kind,
                    classification,
                } => {
                    let address = match kind {
                        MarkdownAutolinkKind::Email => continue,
                        MarkdownAutolinkKind::Www => format!("https://{url}"),
                        MarkdownAutolinkKind::Uri => url.clone(),
                    };
                    if let Some(link) = allowed_link(&address, Some(*classification)) {
                        self.link(link);
                    }
                }
                MarkdownInline::NostrMention { entity } | MarkdownInline::NostrUri { entity } => {
                    self.names(&entity.bech32);
                }
                _ => {}
            }
        }
    }
}

/// The bare, lower-case `note`, `nevent` or `naddr` in a reference (with or without `nostr:`), or None.
pub fn event_reference(raw: &str) -> Option<String> {
    let text = raw.trim().to_lowercase();
    let text = text.strip_prefix("nostr:").unwrap_or(&text);
    let data = ["note1", "nevent1", "naddr1"]
        .iter()
        .find_map(|prefix| text.strip_prefix(prefix))?;
    // Bech32's data letters: no `1`, `b`, `i` or `o`.
    let letters = |c: char| matches!(c, '0' | '2'..='9' | 'a' | 'c'..='h' | 'j'..='n' | 'p'..='z');
    (!data.is_empty() && data.chars().all(letters)).then(|| text.to_owned())
}

#[cfg(test)]
#[path = "message_body_tests.rs"]
mod tests;
