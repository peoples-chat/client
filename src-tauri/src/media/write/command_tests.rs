// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise's MDK v0.19.0: the tests of crates/marmot-uniffi/src/commands/media.rs and
// conversation_window.rs (draft attachments), and whitenoise-ios/whitenoise-iosTests' MediaFileUpload cases
//! Attachments into a draft, to a media server and out with the draft, over a real runtime, a relay and a media server in
//! this process.

use std::path::Path;

use base64::{Engine, engine::general_purpose::STANDARD};
use image::{ImageFormat, Rgba, RgbaImage};
use tokio::net::TcpListener;

use super::{attachments::MediaServer, *};
use crate::{
    commands::{
        media_read::attachment_history_page, media_write::*, messages::selected_message_draft,
    },
    media::write::{
        DraftAttachmentRequest,
        chosen::ChosenFiles,
        flow,
        limits::MAX_VIDEO_SEND_BYTES,
        prepare::StagingDirectory,
        shrink::{ShrinkOutcome, VideoShrinker, testing::FakeShrinker},
    },
    runtime::OpenRuntime,
};
use pc_domain::{media::share::PickedFiles, ports::picker::Picked};

const PRIVATE: &[u8] = b"PRIVATE-EXIF-NOTE";

/// A PNG with a text chunk that must not be sent.
fn png_with_text() -> Vec<u8> {
    let picture = RgbaImage::from_pixel(64, 32, Rgba([20, 160, 90, 255]));
    let mut out = std::io::Cursor::new(Vec::new());
    image::DynamicImage::ImageRgba8(picture)
        .write_to(&mut out, ImageFormat::Png)
        .expect("encode");
    let png = out.into_inner();
    // tEXt before IEND: length, type, data, CRC (not checked by the decoder).
    let end = png.len() - 12;
    let mut with = png[..end].to_vec();
    with.extend_from_slice(&(PRIVATE.len() as u32).to_be_bytes());
    with.extend_from_slice(b"tEXt");
    with.extend_from_slice(PRIVATE);
    with.extend_from_slice(&[0, 0, 0, 0]);
    with.extend_from_slice(&png[end..]);
    with
}

fn contains(haystack: &[u8], needle: &[u8]) -> bool {
    haystack
        .windows(needle.len())
        .any(|window| window == needle)
}

fn json<T: serde::Serialize>(value: T) -> Value {
    serde_json::to_value(value).expect("serialise")
}

async fn current_draft(kit: &Kit) -> (U64Text, Value) {
    let draft = selected_message_draft(kit.core(), kit.id(), kit.group_hex())
        .await
        .expect("the draft");
    (draft.revision, json(&draft))
}

async fn stage_with(
    kit: &Kit,
    staging: &Path,
    revision: U64Text,
    request: Value,
    transfer: &str,
) -> Result<Value, OpenError> {
    let (picked, chosen) = (PickedFiles::default(), ChosenFiles::default());
    stage_from(
        kit,
        staging,
        (&picked, &chosen),
        revision,
        request,
        transfer,
    )
    .await
}

async fn stage_picked(
    kit: &Kit,
    staging: &Path,
    picked: &PickedFiles,
    revision: U64Text,
    request: Value,
    transfer: &str,
) -> Result<Value, OpenError> {
    let chosen = ChosenFiles::default();
    stage_from(kit, staging, (picked, &chosen), revision, request, transfer).await
}

async fn stage_chosen(
    kit: &Kit,
    staging: &Path,
    chosen: &ChosenFiles,
    revision: U64Text,
    request: Value,
    transfer: &str,
) -> Result<Value, OpenError> {
    let picked = PickedFiles::default();
    stage_from(kit, staging, (&picked, chosen), revision, request, transfer).await
}

/// Stages `request` with the picker's copies and the open panel's files the back end holds.
async fn stage_from(
    kit: &Kit,
    staging: &Path,
    (picked, chosen): (&PickedFiles, &ChosenFiles),
    revision: U64Text,
    request: Value,
    transfer: &str,
) -> Result<Value, OpenError> {
    stage_encoding(
        kit,
        staging,
        (picked, chosen),
        None,
        revision,
        request,
        transfer,
    )
    .await
}

/// As `stage_from`, with a phone's video encoder (#1085).
async fn stage_encoding(
    kit: &Kit,
    staging: &Path,
    (picked, chosen): (&PickedFiles, &ChosenFiles),
    shrinker: Option<&dyn VideoShrinker>,
    revision: U64Text,
    request: Value,
    transfer: &str,
) -> Result<Value, OpenError> {
    let open = OpenRuntime::clone(&kit.owner.lease().expect("lease"));
    let revision = kit.scope.drafts().get(revision)?;
    let request = serde_json::from_value(request).expect("a request");
    let picked = |handle: &str| picked.path(handle);
    let staged = flow::stage(
        kit.scope.clone(),
        open,
        StagingDirectory(staging.to_owned()),
        &picked,
        chosen,
        shrinker,
        revision,
        request,
        transfer.to_owned(),
    );
    staged.await.map(json)
}

/// The picker's copy of `path`, as `pickMedia` answers it: by a handle.
fn pick(picked: &PickedFiles, path: &Path) -> String {
    let kept = picked.keep(vec![Picked {
        path: path.to_string_lossy().into_owned(),
        file_name: path
            .file_name()
            .expect("a name")
            .to_string_lossy()
            .into_owned(),
        media_type: String::new(),
        byte_count: std::fs::metadata(path).map_or(0, |meta| meta.len()),
    }]);
    let shown = json(&kept[0]);
    assert!(
        shown.get("path").is_none(),
        "the page is not told where it is: {shown}"
    );
    kept[0].handle.clone()
}

fn picture_request(id: &str) -> Value {
    json!({
        "attachmentId": id,
        "source": { "type": "bytes", "base64": STANDARD.encode(png_with_text()) },
        "fileName": "/Users/me/Holiday photo.png",
        "mediaType": "image/png",
        "durationSeconds": null,
    })
}

async fn upload(
    kit: &Kit,
    revision: U64Text,
    ids: &[&str],
    transfer: &str,
) -> Result<Value, OpenError> {
    let ids = ids.iter().map(|id| (*id).to_owned()).collect();
    upload_draft_attachments(kit.core(), kit.id(), revision, ids, transfer.to_owned())
        .await
        .map(json)
}

async fn send(
    kit: &Kit,
    revision: U64Text,
    upload_id: &Value,
    token: &str,
) -> Result<Value, OpenError> {
    let upload_id = serde_json::from_value(upload_id.clone()).expect("an id");
    send_message_draft_with_uploads(kit.core(), kit.id(), revision, upload_id, token.to_owned())
        .await
        .map(json)
}

fn code(error: OpenError) -> String {
    json(error)["code"].as_str().expect("a code").to_owned()
}

#[tokio::test(flavor = "multi_thread")]
async fn a_picture_goes_into_the_draft_without_its_metadata() {
    let kit = Kit::new(0).await;
    let staging = tempfile::tempdir().expect("dir");
    let (first, _) = current_draft(&kit).await;
    let staged = stage_with(&kit, staging.path(), first, picture_request("p1"), "copy-1")
        .await
        .expect("staged");
    assert_eq!(staged["type"], "staged", "{staged}");
    let attachment = &staged["draft"]["draft"]["mediaAttachments"][0];
    assert_eq!(attachment["id"], "p1");
    assert_eq!(attachment["fileName"], "Holiday-photo.png.jpg");
    assert_eq!(attachment["mediaType"], "image/jpeg");
    assert_eq!(attachment["dim"], "64x32");
    assert_eq!(attachment["fileBacked"], true);
    assert!(
        attachment["thumbhash"]
            .as_str()
            .is_some_and(|hash| !hash.is_empty())
    );
    // The copy for MDK is gone, and nothing is left behind.
    assert_eq!(std::fs::read_dir(staging.path()).expect("dir").count(), 0);

    // What the draft holds is a JPEG without the text.
    let revision: U64Text =
        serde_json::from_value(staged["draft"]["revision"].clone()).expect("a revision");
    let read = read_draft_attachment(
        kit.core(),
        kit.id(),
        revision,
        "p1".to_owned(),
        U64Text(0),
        1024 * 1024,
    )
    .await
    .expect("read")
    .expect("there");
    let bytes = STANDARD.decode(read).expect("base64");
    assert_eq!(
        image::guess_format(&bytes).expect("a format"),
        ImageFormat::Jpeg
    );
    assert!(!contains(&bytes, PRIVATE));
    assert_eq!(
        attachment["plaintextSize"].as_u64(),
        Some(bytes.len() as u64),
        "the whole picture in one piece"
    );
    let missing = read_draft_attachment(
        kit.core(),
        kit.id(),
        revision,
        "nope".to_owned(),
        U64Text(0),
        1024,
    );
    assert_eq!(missing.await.expect("read"), None);

    // The revision it was added to is old now.
    let late = stage_with(&kit, staging.path(), first, picture_request("p2"), "copy-2").await;
    assert_eq!(
        code(late.expect_err("a conflict")),
        "MessageDraftRevisionConflict"
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn files_are_copied_and_what_cannot_be_sent_is_refused() {
    let kit = Kit::new(0).await;
    let staging = tempfile::tempdir().expect("dir");
    let picked = tempfile::tempdir().expect("dir");
    let pdf = picked.path().join("Report 2026.pdf");
    std::fs::write(&pdf, b"%PDF-1.7 private").expect("write");
    let copies = PickedFiles::default();
    let handle = pick(&copies, &pdf);

    let (first, _) = current_draft(&kit).await;
    let document = json!({
        "attachmentId": "d1",
        "source": { "type": "picked", "handle": handle },
        "fileName": "Report 2026.pdf",
        "mediaType": null,
        "durationSeconds": null,
    });
    let staged = stage_picked(&kit, staging.path(), &copies, first, document, "copy")
        .await
        .expect("staged");
    let attachment = &staged["draft"]["draft"]["mediaAttachments"][0];
    assert_eq!(attachment["fileName"], "Report-2026.pdf");
    assert_eq!(attachment["mediaType"], "application/pdf");
    assert_eq!(attachment["plaintextSize"], 16);
    assert!(pdf.exists(), "the user's file stays where it is");

    let (current, before) = current_draft(&kit).await;
    let program = json!({
        "attachmentId": "x1",
        "source": { "type": "bytes", "base64": STANDARD.encode(b"MZ") },
        "fileName": "setup.exe",
        "mediaType": "application/x-msdownload",
        "durationSeconds": null,
    });
    let refused = stage_with(&kit, staging.path(), current, program, "copy-x")
        .await
        .expect("an answer");
    assert_eq!(
        refused,
        json!({ "type": "refused", "refusal": { "reason": "unsupportedAttachment" } })
    );
    let voice = json!({
        "attachmentId": "v1",
        "source": { "type": "bytes", "base64": STANDARD.encode(b"\0\0\0 ftypM4A ") },
        "voice": true,
        "durationSeconds": 2.5,
        "waveformSamples": [0.1, 0.9],
    });
    let staged = stage_with(&kit, staging.path(), current, voice, "copy-v")
        .await
        .expect("staged");
    let note = &staged["draft"]["draft"]["mediaAttachments"][1];
    assert_eq!(note["mediaType"], "audio/mp4");
    assert_eq!(note["durationSeconds"], 2.5);
    assert_eq!(note["waveformSamples"].as_array().map(Vec::len), Some(36));
    assert!(
        before["draft"]["mediaAttachments"]
            .as_array()
            .is_some_and(|all| all.len() == 1)
    );

    let (current, _) = current_draft(&kit).await;
    let too_large = json!({
        "attachmentId": "big",
        "source": { "type": "bytes", "base64": "A".repeat(70 * 1024 * 1024) },
        "durationSeconds": null,
    });
    let refused = stage_with(&kit, staging.path(), current, too_large, "copy-big")
        .await
        .expect("an answer");
    assert_eq!(refused["refusal"]["reason"], "attachmentTooLarge");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_path_the_back_end_did_not_issue_is_refused() {
    let kit = Kit::new(0).await;
    let staging = tempfile::tempdir().expect("dir");
    let outside = tempfile::tempdir().expect("dir");
    let secret = outside.path().join("secret.pdf");
    std::fs::write(&secret, b"%PDF-1.7 not the user's pick").expect("write");
    let copies = PickedFiles::default();
    let released = pick(&copies, &outside.path().join("secret.pdf"));
    assert!(copies.release(&released));
    let (first, before) = current_draft(&kit).await;

    // The old way in, a path, is no request at all: the page cannot name one.
    let by_path = json!({
        "attachmentId": "p",
        "source": { "type": "file", "path": secret.to_string_lossy() },
        "durationSeconds": null,
    });
    assert!(serde_json::from_value::<DraftAttachmentRequest>(by_path).is_err());

    // A handle the back end did not give, a path in its place, or one it took back, is refused before anything is read.
    for handle in [
        "picked-999".to_owned(),
        secret.to_string_lossy().into_owned(),
        String::new(),
        released.clone(),
    ] {
        let request = json!({
            "attachmentId": "h",
            "source": { "type": "picked", "handle": handle },
            "fileName": "secret.pdf",
            "durationSeconds": null,
        });
        let answer = stage_picked(&kit, staging.path(), &copies, first, request, "copy-h")
            .await
            .expect("an answer");
        assert_eq!(
            answer,
            json!({ "type": "refused", "refusal": { "reason": "sourceUnavailable" } }),
            "{handle:?}"
        );
    }
    let (now, after) = current_draft(&kit).await;
    assert_eq!(now, first, "the draft is as it was");
    assert_eq!(after, before);
    assert_eq!(
        std::fs::read_dir(staging.path()).expect("dir").count(),
        0,
        "nothing was copied"
    );

    // Nor is a chosen handle the open panel did not give, or a path in its place.
    let chosen = ChosenFiles::default();
    for handle in [
        "chosen-999".to_owned(),
        secret.to_string_lossy().into_owned(),
    ] {
        let request = json!({
            "attachmentId": "c",
            "source": { "type": "chosen", "handle": handle },
            "fileName": "secret.pdf",
            "durationSeconds": null,
        });
        let answer = stage_chosen(&kit, staging.path(), &chosen, first, request, "copy-c")
            .await
            .expect("an answer");
        assert_eq!(
            answer,
            json!({ "type": "refused", "refusal": { "reason": "sourceUnavailable" } }),
            "{handle:?}"
        );
    }
    assert_eq!(
        current_draft(&kit).await.1,
        before,
        "the draft is as it was"
    );
    assert_eq!(
        std::fs::read_dir(staging.path()).expect("dir").count(),
        0,
        "nothing was copied"
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn files_from_the_open_panel_go_in_by_their_handle_once_and_a_path_is_no_handle() {
    let kit = Kit::new(0).await;
    let staging = tempfile::tempdir().expect("dir");
    let folder = tempfile::tempdir().expect("dir");
    let photo = folder.path().join("Harbour.png");
    std::fs::write(&photo, png_with_text()).expect("write");
    let clip = folder.path().join("Clip.mov");
    std::fs::write(&clip, b"\0\0\0\x14ftypqt  \0\0\0\0qt  ").expect("write");
    let pdf = folder.path().join("Plan.pdf");
    std::fs::write(&pdf, b"%PDF-1.7 a plan").expect("write");

    let chosen = ChosenFiles::default();
    let (files, failed) = chosen.keep(vec![photo.clone(), clip.clone(), pdf.clone()]);
    assert_eq!(failed, 0);
    let request = |id: &str, handle: &str, name: &str, media_type: &str| {
        json!({
            "attachmentId": id,
            "source": { "type": "chosen", "handle": handle },
            "fileName": name,
            "mediaType": media_type,
            "durationSeconds": null,
        })
    };
    for (index, file) in files.iter().enumerate() {
        let (revision, _) = current_draft(&kit).await;
        let id = format!("c{index}");
        let staged = stage_chosen(
            &kit,
            staging.path(),
            &chosen,
            revision,
            request(&id, &file.handle, &file.file_name, &file.media_type),
            &format!("copy-{index}"),
        )
        .await
        .expect("staged");
        assert_eq!(staged["type"], "staged", "{}", file.file_name);
    }
    let (revision, draft) = current_draft(&kit).await;
    let types: Vec<_> = draft["draft"]["mediaAttachments"]
        .as_array()
        .expect("attachments")
        .iter()
        .map(|attachment| {
            attachment["mediaType"]
                .as_str()
                .unwrap_or_default()
                .to_owned()
        })
        .collect();
    assert_eq!(types, ["image/jpeg", "video/quicktime", "application/pdf"]);
    assert!(
        photo.exists() && clip.exists() && pdf.exists(),
        "the user's files stay"
    );

    // Taken once: the same handle again, a handle never given, and a path in its place are refused.
    let unavailable = json!({ "type": "refused", "refusal": { "reason": "sourceUnavailable" } });
    for handle in [
        files[2].handle.clone(),
        "chosen-404".to_owned(),
        pdf.to_string_lossy().into_owned(),
    ] {
        let refused = stage_chosen(
            &kit,
            staging.path(),
            &chosen,
            revision,
            request("again", &handle, "Plan.pdf", "application/pdf"),
            "copy-again",
        )
        .await
        .expect("an answer");
        assert_eq!(refused, unavailable, "{handle}");
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn a_draft_is_sent_with_its_uploaded_attachments() {
    let (_server, kit) = MediaServer::kit().await;
    let staging = tempfile::tempdir().expect("dir");
    let (first, _) = current_draft(&kit).await;
    let staged = stage_with(&kit, staging.path(), first, picture_request("p1"), "copy")
        .await
        .expect("staged");
    let revision: U64Text =
        serde_json::from_value(staged["draft"]["revision"].clone()).expect("a revision");

    let uploaded = upload(&kit, revision, &["p1"], "up-1")
        .await
        .expect("uploaded");
    assert_eq!(uploaded["type"], "uploaded", "{uploaded}");
    let attachment = &uploaded["attachments"][0];
    assert_eq!(attachment["fileName"], "Holiday-photo.png.jpg");
    assert_eq!(attachment["mediaType"], "image/jpeg");
    assert_eq!(attachment["dim"], "64x32");
    assert!(
        attachment["encryptedSizeBytes"]
            .as_u64()
            .is_some_and(|size| size > 16)
    );
    let text = uploaded.to_string();
    assert!(
        !text.contains("nonce") && !text.contains("locators"),
        "no key leaves Rust: {text}"
    );
    let progress = draft_transfer_progress(kit.core(), kit.id(), "up-1".to_owned());
    assert_eq!(progress.await.expect("progress"), None, "it ended");

    // An upload of another chat, or one that is not known, is refused.
    let unknown = send(&kit, revision, &json!("999"), "token-0").await;
    assert_eq!(code(unknown.expect_err("unknown")), "InvalidMessageDraft");

    let sent = send(&kit, revision, &uploaded["uploadId"], "token-1")
        .await
        .expect("sent");
    assert_eq!(sent["clientToken"], "token-1");
    // The same call again answers as the first time.
    let again = send(&kit, revision, &uploaded["uploadId"], "token-1")
        .await
        .expect("sent");
    assert_eq!(again, sent);
    let (_, draft) = current_draft(&kit).await;
    assert_eq!(
        draft["draft"],
        Value::Null,
        "the draft went with the message"
    );

    // The message is in the chat with its attachment once MDK has published it.
    let entries = async {
        loop {
            let page = attachment_history_page(kit.core(), kit.id(), kit.group_hex(), 10, None);
            let page = json(page.await.expect("history"));
            if let Some(entries) = page["entries"]
                .as_array()
                .filter(|entries| !entries.is_empty())
            {
                break entries.clone();
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
    };
    let entries = tokio::time::timeout(Duration::from_secs(60), entries)
        .await
        .expect("in time");
    assert_eq!(entries.len(), 1);
    let reference = &entries[0]["attachment"]["reference"];
    assert_eq!(reference["fileName"], "Holiday-photo.png.jpg");
    assert_eq!(reference["dim"], "64x32");
    assert_eq!(reference["thumbhash"], attachment["thumbhash"]);

    let release = release_draft_upload(
        kit.core(),
        kit.id(),
        serde_json::from_value(uploaded["uploadId"].clone()).expect("id"),
    );
    release.await.expect("released");
    let gone = send(&kit, revision, &uploaded["uploadId"], "token-1").await;
    assert_eq!(code(gone.expect_err("released")), "InvalidMessageDraft");
}

/// The commands themselves, with the folders and the events of the core they are given (#1080).
#[tokio::test(flavor = "multi_thread")]
async fn a_draft_s_picture_is_staged_and_sent_behind_the_screen_through_the_commands() {
    let (_server, kit) = MediaServer::kit().await;
    let (core, id) = (kit.core(), kit.id());
    let (first, _) = current_draft(&kit).await;
    let request = serde_json::from_value(picture_request("p1")).expect("a request");
    let staged = stage_draft_attachment(core, id, first, request, "copy".to_owned());
    let staged = json(staged.await.expect("staged"));
    assert_eq!(staged["type"], "staged", "{staged}");
    let waiting = kit._app_data.path().join("cache").join("MediaUploads");
    assert_eq!(staged_files(&waiting), 0, "the copy for MDK is gone");
    let revision: U64Text =
        serde_json::from_value(staged["draft"]["revision"].clone()).expect("a revision");

    let ids = || vec!["p1".to_owned()];
    let long = "t".repeat(129);
    let refused = send_draft_media(core, id, revision, ids(), "out-1".to_owned(), long).await;
    assert_eq!(code(refused.map(|_| ()).expect_err("refused")), "Runtime");
    let token = "token-1".to_owned();
    let sent = send_draft_media(core, id, revision, ids(), "out-1".to_owned(), token).await;
    let sent = json(sent.expect("sent"));
    assert_eq!(sent["outgoing"]["id"], "out-1");
    assert_eq!(sent["outgoing"]["state"]["type"], "sending");
    assert_eq!(sent["draft"]["draft"]["mediaAttachments"], json!([]));
    let account = kit.scope.account().account_id_hex.clone();
    let outbox = kit._app_data.path().join("data").join("MediaOutbox");
    assert!(outbox.join(account).is_dir(), "the account's outbox");

    // Its picture is read from the outbox while it is on its way, and the core tells when it was sent.
    let read = |limit| read_outgoing_media(core, id, "out-1".to_owned(), 0, U64Text(0), limit);
    assert_eq!(
        code(read(0).await.expect_err("refused")),
        "InvalidMessageDraft"
    );
    let state = || async {
        let listed = outgoing_media(core, id, kit.group_hex()).await;
        let listed = json(listed.expect("listed"));
        listed[0]["state"]["type"].as_str().map(str::to_owned)
    };
    tokio::time::timeout(Duration::from_secs(60), async {
        while state().await.as_deref() == Some("sending") {
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    })
    .await
    .expect("in time");
    assert_eq!(state().await.as_deref(), Some("sent"));
    assert!(
        kit.outgoing_told
            .lock()
            .expect("lock")
            .contains(&"out-1".to_owned())
    );

    // Nothing failed, so there is nothing to send again or to remove.
    let again = retry_outgoing_media(core, id, "nothing".to_owned(), "token-2".to_owned());
    assert!(again.await.expect("an answer").is_none());
    let removed = discard_outgoing_media(core, id, "nothing".to_owned());
    assert!(!removed.await.expect("an answer"));
    kit.owner.shut_down().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_sent_video_carries_its_size() {
    use crate::media::write::video_dim::sample::{QUARTER_TURN, video};
    let (_server, kit) = MediaServer::kit().await;
    let staging = tempfile::tempdir().expect("dir");
    let picked = tempfile::tempdir().expect("dir");
    // A phone held upright: stored 1280 by 720, shown 720 by 1280.
    let path = picked.path().join("IMG_0002.MOV");
    std::fs::write(&path, video(0, QUARTER_TURN, 1280, 720)).expect("write");
    let copies = PickedFiles::default();
    let request = json!({
        "attachmentId": "m1",
        "source": { "type": "picked", "handle": pick(&copies, &path) },
        "fileName": "IMG_0002.MOV",
        "durationSeconds": null,
    });
    let (first, _) = current_draft(&kit).await;
    let staged = stage_picked(&kit, staging.path(), &copies, first, request, "copy-m")
        .await
        .expect("staged");
    assert_eq!(staged["type"], "staged", "{staged}");
    let attachment = &staged["draft"]["draft"]["mediaAttachments"][0];
    assert_eq!(attachment["mediaType"], "video/quicktime");
    assert_eq!(attachment["dim"], "720x1280");
    let revision: U64Text =
        serde_json::from_value(staged["draft"]["revision"].clone()).expect("a revision");

    let uploaded = upload(&kit, revision, &["m1"], "up-m")
        .await
        .expect("uploaded");
    assert_eq!(uploaded["attachments"][0]["dim"], "720x1280", "{uploaded}");
    send(&kit, revision, &uploaded["uploadId"], "token-m")
        .await
        .expect("sent");

    // What the chat holds, and what the other members receive, has the size.
    let entries = async {
        loop {
            let page = attachment_history_page(kit.core(), kit.id(), kit.group_hex(), 10, None);
            let page = json(page.await.expect("history"));
            if let Some(entries) = page["entries"]
                .as_array()
                .filter(|entries| !entries.is_empty())
            {
                break entries.clone();
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
    };
    let entries = tokio::time::timeout(Duration::from_secs(60), entries)
        .await
        .expect("in time");
    let reference = &entries[0]["attachment"]["reference"];
    assert_eq!(reference["mediaType"], "video/quicktime");
    assert_eq!(reference["dim"], "720x1280");
}

/// #1078, Brian's third fault: the same video picked twice (two copies of the picker, two handles), one tile removed, and
/// the message sent with the other. Each attachment keeps its own body in MDK's store, so removing one leaves the other
/// whole, and the send goes out with one video.
#[tokio::test(flavor = "multi_thread")]
async fn the_same_video_picked_twice_one_removed_the_other_is_sent() {
    use crate::commands::messages::save_message_draft_inputs_if_revision;
    use crate::media::write::video_dim::sample::{UPRIGHT, video};
    use crate::messages::MessageDraftAttachmentInput;
    let (_server, kit) = MediaServer::kit().await;
    let staging = tempfile::tempdir().expect("dir");
    let picked = tempfile::tempdir().expect("dir");
    let copies = PickedFiles::default();
    let body = video(0, UPRIGHT, 1280, 720);
    let source = picked.path().join("IMG_0003.MOV");
    std::fs::write(&source, &body).expect("write");
    let mut handles = Vec::new();
    for folder in ["A", "B"] {
        // On a Mac, the picker's own copies (PhotosPicker.swift), as two picks of the same video make them.
        #[cfg(target_os = "macos")]
        let handle = {
            let _ = folder;
            let mut told = None;
            let paths = [source.to_string_lossy().into_owned()];
            let media = tauri_plugin_share::copy_as_picked(&paths, |kinds| told = Some(kinds))
                .await
                .expect("copied");
            assert_eq!(
                told,
                Some(vec![tauri_plugin_share::PickingKind::Video]),
                "told before the copy"
            );
            assert_eq!(media.failed, 0);
            assert_eq!(media.files.len(), 1, "one pick, one file");
            let file = &media.files[0];
            assert_eq!(
                (
                    file.file_name.as_str(),
                    file.media_type.as_str(),
                    file.byte_count
                ),
                ("IMG_0003.mov", "video/quicktime", body.len() as u64)
            );
            let files = crate::plugins::share::picked_media(media).files;
            copies.keep(files).remove(0).handle
        };
        // Elsewhere, what the picker writes: a folder of its own with the same name and bytes.
        #[cfg(not(target_os = "macos"))]
        let handle = {
            let dir = picked.path().join(folder);
            std::fs::create_dir_all(&dir).expect("dir");
            let path = dir.join("IMG_0003.MOV");
            std::fs::write(&path, &body).expect("write");
            pick(&copies, &path)
        };
        let path = copies.path(&handle).expect("kept");
        assert_eq!(std::fs::read(&path).expect("the copy"), body);
        handles.push((handle, path));
    }
    assert_ne!(
        handles[0].1, handles[1].1,
        "each pick has a copy of its own"
    );
    let (mut revision, _) = current_draft(&kit).await;
    for ((handle, path), id) in handles.iter().zip(["v1", "v2"]) {
        let request = json!({
            "attachmentId": id,
            "source": { "type": "picked", "handle": handle },
            "fileName": "IMG_0003.MOV",
            "mediaType": "video/quicktime",
            "durationSeconds": null,
        });
        let staged = stage_picked(&kit, staging.path(), &copies, revision, request, id)
            .await
            .expect("staged");
        assert_eq!(staged["type"], "staged", "{staged}");
        revision = serde_json::from_value(staged["draft"]["revision"].clone()).expect("revision");
        // As the page does once a file is in: the picker's copy is deleted.
        assert!(copies.release(handle));
        assert!(!path.exists());
    }

    let removed = save_message_draft_inputs_if_revision(
        kit.core(),
        kit.id(),
        revision,
        "With a video".to_owned(),
        None,
        vec![MessageDraftAttachmentInput::Removed {
            id: "v1".to_owned(),
        }],
    )
    .await
    .expect("removed");
    let shown = json(&removed);
    let left = shown["draft"]["mediaAttachments"]
        .as_array()
        .expect("attachments");
    assert_eq!(left.len(), 1, "{shown}");
    assert_eq!(left[0]["id"], "v2");

    let uploaded = tokio::time::timeout(
        Duration::from_secs(60),
        upload(&kit, removed.revision, &["v2"], "up-v"),
    )
    .await
    .expect("in time")
    .expect("uploaded");
    assert_eq!(uploaded["type"], "uploaded", "{uploaded}");
    assert_eq!(uploaded["attachments"][0]["mediaType"], "video/quicktime");
    send(&kit, removed.revision, &uploaded["uploadId"], "token-v")
        .await
        .expect("sent");
    let (_, draft) = current_draft(&kit).await;
    assert_eq!(
        draft["draft"],
        Value::Null,
        "the draft went with the message"
    );
}

/// A media server that refuses every upload as too large, as soon as it has the request's head.
async fn refusing_server() -> (String, tokio::task::JoinHandle<()>) {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind");
    let url = format!("http://{}", listener.local_addr().expect("an address"));
    let task = tokio::spawn(async move {
        while let Ok((mut client, _)) = listener.accept().await {
            tokio::spawn(async move {
                let mut head = Vec::new();
                let mut buffer = [0; 4096];
                while !contains(&head, b"\r\n\r\n") {
                    match client.read(&mut buffer).await {
                        Ok(0) | Err(_) => return,
                        Ok(read) => head.extend_from_slice(&buffer[..read]),
                    }
                }
                let _ = client
                    .write_all(b"HTTP/1.1 413 Payload Too Large\r\nX-Reason: too large\r\nContent-Length: 0\r\nConnection: close\r\n\r\n")
                    .await;
                let _ = client.shutdown().await;
            });
        }
    });
    (url, task)
}

/// #1078, Brian's third fault: a send the media server refuses fails as soon as it answers, not after a wait, and the draft
/// keeps the picked video to try again.
#[tokio::test(flavor = "multi_thread")]
async fn a_video_the_media_server_refuses_fails_at_once_and_stays_in_the_draft() {
    use crate::media::write::video_dim::sample::{UPRIGHT, video};
    let (url, server) = refusing_server().await;
    let kit = Kit::with_media_servers(0, vec![url]).await;
    let staging = tempfile::tempdir().expect("dir");
    let picked = tempfile::tempdir().expect("dir");
    let path = picked.path().join("IMG_0004.MOV");
    std::fs::write(&path, video(0, UPRIGHT, 1920, 1080)).expect("write");
    let copies = PickedFiles::default();
    let request = json!({
        "attachmentId": "m1",
        "source": { "type": "picked", "handle": pick(&copies, &path) },
        "fileName": "IMG_0004.MOV",
        "durationSeconds": null,
    });
    let (first, _) = current_draft(&kit).await;
    let staged = stage_picked(&kit, staging.path(), &copies, first, request, "copy-m")
        .await
        .expect("staged");
    let revision: U64Text =
        serde_json::from_value(staged["draft"]["revision"].clone()).expect("a revision");

    let started = std::time::Instant::now();
    let refused = tokio::time::timeout(
        Duration::from_secs(20),
        upload(&kit, revision, &["m1"], "up-m"),
    )
    .await
    .expect("an answer, not a wait");
    let error = json(refused.expect_err("refused"));
    assert!(
        started.elapsed() < Duration::from_secs(20),
        "{:?}",
        started.elapsed()
    );
    assert!(error["code"].is_string(), "{error}");
    let (_, draft) = current_draft(&kit).await;
    assert_eq!(
        draft["draft"]["mediaAttachments"][0]["id"], "m1",
        "the video stays, to try again"
    );
    server.abort();
}

/// A media server that takes the request and never answers.
async fn silent_server() -> (String, tokio::task::JoinHandle<()>) {
    let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind");
    let url = format!("http://{}", listener.local_addr().expect("an address"));
    let task = tokio::spawn(async move {
        let mut held = Vec::new();
        while let Ok((client, _)) = listener.accept().await {
            held.push(client);
        }
    });
    (url, task)
}

#[tokio::test(flavor = "multi_thread")]
async fn an_upload_can_be_followed_and_cancelled() {
    let (url, server) = silent_server().await;
    let kit = Kit::with_media_servers(0, vec![url]).await;
    let staging = tempfile::tempdir().expect("dir");
    let (first, _) = current_draft(&kit).await;
    let staged = stage_with(&kit, staging.path(), first, picture_request("p1"), "copy")
        .await
        .expect("staged");
    let revision: U64Text =
        serde_json::from_value(staged["draft"]["revision"].clone()).expect("a revision");

    let scope = kit.id();
    let running = upload_draft_attachments(
        kit.core(),
        scope,
        revision,
        vec!["p1".to_owned()],
        "up".to_owned(),
    );
    let watch = async {
        let progress = loop {
            if let Some(progress) = draft_transfer_progress(kit.core(), scope, "up".to_owned())
                .await
                .expect("progress")
                && progress.processed_bytes > 0
            {
                break progress;
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        };
        let fraction = progress.fraction.expect("one attachment has a fraction");
        // The bytes can all be written while the server has not answered.
        assert!(fraction > 0.0 && fraction <= 1.0, "{fraction}");
        // A second transfer may not take its name.
        let taken = upload(&kit, revision, &["p1"], "up").await;
        assert_eq!(code(taken.expect_err("taken")), "Runtime");
        cancel_draft_transfer(kit.core(), scope, "up".to_owned())
            .await
            .expect("cancel");
    };
    let (answer, ()) = tokio::time::timeout(Duration::from_secs(60), async {
        tokio::join!(running, watch)
    })
    .await
    .expect("in time");
    assert_eq!(
        json(answer.expect("an answer")),
        json!({ "type": "cancelled" })
    );
    let progress = draft_transfer_progress(kit.core(), scope, "up".to_owned());
    assert_eq!(progress.await.expect("progress"), None);
    // Nothing was sent, and the draft keeps its attachment.
    let (_, draft) = current_draft(&kit).await;
    assert_eq!(
        draft["draft"]["mediaAttachments"].as_array().map(Vec::len),
        Some(1)
    );
    server.abort();
}

#[test]
fn the_limits_are_given_as_white_noise_has_them() {
    let limits = json(media_upload_limits(
        &crate::commands::chats::command_tests::unopened_core(),
    ));
    assert_eq!(limits["maxAttachmentCount"], 10);
    assert_eq!(limits["maxImageSourceBytes"], 50 * 1024 * 1024);
    assert_eq!(limits["maxAttachmentBytes"], 512 * 1024 * 1024 - 16);
    assert_eq!(limits["maxBatchCiphertextBytes"], 900 * 1024 * 1024);
}

/// A picked video, as the picker or a share copies it.
fn picked_video(copies: &PickedFiles, folder: &Path) -> (std::path::PathBuf, Value) {
    let movie = folder.join("IMG_0001.MOV");
    std::fs::write(&movie, b"\0\0\0\x14ftypqt  LARGE-ORIGINAL-VIDEO").expect("write");
    let handle = pick(copies, &movie);
    let request = json!({
        "attachmentId": "m1",
        "source": { "type": "picked", "handle": handle },
        "fileName": "IMG_0001.MOV",
        "mediaType": "video/quicktime",
        "durationSeconds": null,
    });
    (movie, request)
}

fn staged_files(staging: &Path) -> usize {
    std::fs::read_dir(staging).map_or(0, |entries| entries.count())
}

#[tokio::test(flavor = "multi_thread")]
async fn a_picked_video_goes_into_the_draft_as_the_phone_encoded_it() {
    let kit = Kit::new(0).await;
    let (staging, folder) = (
        tempfile::tempdir().expect("dir"),
        tempfile::tempdir().expect("dir"),
    );
    let copies = PickedFiles::default();
    let (movie, request) = picked_video(&copies, folder.path());
    let shrinker = FakeShrinker::new(ShrinkOutcome::Shrunk);
    let (first, _) = current_draft(&kit).await;
    let staged = stage_encoding(
        &kit,
        staging.path(),
        (&copies, &ChosenFiles::default()),
        Some(&shrinker),
        first,
        request,
        "copy-video",
    )
    .await
    .expect("staged");
    let attachment = &staged["draft"]["draft"]["mediaAttachments"][0];
    assert_eq!(attachment["fileName"], "IMG_0001.mp4");
    assert_eq!(attachment["mediaType"], "video/mp4");
    assert_eq!(attachment["plaintextSize"], shrinker.written.len());
    assert_eq!(
        *shrinker.jobs.lock().expect("jobs"),
        vec!["copy-video".to_owned()]
    );
    assert_eq!(*shrinker.told.lock().expect("told"), vec![0.25, 0.5]);
    assert!(movie.exists(), "the picked copy is the page's to release");
    assert_eq!(
        staged_files(staging.path()),
        0,
        "the encoded file is gone once MDK has it"
    );
}

/// #1083 after #1084: the limit is on what the encoder made. A video still over 100 MiB once it is shrunk is refused, and
/// nothing of it is left.
#[tokio::test(flavor = "multi_thread")]
async fn a_video_still_too_large_once_shrunk_is_refused() {
    let kit = Kit::new(0).await;
    let (staging, folder) = (
        tempfile::tempdir().expect("dir"),
        tempfile::tempdir().expect("dir"),
    );
    let copies = PickedFiles::default();
    let (_movie, request) = picked_video(&copies, folder.path());
    let mut shrinker = FakeShrinker::new(ShrinkOutcome::Shrunk);
    shrinker.length = Some(MAX_VIDEO_SEND_BYTES + 1);
    let (first, _) = current_draft(&kit).await;
    let refused = stage_encoding(
        &kit,
        staging.path(),
        (&copies, &ChosenFiles::default()),
        Some(&shrinker),
        first,
        request,
        "copy-large",
    )
    .await
    .expect("an answer");
    assert_eq!(refused["type"], "refused", "{refused}");
    assert_eq!(refused["refusal"]["reason"], "attachmentTooLarge");
    assert_eq!(
        shrinker.jobs.lock().expect("jobs").len(),
        1,
        "it was encoded"
    );
    assert_eq!(staged_files(staging.path()), 0);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_video_that_is_small_already_or_cannot_be_encoded_goes_as_it_is() {
    for outcome in [ShrinkOutcome::Kept, ShrinkOutcome::Failed] {
        let kit = Kit::new(0).await;
        let (staging, folder) = (
            tempfile::tempdir().expect("dir"),
            tempfile::tempdir().expect("dir"),
        );
        let copies = PickedFiles::default();
        let (movie, request) = picked_video(&copies, folder.path());
        let shrinker = FakeShrinker::new(outcome);
        let (first, _) = current_draft(&kit).await;
        let staged = stage_encoding(
            &kit,
            staging.path(),
            (&copies, &ChosenFiles::default()),
            Some(&shrinker),
            first,
            request,
            "copy-video",
        )
        .await
        .expect("staged");
        let attachment = &staged["draft"]["draft"]["mediaAttachments"][0];
        assert_eq!(attachment["fileName"], "IMG_0001.MOV", "{outcome:?}");
        assert_eq!(attachment["mediaType"], "video/quicktime");
        let size = std::fs::metadata(&movie).expect("the copy").len();
        assert_eq!(attachment["plaintextSize"], size);
        assert_eq!(staged_files(staging.path()), 0);
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn only_a_picked_video_is_encoded() {
    let kit = Kit::new(0).await;
    let (staging, folder) = (
        tempfile::tempdir().expect("dir"),
        tempfile::tempdir().expect("dir"),
    );
    let copies = PickedFiles::default();
    let shrinker = FakeShrinker::new(ShrinkOutcome::Shrunk);
    let pdf = folder.path().join("Report.pdf");
    std::fs::write(&pdf, b"%PDF-1.7 private").expect("write");
    let document = json!({
        "attachmentId": "d1",
        "source": { "type": "picked", "handle": pick(&copies, &pdf) },
        "fileName": "Report.pdf",
        "mediaType": null,
        "durationSeconds": null,
    });
    let pasted_video = json!({
        "attachmentId": "b1",
        "source": { "type": "bytes", "base64": STANDARD.encode(b"\0\0\0\x14ftypisomVIDEO") },
        "fileName": "clip.mp4",
        "mediaType": "video/mp4",
        "durationSeconds": null,
    });
    for (request, transfer) in [(document, "copy-d"), (pasted_video, "copy-b")] {
        let (current, _) = current_draft(&kit).await;
        let staged = stage_encoding(
            &kit,
            staging.path(),
            (&copies, &ChosenFiles::default()),
            Some(&shrinker),
            current,
            request,
            transfer,
        )
        .await
        .expect("staged");
        assert_eq!(staged["type"], "staged");
    }
    assert!(shrinker.jobs.lock().expect("jobs").is_empty());
}

#[tokio::test(flavor = "multi_thread")]
async fn an_encode_shows_on_the_loading_tile_and_its_cancel_stops_it() {
    let kit = Kit::new(0).await;
    let (staging, folder) = (
        tempfile::tempdir().expect("dir"),
        tempfile::tempdir().expect("dir"),
    );
    let copies = PickedFiles::default();
    let (_, request) = picked_video(&copies, folder.path());
    let mut shrinker = FakeShrinker::new(ShrinkOutcome::Shrunk);
    shrinker.hangs = true;
    let (first, before) = current_draft(&kit).await;
    let scope = kit.id();
    let chosen = ChosenFiles::default();
    let running = stage_encoding(
        &kit,
        staging.path(),
        (&copies, &chosen),
        Some(&shrinker),
        first,
        request,
        "copy-video",
    );
    let watch = async {
        let fraction = loop {
            if let Some(progress) =
                draft_transfer_progress(kit.core(), scope, "copy-video".to_owned())
                    .await
                    .expect("progress")
                && let Some(fraction) = progress.fraction
                && fraction > 0.0
            {
                break fraction;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        };
        // Half encoded is 90 % of half the ring; the copy takes the rest.
        assert!((fraction - 0.45).abs() < 1e-9, "{fraction}");
        cancel_draft_transfer(kit.core(), scope, "copy-video".to_owned())
            .await
            .expect("cancel");
    };
    let (answer, ()) = tokio::time::timeout(Duration::from_secs(30), async {
        tokio::join!(running, watch)
    })
    .await
    .expect("in time");
    assert_eq!(answer.expect("an answer"), json!({ "type": "cancelled" }));
    assert!(
        shrinker.cancelled.load(std::sync::atomic::Ordering::SeqCst),
        "the encoder was stopped"
    );
    let (_, after) = current_draft(&kit).await;
    assert_eq!(after["draft"], before["draft"], "nothing was added");
    assert_eq!(staged_files(staging.path()), 0);
}

#[test]
fn a_video_may_be_picked_larger_where_it_is_shrunk() {
    let limits = json(media_upload_limits(
        &crate::commands::chats::command_tests::unopened_core(),
    ));
    assert_eq!(limits["maxVideoSendBytes"], 100 * 1024 * 1024);
    let expected: u64 = if cfg!(any(target_os = "macos", target_os = "ios")) {
        512 * 1024 * 1024 - 16
    } else {
        100 * 1024 * 1024
    };
    assert_eq!(limits["maxVideoSourceBytes"], expected);
}

/// #1084: a real 1080p video, picked on a Mac (the Photos picker's copy) or chosen in its open panel, goes into the draft
/// made 720p by AVFoundation, as MP4 under its own name with `.mp4`, smaller than it was, with the size it is shown at.
#[cfg(target_os = "macos")]
#[tokio::test(flavor = "multi_thread")]
async fn a_1080p_video_goes_into_the_draft_made_720p_on_a_mac() {
    use crate::media::write::shrink_apple::AppleShrinker;
    use tauri_plugin_share::shrink::sample::{Sample, write_sample_video};
    let (_server, kit) = MediaServer::kit().await;
    let (staging, folder) = (
        tempfile::tempdir().expect("dir"),
        tempfile::tempdir().expect("dir"),
    );
    let mut paths = Vec::new();
    for name in ["IMG_0004.MOV", "From-Files.mov"] {
        let path = folder.path().join(name);
        let sample = Sample {
            path: path.to_string_lossy().into_owned(),
            width: 1920,
            height: 1080,
            seconds: 2.0,
            frame_rate: 30,
            bit_rate: 9_000_000,
            codec: "hevc".to_owned(),
            location: Some("+55.67594+012.56553+010.000/".to_owned()),
            upright: false,
        };
        assert!(write_sample_video(&sample).await, "the sample was written");
        paths.push(path);
    }
    let source = std::fs::metadata(&paths[0]).expect("source").len();
    let copies = PickedFiles::default();
    let chosen = ChosenFiles::default();
    let (files, _) = chosen.keep(vec![paths[1].clone()]);
    let requests = [
        json!({
            "attachmentId": "v1",
            "source": { "type": "picked", "handle": pick(&copies, &paths[0]) },
            "fileName": "IMG_0004.MOV",
            "mediaType": "video/quicktime",
            "durationSeconds": null,
        }),
        json!({
            "attachmentId": "v2",
            "source": { "type": "chosen", "handle": files[0].handle },
            "fileName": "From-Files.mov",
            "mediaType": "video/quicktime",
            "durationSeconds": null,
        }),
    ];
    let shrinker = AppleShrinker::default();
    let mut staged = Value::Null;
    for (request, transfer) in requests.into_iter().zip(["shrink-1", "shrink-2"]) {
        let (current, _) = current_draft(&kit).await;
        staged = stage_encoding(
            &kit,
            staging.path(),
            (&copies, &chosen),
            Some(&shrinker),
            current,
            request,
            transfer,
        )
        .await
        .expect("staged");
        assert_eq!(staged["type"], "staged", "{staged}");
    }
    let attachments = staged["draft"]["draft"]["mediaAttachments"]
        .as_array()
        .expect("attachments");
    assert_eq!(attachments.len(), 2);
    for (attachment, name) in attachments.iter().zip(["IMG_0004.mp4", "From-Files.mp4"]) {
        assert_eq!(attachment["mediaType"], "video/mp4", "{attachment}");
        assert_eq!(attachment["fileName"], name);
        assert_eq!(attachment["dim"], "1280x720");
        let size = attachment["plaintextSize"].as_u64().expect("size");
        assert!(size * 2 < source, "{size} of {source}");
    }
    // Nothing of ours is left once MDK has its copies.
    assert_eq!(staged_files(staging.path()), 0);
}
