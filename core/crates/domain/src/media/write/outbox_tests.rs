// SPDX-License-Identifier: AGPL-3.0-only
//! The outbox's states (#1080): sending, then sent or failed; a retry from the kept files with a new token; a discard; the
//! order of a chat's messages; and what is there again after the app quit while a message was on its way.

use std::{
    collections::{HashMap, VecDeque},
    path::PathBuf,
    sync::{Arc, Mutex},
    time::Duration,
};

use tokio::sync::{mpsc, oneshot};

use super::*;

/// A delivery as the courier saw it: its message, its token, its text, and the bytes of its files.
type Delivered = (String, String, String, Vec<Vec<u8>>);

/// A courier that answers as it is told, and remembers what it was given.
#[derive(Default)]
struct Script {
    outcomes: Mutex<VecDeque<Result<(), CommandError>>>,
    /// What `admitted` answers.
    admitted: bool,
    /// The delivery of these messages waits for their signal.
    hold: Mutex<HashMap<String, oneshot::Receiver<()>>>,
    /// Each delivery: its message, its token, its text, and the bytes of its files.
    delivered: Mutex<Vec<Delivered>>,
}

#[derive(Clone, Default)]
struct Scripted(Arc<Script>);

impl Courier for Scripted {
    async fn deliver(&self, delivery: Delivery) -> Result<(), CommandError> {
        let held = self.0.hold.lock().unwrap().remove(&delivery.id);
        if let Some(held) = held {
            let _ = held.await;
        }
        let files = delivery
            .files
            .iter()
            .map(|(path, _)| fs::read(path).unwrap_or_default())
            .collect();
        self.0.delivered.lock().unwrap().push((
            delivery.id,
            delivery.client_token,
            delivery.text,
            files,
        ));
        self.0
            .outcomes
            .lock()
            .unwrap()
            .pop_front()
            .unwrap_or(Ok(()))
    }

    async fn admitted(&self, _group_id_hex: &str, _client_token: &str) -> bool {
        self.0.admitted
    }
}

struct Opened {
    outbox: Arc<Outbox<Scripted>>,
    told: mpsc::UnboundedReceiver<OutgoingMedia>,
    dir: PathBuf,
    _temp: tempfile::TempDir,
}

fn open(script: Script) -> (Opened, Scripted) {
    let temp = tempfile::tempdir().expect("a folder");
    let dir = temp.path().join("outbox");
    let courier = Scripted(Arc::new(script));
    let (opened, courier) = open_in(dir, courier, temp);
    (opened, courier)
}

fn open_in(dir: PathBuf, courier: Scripted, temp: tempfile::TempDir) -> (Opened, Scripted) {
    let (tell, told) = mpsc::unbounded_channel();
    let notify: Notify = Arc::new(move |shown| {
        let _ = tell.send(shown);
    });
    let own: Own = Arc::new(|_| {});
    let outbox = Outbox::open(dir.clone(), courier.clone(), notify, own);
    (
        Opened {
            outbox,
            told,
            dir,
            _temp: temp,
        },
        courier,
    )
}

fn attachment(id: &str, name: &str) -> OutgoingAttachment {
    OutgoingAttachment {
        id: id.to_owned(),
        file_name: name.to_owned(),
        media_type: "image/jpeg".to_owned(),
        plaintext_size: 5,
        dim: Some("4x3".to_owned()),
        thumbhash: None,
        duration_seconds: None,
        kind: MediaAttachmentKind::Image,
        is_gif: false,
    }
}

/// A message of `group` with one picture, its file already in its folder as the copy out of the draft leaves it.
fn message(opened: &Opened, id: &str, group: &str, token: &str, text: &str) -> Manifest {
    let folder = opened.outbox.folder(id);
    fs::create_dir_all(&folder).expect("a folder");
    fs::write(folder.join("0"), id.as_bytes()).expect("a file");
    manifest(
        id.to_owned(),
        group.to_owned(),
        token.to_owned(),
        text.to_owned(),
        None,
        1_700_000_000,
        vec![attachment("a1", "harbour.jpg")],
    )
}

async fn next(opened: &mut Opened) -> OutgoingMedia {
    tokio::time::timeout(Duration::from_secs(5), opened.told.recv())
        .await
        .expect("told in time")
        .expect("told")
}

fn failed(shown: &OutgoingMedia) -> bool {
    matches!(shown.state, OutgoingMediaState::Failed { .. })
}

#[tokio::test]
async fn a_message_is_sending_then_sent_and_its_files_go() {
    let (mut opened, courier) = open(Script::default());
    let added = opened
        .outbox
        .add(message(&opened, "m1", "aa", "t1", "The harbour"))
        .expect("added");
    assert!(added.state == OutgoingMediaState::Sending);
    assert_eq!(added.text, "The harbour");
    assert!(next(&mut opened).await.state == OutgoingMediaState::Sending);
    let sent = next(&mut opened).await;
    assert!(sent.state == OutgoingMediaState::Sent);
    assert!(
        !opened.outbox.folder("m1").exists(),
        "the copies go once it is sent"
    );
    let listed = opened.outbox.list("AA");
    assert_eq!(listed.len(), 1);
    assert!(listed[0].state == OutgoingMediaState::Sent);
    let delivered = courier.0.delivered.lock().unwrap().clone();
    assert_eq!(
        delivered,
        vec![(
            "m1".to_owned(),
            "t1".to_owned(),
            "The harbour".to_owned(),
            vec![b"m1".to_vec()]
        )]
    );
    assert!(opened.outbox.list("bb").is_empty());
}

#[tokio::test]
async fn a_message_is_shown_from_the_send_while_its_files_are_handed_over_and_keeps_its_place() {
    let (mut opened, courier) = open(Script::default());
    let first = manifest(
        "m1".to_owned(),
        "aa".to_owned(),
        "t1".to_owned(),
        "First".to_owned(),
        None,
        1_700_000_000,
        vec![attachment("a1", "harbour.jpg")],
    );
    let begun = opened.outbox.begin(first.clone()).expect("begun");
    assert!(begun.handing_over && begun.state == OutgoingMediaState::Sending);
    assert!(next(&mut opened).await.handing_over, "told");
    assert!(
        !opened.outbox.folder("m1").join(MANIFEST).exists(),
        "nothing is written down before its files are there"
    );
    assert!(opened.outbox.begin(first).is_err(), "a name of its own");
    opened
        .outbox
        .add(message(&opened, "m2", "aa", "t2", "Second"))
        .expect("added");
    next(&mut opened).await;

    // Once its files are there it is sent, in its place before the one that came after it.
    let added = opened
        .outbox
        .add(message(&opened, "m1", "aa", "t1", "First"))
        .expect("added");
    assert!(!added.handing_over);
    let listed: Vec<_> = opened
        .outbox
        .list("aa")
        .into_iter()
        .map(|shown| shown.id)
        .collect();
    assert_eq!(listed, ["m1", "m2"]);
    while opened
        .outbox
        .list("aa")
        .iter()
        .any(|shown| shown.state != OutgoingMediaState::Sent)
    {
        next(&mut opened).await;
    }
    assert_eq!(courier.0.delivered.lock().unwrap().len(), 2);

    // One whose files could not be handed over is forgotten: it is in the draft still.
    let third = manifest(
        "m3".to_owned(),
        "aa".to_owned(),
        "t3".to_owned(),
        String::new(),
        None,
        1_700_000_001,
        vec![attachment("a3", "dune.jpg")],
    );
    opened.outbox.begin(third).expect("begun");
    next(&mut opened).await;
    opened.outbox.abandon("m3");
    assert_eq!(next(&mut opened).await.id, "m3", "told");
    assert!(
        opened
            .outbox
            .list("aa")
            .iter()
            .all(|shown| shown.id != "m3")
    );
    opened.outbox.abandon("m1");
    assert_eq!(
        opened.outbox.list("aa").len(),
        2,
        "only one that is handed over is abandoned"
    );
}

#[tokio::test]
async fn a_failed_message_keeps_its_files_and_a_retry_sends_them_with_a_new_token() {
    let script = Script::default();
    script
        .outcomes
        .lock()
        .unwrap()
        .push_back(Err(CommandError::Runtime {
            details: "no media server".to_owned(),
        }));
    let (mut opened, courier) = open(script);
    opened
        .outbox
        .add(message(&opened, "m1", "aa", "t1", "Second try"))
        .expect("added");
    next(&mut opened).await;
    let shown = next(&mut opened).await;
    assert!(
        shown.state
            == OutgoingMediaState::Failed {
                error: Some(CommandError::Runtime {
                    details: "no media server".to_owned()
                })
            }
    );
    assert!(
        opened.outbox.folder("m1").join("0").exists(),
        "the copies stay for a retry"
    );
    let written: Manifest =
        serde_json::from_slice(&fs::read(opened.outbox.folder("m1").join(MANIFEST)).unwrap())
            .unwrap();
    assert!(written.failed, "a failure is written down");

    assert!(opened.outbox.retry("m1", "t2".to_owned()).is_some());
    assert!(
        opened.outbox.retry("m1", "t3".to_owned()).is_none(),
        "one that is sending is not retried"
    );
    assert!(next(&mut opened).await.state == OutgoingMediaState::Sending);
    let sent = next(&mut opened).await;
    assert!(sent.state == OutgoingMediaState::Sent);
    assert_eq!(sent.client_token, "t2");
    let delivered = courier.0.delivered.lock().unwrap().clone();
    assert_eq!(delivered.len(), 2);
    assert_eq!(
        (delivered[0].1.as_str(), delivered[1].1.as_str()),
        ("t1", "t2")
    );
    assert_eq!(
        delivered[1].3,
        vec![b"m1".to_vec()],
        "the retry sends the same files"
    );
    assert!(
        opened.outbox.retry("m1", "t4".to_owned()).is_none(),
        "a sent one is not retried"
    );
}

#[tokio::test]
async fn a_failure_that_mdk_admitted_all_the_same_is_sent() {
    let script = Script {
        admitted: true,
        ..Script::default()
    };
    script
        .outcomes
        .lock()
        .unwrap()
        .push_back(Err(CommandError::AccountWorkerResponseTimedOut));
    let (mut opened, _) = open(script);
    opened
        .outbox
        .add(message(&opened, "m1", "aa", "t1", ""))
        .expect("added");
    next(&mut opened).await;
    assert!(next(&mut opened).await.state == OutgoingMediaState::Sent);
}

#[tokio::test]
async fn only_a_failed_message_is_discarded_and_its_files_go_with_it() {
    let (hold, held) = oneshot::channel();
    let script = Script {
        hold: Mutex::new(HashMap::from([("m1".to_owned(), held)])),
        ..Script::default()
    };
    script
        .outcomes
        .lock()
        .unwrap()
        .push_back(Err(CommandError::Runtime {
            details: "refused".to_owned(),
        }));
    let (mut opened, _) = open(script);
    opened
        .outbox
        .add(message(&opened, "m1", "aa", "t1", ""))
        .expect("added");
    next(&mut opened).await;
    assert!(
        !opened.outbox.discard("m1"),
        "one on its way is not discarded"
    );
    hold.send(()).unwrap();
    assert!(failed(&next(&mut opened).await));
    assert!(opened.outbox.discard("m1"));
    assert!(!opened.outbox.folder("m1").exists());
    assert!(opened.outbox.list("aa").is_empty());
    assert!(!opened.outbox.discard("m1"));
}

#[tokio::test]
async fn a_chat_s_messages_are_admitted_in_the_order_they_were_sent() {
    let (hold, held) = oneshot::channel();
    let script = Script {
        hold: Mutex::new(HashMap::from([("m1".to_owned(), held)])),
        ..Script::default()
    };
    let (mut opened, courier) = open(script);
    opened
        .outbox
        .add(message(&opened, "m1", "aa", "t1", "first"))
        .expect("added");
    opened
        .outbox
        .add(message(&opened, "m2", "aa", "t2", "second"))
        .expect("added");
    // Another chat does not wait.
    opened
        .outbox
        .add(message(&opened, "m3", "bb", "t3", "elsewhere"))
        .expect("added");
    let mut sent = Vec::new();
    while sent.is_empty() {
        let shown = next(&mut opened).await;
        if shown.state == OutgoingMediaState::Sent {
            sent.push(shown.id);
        }
    }
    assert_eq!(
        sent,
        vec!["m3".to_owned()],
        "the first of aa holds up only aa"
    );
    hold.send(()).unwrap();
    while sent.len() < 3 {
        let shown = next(&mut opened).await;
        if shown.state == OutgoingMediaState::Sent {
            sent.push(shown.id);
        }
    }
    let order: Vec<String> = courier
        .0
        .delivered
        .lock()
        .unwrap()
        .iter()
        .map(|(id, ..)| id.clone())
        .collect();
    assert_eq!(order, vec!["m3", "m1", "m2"]);
    assert_eq!(sent, vec!["m3", "m1", "m2"]);
}

#[tokio::test]
async fn a_text_waits_for_the_media_message_before_it_and_is_kept_as_one() {
    let (hold, held) = oneshot::channel();
    let script = Script {
        hold: Mutex::new(HashMap::from([("m1".to_owned(), held)])),
        ..Script::default()
    };
    let (mut opened, courier) = open(script);
    opened
        .outbox
        .add(message(&opened, "m1", "aa", "t1", "photos first"))
        .expect("added");
    let text = text_manifest(
        "m2".to_owned(),
        "AA".to_owned(),
        "t2".to_owned(),
        "then this".to_owned(),
        Some("ab".repeat(32)),
        1_700_000_001,
    )
    .expect("a text");
    let shown = opened.outbox.add(text).expect("added");
    assert!(shown.attachments.is_empty());
    assert_eq!(shown.group_id_hex, "aa", "named as the chat's others are");
    // Written down as a media message is, so that the app's quit leaves it as failed.
    assert!(opened.dir.join("m2").join(MANIFEST).exists());
    assert_eq!(opened.outbox.list("aa").len(), 2);
    hold.send(()).unwrap();
    let mut sent = Vec::new();
    while sent.len() < 2 {
        let shown = next(&mut opened).await;
        if shown.state == OutgoingMediaState::Sent {
            sent.push(shown.id);
        }
    }
    let delivered = courier.0.delivered.lock().unwrap().clone();
    let order: Vec<&str> = delivered.iter().map(|(id, ..)| id.as_str()).collect();
    assert_eq!(
        order,
        ["m1", "m2"],
        "the text after the photos sent before it"
    );
    assert_eq!(delivered[1].2, "then this");
    assert!(delivered[1].3.is_empty(), "a text has no files");
}

#[test]
fn a_text_that_is_empty_or_too_long_is_not_sent() {
    let text = |words: String| {
        text_manifest(
            "m1".to_owned(),
            "aa".to_owned(),
            "t1".to_owned(),
            words,
            None,
            0,
        )
    };
    assert!(matches!(
        text("  \n ".to_owned()),
        Err(CommandError::InvalidMessageDraft { .. })
    ));
    assert!(text("a".repeat(8_000)).is_ok());
    assert!(
        text("🇩🇰".repeat(8_000)).is_ok(),
        "characters as a reader counts them"
    );
    assert_eq!(
        text("a".repeat(8_001)).err(),
        Some(CommandError::MessageTooLong { maximum: 8_000 })
    );
    let named = |id: &str| {
        text_manifest(
            id.to_owned(),
            "aa".to_owned(),
            "t1".to_owned(),
            "hi".to_owned(),
            None,
            0,
        )
        .is_ok()
    };
    assert!(named("4f1c-9a"));
    assert!(!named("../up") && !named("") && !named(&"a".repeat(65)));
}

#[tokio::test]
async fn a_chat_takes_so_many_messages_on_their_way_and_others_still_go() {
    let (hold, held) = oneshot::channel();
    let script = Script {
        hold: Mutex::new(HashMap::from([("m0".to_owned(), held)])),
        ..Script::default()
    };
    let (opened, _) = open(script);
    let text = |id: String, group: &str| {
        text_manifest(
            id,
            group.to_owned(),
            "t".to_owned(),
            "hi".to_owned(),
            None,
            0,
        )
        .expect("a text")
    };
    for index in 0..ON_THE_WAY_MAXIMUM {
        opened
            .outbox
            .add(text(format!("m{index}"), "aa"))
            .expect("room");
    }
    let refused = opened.outbox.add(text("more".to_owned(), "aa"));
    assert_eq!(
        refused.err(),
        Some(CommandError::GroupSendQueueFull {
            group_id_hex: "aa".to_owned()
        })
    );
    opened
        .outbox
        .add(text("elsewhere".to_owned(), "bb"))
        .expect("another chat has room");
    drop(hold);
}

#[tokio::test]
async fn a_message_the_app_quit_on_is_there_again_as_failed() {
    let temp = tempfile::tempdir().expect("a folder");
    let dir = temp.path().join("outbox");
    let folder = dir.join("m1");
    fs::create_dir_all(&folder).unwrap();
    fs::write(folder.join("0"), b"bytes").unwrap();
    let on_its_way = manifest(
        "m1".to_owned(),
        "aa".to_owned(),
        "t1".to_owned(),
        "Quit while sending".to_owned(),
        Some("ee".repeat(32)),
        1_700_000_000,
        vec![attachment("a1", "harbour.jpg")],
    );
    write_manifest(&folder, &on_its_way);
    // A folder that is no message is left alone.
    fs::create_dir_all(dir.join("stray")).unwrap();

    let (opened, courier) = open_in(dir.clone(), Scripted::default(), temp);
    let listed = opened.outbox.list("aa");
    assert_eq!(listed.len(), 1);
    assert!(listed[0].state == OutgoingMediaState::Failed { error: None });
    assert_eq!(listed[0].text, "Quit while sending");
    assert_eq!(listed[0].reply_to_message_id_hex, Some("ee".repeat(32)));
    assert_eq!(opened.outbox.read("m1", 0, 1, 3), Some(b"yte".to_vec()));
    assert_eq!(opened.outbox.read("m1", 0, 5, 3), Some(Vec::new()));
    assert_eq!(opened.outbox.read("m1", 1, 0, 3), None);
    assert_eq!(opened.outbox.read("m9", 0, 0, 3), None);
    // Its retry resumes from the kept file.
    let mut opened = opened;
    assert!(opened.outbox.retry("m1", "t2".to_owned()).is_some());
    next(&mut opened).await;
    assert!(next(&mut opened).await.state == OutgoingMediaState::Sent);
    assert_eq!(
        courier.0.delivered.lock().unwrap()[0].3,
        vec![b"bytes".to_vec()]
    );
    assert!(opened.dir.join("stray").exists());
}

#[tokio::test]
async fn a_message_mdk_took_before_the_app_quit_is_done_when_it_opens() {
    let temp = tempfile::tempdir().expect("a folder");
    let dir = temp.path().join("outbox");
    let folder = dir.join("m1");
    fs::create_dir_all(&folder).unwrap();
    write_manifest(
        &folder,
        &manifest(
            "m1".to_owned(),
            "aa".to_owned(),
            "t1".to_owned(),
            String::new(),
            None,
            1,
            vec![attachment("a1", "a.jpg")],
        ),
    );
    let courier = Scripted(Arc::new(Script {
        admitted: true,
        ..Script::default()
    }));
    let (mut opened, _) = open_in(dir, courier, temp);
    assert!(next(&mut opened).await.state == OutgoingMediaState::Sent);
    assert!(!opened.outbox.folder("m1").exists());
}

#[test]
fn what_is_shown_and_told_has_no_content() {
    let shown = manifest(
        "m1".to_owned(),
        "aa".to_owned(),
        "t1".to_owned(),
        "PRIVATE".to_owned(),
        None,
        1,
        vec![attachment("a1", "PRIVATE.jpg")],
    )
    .shown(OutgoingMediaState::Sending);
    assert_eq!(format!("{shown:?}"), "OutgoingMedia { .. }");
    assert_eq!(
        serde_json::to_value(OutgoingMediaState::Failed { error: None }).unwrap(),
        serde_json::json!({ "type": "failed", "error": null })
    );
    let value = serde_json::to_value(&shown).unwrap();
    assert_eq!(value["state"], serde_json::json!({ "type": "sending" }));
    assert_eq!(value["sentAt"], serde_json::json!(1));
    assert_eq!(
        value["attachments"][0]["plaintextSize"],
        serde_json::json!(5)
    );
}

/// What a media message can say of an attachment is what MDK's reference holds: its `imeta` tag is built from these fields
/// alone (marmot-app v0.19.0, `media/mod.rs` `imeta_tag`; the `Media` intent adds no tags, `local_submissions.rs` `intent`).
/// There is no field for a voice note's duration or waveform, on any way of sending, the draft's included
/// (`submit_message_draft`) — so the outbox cannot send them either. The pattern names every field: should MDK add one (a
/// duration, a waveform), this stops compiling, and the outbox should fill it from the manifest.
#[test]
fn a_sent_attachment_says_only_what_mdk_reference_holds() {
    let reference = marmot_app::MediaAttachmentReference {
        locators: Vec::new(),
        ciphertext_sha256: String::new(),
        plaintext_sha256: String::new(),
        nonce_hex: String::new(),
        file_name: "voice.m4a".to_owned(),
        media_type: "audio/mp4".to_owned(),
        version: "encrypted-media-v2".to_owned(),
        source_epoch: 0,
        source_epoch_identity: None,
        dim: None,
        thumbhash: None,
    };
    let marmot_app::MediaAttachmentReference {
        locators: _,
        ciphertext_sha256: _,
        plaintext_sha256: _,
        nonce_hex: _,
        file_name,
        media_type,
        version: _,
        source_epoch: _,
        source_epoch_identity: _,
        dim,
        thumbhash,
    } = reference;
    assert_eq!(
        (file_name.as_str(), media_type.as_str()),
        ("voice.m4a", "audio/mp4")
    );
    assert_eq!((dim, thumbhash), (None, None));
}
