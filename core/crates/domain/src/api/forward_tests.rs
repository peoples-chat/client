// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-mac/whitenoise-macTests/ForwardingTests.swift (what is sent through the destination's
// attachment send, and that its caption goes with it)
//! Forwarding attachments over a real runtime, with a relay and a media server in this process.

use cgka_traits::GroupId;
use marmot_app::{MediaUploadAttachmentRequest, MediaUploadRequest};

use super::{attachments::MediaServer, *};
use crate::{
    api::{
        forward::{
            ForwardSource, ForwardSourceMedia, forward_attachments, forward_destinations,
            prepare_forward, send_forward,
        },
        media_read::{
            attachment_history_page, attachment_local_assets, attachment_transfer_snapshot,
        },
    },
    forward::ForwardedAttachment,
    media::read::AttachmentLocalTarget,
    messages::LocalSendAcceptance,
};

/// More than one piece of MDK's reads, and no piece like another.
fn picture() -> Vec<u8> {
    (0..1_100_000_u32).map(|n| (n % 251) as u8).collect()
}

fn target(message: &str) -> AttachmentLocalTarget {
    AttachmentLocalTarget {
        message_id_hex: message.to_owned(),
        source_message_id_hex: message.to_owned(),
        attachment_index: 0,
    }
}

fn forwarded(target: AttachmentLocalTarget) -> ForwardedAttachment {
    ForwardedAttachment {
        target,
        file_name: "photo.png".to_owned(),
        media_type: "image/png".to_owned(),
        dim: Some("4x3".to_owned()),
        thumbhash: Some("thumb".to_owned()),
    }
}

impl Kit {
    /// Another group of the account, which gets the same media servers.
    async fn second_group(&self) -> GroupId {
        let lease = self.owner.lease().expect("lease");
        let account = &self.scope.account().account_id_hex;
        let made = lease.runtime.create_group(account, "Other", &[], None);
        made.await
            .expect("create a group")
            .operation
            .expect("the group")
    }

    /// Sends a picture into the kit's group and answers with the message's id, once its bytes are kept here.
    async fn sent_picture(&self) -> AttachmentLocalTarget {
        let lease = self.owner.lease().expect("lease");
        let account = self.scope.account().account_ref.clone();
        let request = MediaUploadRequest {
            attachments: vec![MediaUploadAttachmentRequest {
                file_name: "photo.png".to_owned(),
                media_type: "image/png".to_owned(),
                plaintext: picture(),
                dim: Some("4x3".to_owned()),
                thumbhash: None,
            }],
            caption: None,
            send: false,
            blossom_server: None,
            message_tags: vec![],
        };
        let uploaded = lease.runtime.upload_media(&account, &self.group, request);
        let references = uploaded
            .await
            .expect("uploaded")
            .attachments
            .into_iter()
            .map(|one| one.reference)
            .collect();
        let sent = lease
            .runtime
            .send_media_attachments(&account, &self.group, references, None);
        let message = sent.await.expect("sent").message_ids[0].clone();
        drop(lease);
        self.until_kept(self.group_hex(), &message).await
    }

    /// The attachment of `message` in the history of `group`, once it is there.
    async fn entry_in(&self, group: String, message: &str) -> AttachmentLocalTarget {
        tokio::time::timeout(Duration::from_secs(60), async {
            loop {
                let page = attachment_history_page(self.core(), self.id(), group.clone(), 20, None);
                let page = serde_json::to_value(page.await.expect("a page")).expect("JSON");
                let entries = page["entries"].as_array().cloned().unwrap_or_default();
                if let Some(entry) = entries
                    .iter()
                    .find(|entry| entry["messageIdHex"] == message)
                {
                    return serde_json::from_value(json!({
                        "messageIdHex": entry["messageIdHex"],
                        "sourceMessageIdHex": entry["sourceMessageIdHex"],
                        "attachmentIndex": entry["attachment"]["attachmentIndex"],
                    }))
                    .expect("a target");
                }
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
        })
        .await
        .expect("in the history in time")
    }

    async fn kept_in(&self, group: String, target: &AttachmentLocalTarget) -> Value {
        let assets = attachment_local_assets(self.core(), self.id(), group, vec![target.clone()]);
        serde_json::to_value(assets.await.expect("assets")).expect("JSON")[0].clone()
    }

    /// Waits until the bytes of the message's attachment are kept here.
    async fn until_kept(&self, group: String, message: &str) -> AttachmentLocalTarget {
        let target = self.entry_in(group.clone(), message).await;
        tokio::time::timeout(Duration::from_secs(60), async {
            loop {
                let snapshot = attachment_transfer_snapshot(
                    self.core(),
                    self.id(),
                    group.clone(),
                    vec![target.clone()],
                );
                let state = serde_json::to_value(snapshot.await.expect("a snapshot"))
                    .expect("JSON")["items"][0]["state"]
                    .clone();
                if state == "ready" {
                    return;
                }
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
        })
        .await
        .expect("kept in time");
        target
    }

    async fn forward(
        &self,
        attachments: Vec<ForwardedAttachment>,
        destination: &GroupId,
        token: &str,
    ) -> Result<LocalSendAcceptance, OpenError> {
        let destination = hex::encode(destination.as_slice());
        let sent = forward_attachments(
            self.core(),
            self.id(),
            self.group_hex(),
            attachments,
            destination,
            Some("Look".to_owned()),
            token.to_owned(),
        );
        sent.await
    }
}

fn code(error: OpenError) -> String {
    serde_json::to_value(error).expect("JSON")["code"]
        .as_str()
        .expect("a code")
        .to_owned()
}

#[tokio::test(flavor = "multi_thread")]
async fn the_bytes_kept_here_go_into_the_other_chat_with_the_caption() {
    let (server, kit) = MediaServer::kit().await;
    let other = kit.second_group().await;
    let source = kit.sent_picture().await;

    let accepted = kit
        .forward(vec![forwarded(source.clone())], &other, "forward-1")
        .await
        .expect("forwarded");
    assert_eq!(accepted.client_token, "forward-1");
    let copy = accepted.message_id_hex.clone();
    assert_ne!(copy, source.message_id_hex);

    // The same token sends nothing again: from MDK v0.20.0 it answers the first acceptance (its CHANGELOG: "retrying the
    // same accepted request with its original client token returns the original ID"), and `local_send_status` what it
    // sent.
    let again = kit
        .forward(vec![forwarded(source)], &other, "forward-1")
        .await
        .expect("the first answer again");
    assert_eq!(again.message_id_hex, copy);

    // The copy is the other chat's own: kept there, the same bytes, with the caption.
    let other_hex = hex::encode(other.as_slice());
    let there = kit.until_kept(other_hex.clone(), &copy).await;
    assert_eq!(
        kit.kept_in(other_hex, &there).await["byteCount"],
        picture().len()
    );
    let lease = kit.owner.lease().expect("lease");
    let account = &kit.scope.account().account_ref;
    let status = lease
        .runtime
        .local_send_status(account, &other, "forward-1")
        .expect("a status");
    assert!(
        status.is_some_and(|status| !matches!(status, marmot_app::LocalSendStatus::Rejected)),
        "sent once"
    );
    let records = lease
        .runtime
        .messages_with_query(
            account,
            marmot_app::AppMessageQuery {
                group_id_hex: Some(hex::encode(other.as_slice())),
                kinds: None,
                limit: Some(10),
            },
        )
        .expect("the messages");
    let record = records
        .iter()
        .find(|record| record.message_id_hex == copy)
        .expect("the copy");
    assert_eq!(record.plaintext, "Look");
    drop(lease);
    drop(server);
}

#[tokio::test(flavor = "multi_thread")]
async fn what_is_not_kept_here_is_refused_and_nothing_is_sent() {
    let (_server, kit) = MediaServer::kit().await;
    let other = kit.second_group().await;
    let unknown = "ab".repeat(32);
    let refused = kit
        .forward(vec![forwarded(target(&unknown))], &other, "forward-2")
        .await;
    assert_eq!(code(refused.expect_err("refused")), "InvalidMediaReference");
    let lease = kit.owner.lease().expect("lease");
    let account = &kit.scope.account().account_ref;
    let status = lease
        .runtime
        .local_send_status(account, &other, "forward-2")
        .expect("a status");
    assert!(status.is_none(), "nothing was sent");
}

#[tokio::test(flavor = "multi_thread")]
async fn one_to_ten_attachments_are_forwarded() {
    let kit = Kit::new(0).await;
    let other = kit.second_group().await;
    let none = kit.forward(vec![], &other, "forward-3").await;
    assert_eq!(code(none.expect_err("refused")), "InvalidMediaReference");
    let many = kit
        .forward(
            vec![forwarded(target(&"ab".repeat(32))); 11],
            &other,
            "forward-4",
        )
        .await;
    assert_eq!(code(many.expect_err("refused")), "InvalidMediaReference");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_prepared_forward_goes_into_the_other_chat_once() {
    let (_server, kit) = MediaServer::kit().await;
    let other = kit.second_group().await;
    let other_hex = hex::encode(other.as_slice());
    let offered = forward_destinations(kit.core(), kit.id())
        .await
        .expect("the chats");
    let offered: Vec<_> = offered
        .iter()
        .map(|chat| chat.row.group_id_hex.as_str())
        .collect();
    assert!(offered.contains(&other_hex.as_str()), "{offered:?}");
    assert!(
        offered.contains(&kit.group_hex().as_str()),
        "the open chat too"
    );

    let source = kit.sent_picture().await;
    let message = ForwardSource {
        message_id_hex: source.message_id_hex.clone(),
        source_message_id_hex: Some(source.source_message_id_hex.clone()),
        text: " Look ".to_owned(),
        media: vec![
            Some(ForwardSourceMedia {
                attachment_index: 0,
                file_name: "photo.png".to_owned(),
                media_type: "image/png".to_owned(),
                dim: Some("4x3".to_owned()),
                thumbhash: None,
            }),
            None,
        ],
        emoji_pictures: vec![],
    };
    let prepared = prepare_forward(kit.core(), kit.id(), kit.group_hex(), vec![message])
        .await
        .expect("prepared");
    assert_eq!(prepared.unavailable, [None], "the rejected one");
    assert!(prepared.sendable);

    let to = vec![other_hex.clone()];
    let sent = send_forward(kit.core(), kit.id(), prepared.forward_id, to.clone());
    assert_eq!(sent.await.expect("sent").succeeded, to);
    // Sent again, nothing goes twice.
    let again = send_forward(kit.core(), kit.id(), prepared.forward_id, to.clone());
    assert_eq!(again.await.expect("sent again").succeeded, to);
    let lease = kit.owner.lease().expect("lease");
    let account = &kit.scope.account().account_ref;
    let query = marmot_app::AppMessageQuery {
        group_id_hex: Some(other_hex.clone()),
        kinds: None,
        limit: Some(10),
    };
    let records = lease
        .runtime
        .messages_with_query(account, query)
        .expect("the messages");
    let copies: Vec<_> = records
        .iter()
        .filter(|record| record.plaintext == "Look")
        .collect();
    assert_eq!(copies.len(), 1, "one copy, with the caption trimmed");
    drop(lease);

    let unknown = send_forward(kit.core(), kit.id(), U64Text(999), to).await;
    assert_eq!(code(unknown.expect_err("refused")), "InvalidMediaReference");
    let many = vec![other_hex; 6];
    let too_many = send_forward(kit.core(), kit.id(), prepared.forward_id, many).await;
    assert_eq!(
        code(too_many.expect_err("refused")),
        "InvalidMediaReference"
    );
}
