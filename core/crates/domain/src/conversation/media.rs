// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise's MDK v0.19.0: crates/marmot-uniffi/src/conversions/media.rs (what a timeline row contains).
//! The attachments a message names. Their bytes are read elsewhere.

use marmot_app as app;
use pc_media::kinds::{MediaAttachmentKind, canonical_media_type, file_extension};
use serde::Serialize;
use specta::Type;

use crate::{
    error::MediaAttachmentRejectionKind,
    ipc::{U64Text, from_native, redact},
    media::read::document::DocumentFormat,
};

from_native! {
    EncryptedMediaVersion from app::EncryptedMediaVersion { V1, V2 }
}

/// Where the encrypted bytes are. Never loaded by the web view.
#[derive(Clone, PartialEq, Eq, Serialize, Type)]
pub struct MediaLocator {
    pub kind: String,
    pub value: String,
}
redact!(MediaLocator);

#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct MediaAttachmentReference {
    pub locators: Vec<MediaLocator>,
    pub ciphertext_sha256: String,
    pub plaintext_sha256: String,
    pub nonce_hex: String,
    pub file_name: String,
    pub media_type: String,
    pub version: EncryptedMediaVersion,
    pub source_epoch: U64Text,
    /// Only of an attachment uploaded here. Give it back unchanged when sending the reference.
    pub source_epoch_identity: Option<String>,
    pub dim: Option<String>,
    pub thumbhash: Option<String>,
    /// What it is, by its type and its name. SVG is no picture: it is a document that can have scripts.
    pub kind: MediaAttachmentKind,
    /// A GIF: it plays where it is, and is not in the gallery.
    pub is_gif: bool,
    /// What its name ends in, or its type's usual ending when the name has none that is safe: shown with its size.
    pub extension: String,
    /// How the app reads what is in it; none for what it does not read.
    pub document_format: Option<DocumentFormat>,
}
redact!(MediaAttachmentReference);

/// What an attachment is, as its type and its name say.
pub struct Nature {
    pub kind: MediaAttachmentKind,
    pub is_gif: bool,
    pub extension: String,
    pub document_format: Option<DocumentFormat>,
}

impl Nature {
    pub fn of(media_type: &str, file_name: &str) -> Self {
        Self {
            kind: MediaAttachmentKind::classify(media_type, Some(file_name)),
            is_gif: canonical_media_type(media_type) == "image/gif",
            extension: file_extension(media_type, Some(file_name)),
            document_format: DocumentFormat::of(media_type, file_name),
        }
    }
}

impl TryFrom<app::MediaAttachmentReference> for MediaAttachmentReference {
    type Error = app::AppError;

    fn try_from(value: app::MediaAttachmentReference) -> Result<Self, Self::Error> {
        let Nature {
            kind,
            is_gif,
            extension,
            document_format,
        } = Nature::of(&value.media_type, &value.file_name);
        Ok(Self {
            locators: value
                .locators
                .into_iter()
                .map(|locator| MediaLocator {
                    kind: locator.kind,
                    value: locator.value,
                })
                .collect(),
            ciphertext_sha256: value.ciphertext_sha256,
            plaintext_sha256: value.plaintext_sha256,
            nonce_hex: value.nonce_hex,
            file_name: value.file_name,
            media_type: value.media_type,
            version: app::EncryptedMediaVersion::parse(&value.version)?.into(),
            source_epoch: U64Text(value.source_epoch),
            source_epoch_identity: value.source_epoch_identity,
            dim: value.dim,
            thumbhash: value.thumbhash,
            kind,
            is_gif,
            extension,
            document_format,
        })
    }
}

/// Why an attachment was rejected. Choose the placeholder by `kind`.
#[derive(Clone, PartialEq, Eq, Serialize, Type)]
pub struct MediaAttachmentRejection {
    pub kind: MediaAttachmentRejectionKind,
    /// For developers. It quotes nothing of the message.
    pub detail: String,
}
redact!(MediaAttachmentRejection);

/// One attachment, at its place among all of the message's, rejected ones included.
#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum MediaAttachmentOutcome {
    Accepted {
        attachment_index: u32,
        // Boxed: the reference is several times larger than a rejection. Serde and specta see through the box.
        reference: Box<MediaAttachmentReference>,
    },
    Rejected {
        attachment_index: u32,
        rejection: MediaAttachmentRejection,
    },
}
redact!(MediaAttachmentOutcome);

impl From<app::MediaAttachmentOutcome> for MediaAttachmentOutcome {
    fn from(value: app::MediaAttachmentOutcome) -> Self {
        match value {
            app::MediaAttachmentOutcome::Accepted {
                attachment_index,
                reference,
            } => match MediaAttachmentReference::try_from(*reference) {
                Ok(reference) => Self::Accepted {
                    attachment_index,
                    reference: Box::new(reference),
                },
                // The parser accepts known versions only. If that ever changes, the attachment stays visible.
                Err(_) => Self::Rejected {
                    attachment_index,
                    rejection: MediaAttachmentRejection {
                        kind: MediaAttachmentRejectionKind::UnsupportedFormat,
                        detail: "media version is not supported".to_owned(),
                    },
                },
            },
            app::MediaAttachmentOutcome::Rejected {
                attachment_index,
                rejection,
            } => Self::Rejected {
                attachment_index,
                rejection: MediaAttachmentRejection {
                    kind: rejection.kind.into(),
                    detail: rejection.detail,
                },
            },
        }
    }
}

/// The attachments of a row, in order. A broken one is rejected at its place; the text and the others stay.
pub fn timeline_media_outcomes(
    media: Option<&serde_json::Value>,
    source_epoch: Option<u64>,
) -> Vec<MediaAttachmentOutcome> {
    app::media_attachment_outcomes_from_media_json(media, source_epoch, false)
        .into_iter()
        .map(Into::into)
        .collect()
}

#[cfg(test)]
pub(super) mod tests {
    use serde_json::{Value, json};

    use super::*;

    pub(in crate::conversation) fn imeta_tag(
        byte: u8,
        media_type: &str,
        file_name: &str,
    ) -> Vec<String> {
        vec![
            "imeta".to_owned(),
            "v encrypted-media-v1".to_owned(),
            format!(
                "locator blossom-v1 https://media.example/{}.bin",
                hex::encode([byte; 32])
            ),
            format!("ciphertext_sha256 {}", hex::encode([byte; 32])),
            format!(
                "plaintext_sha256 {}",
                hex::encode([byte.wrapping_add(1); 32])
            ),
            format!("nonce {}", hex::encode([byte; 12])),
            format!("m {media_type}"),
            format!("filename {file_name}"),
        ]
    }

    fn outcomes(media: Value, epoch: u64) -> Value {
        serde_json::to_value(timeline_media_outcomes(Some(&media), Some(epoch))).expect("serialise")
    }

    #[test]
    fn an_attachment_keeps_its_reference_and_the_messages_epoch() {
        let mut tag = imeta_tag(0x11, "image/png", "diagram.png");
        tag.push("dim 800x600".to_owned());
        let media = outcomes(json!({ "imeta": [tag] }), u64::MAX);
        assert_eq!(media.as_array().expect("a list").len(), 1);
        assert_eq!(
            (&media[0]["type"], &media[0]["attachmentIndex"]),
            (&json!("accepted"), &json!(0))
        );
        let reference = &media[0]["reference"];
        assert_eq!(reference["fileName"], "diagram.png");
        assert_eq!(reference["mediaType"], "image/png");
        assert_eq!(reference["version"], "v1");
        assert_eq!(reference["dim"], "800x600");
        assert_eq!(reference["sourceEpoch"], u64::MAX.to_string(), "exact");
        assert_eq!(
            (
                &reference["kind"],
                &reference["isGif"],
                &reference["extension"]
            ),
            (&json!("image"), &json!(false), &json!("png"))
        );
        assert_eq!(reference["documentFormat"], Value::Null);
        assert_eq!(reference["nonceHex"], "11".repeat(12));
        assert_eq!(reference["locators"][0]["kind"], "blossom-v1");

        let mut tag = imeta_tag(0x11, "image/png", "diagram.png");
        tag[1] = "v encrypted-media-v2".to_owned();
        tag[2] = "locator blossom-v1 http://10.0.0.1/blob".to_owned();
        let media = outcomes(json!({ "imeta": [tag] }), 9);
        assert_eq!(media[0]["reference"]["version"], "v2");
    }

    #[test]
    fn a_reference_says_what_its_attachment_is() {
        let gif = Nature::of("Image/GIF", "party");
        assert_eq!((gif.kind, gif.is_gif), (MediaAttachmentKind::Image, true));
        assert_eq!(gif.extension, "gif", "the type's, as the name has none");
        let svg = Nature::of("image/svg+xml", "logo.svg");
        assert_eq!(
            (svg.kind, svg.is_gif),
            (MediaAttachmentKind::Unsupported, false)
        );
        let plan = Nature::of("application/pdf", "Plan.PDF");
        assert_eq!(plan.kind, MediaAttachmentKind::Document);
        assert_eq!(plan.extension, "pdf");
        assert_eq!(plan.document_format, None, "the web view reads no PDF");
        let card = Nature::of("application/octet-stream", "ella.vcf");
        assert_eq!(card.document_format, Some(DocumentFormat::Contact));
        assert_eq!(Nature::of("text/plain", "noname").extension, "txt");
    }

    #[test]
    fn rejected_attachments_stay_at_their_place_with_a_reason() {
        let mut missing_nonce = imeta_tag(0x22, "video/mp4", "clip.mp4");
        missing_nonce.retain(|field| !field.starts_with("nonce "));
        let legacy = vec![
            "imeta",
            "url https://media.example/legacy.bin",
            "m image/jpeg",
            "v mip04-v2",
        ];
        let media = outcomes(
            json!({ "imeta": [
                imeta_tag(0x11, "image/png", "ok.png"),
                legacy,
                missing_nonce,
                42,
                imeta_tag(0x33, "audio/ogg", "voice.ogg"),
            ] }),
            1,
        );
        let kinds: Vec<_> = media
            .as_array()
            .expect("a list")
            .iter()
            .map(|outcome| {
                outcome["rejection"]["kind"]
                    .as_str()
                    .unwrap_or("accepted")
                    .to_owned()
            })
            .collect();
        assert_eq!(
            kinds,
            [
                "accepted",
                "unsupportedFormat",
                "missingField",
                "invalidStructure",
                "accepted"
            ]
        );
        for (index, outcome) in media.as_array().expect("a list").iter().enumerate() {
            assert_eq!(outcome["attachmentIndex"], index);
        }
        assert!(!media[1].to_string().contains("media.example"));
    }

    #[test]
    fn a_list_that_cannot_be_read_is_one_rejected_attachment_and_none_is_none() {
        for corrupt in [json!({ "imeta": "nope" }), json!("{not-json")] {
            let media = outcomes(corrupt, 1);
            assert_eq!(media.as_array().expect("a list").len(), 1);
            assert_eq!(media[0]["rejection"]["kind"], "invalidStructure");
        }
        assert!(timeline_media_outcomes(None, Some(1)).is_empty());
        assert!(timeline_media_outcomes(Some(&json!({})), Some(1)).is_empty());
    }

    #[test]
    fn a_version_this_app_does_not_know_is_rejected_not_lost() {
        let native = app::media_attachment_outcomes_from_media_json(
            Some(&json!({ "imeta": [imeta_tag(0x11, "image/png", "PRIVATE.png")] })),
            Some(1),
            false,
        );
        let Some(app::MediaAttachmentOutcome::Accepted { mut reference, .. }) =
            native.into_iter().next()
        else {
            panic!("expected an accepted attachment");
        };
        let known = MediaAttachmentReference::try_from((*reference).clone()).expect("known");
        assert!(!format!("{known:?} {:?}", known.locators).contains("PRIVATE"));
        reference.version = "future-media-version".to_owned();
        let outcome = MediaAttachmentOutcome::from(app::MediaAttachmentOutcome::Accepted {
            attachment_index: 3,
            reference,
        });
        assert_eq!(format!("{outcome:?}"), "MediaAttachmentOutcome { .. }");
        let value = serde_json::to_value(outcome).expect("serialise");
        assert_eq!(value["attachmentIndex"], 3);
        assert_eq!(value["rejection"]["kind"], "unsupportedFormat");
    }

    #[test]
    fn every_reason_keeps_its_name() {
        use app::MediaAttachmentRejectionKind as Kind;
        for (native, expected) in [
            (Kind::InvalidStructure, "invalidStructure"),
            (Kind::UnsupportedFormat, "unsupportedFormat"),
            (Kind::MissingField, "missingField"),
            (Kind::DuplicateField, "duplicateField"),
            (Kind::MalformedField, "malformedField"),
        ] {
            assert_eq!(
                serde_json::to_value(MediaAttachmentRejectionKind::from(native)).expect("wire"),
                expected
            );
        }
    }
}
