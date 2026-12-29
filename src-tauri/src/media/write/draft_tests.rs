// SPDX-License-Identifier: AGPL-3.0-only
// New for this app (#1078, #1084), after whitenoise-ios/whitenoise-iosTests/MediaVideoMetadataStrippingTests.swift
//! What only a Mac has, into a draft over a real runtime and a relay in this process: the Photos picker's own copies
//! (the share plugin's) and AVFoundation's encoder (`shrink_apple.rs`). Staging itself, with a picker's files as any
//! system writes them and a scripted encoder, is tested in the core (core/crates/domain/src/api/media_write_tests.rs).

use std::{
    path::{Path, PathBuf},
    sync::Arc,
};

use pc_domain::{
    Core,
    api::{messages::selected_message_draft, subscriptions::activate_account_scope},
    media::share::PickedFiles,
    ports::{CoreEvent, picker::Picked},
};
use pc_testkit::two_clients::{Client, TestRelay};
use serde_json::{Value, json};
use tauri_plugin_share::shrink::sample::{Sample, write_sample_video};

use super::shrink_apple::AppleShrinker;
use crate::{
    media::write::{chosen::ChosenFiles, flow, prepare::StagingDirectory, shrink::VideoShrinker},
    runtime::OpenRuntime,
    scope::AccountScope,
};

/// An account with a chat of its own, and the core around it.
struct Kit {
    core: Core,
    scope: Arc<AccountScope>,
    group: String,
    client: Client,
    _relay: TestRelay,
}

impl Kit {
    async fn new() -> Self {
        let relay = TestRelay::start().await;
        let client = Client::with_account(&relay).await;
        let group = hex::encode(client.create_group("Films", &[]).await.as_slice());
        let told = Arc::new(|_: CoreEvent| {});
        let core =
            Core::builder(client.owner().clone(), crate::commands::app::about(), told).build();
        activate_account_scope(&core, client.account().to_owned())
            .await
            .expect("the account's scope");
        let scope = core.session().active_scope().expect("an active scope");
        Self {
            core,
            scope,
            group,
            client,
            _relay: relay,
        }
    }

    /// Puts `request` into the chat's draft as it is now, as the command does: with the picker's copies, the open
    /// panel's files and, when there is one, the system's encoder.
    async fn stage(
        &self,
        staging: &Path,
        (picked, chosen): (&PickedFiles, &ChosenFiles),
        shrinker: Option<&dyn VideoShrinker>,
        request: Value,
        transfer: &str,
    ) -> Value {
        let draft = selected_message_draft(&self.core, self.scope.id().wire(), self.group.clone())
            .await
            .expect("the draft");
        let revision = self
            .scope
            .drafts()
            .get(draft.revision)
            .expect("the revision");
        let picked = |handle: &str| picked.path(handle);
        let staged = flow::stage(
            self.scope.clone(),
            OpenRuntime::clone(&self.client.lease()),
            StagingDirectory(staging.to_owned()),
            &picked,
            chosen,
            shrinker,
            revision,
            serde_json::from_value(request).expect("a request"),
            transfer.to_owned(),
        );
        serde_json::to_value(staged.await.expect("staged")).expect("serialise")
    }
}

/// A camera's film of two seconds, with where it was filmed.
async fn filmed(folder: &Path, name: &str, (width, height): (u32, u32), bit_rate: u32) -> PathBuf {
    let path = folder.join(name);
    let sample = Sample {
        path: path.to_string_lossy().into_owned(),
        width,
        height,
        seconds: 2.0,
        frame_rate: 30,
        bit_rate,
        codec: "hevc".to_owned(),
        location: Some("+55.67594+012.56553+010.000/".to_owned()),
        upright: false,
    };
    assert!(write_sample_video(&sample).await, "the sample was written");
    path
}

fn request(id: &str, source: Value, name: &str) -> Value {
    json!({
        "attachmentId": id,
        "source": source,
        "fileName": name,
        "mediaType": "video/quicktime",
        "durationSeconds": null,
    })
}

fn attachments(staged: &Value) -> &Vec<Value> {
    assert_eq!(staged["type"], "staged", "{staged}");
    staged["draft"]["draft"]["mediaAttachments"]
        .as_array()
        .expect("attachments")
}

/// #1078, Brian's third fault, as far as it is the Mac's: the same video picked twice is two copies of the picker
/// (PhotosPicker.swift), each under its own handle, and each goes into the draft as a tile of its own. That one can
/// then be removed and the other sent is the core's test of the same name.
#[tokio::test(flavor = "multi_thread")]
async fn the_same_video_picked_twice_is_two_copies_and_two_tiles() {
    let kit = Kit::new().await;
    let (staging, folder) = (
        tempfile::tempdir().expect("dir"),
        tempfile::tempdir().expect("dir"),
    );
    let source = filmed(folder.path(), "IMG_0003.MOV", (1280, 720), 2_000_000).await;
    let body = std::fs::read(&source).expect("the film");
    let (copies, chosen) = (PickedFiles::default(), ChosenFiles::default());
    let mut handles = Vec::new();
    for _ in 0..2 {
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
        let files: Vec<Picked> = crate::plugins::share::picked_media(media).files;
        let handle = copies.keep(files).remove(0).handle;
        let path = copies.path(&handle).expect("kept");
        assert_eq!(std::fs::read(&path).expect("the copy"), body);
        handles.push((handle, path));
    }
    assert_ne!(
        handles[0].1, handles[1].1,
        "each pick has a copy of its own"
    );
    let mut staged = Value::Null;
    for ((handle, path), id) in handles.iter().zip(["v1", "v2"]) {
        let source = json!({ "type": "picked", "handle": handle });
        let request = request(id, source, "IMG_0003.MOV");
        staged = kit
            .stage(staging.path(), (&copies, &chosen), None, request, id)
            .await;
        assert_eq!(staged["type"], "staged", "{staged}");
        // As the page does once a file is in: the picker's copy is deleted.
        assert!(copies.release(handle));
        assert!(!path.exists());
    }
    let tiles = attachments(&staged);
    assert_eq!(tiles.len(), 2, "{staged}");
    assert_eq!(
        (&tiles[0]["id"], &tiles[1]["id"]),
        (&json!("v1"), &json!("v2"))
    );
}

/// #1084: a real 1080p video, picked on a Mac (the Photos picker's copy) or chosen in its open panel, goes into the draft
/// made 720p by AVFoundation, as MP4 under its own name with `.mp4`, smaller than it was, with the size it is shown at.
#[tokio::test(flavor = "multi_thread")]
async fn a_1080p_video_goes_into_the_draft_made_720p_on_a_mac() {
    let kit = Kit::new().await;
    let (staging, folder) = (
        tempfile::tempdir().expect("dir"),
        tempfile::tempdir().expect("dir"),
    );
    let mut paths = Vec::new();
    for name in ["IMG_0004.MOV", "From-Files.mov"] {
        paths.push(filmed(folder.path(), name, (1920, 1080), 9_000_000).await);
    }
    let source = std::fs::metadata(&paths[0]).expect("source").len();
    let copies = PickedFiles::default();
    let chosen = ChosenFiles::default();
    let (files, _) = chosen.keep(vec![paths[1].clone()]);
    let picked = copies.keep(vec![Picked {
        path: paths[0].to_string_lossy().into_owned(),
        file_name: "IMG_0004.MOV".to_owned(),
        media_type: String::new(),
        byte_count: source,
    }]);
    let requests = [
        request(
            "v1",
            json!({ "type": "picked", "handle": picked[0].handle }),
            "IMG_0004.MOV",
        ),
        request(
            "v2",
            json!({ "type": "chosen", "handle": files[0].handle }),
            "From-Files.mov",
        ),
    ];
    let shrinker = AppleShrinker::default();
    let mut staged = Value::Null;
    for (request, transfer) in requests.into_iter().zip(["shrink-1", "shrink-2"]) {
        staged = kit
            .stage(
                staging.path(),
                (&copies, &chosen),
                Some(&shrinker),
                request,
                transfer,
            )
            .await;
        assert_eq!(staged["type"], "staged", "{staged}");
    }
    let tiles = attachments(&staged);
    assert_eq!(tiles.len(), 2);
    for (attachment, name) in tiles.iter().zip(["IMG_0004.mp4", "From-Files.mp4"]) {
        assert_eq!(attachment["mediaType"], "video/mp4", "{attachment}");
        assert_eq!(attachment["fileName"], name);
        assert_eq!(attachment["dim"], "1280x720");
        let size = attachment["plaintextSize"].as_u64().expect("size");
        assert!(size * 2 < source, "{size} of {source}");
    }
    // Nothing of ours is left once MDK has its copies.
    let left = std::fs::read_dir(staging.path()).map_or(0, |entries| entries.count());
    assert_eq!(left, 0);
}
