// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-mac/whitenoise-macTests/ForwardingTests.swift (what is fetched, how unavailable
// files are reported before anything goes out) and the forwarding of whitenoise-ios/whitenoise-ios/Conversation/
// ConversationViewModel.swift (each chat on its own)

use std::sync::atomic::{AtomicUsize, Ordering};

use super::*;

/// Sizes of the attachments kept here, by message and index: those not named cannot be had.
#[derive(Default)]
struct Kept {
    sizes: HashMap<(String, u32), u64>,
    asked: Mutex<Vec<AttachmentLocalTarget>>,
}

impl Kept {
    fn with(mut self, message: &str, index: u32, size: u64) -> Self {
        self.sizes.insert((message.to_owned(), index), size);
        self
    }
}

impl Fetch for Kept {
    async fn kept(&self, target: AttachmentLocalTarget) -> Option<u64> {
        let size = self
            .sizes
            .get(&(target.message_id_hex.clone(), target.attachment_index))
            .copied();
        self.asked.lock().unwrap().push(target);
        size
    }
}

fn media(index: u32, name: &str) -> Option<ForwardSourceMedia> {
    Some(ForwardSourceMedia {
        attachment_index: index,
        file_name: name.to_owned(),
        media_type: "image/jpeg".to_owned(),
        dim: Some("4x3".to_owned()),
        thumbhash: Some("thumb".to_owned()),
    })
}

fn message(id: &str, text: &str, media: Vec<Option<ForwardSourceMedia>>) -> ForwardSource {
    ForwardSource {
        message_id_hex: id.to_owned(),
        source_message_id_hex: Some(id.to_owned()),
        text: text.to_owned(),
        media,
        emoji_pictures: vec![],
    }
}

fn names(attachments: &[ForwardedAttachment]) -> Vec<&str> {
    attachments
        .iter()
        .map(|one| one.file_name.as_str())
        .collect()
}

#[tokio::test]
async fn every_attachment_is_kept_here_first_and_the_text_is_trimmed() {
    let kept = Kept::default()
        .with("b", 0, 10)
        .with("c", 0, 10)
        .with("c", 1, 10);
    let sources = vec![
        message("a", "  Hello  ", vec![]),
        message("b", "Look", vec![media(0, "photo.jpg")]),
        message("c", "", vec![media(0, "notes.pdf"), media(1, "memo.m4a")]),
    ];
    let (messages, unavailable) = plan(sources, &kept).await;
    assert!(unavailable.is_empty());
    let texts: Vec<_> = messages.iter().map(|one| one.text.as_str()).collect();
    assert_eq!(texts, ["Hello", "Look", ""]);
    assert_eq!(
        messages[1].attachments,
        [ForwardedAttachment {
            target: AttachmentLocalTarget {
                message_id_hex: "b".to_owned(),
                source_message_id_hex: "b".to_owned(),
                attachment_index: 0,
            },
            file_name: "photo.jpg".to_owned(),
            media_type: "image/jpeg".to_owned(),
            dim: Some("4x3".to_owned()),
            thumbhash: Some("thumb".to_owned()),
        }]
    );
    assert_eq!(names(&messages[2].attachments), ["notes.pdf", "memo.m4a"]);
    assert_eq!(kept.asked.lock().unwrap().len(), 3);
}

#[tokio::test]
async fn what_cannot_be_had_is_named_and_a_caption_whose_files_are_gone_is_sent_as_text() {
    let kept = Kept::default().with("c", 0, 10);
    let sources = vec![
        message("a", "  Caption  ", vec![media(0, "gone.jpg")]),
        message("b", "", vec![None]),
        message(
            "c",
            "Both",
            vec![media(0, "clip.mov"), media(1, "missing.pdf")],
        ),
    ];
    let (messages, unavailable) = plan(sources, &kept).await;
    assert_eq!(
        unavailable,
        [
            Some("gone.jpg".to_owned()),
            None,
            Some("missing.pdf".to_owned())
        ]
    );
    assert_eq!(messages.len(), 2);
    assert_eq!(
        (messages[0].text.as_str(), messages[0].attachments.len()),
        ("Caption", 0)
    );
    assert_eq!(names(&messages[1].attachments), ["clip.mov"]);
}

#[tokio::test]
async fn a_message_mdk_does_not_know_yet_has_no_attachment_to_forward() {
    let kept = Kept::default().with("a", 0, 10);
    let mut unknown = message("a", "", vec![media(0, "photo.jpg")]);
    unknown.source_message_id_hex = None;
    let (messages, unavailable) = plan(vec![unknown], &kept).await;
    assert!(messages.is_empty());
    assert_eq!(unavailable, [None]);
    assert!(
        kept.asked.lock().unwrap().is_empty(),
        "nothing is downloaded"
    );
}

#[tokio::test]
async fn the_pictures_of_custom_emoji_are_not_forwarded() {
    let kept = Kept::default().with("a", 0, 10).with("a", 1, 10);
    let mut with_emoji = message(
        "a",
        "Hi :wave:",
        vec![media(0, "wave.png"), media(1, "photo.jpg")],
    );
    with_emoji.emoji_pictures = vec![0];
    let (messages, unavailable) = plan(vec![with_emoji], &kept).await;
    assert!(unavailable.is_empty());
    assert_eq!(names(&messages[0].attachments), ["photo.jpg"]);

    let mut only_emoji = message("b", "", vec![media(0, "wave.png")]);
    only_emoji.emoji_pictures = vec![0];
    assert!(
        plan(vec![only_emoji], &kept).await.0.is_empty(),
        "nothing to forward"
    );
}

#[tokio::test]
async fn one_message_carries_50_mib_at_most_and_nothing_empty() {
    let half = MAX_FORWARDED_BYTES / 2;
    let kept = Kept::default()
        .with("a", 0, half)
        .with("a", 1, half)
        .with("a", 2, 1)
        .with("a", 3, 0)
        .with("b", 0, half);
    let sources = vec![
        message(
            "a",
            "",
            vec![
                media(0, "1.jpg"),
                media(1, "2.jpg"),
                media(2, "3.jpg"),
                media(3, "empty.jpg"),
            ],
        ),
        message("b", "", vec![media(0, "4.jpg")]),
    ];
    let (messages, unavailable) = plan(sources, &kept).await;
    assert_eq!(names(&messages[0].attachments), ["1.jpg", "2.jpg"]);
    assert_eq!(
        names(&messages[1].attachments),
        ["4.jpg"],
        "each message counts its own"
    );
    assert_eq!(
        unavailable,
        [Some("3.jpg".to_owned()), Some("empty.jpg".to_owned())]
    );
}

#[tokio::test]
async fn thirty_messages_at_most() {
    let sources = (0..31)
        .map(|n| message(&n.to_string(), "Hi", vec![]))
        .collect();
    assert_eq!(
        plan(sources, &Kept::default()).await.0.len(),
        MAX_FORWARD_COUNT
    );
}

/// The chats, which fail a send as told and keep what went.
#[derive(Default)]
struct Chats {
    /// Sends that fail, counted from the first.
    failing: Mutex<Vec<usize>>,
    /// Sends that MDK took although their call failed.
    cut_off: Mutex<Vec<usize>>,
    calls: AtomicUsize,
    went: Mutex<Vec<(String, String, String)>>,
}

impl Sends for Chats {
    async fn send(&self, destination: &str, message: &ForwardedMessage, token: &str) -> bool {
        let call = self.calls.fetch_add(1, Ordering::SeqCst);
        if self.failing.lock().unwrap().contains(&call) {
            return false;
        }
        let mut went = self.went.lock().unwrap();
        let sent = (
            destination.to_owned(),
            message.text.clone(),
            token.to_owned(),
        );
        if !went.iter().any(|(_, _, one)| one == token) {
            went.push(sent);
        }
        !self.cut_off.lock().unwrap().contains(&call)
    }

    async fn taken(&self, _: &str, token: &str) -> bool {
        self.went
            .lock()
            .unwrap()
            .iter()
            .any(|(_, _, one)| one == token)
    }
}

fn counted() -> String {
    static MADE: AtomicUsize = AtomicUsize::new(0);
    format!("token-{}", MADE.fetch_add(1, Ordering::SeqCst))
}

fn text(said: &str) -> ForwardedMessage {
    ForwardedMessage {
        text: said.to_owned(),
        attachments: vec![],
    }
}

fn chats(ids: &[&str]) -> Vec<String> {
    ids.iter().map(|id| (*id).to_owned()).collect()
}

#[tokio::test]
async fn each_message_goes_to_each_chat_in_order() {
    let prepared = Prepared::new("source".to_owned(), vec![text("One"), text("Two")], counted);
    let sent = Chats::default();
    let result = prepared.send(&chats(&["x", "y"]), &sent).await;
    assert_eq!(
        result,
        ForwardResult {
            succeeded: chats(&["x", "y"]),
            failed: vec![]
        }
    );
    let went: Vec<_> = sent
        .went
        .lock()
        .unwrap()
        .iter()
        .map(|(chat, said, _)| format!("{chat} {said}"))
        .collect();
    assert_eq!(went, ["x One", "x Two", "y One", "y Two"]);
}

#[tokio::test]
async fn a_chat_stops_at_its_failure_the_others_go_on_and_sent_again_nothing_goes_twice() {
    let prepared = Prepared::new("source".to_owned(), vec![text("One"), text("Two")], counted);
    let sent = Chats::default();
    sent.failing.lock().unwrap().push(1);
    let result = prepared.send(&chats(&["x", "y"]), &sent).await;
    assert_eq!(
        result,
        ForwardResult {
            succeeded: chats(&["y"]),
            failed: chats(&["x"])
        }
    );
    assert_eq!(
        sent.calls.load(Ordering::SeqCst),
        4,
        "x stops after its failure"
    );

    let again = prepared.send(&chats(&["x"]), &sent).await;
    assert_eq!(
        again,
        ForwardResult {
            succeeded: chats(&["x"]),
            failed: vec![]
        }
    );
    let went = sent.went.lock().unwrap();
    let in_x: Vec<_> = went
        .iter()
        .filter(|(chat, ..)| chat == "x")
        .map(|(_, said, _)| said.as_str())
        .collect();
    assert_eq!(in_x, ["One", "Two"]);
}

#[tokio::test]
async fn a_message_mdk_took_although_its_call_failed_counts() {
    let prepared = Prepared::new("source".to_owned(), vec![text("Taken")], counted);
    let sent = Chats::default();
    sent.cut_off.lock().unwrap().push(0);
    let result = prepared.send(&chats(&["x"]), &sent).await;
    assert_eq!(result.succeeded, chats(&["x"]));
}

#[test]
fn the_tokens_are_one_per_message_and_chat() {
    let prepared = Prepared::new("source".to_owned(), vec![], counted);
    let first = prepared.token("a", 0);
    assert_eq!(prepared.token("a", 0), first);
    assert_ne!(prepared.token("a", 1), first);
    assert_ne!(prepared.token("b", 0), first);
}

#[test]
fn an_account_keeps_its_latest_forwards() {
    let forwards = Forwards::default();
    let ids: Vec<u64> = (0..9)
        .map(|_| forwards.keep(Prepared::new("source".to_owned(), vec![], counted)))
        .collect();
    assert!(forwards.get(ids[0]).is_none(), "the oldest is forgotten");
    assert!(ids[1..].iter().all(|id| forwards.get(*id).is_some()));
    assert!(forwards.get(1000).is_none());
}

#[test]
fn nothing_of_a_message_is_logged() {
    let shown = format!("{:?}", text("PRIVATE"));
    assert!(!shown.contains("PRIVATE"), "{shown}");
    let source = message("PRIVATE", "PRIVATE", vec![media(0, "PRIVATE.jpg")]);
    assert!(!format!("{source:?}").contains("PRIVATE"));
}

#[test]
fn a_source_comes_from_camel_case() {
    let parsed: ForwardSource = serde_json::from_value(serde_json::json!({
        "messageIdHex": "a", "sourceMessageIdHex": null, "text": "Hi", "emojiPictures": [1],
        "media": [null, { "attachmentIndex": 1, "fileName": "x.png", "mediaType": "image/png", "dim": null, "thumbhash": null }],
    }))
    .expect("parsed");
    assert_eq!(parsed.emoji_pictures, [1]);
    assert!(parsed.media[0].is_none());
    assert_eq!(
        parsed.media[1].as_ref().map(|one| one.attachment_index),
        Some(1)
    );
}
