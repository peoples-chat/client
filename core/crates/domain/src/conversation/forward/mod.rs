// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-mac/whitenoise-mac/Core/MessageForwarding.swift (MessageForwardPlan.forwardedAttachment),
// Features/Forwarding/MessageForwardViewModel.swift (sendMedia) and whitenoise-ios/whitenoise-ios/Conversation/
// ConversationViewModel.swift (forwardMedia), over MDK v0.19.0's crates/marmot-uniffi/src/commands/local_submissions.rs
// (upload_media_with_client_token)
//! Forwarding. What a forward sends and sending it are in `plan.rs`, the chats it can go to in `destinations.rs`. Here,
//! attachments: a reference cannot go from one chat to another, as its key is the group's, so the bytes this device keeps
//! are sent again into the other chat, encrypted for it. The commands are in api/forward.rs. See docs/forward.md.

pub mod destinations;
pub mod plan;

use marmot_app::{
    AttachmentAssetRef, MAX_ATTACHMENT_LOCAL_READ_BYTES, MarmotAppRuntime,
    MediaUploadAttachmentRequest, MediaUploadRequest,
};
use serde::Deserialize;
use specta::Type;

use crate::{
    error::CommandError,
    ipc::redact,
    media::{
        read::AttachmentLocalTarget,
        write::limits::{MAX_ATTACHMENT_COUNT, MAX_DRAFT_ATTACHMENT_BYTES},
    },
    messages::LocalSendAcceptance,
};

/// One attachment of a message in the chat it is forwarded from, with what the new message says of it. Name and type are
/// the reference's; its size and its placeholder go along, so that the copy is laid out as the original is.
#[derive(Clone, PartialEq, Eq, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ForwardedAttachment {
    pub target: AttachmentLocalTarget,
    pub file_name: String,
    pub media_type: String,
    pub dim: Option<String>,
    pub thumbhash: Option<String>,
}
redact!(ForwardedAttachment);

/// The most bytes one forward carries over, all its attachments together: what crosses as bytes rather than from a file.
pub const MAX_FORWARDED_BYTES: u64 = MAX_DRAFT_ATTACHMENT_BYTES;

fn refused(details: &str) -> CommandError {
    CommandError::InvalidMediaReference {
        details: details.to_owned(),
    }
}

/// Whether there are as many as one message may have.
pub fn check_count(attachments: &[ForwardedAttachment]) -> Result<(), CommandError> {
    if attachments.is_empty() {
        return Err(refused("no attachments to forward"));
    }
    if attachments.len() > MAX_ATTACHMENT_COUNT {
        return Err(refused("too many attachments to forward"));
    }
    Ok(())
}

/// The new message's caption: none when blank.
pub fn caption_of(caption: Option<String>) -> Option<String> {
    caption.filter(|text| !text.trim().is_empty())
}

/// Reads what is kept here of the attachments, in their order, and sends them into `destination` with `caption`, as one
/// message with `client_token`. Nothing is sent when one of them is not kept here, or they are too large together.
pub async fn forward(
    runtime: &MarmotAppRuntime,
    account: &str,
    source: &cgka_traits::GroupId,
    destination: &cgka_traits::GroupId,
    attachments: Vec<ForwardedAttachment>,
    caption: Option<String>,
    client_token: String,
) -> Result<LocalSendAcceptance, CommandError> {
    check_count(&attachments)?;
    let targets = attachments
        .iter()
        .map(|one| one.target.clone().into())
        .collect();
    let assets = runtime
        .attachment_local_assets(account, source, targets)
        .await?;
    if assets.len() != attachments.len() {
        return Err(refused("attachment is not kept here"));
    }
    let mut kept = Vec::with_capacity(assets.len());
    let mut total = 0_u64;
    for asset in assets {
        let asset = asset.ok_or_else(|| refused("attachment is not kept here"))?;
        total = total.saturating_add(asset.byte_count);
        if total > MAX_FORWARDED_BYTES {
            return Err(refused("attachments are too large to forward"));
        }
        kept.push(asset);
    }
    let mut files = Vec::with_capacity(kept.len());
    for (asset, attachment) in kept.into_iter().zip(attachments) {
        let plaintext = read_whole(runtime, account, &asset.reference, asset.byte_count).await?;
        files.push(MediaUploadAttachmentRequest {
            file_name: attachment.file_name,
            media_type: attachment.media_type,
            plaintext,
            dim: attachment.dim,
            thumbhash: attachment.thumbhash,
        });
    }
    let request = MediaUploadRequest {
        attachments: files,
        caption: caption_of(caption),
        send: true,
        blossom_server: None,
        message_tags: Vec::new(),
    };
    let (_, acceptance) = runtime
        .upload_media_with_client_token(account, destination, request, client_token)
        .await?;
    acceptance
        .map(LocalSendAcceptance::from)
        .ok_or_else(|| refused("the forward was not sent"))
}

/// All the bytes of a kept attachment, piece by piece. Gone meanwhile, or another length than it had: not kept.
async fn read_whole(
    runtime: &MarmotAppRuntime,
    account: &str,
    reference: &AttachmentAssetRef,
    length: u64,
) -> Result<Vec<u8>, CommandError> {
    let mut bytes = Vec::with_capacity(usize::try_from(length).unwrap_or_default());
    while (bytes.len() as u64) < length {
        let piece = runtime
            .read_attachment_asset(
                account,
                reference.clone(),
                bytes.len() as u64,
                MAX_ATTACHMENT_LOCAL_READ_BYTES,
            )
            .await?
            .filter(|piece| !piece.is_empty())
            .ok_or_else(|| refused("attachment is not kept here"))?;
        bytes.extend_from_slice(&piece);
    }
    if bytes.len() as u64 != length {
        return Err(refused("attachment is not kept here"));
    }
    Ok(bytes)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn attachment(name: &str) -> ForwardedAttachment {
        ForwardedAttachment {
            target: AttachmentLocalTarget {
                message_id_hex: "PRIVATE-ID".to_owned(),
                source_message_id_hex: "PRIVATE-ID".to_owned(),
                attachment_index: 0,
            },
            file_name: name.to_owned(),
            media_type: "image/png".to_owned(),
            dim: Some("4x4".to_owned()),
            thumbhash: None,
        }
    }

    #[test]
    fn one_to_ten_attachments_go_in_one_message() {
        assert!(check_count(&[]).is_err());
        assert!(check_count(&vec![attachment("a.png"); 10]).is_ok());
        assert_eq!(
            check_count(&vec![attachment("a.png"); 11]),
            Err(refused("too many attachments to forward"))
        );
    }

    #[test]
    fn a_blank_caption_is_none() {
        assert_eq!(caption_of(None), None);
        assert_eq!(caption_of(Some(" \n".to_owned())), None);
        assert_eq!(caption_of(Some("Look".to_owned())).as_deref(), Some("Look"));
    }

    #[test]
    fn nothing_of_an_attachment_is_logged() {
        let shown = format!("{:?}", attachment("PRIVATE holiday.png"));
        assert!(!shown.contains("PRIVATE"), "{shown}");
    }

    #[test]
    fn it_comes_from_camel_case() {
        let parsed: ForwardedAttachment = serde_json::from_value(serde_json::json!({
            "target": { "messageIdHex": "a", "sourceMessageIdHex": "b", "attachmentIndex": 2 },
            "fileName": "x.png", "mediaType": "image/png", "dim": null, "thumbhash": "t",
        }))
        .expect("parsed");
        assert_eq!(parsed.target.attachment_index, 2);
        assert_eq!(parsed.thumbhash.as_deref(), Some("t"));
    }
}
