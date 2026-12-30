// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise's MDK v0.19.0: crates/marmot-uniffi/src/conversions/common.rs (markdown_content_tokens).
//! Which messages have Markdown, and what a bubble draws of it. The parsing, the body and their bounds are the crate
//! pc-rules (`markdown`, `message_body` and `link_policy` there), whose items this module names again.

pub use pc_rules::link_policy::{LinkAction, LinkHost, LinkTarget, link_target};
pub use pc_rules::markdown::*;
pub use pc_rules::message_body::{
    BodyBlock, BodyListItem, BodyMarker, BodyPart, BodyRun, MessageBody, PreviewReference,
};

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

/// What a bubble draws of a message's text: nothing of any but chat text.
pub fn message_body(kind: u64, tags: &[Vec<String>], plaintext: &str) -> MessageBody {
    pc_rules::message_body::message_body(&markdown_content_tokens(kind, tags, plaintext))
}

#[cfg(test)]
mod tests {
    use super::*;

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
}
