// SPDX-License-Identifier: AGPL-3.0-only
// Translated from whitenoise-android/app/src/main/java/dev/ipf/whitenoise/android/share/OutboundShare.kt,
// share/PendingShareRequestStore.kt and whitenoise-ios/whitenoise-ios/Components/WNPhotoSourcePicker.swift, as the app
// hands them to the core
//! The plugin `share` for the core: its share sheet, its photo picker, its photo library and a computer's open panel as
//! the port `Picker`, the phone's video encoder, and what other apps share. The rules are the core's
//! (core/crates/domain/src/media/share.rs, api/share.rs). The core's types and the plugin's have the same shape; they
//! are converted here. See plugins/share/README.md.

use std::{path::Path, sync::Arc};

use pc_domain::{
    media::share::{PhotoAccess, PickingKind},
    ports::{
        OpenPanel, Picker,
        picker::{
            Incoming, OnChosen, Outbound, OutboundFile, Picked, PickedMedia, PickerError,
            PickerSystem, RecentAsset, RecentMedia,
        },
    },
};
use tauri::{AppHandle, Manager, Runtime};
use tauri_plugin_share::ShareExt;

use pc_domain::media::write::shrink::{BoxFuture, Reporter, ShrinkOutcome, VideoShrinker};

/// The files the system hands the app and takes from it, as the core asks for them.
pub(crate) struct Files<R: Runtime>(pub(crate) AppHandle<R>);

#[async_trait::async_trait]
impl<R: Runtime> Picker for Files<R> {
    fn system(&self) -> PickerSystem {
        this_system()
    }

    async fn choose_files(&self, filter_name: String, extensions: Vec<&'static str>) -> OpenPanel {
        #[cfg(desktop)]
        {
            let chosen = crate::desktop::choose_attachments(&self.0, filter_name, extensions);
            chosen.await.map_or(OpenPanel::Failed, OpenPanel::Chosen)
        }
        #[cfg(not(desktop))]
        {
            let _ = (filter_name, extensions);
            OpenPanel::Unsupported
        }
    }

    async fn share(&self, outbound: Outbound) -> Result<bool, PickerError> {
        let outbound = tauri_plugin_share::Outbound {
            text: outbound.text,
            files: outbound.files.into_iter().map(native_file).collect(),
            media_type: outbound.media_type,
            title: outbound.title,
        };
        self.0.share().share(outbound).await.map_err(error)
    }

    async fn save_to_photos(&self, file: OutboundFile) -> Result<(), PickerError> {
        let share = self.0.share();
        share.save_to_photos(native_file(file)).await.map_err(error)
    }

    async fn pick_media(&self, limit: u32, chosen: OnChosen) -> Result<PickedMedia, PickerError> {
        let chosen = move |kinds: Vec<tauri_plugin_share::PickingKind>| {
            chosen(kinds.into_iter().map(kind).collect());
        };
        let answer = self.0.share().pick_media(limit, chosen).await;
        answer.map(picked_media).map_err(error)
    }

    async fn pick_photo(&self) -> Result<PickedMedia, PickerError> {
        let answer = self.0.share().pick_photo().await;
        answer.map(picked_media).map_err(error)
    }

    async fn recent_media(&self, limit: u32) -> Result<RecentMedia, PickerError> {
        let answer = self.0.share().recent_media(limit).await;
        answer.map(recent).map_err(error)
    }

    async fn take_recent(&self, id: String) -> Result<PickedMedia, PickerError> {
        let answer = self.0.share().take_recent(id).await;
        answer.map(picked_media).map_err(error)
    }
}

fn this_system() -> PickerSystem {
    if cfg!(mobile) {
        PickerSystem::Phone
    } else if cfg!(target_os = "macos") {
        PickerSystem::Mac {
            photos_picker: tauri_plugin_share::can_pick_media(),
        }
    } else {
        PickerSystem::OtherComputer
    }
}

fn native_file(file: OutboundFile) -> tauri_plugin_share::OutboundFile {
    tauri_plugin_share::OutboundFile {
        path: file.path,
        media_type: file.media_type,
        file_name: file.file_name,
    }
}

fn picked(file: tauri_plugin_share::Picked) -> Picked {
    Picked {
        path: file.path,
        file_name: file.file_name,
        media_type: file.media_type,
        byte_count: file.byte_count,
    }
}

pub(crate) fn picked_media(media: tauri_plugin_share::PickedMedia) -> PickedMedia {
    PickedMedia {
        files: media.files.into_iter().map(picked).collect(),
        failed: media.failed,
    }
}

fn incoming(shared: tauri_plugin_share::Incoming) -> Incoming {
    Incoming {
        text: shared.text,
        files: shared.files.into_iter().map(picked).collect(),
        failed: shared.failed,
    }
}

fn recent(recent: tauri_plugin_share::RecentMedia) -> RecentMedia {
    RecentMedia {
        access: access(recent.access),
        items: recent.items.into_iter().map(asset).collect(),
    }
}

fn asset(asset: tauri_plugin_share::RecentAsset) -> RecentAsset {
    RecentAsset {
        id: asset.id,
        video: asset.video,
        duration_ms: asset.duration_ms,
        thumbnail: asset.thumbnail,
    }
}

fn access(access: tauri_plugin_share::LibraryAccess) -> PhotoAccess {
    use tauri_plugin_share::LibraryAccess;
    match access {
        LibraryAccess::Full => PhotoAccess::Full,
        LibraryAccess::Limited => PhotoAccess::Limited,
        LibraryAccess::Denied => PhotoAccess::Denied,
    }
}

fn kind(kind: tauri_plugin_share::PickingKind) -> PickingKind {
    match kind {
        tauri_plugin_share::PickingKind::Image => PickingKind::Image,
        tauri_plugin_share::PickingKind::Video => PickingKind::Video,
    }
}

fn error(error: tauri_plugin_share::Error) -> PickerError {
    use tauri_plugin_share::Error;
    match error {
        Error::Unsupported => PickerError::Unsupported,
        Error::NoTarget => PickerError::NoTarget,
        Error::Native => PickerError::Native,
        Error::Denied => PickerError::Denied,
    }
}

/// The system's encoder for a film that goes into a draft: Android's through the share plugin (#1085), and
/// AVFoundation on a Mac and an iPhone (#1084). On Windows and Linux a video goes as it was picked.
pub(crate) fn video_shrinker(app: &AppHandle) -> Option<Arc<dyn VideoShrinker>> {
    let android = cfg!(target_os = "android")
        .then(|| Arc::new(PluginShrinker(app.share())) as Arc<dyn VideoShrinker>);
    #[cfg(any(target_os = "macos", target_os = "ios"))]
    let apple = Some(
        Arc::new(crate::media::write::shrink_apple::AppleShrinker::default())
            as Arc<dyn VideoShrinker>,
    );
    #[cfg(not(any(target_os = "macos", target_os = "ios")))]
    let apple = None;
    android.or(apple)
}

/// The phone's encoder, through the share plugin: what `media/write/shrink.rs` asks of one.
pub(crate) struct PluginShrinker<R: tauri::Runtime>(pub tauri_plugin_share::Share<R>);

impl<R: tauri::Runtime> VideoShrinker for PluginShrinker<R> {
    fn shrink<'a>(
        &'a self,
        job: &'a str,
        source: &'a Path,
        target: &'a Path,
        progress: Reporter,
    ) -> BoxFuture<'a, ShrinkOutcome> {
        use tauri_plugin_share::VideoShrink;
        Box::pin(async move {
            let answer = self
                .0
                .shrink_video(
                    job.to_owned(),
                    source.to_string_lossy().into_owned(),
                    target.to_string_lossy().into_owned(),
                    move |fraction| progress(fraction),
                )
                .await;
            match answer {
                Ok(VideoShrink::Kept) => ShrinkOutcome::Kept,
                Ok(VideoShrink::Shrunk) => ShrinkOutcome::Shrunk,
                Ok(VideoShrink::Cancelled) => ShrinkOutcome::Cancelled,
                Err(_) => ShrinkOutcome::Failed,
            }
        })
    }

    fn cancel<'a>(&'a self, job: &'a str) -> BoxFuture<'a, ()> {
        Box::pin(async move {
            let _ = self.0.cancel_video_shrink(job.to_owned()).await;
        })
    }
}

/// Hands what other apps share to the core, which keeps it for the page and tells it. Android only.
pub(crate) fn launch(app: &AppHandle) {
    if !cfg!(target_os = "android") {
        return;
    }
    let handle = app.clone();
    tauri::async_runtime::spawn(async move {
        let share = handle.share();
        let listening = share.listen_incoming({
            let handle = handle.clone();
            move |shared| {
                handle
                    .state::<pc_domain::Core>()
                    .share_received(incoming(shared))
            }
        });
        // Without it nothing that is shared reaches the app; the copies are deleted at the next launch.
        let _ = listening.await;
    });
}

#[cfg(test)]
mod tests {
    use pc_domain::api::share::{
        PickOutcome, RecentOutcome, SaveToPhotosOutcome, ShareOutcome, ShareRequest,
        pick_recent_media, recent_media, save_to_photos, share_capability, share_out,
    };
    use tauri_plugin_share::{Error, PickedMedia};

    use super::*;

    /// The Mac's Photos picker answers in the iOS plugin's JSON (plugins/share/macos/Picker/PhotosPicker.swift).
    #[test]
    fn the_macs_photos_picker_answer_is_read_as_the_phones() {
        use tauri_plugin_share::{Picked, picked_from_answer};
        let json = r#"{"files":[
            {"path":"/tmp/chat.peoples/picked/A/IMG_0001.jpeg","fileName":"IMG_0001.jpeg","mediaType":"image/jpeg","byteCount":2400000},
            {"path":"/tmp/chat.peoples/picked/B/IMG_0002.mov","fileName":"IMG_0002.mov","mediaType":"video/quicktime","byteCount":180000000}
        ],"failed":1}"#;
        let media = picked_from_answer(true, Some(json)).expect("picked");
        assert_eq!(
            media.files,
            vec![
                Picked {
                    path: "/tmp/chat.peoples/picked/A/IMG_0001.jpeg".into(),
                    file_name: "IMG_0001.jpeg".into(),
                    media_type: "image/jpeg".into(),
                    byte_count: 2_400_000,
                },
                Picked {
                    path: "/tmp/chat.peoples/picked/B/IMG_0002.mov".into(),
                    file_name: "IMG_0002.mov".into(),
                    media_type: "video/quicktime".into(),
                    byte_count: 180_000_000,
                },
            ],
            "in the order picked"
        );
        assert_eq!(media.failed, 1);
        assert_eq!(
            picked_from_answer(true, Some(r#"{"files":[],"failed":0}"#)),
            Ok(PickedMedia::default()),
            "cancelled: nothing picked"
        );

        // It did not open (no window, a picker open already), or answered in another shape: a failure.
        for (resolved, json) in [
            (
                false,
                Some(r#"{"message":"no window to show the picker in"}"#),
            ),
            (false, None),
            (true, None),
            (true, Some("not json")),
            (true, Some(r#"{"files":[{"path":"/x"}],"failed":0}"#)),
        ] {
            assert_eq!(
                picked_from_answer(resolved, json),
                Err(Error::Native),
                "{resolved} {json:?}"
            );
        }
    }

    /// #1078, Brian's first and second faults: what was chosen is told once, as soon as the picker closes, and one pick is
    /// one answer however often the picker answers.
    #[tokio::test]
    async fn one_pick_tells_what_was_chosen_at_once_and_answers_once() {
        use std::sync::{Arc, Mutex};
        use tauri_plugin_share::{Heard, PickingKind, chosen_from, follow_pick};

        let answer = r#"{"files":[{"path":"/tmp/chat.peoples/picked/A/IMG_0003.mov","fileName":"IMG_0003.mov","mediaType":"video/quicktime","byteCount":90000000}],"failed":0}"#;
        let (sender, heard) = tauri::async_runtime::channel(8);
        let told = Arc::new(Mutex::new(Vec::new()));
        let follow = tokio::spawn({
            let told = told.clone();
            follow_pick(heard, move |kinds| told.lock().expect("told").push(kinds))
        });
        sender
            .send(Heard::Chosen(chosen_from(Some(r#"["video"]"#))))
            .await
            .expect("sent");
        // Told before the copy is answered.
        for _ in 0..100 {
            if !told.lock().expect("told").is_empty() {
                break;
            }
            tokio::time::sleep(std::time::Duration::from_millis(5)).await;
        }
        assert_eq!(*told.lock().expect("told"), vec![vec![PickingKind::Video]]);
        assert!(!follow.is_finished(), "the copy is still on its way");
        // The picker answering a second time, or telling again, changes nothing.
        for message in [
            Heard::Answered(true, Some(answer.to_owned())),
            Heard::Chosen(vec![PickingKind::Video]),
            Heard::Answered(true, Some(answer.to_owned())),
        ] {
            let _ = sender.send(message).await;
        }
        let media = follow.await.expect("joined").expect("picked");
        assert_eq!(media.files.len(), 1, "one pick, one file");
        assert_eq!(told.lock().expect("told").len(), 1, "told once");

        // Cancelled: nothing is told, nothing is picked.
        let (sender, heard) = tauri::async_runtime::channel(8);
        sender.send(Heard::Chosen(vec![])).await.expect("sent");
        sender
            .send(Heard::Answered(
                true,
                Some(r#"{"files":[],"failed":0}"#.to_owned()),
            ))
            .await
            .expect("sent");
        let cancelled = follow_pick(heard, |_| panic!("nothing was chosen")).await;
        assert_eq!(cancelled, Ok(PickedMedia::default()));

        // The picker went without an answer: a failure, not a wait.
        let (sender, heard) = tauri::async_runtime::channel::<Heard>(1);
        drop(sender);
        assert_eq!(follow_pick(heard, |_| {}).await, Err(Error::Native));

        // What was chosen, read from the Swift JSON; anything else is nothing.
        assert_eq!(
            chosen_from(Some(r#"["image","video"]"#)),
            [PickingKind::Image, PickingKind::Video]
        );
        assert_eq!(chosen_from(Some("[\"sound\"]")), []);
        assert_eq!(chosen_from(None), []);
    }

    /// A core that asks nothing of its runtime, with the share plugin of a test's app as its picker.
    fn core_over(app: &tauri::App<tauri::test::MockRuntime>) -> pc_domain::Core {
        use pc_marmot::runtime::{
            MarmotHost, RuntimeOwner,
            testing::{self, MemorySecretStore},
        };
        let config = testing::config(Vec::new(), MemorySecretStore::default());
        pc_domain::Core::builder(
            RuntimeOwner::new(MarmotHost::new(None, config)),
            crate::launch::about(),
            Arc::new(|_: pc_domain::ports::CoreEvent| {}),
        )
        .picker(Arc::new(Files(app.handle().clone())))
        .build()
    }

    fn app() -> tauri::App<tauri::test::MockRuntime> {
        tauri::test::mock_builder()
            .plugin(tauri_plugin_share::init())
            .build(tauri::test::mock_context(tauri::test::noop_assets()))
            .expect("app")
    }

    #[test]
    fn this_computer_has_no_share_sheet_but_its_open_panel_and_on_a_mac_the_photos_picker() {
        let capability = share_capability(&core_over(&app()));
        assert!(!capability.share);
        assert!(capability.choose_files);
        // The Macs this is built and tested on run macOS 13 or later; Windows and Linux have no picker.
        assert_eq!(capability.pick_media, cfg!(target_os = "macos"));
        assert_eq!(
            this_system(),
            if cfg!(target_os = "macos") {
                PickerSystem::Mac {
                    photos_picker: true,
                }
            } else {
                PickerSystem::OtherComputer
            }
        );
    }

    /// The plugin itself on a computer, through the commands: it has no sheet and no photo library.
    #[tokio::test]
    async fn a_computers_plugin_shares_nothing_saves_nothing_and_lists_nothing() {
        let core = core_over(&app());
        let request = ShareRequest {
            text: Some("npub1".into()),
            leases: vec![],
            title: String::new(),
        };
        assert_eq!(share_out(&core, request).await, ShareOutcome::Unsupported);
        assert_eq!(
            save_to_photos(&core, "forged".to_owned()).await,
            SaveToPhotosOutcome::NotLent
        );
        let listed = recent_media(&core).await.expect("an answer");
        assert!(listed == RecentOutcome::Unsupported, "no strip");
        let taken = pick_recent_media(&core, "recent-1".to_owned()).await;
        assert!(taken.expect("an answer") == PickOutcome::Failed);
    }

    #[test]
    fn what_the_plugin_says_is_the_cores_of_the_same_name() {
        use tauri_plugin_share::{LibraryAccess, PickingKind as Native};
        assert!(access(LibraryAccess::Full) == PhotoAccess::Full);
        assert!(access(LibraryAccess::Limited) == PhotoAccess::Limited);
        assert!(access(LibraryAccess::Denied) == PhotoAccess::Denied);
        assert_eq!(kind(Native::Image), PickingKind::Image);
        assert_eq!(kind(Native::Video), PickingKind::Video);
        assert_eq!(error(Error::Unsupported), PickerError::Unsupported);
        assert_eq!(error(Error::NoTarget), PickerError::NoTarget);
        assert_eq!(error(Error::Native), PickerError::Native);
        assert_eq!(error(Error::Denied), PickerError::Denied);

        let media = picked_media(PickedMedia {
            files: vec![tauri_plugin_share::Picked {
                path: "/tmp/picked/A/IMG_0001.jpeg".into(),
                file_name: "IMG_0001.jpeg".into(),
                media_type: "image/jpeg".into(),
                byte_count: 2_400_000,
            }],
            failed: 2,
        });
        assert_eq!(media.failed, 2);
        let file = &media.files[0];
        assert_eq!(file.path, "/tmp/picked/A/IMG_0001.jpeg");
        assert_eq!(file.file_name, "IMG_0001.jpeg");
        assert_eq!(file.media_type, "image/jpeg");
        assert_eq!(file.byte_count, 2_400_000);
    }
}
