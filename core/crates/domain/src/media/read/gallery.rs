// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise, in whitenoise-ios/whitenoise-ios/Conversation/: TranscriptAttachmentHistory.swift
// (TranscriptHistoryPages, TranscriptAttachmentHistory)
//! What the viewer pages through: a chat's pictures and films, oldest first. The command that reads them is
//! `media_gallery` in api/search.rs.

use std::collections::HashMap;

use pc_media::kinds::MediaAttachmentKind;
use serde::Serialize;
use specta::Type;

use super::history::AttachmentEntry;
use crate::{
    conversation::MediaAttachmentOutcome,
    ipc::{U64Text, redact},
};

/// The places of the attachment history read at once.
pub const PAGE_PLACES: u32 = 100;

/// What the viewer pages through.
#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum MediaGalleryRead {
    Gallery {
        /// Oldest first; an album in its order.
        entries: Vec<AttachmentEntry>,
        /// Where the older ones go on; none at the oldest.
        older: Option<U64Text>,
        /// Of the newest page read: ask `attachmentHistoryVersion` what changed since.
        version: U64Text,
        /// The attachments looked at for it, of every kind.
        checked: u32,
    },
    /// The attachments changed while they were read, or the place to go on from is gone: ask again around what is shown.
    Stale,
}
redact!(MediaGalleryRead);

/// A picture or a film of a delivered message. Not a GIF, which plays where it is.
pub fn in_gallery(entry: &AttachmentEntry) -> bool {
    let MediaAttachmentOutcome::Accepted { reference, .. } = &entry.attachment else {
        return false;
    };
    let shown = matches!(
        reference.kind,
        MediaAttachmentKind::Image | MediaAttachmentKind::Video
    );
    shown
        && !reference.is_gif
        && !entry.message_id_hex.is_empty()
        && !entry.source_message_id_hex.is_empty()
}

fn index_of(entry: &AttachmentEntry) -> u32 {
    match &entry.attachment {
        MediaAttachmentOutcome::Accepted {
            attachment_index, ..
        }
        | MediaAttachmentOutcome::Rejected {
            attachment_index, ..
        } => *attachment_index,
    }
}

/// Oldest first, of entries read newest first: the messages turned around, each message's attachments in their order. An
/// album read in two pages stays together.
pub fn chronological(newest_first: Vec<AttachmentEntry>) -> Vec<AttachmentEntry> {
    let mut places: HashMap<String, usize> = HashMap::new();
    let mut albums: Vec<Vec<AttachmentEntry>> = Vec::new();
    for entry in newest_first {
        match places.get(&entry.message_id_hex) {
            Some(&place) => albums[place].push(entry),
            None => {
                places.insert(entry.message_id_hex.clone(), albums.len());
                albums.push(vec![entry]);
            }
        }
    }
    albums
        .into_iter()
        .rev()
        .flat_map(|mut album| {
            album.sort_by_key(index_of);
            album
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        conversation::{EncryptedMediaVersion, MediaAttachmentReference},
        media::read::{AttachmentCategory, AttachmentRole},
    };

    fn entry(message: &str, index: u32, media_type: &str, file_name: &str) -> AttachmentEntry {
        let nature = crate::conversation::Nature::of(media_type, file_name);
        AttachmentEntry {
            message_id_hex: message.to_owned(),
            source_message_id_hex: message.to_owned(),
            sender: "aa".to_owned(),
            timeline_at: 1,
            received_at: 1,
            source_epoch: None,
            category: AttachmentCategory::Image,
            role: AttachmentRole::Shared,
            attachment: MediaAttachmentOutcome::Accepted {
                attachment_index: index,
                reference: Box::new(MediaAttachmentReference {
                    locators: Vec::new(),
                    ciphertext_sha256: String::new(),
                    plaintext_sha256: String::new(),
                    nonce_hex: String::new(),
                    file_name: file_name.to_owned(),
                    media_type: media_type.to_owned(),
                    version: EncryptedMediaVersion::V2,
                    source_epoch: U64Text(0),
                    source_epoch_identity: None,
                    dim: None,
                    thumbhash: None,
                    kind: nature.kind,
                    is_gif: nature.is_gif,
                    extension: nature.extension,
                    document_format: nature.document_format,
                }),
            },
        }
    }

    fn picture(message: &str, index: u32) -> AttachmentEntry {
        entry(message, index, "image/jpeg", "a.jpg")
    }

    fn places(entries: &[AttachmentEntry]) -> Vec<(String, u32)> {
        entries
            .iter()
            .map(|entry| (entry.message_id_hex.clone(), index_of(entry)))
            .collect()
    }

    #[test]
    fn pictures_and_films_of_delivered_messages_are_in_the_gallery() {
        assert!(in_gallery(&picture("m", 0)));
        assert!(in_gallery(&entry("m", 0, "video/mp4", "a.mp4")));
        assert!(!in_gallery(&entry("m", 0, "image/gif", "a.gif")), "a GIF");
        assert!(!in_gallery(&entry("m", 0, "audio/ogg", "a.ogg")));
        assert!(!in_gallery(&entry("m", 0, "application/pdf", "a.pdf")));
        assert!(
            !in_gallery(&entry("m", 0, "image/svg+xml", "a.svg")),
            "SVG is a document"
        );
        let mut pending = picture("m", 0);
        pending.source_message_id_hex.clear();
        assert!(!in_gallery(&pending), "not delivered");
        let mut rejected = picture("m", 0);
        rejected.attachment = MediaAttachmentOutcome::Rejected {
            attachment_index: 0,
            rejection: crate::conversation::MediaAttachmentRejection {
                kind: crate::error::MediaAttachmentRejectionKind::UnsupportedFormat,
                detail: String::new(),
            },
        };
        assert!(!in_gallery(&rejected));
    }

    #[test]
    fn the_gallery_is_oldest_first_with_each_album_in_its_order() {
        // Newest first, as the history is read; the album of "b" in two pages, its places out of order.
        let read = vec![
            picture("c", 0),
            picture("b", 2),
            picture("b", 0),
            picture("a", 0),
            picture("b", 1),
        ];
        let expected = [("a", 0), ("b", 0), ("b", 1), ("b", 2), ("c", 0)]
            .map(|(message, index)| (message.to_owned(), index));
        assert_eq!(places(&chronological(read)), expected);
    }
}
