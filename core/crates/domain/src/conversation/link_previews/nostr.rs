// SPDX-License-Identifier: AGPL-3.0-only
// Translated from whitenoise-mac/whitenoise-mac/Core/LinkPreview/NostrEventPreview.swift and
// whitenoise-mac/whitenoise-mac/Features/Conversation/NostrEventPreviewStore.swift (apply), over MDK v0.19.0's
// crates/marmot-uniffi/src/commands/public_event_preview.rs
//! What a card shows for a public Nostr event a message links (`note`, `nevent`, `naddr`): a short text note in full, a
//! long-form article as a title card, anything else as a pointer. MDK fetches the event, checks its signature and keeps it;
//! this only reads the JSON it hands back.

use marmot_app::{PublicEventPreview, PublicEventPreviewRead};
use serde::{Deserialize, Serialize};
use specta::Type;

use super::text::{note_text, peer_line};
use crate::{ipc::redact, people::image_url};

const TEXT_NOTE: u16 = 1;
const LONG_FORM_ARTICLE: u16 = 30023;
/// A note is shown, not read in full: anything longer is cut, and the card links to the rest.
pub(crate) const MAX_NOTE_CHARS: usize = 600;
const MAX_TITLE_CHARS: usize = 200;
const MAX_SUMMARY_CHARS: usize = 300;

/// What MDK keeps of a referenced event.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum NostrEventPreviewState {
    /// The card is set.
    Present,
    /// The author asked for the event to be deleted (NIP-09).
    Deleted,
    /// Nothing is kept. A later fetch may find it.
    Missing,
    /// Not a `note`, `nevent`, `naddr` or hex event id.
    Unsupported,
}

#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum NostrEventBody {
    /// Kind 1. Plain text, never Markdown: other clients publish it raw.
    Note { text: String },
    /// Kind 30023 (NIP-23).
    #[serde(rename_all = "camelCase")]
    Article {
        title: Option<String>,
        summary: Option<String>,
        /// Only an address that may be fetched from.
        image_url: Option<String>,
    },
    /// Any other kind: the card names the author and opens the event on njump.me.
    Other,
}
redact!(NostrEventBody);

#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct NostrEventCard {
    /// In lower case.
    pub author_id_hex: String,
    /// Unix seconds (the largest `u32` after 2106): an article's `published_at`, else the event's `created_at`.
    pub created_at: u32,
    pub body: NostrEventBody,
}
redact!(NostrEventCard);

#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct NostrEventPreview {
    /// As it was asked for.
    pub reference: String,
    pub state: NostrEventPreviewState,
    /// Only when the state is `present` and the event can be read. Without it there is no card.
    pub card: Option<NostrEventCard>,
}
redact!(NostrEventPreview);

impl From<PublicEventPreviewRead> for NostrEventPreview {
    fn from(read: PublicEventPreviewRead) -> Self {
        let (state, card) = match read.preview {
            PublicEventPreview::Present { event_json, .. } => {
                (NostrEventPreviewState::Present, parse(&event_json))
            }
            PublicEventPreview::Deleted => (NostrEventPreviewState::Deleted, None),
            PublicEventPreview::Missing => (NostrEventPreviewState::Missing, None),
            PublicEventPreview::Unsupported => (NostrEventPreviewState::Unsupported, None),
        };
        Self {
            reference: read.reference,
            state,
            card,
        }
    }
}

#[derive(Deserialize)]
struct SignedEvent {
    pubkey: String,
    created_at: u64,
    kind: u16,
    tags: Vec<Vec<String>>,
    content: String,
}

impl SignedEvent {
    fn tag(&self, name: &str) -> Option<&str> {
        self.tags
            .iter()
            .find(|tag| tag.len() > 1 && tag[0] == name)
            .map(|tag| tag[1].as_str())
    }
}

/// The card of the signed event MDK checked. None only when the JSON is not an event.
pub(crate) fn parse(event_json: &str) -> Option<NostrEventCard> {
    let event: SignedEvent = serde_json::from_str(event_json).ok()?;
    if event.pubkey.len() != 64 || !event.pubkey.bytes().all(|b| b.is_ascii_hexdigit()) {
        return None;
    }
    let author_id_hex = event.pubkey.to_ascii_lowercase();
    let (created_at, body) = match event.kind {
        TEXT_NOTE => (
            event.created_at,
            NostrEventBody::Note {
                text: note_text(&event.content, MAX_NOTE_CHARS),
            },
        ),
        LONG_FORM_ARTICLE => (
            event
                .tag("published_at")
                .and_then(|value| value.trim().parse::<u64>().ok())
                .unwrap_or(event.created_at),
            NostrEventBody::Article {
                title: event
                    .tag("title")
                    .and_then(|raw| peer_line(raw, MAX_TITLE_CHARS)),
                summary: event
                    .tag("summary")
                    .and_then(|raw| peer_line(raw, MAX_SUMMARY_CHARS)),
                image_url: event
                    .tag("image")
                    .and_then(|raw| (raw.trim().len() <= super::MAX_URL_BYTES).then_some(raw))
                    .and_then(image_url)
                    .map(String::from),
            },
        ),
        _ => (event.created_at, NostrEventBody::Other),
    };
    Some(NostrEventCard {
        author_id_hex,
        created_at: u32::try_from(created_at).unwrap_or(u32::MAX),
        body,
    })
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    const AUTHOR: &str = "ABABABABABABABABABABABABABABABABABABABABABABABABABABABABABABABAB";

    fn event(kind: u16, content: &str, tags: serde_json::Value) -> String {
        json!({
            "id": "00".repeat(32), "sig": "00".repeat(64), "pubkey": AUTHOR,
            "created_at": 1_760_000_000, "kind": kind, "tags": tags, "content": content,
        })
        .to_string()
    }

    #[test]
    fn a_text_note_is_drawn_in_full_and_its_author_in_lower_case() {
        let card = parse(&event(1, "Hello\n\n\n\nworld", json!([]))).expect("card");
        assert_eq!(card.author_id_hex, AUTHOR.to_ascii_lowercase());
        assert_eq!(card.created_at, 1_760_000_000);
        assert!(
            card.body
                == NostrEventBody::Note {
                    text: "Hello\n\nworld".into()
                }
        );
    }

    #[test]
    fn an_article_is_a_title_card_dated_when_it_was_published() {
        let tags = json!([
            ["title", "  How \n Marmot\u{202E} works "],
            ["summary", "s".repeat(400)],
            ["image", "https://cdn.example.com/cover.png"],
            ["published_at", "1700000000"],
        ]);
        let card = parse(&event(30023, "# body", tags)).expect("card");
        assert_eq!(card.created_at, 1_700_000_000);
        assert!(
            card.body
                == NostrEventBody::Article {
                    title: Some("How Marmot works".into()),
                    summary: Some("s".repeat(300)),
                    image_url: Some("https://cdn.example.com/cover.png".into()),
                }
        );
    }

    #[test]
    fn an_article_picture_that_may_not_be_fetched_is_left_out() {
        for image in [
            "http://cdn.example.com/a.png",
            "https://127.0.0.1/a.png",
            "https://cdn.example.com:8443/a.png",
        ] {
            let card = parse(&event(30023, "", json!([["image", image]]))).expect("card");
            assert!(
                card.body
                    == NostrEventBody::Article {
                        title: None,
                        summary: None,
                        image_url: None
                    },
                "{image}"
            );
        }
    }

    #[test]
    fn any_other_kind_is_a_pointer_and_what_is_no_event_has_no_card() {
        let card = parse(&event(7, "+", json!([]))).expect("card");
        assert!(card.body == NostrEventBody::Other);
        assert!(parse("{}").is_none());
        assert!(parse(&event(1, "x", json!([])).replace(AUTHOR, "nothex")).is_none());
    }

    #[test]
    fn a_read_maps_to_its_state_and_only_a_present_one_has_a_card() {
        let present = NostrEventPreview::from(PublicEventPreviewRead {
            reference: "note1x".into(),
            preview: PublicEventPreview::Present {
                event_json: event(1, "hi", json!([])),
                fetched_at: 7,
                share_reference: None,
            },
        });
        assert_eq!(present.state, NostrEventPreviewState::Present);
        assert!(present.card.is_some());
        for (preview, state) in [
            (PublicEventPreview::Deleted, NostrEventPreviewState::Deleted),
            (PublicEventPreview::Missing, NostrEventPreviewState::Missing),
            (
                PublicEventPreview::Unsupported,
                NostrEventPreviewState::Unsupported,
            ),
        ] {
            let read = NostrEventPreview::from(PublicEventPreviewRead {
                reference: "note1x".into(),
                preview,
            });
            assert_eq!(read.state, state);
            assert!(read.card.is_none());
        }
        assert_eq!(format!("{present:?}"), "NostrEventPreview { .. }");
    }
}
