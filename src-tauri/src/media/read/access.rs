// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise's MDK v0.19.0: crates/marmot-uniffi/src/conversions/attachment_access.rs and the limits of
// commands/attachment_access.rs and attachment_controls.rs
//! Which attachment is meant, and whether its bytes are kept on this device.

use marmot_app as app;
use serde::{Deserialize, Serialize};
use specta::Type;

use crate::{error::CommandError, ipc::redact};

/// One attachment of a message, at its place among all of the message's, rejected ones included.
#[derive(Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct AttachmentLocalTarget {
    pub message_id_hex: String,
    /// Of the message the attachment is in, not of an answer to it.
    pub source_message_id_hex: String,
    pub attachment_index: u32,
}
redact!(AttachmentLocalTarget);

impl From<AttachmentLocalTarget> for app::AttachmentLocalTarget {
    fn from(value: AttachmentLocalTarget) -> Self {
        Self {
            message_id_hex: value.message_id_hex,
            source_message_id_hex: value.source_message_id_hex,
            attachment_index: value.attachment_index,
        }
    }
}

/// The most attachments one call is about.
pub(crate) fn within_limit(
    targets: Vec<AttachmentLocalTarget>,
    what: &str,
) -> Result<Vec<app::AttachmentLocalTarget>, CommandError> {
    if targets.len() > app::MAX_ATTACHMENT_ASSET_LOOKUPS {
        return Err(CommandError::InvalidMediaReference {
            details: format!("too many attachment {what}"),
        });
    }
    Ok(targets.into_iter().map(Into::into).collect())
}

/// Whether an attachment can be read here.
#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct AttachmentLocalAsset {
    /// Null when no bytes are kept here, which says nothing about a download. It goes into the attachment's address: do not
    /// take it apart or store it.
    pub reference: Option<String>,
    /// How long the whole attachment is. 0 also without a reference.
    #[specta(type = u32)]
    pub byte_count: u64,
}
redact!(AttachmentLocalAsset);

impl From<Option<app::AttachmentLocalAsset>> for AttachmentLocalAsset {
    fn from(value: Option<app::AttachmentLocalAsset>) -> Self {
        Self {
            byte_count: value.as_ref().map_or(0, |asset| asset.byte_count),
            reference: value.map(|asset| asset.reference.to_opaque()),
        }
    }
}

#[cfg(test)]
pub(super) mod tests {
    use super::*;

    pub(in crate::media::read) const LOCATOR: &str =
        "1:00112233445566778899aabbccddeeff:ffeeddccbbaa99887766554433221100";

    pub(in crate::media::read) fn target() -> AttachmentLocalTarget {
        AttachmentLocalTarget {
            message_id_hex: "PRIVATE".to_owned(),
            source_message_id_hex: "PRIVATE".to_owned(),
            attachment_index: 3,
        }
    }

    #[test]
    fn what_is_not_kept_is_not_an_empty_file() {
        let absent = AttachmentLocalAsset::from(None);
        assert_eq!((absent.reference, absent.byte_count), (None, 0));
        let empty = AttachmentLocalAsset::from(Some(app::AttachmentLocalAsset {
            reference: app::AttachmentAssetRef::from_opaque(LOCATOR).expect("a reference"),
            byte_count: 0,
            verification: app::AttachmentVerification {
                kind: app::AttachmentKind::Unknown,
                declared_media_type: String::new(),
                declared_match: app::AttachmentDeclaredMatch::Matches,
                open_class: app::AttachmentOpenClass::Document,
                file_name: "file".to_owned(),
            },
        }));
        assert_eq!(empty.reference.as_deref(), Some(LOCATOR));
        assert_eq!(empty.byte_count, 0);
        assert!(!format!("{empty:?} {:?}", target()).contains("0011"));
        assert!(!format!("{:?}", target()).contains("PRIVATE"));
    }

    #[test]
    fn a_call_is_about_64_attachments_at_most_and_keeps_their_order() {
        let mut targets = vec![target(); 64];
        targets[1].attachment_index = 9;
        let native = within_limit(targets.clone(), "targets").expect("enough");
        assert_eq!(
            (native[0].attachment_index, native[1].attachment_index),
            (3, 9)
        );
        targets.push(target());
        let error = within_limit(targets, "targets").expect_err("too many");
        assert_eq!(
            error,
            CommandError::InvalidMediaReference {
                details: "too many attachment targets".to_owned()
            }
        );
    }
}
