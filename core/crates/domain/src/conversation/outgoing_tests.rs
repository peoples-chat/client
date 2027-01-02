// SPDX-License-Identifier: AGPL-3.0-only
//! A media message on its way as a row, and when its window is converted again. The cases are those of the page's tests
//! of `withPending` and the progress of `createOutgoing` (src/features/conversation/composer/optimistic.ts,
//! attach/outgoing.ts) before they moved.

use std::{collections::HashSet, time::Duration};

use pc_media::kinds::MediaAttachmentKind;

use super::*;
use crate::conversation::{
    Delivery, MessageContent,
    timeline::{tests::record, timeline_record},
};

const ME: &str = "3bf0c63fcb93463407af97a5e5ee64fa883d107ef9e558472c4eb9aaaefa459d";

fn attachment() -> OutgoingAttachment {
    OutgoingAttachment {
        id: "a1".into(),
        file_name: "beach.jpg".into(),
        media_type: "image/jpeg".into(),
        plaintext_size: 1000,
        dim: Some("640x480".into()),
        thumbhash: None,
        duration_seconds: None,
        kind: MediaAttachmentKind::Image,
        is_gif: false,
    }
}

fn outgoing(state: OutgoingMediaState, handing_over: bool, progress: Option<f64>) -> Outgoing {
    Outgoing {
        media: OutgoingMedia {
            id: "m1".into(),
            group_id_hex: "11".into(),
            client_token: "token".into(),
            text: "Look **here**".into(),
            reply_to_message_id_hex: Some("target".into()),
            sent_at: 1_800_000_000,
            attachments: vec![attachment()],
            state,
            handing_over,
        },
        progress,
    }
}

#[test]
fn a_message_on_its_way_is_a_row_of_the_account_s_that_left_nothing_yet() {
    let mut target = record("target");
    target.plaintext = "Where?".into();
    let item = outgoing(OutgoingMediaState::Sending, false, Some(0.4));
    let row = item.record(ME, Some(&target)).expect("a row");
    let shown = timeline_record(&row, Some(ME));
    assert_eq!(shown.message_id_hex, "outgoing:m1");
    assert_eq!(shown.client_token.as_deref(), Some("token"));
    assert_eq!(shown.timeline_at, 1_800_000_000);
    assert!(shown.mine);
    assert_eq!(shown.delivery, Delivery::Sending);
    assert_eq!(shown.content, MessageContent::Text);
    assert_eq!(shown.plaintext, "Look **here**");
    let quote = shown.reply_preview.expect("the quote");
    assert_eq!(
        (quote.message_id_hex.as_str(), quote.plaintext.as_str()),
        ("target", "Where?")
    );
    // No message of MDK's: nothing is done with it but what the composer does, a retry or a discard.
    assert!(!shown.actions.reply && !shown.actions.edit && !shown.actions.forward);
    // Its attachments are listed as it will list them, with nowhere to read them from yet.
    let media = serde_json::to_value(item.row().media()).expect("serialise");
    assert_eq!(media[0]["type"], "accepted");
    assert_eq!(media[0]["attachmentIndex"], 0);
    assert_eq!(media[0]["reference"]["fileName"], "beach.jpg");
    assert_eq!(media[0]["reference"]["mediaType"], "image/jpeg");
    assert_eq!(media[0]["reference"]["locators"], serde_json::json!([]));

    let failed = outgoing(OutgoingMediaState::Failed { error: None }, false, None);
    let shown = timeline_record(&failed.record(ME, None).expect("a row"), Some(ME));
    assert_eq!(shown.delivery, Delivery::Failed);
    assert!(
        shown.reply_preview.is_none(),
        "the window does not have what it answers"
    );
}

#[test]
fn its_upload_is_said_in_thousandths_while_it_is_uploaded() {
    let row = outgoing(OutgoingMediaState::Sending, false, Some(0.4567)).row();
    assert_eq!(row.progress, Some(457));
    assert_eq!(row.attachments, vec![attachment()]);
    assert!(!row.handing_over);
    // Several attachments: MDK does not say.
    assert_eq!(
        outgoing(OutgoingMediaState::Sending, false, None)
            .row()
            .progress,
        None
    );
    // Its files are still copied out of the draft: nothing is uploaded yet.
    let begun = outgoing(OutgoingMediaState::Sending, true, Some(0.9));
    assert!(begun.row().handing_over && begun.row().progress.is_none() && !begun.uploading());
    let failed = outgoing(OutgoingMediaState::Failed { error: None }, false, Some(0.9));
    assert!(failed.row().progress.is_none() && !failed.uploading());
    assert!(!outgoing(OutgoingMediaState::Sent, false, Some(1.0)).uploading());
}

#[tokio::test(start_paused = true)]
async fn a_window_is_converted_again_when_its_chat_s_messages_change_and_while_one_is_uploaded() {
    let (tell, changes) = broadcast::channel(4);
    let uploading = Uploading::default();
    let mut following = uploading.follow(changes, "AB".into());
    let quiet = Duration::from_secs(5);

    tell.send("cd".into()).expect("sent");
    assert!(
        tokio::time::timeout(quiet, following.changed())
            .await
            .is_err(),
        "another chat"
    );
    tell.send("ab".into()).expect("sent");
    tokio::time::timeout(quiet, following.changed())
        .await
        .expect("its chat");

    uploading.set(true);
    let started = tokio::time::Instant::now();
    for _ in 0..3 {
        tokio::time::timeout(quiet, following.changed())
            .await
            .expect("how far it is");
    }
    assert_eq!(started.elapsed(), PROGRESS_EVERY * 3);
    uploading.set(false);
    assert!(
        tokio::time::timeout(quiet, following.changed())
            .await
            .is_err()
    );
}

#[test]
fn a_sent_one_is_shown_only_until_the_window_has_mdk_s_row_of_it() {
    let named = |id: &str, token: &str, state: OutgoingMediaState| {
        let mut item = outgoing(state, false, None);
        item.media.id = id.into();
        item.media.client_token = token.into();
        item
    };
    let none = HashSet::new();
    let mut awaiting = Awaiting::default();
    // Sent before the window opened: MDK has it, wherever its row is.
    let before = [named("old", "t-old", OutgoingMediaState::Sent)];
    assert!(awaiting.shown(&before, &none, true).is_empty());

    let sending = [
        named("m1", "t1", OutgoingMediaState::Sending),
        named("m2", "t2", OutgoingMediaState::Failed { error: None }),
    ];
    assert_eq!(awaiting.shown(&sending, &none, true), vec![0, 1]);
    // Not at the end: none, and each comes back with the end.
    assert!(awaiting.shown(&sending, &none, false).is_empty());
    assert_eq!(awaiting.shown(&sending, &none, true), vec![0, 1]);

    // Sent, MDK's row not yet there: it stays until the row is.
    let sent = [named("m1", "t1", OutgoingMediaState::Sent)];
    assert_eq!(awaiting.shown(&sent, &none, true), vec![0]);
    let mdk = HashSet::from(["t1"]);
    assert!(awaiting.shown(&sent, &mdk, true).is_empty());
    // MDK's row gone since (discarded, deleted for the account): it is not shown again.
    assert!(awaiting.shown(&sent, &none, true).is_empty());
    // One that was sent again after it failed is on its way again.
    let again = [named("m2", "t3", OutgoingMediaState::Sending)];
    assert_eq!(awaiting.shown(&again, &none, true), vec![0]);
}
