// SPDX-License-Identifier: AGPL-3.0-only
// Translated from whitenoise-android/app/src/main/java/dev/ipf/whitenoise/android/share/OutboundShare.kt (what a share must
// have, and the one type its intent names), share/PendingShareRequestStore.kt (one share waits; a newer one replaces it) and
// whitenoise-ios/whitenoise-ios/Components/WNPhotoSourcePicker.swift (the picked files the app copied)
//! The plugin `share`: what goes to the share sheet, the copies of what the photo picker gave, and what other apps share.
//! See plugins/share/README.md.

use std::{
    collections::{HashMap, HashSet},
    fs,
    path::{Path, PathBuf},
    sync::{
        Arc, Mutex, MutexGuard, PoisonError,
        atomic::{AtomicU64, Ordering},
    },
};

use serde::{Deserialize, Serialize};
use specta::Type;
use tauri::{AppHandle, Manager};
use tauri_plugin_share::{
    Incoming, LibraryAccess, Outbound, OutboundFile, Picked, RecentAsset, ShareExt,
};
use tauri_specta::Event;

use crate::{
    events::ShareReceived,
    ipc::redact,
    media::write::shrink::{BoxFuture, Reporter, ShrinkOutcome, VideoShrinker},
};

/// The files the system hands the app, as the core asks for them: the copies the picker made, and a computer's open
/// panel.
pub(crate) struct Files(pub(crate) AppHandle);

#[async_trait::async_trait]
impl pc_domain::ports::Picker for Files {
    fn picked_path(&self, handle: &str) -> Option<PathBuf> {
        self.0.state::<PickedFiles>().path(handle)
    }

    async fn choose_files(
        &self,
        filter_name: String,
        extensions: Vec<&'static str>,
    ) -> pc_domain::ports::OpenPanel {
        use pc_domain::ports::OpenPanel;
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

/// A file for the share sheet: an attachment's copy (`openAttachmentHandoff`), kept until the share answers. The page names
/// it by its lease only; where it is, its name and its type come from the lease the back end holds.
#[derive(Clone, PartialEq, Eq)]
pub struct SharedFile {
    pub path: String,
    pub media_type: String,
    pub file_name: String,
}
redact!(SharedFile);

/// What goes to the share sheet: text, attachment copies by their handoff lease, or both.
#[derive(Clone, PartialEq, Eq, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ShareRequest {
    pub text: Option<String>,
    /// Leases `openAttachmentHandoff` gave and that are not released. Any other is refused, and nothing is shared.
    pub leases: Vec<String>,
    /// Android's chooser shows it; iOS's sheet has none.
    pub title: String,
}
redact!(ShareRequest);

/// A photo or video from the picker, copied into the app. `releasePickedMedia` deletes it. The page knows it by a handle,
/// not by where it is: a draft takes it by that handle (`AttachmentSource::Picked`).
#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct PickedMediaFile {
    pub handle: String,
    pub file_name: String,
    /// Empty when the system did not say.
    pub media_type: String,
    #[specta(type = u32)]
    pub byte_count: u64,
}
redact!(PickedMediaFile);

/// What the send intent needs, or none when there is nothing to see: blank text and no file. `files` are the request's
/// leases as the back end resolved them.
pub(crate) fn outbound(
    text: Option<String>,
    files: Vec<SharedFile>,
    title: String,
) -> Option<Outbound> {
    let text = text.filter(|text| !text.trim().is_empty());
    if text.is_none() && files.is_empty() {
        return None;
    }
    let types: Vec<&str> = files.iter().map(|file| file.media_type.as_str()).collect();
    let media_type = outbound_media_type(&types);
    let files = files
        .into_iter()
        .map(|file| OutboundFile {
            path: file.path,
            media_type: normalized_media_type(&file.media_type),
            file_name: file.file_name,
        })
        .collect();
    Some(Outbound {
        text,
        files,
        media_type,
        title,
    })
}

/// The one type of a share: text alone is `text/plain`; one type is itself; types of one kind are `kind/*`; else `*/*`.
pub(crate) fn outbound_media_type(types: &[&str]) -> String {
    if types.is_empty() {
        return "text/plain".to_owned();
    }
    let mut normalized: Vec<String> = types.iter().map(|t| normalized_media_type(t)).collect();
    normalized.dedup();
    let distinct: HashSet<&str> = normalized.iter().map(String::as_str).collect();
    if distinct.len() == 1 {
        return normalized.swap_remove(0);
    }
    let kinds: HashSet<&str> = distinct
        .iter()
        .filter_map(|t| t.split_once('/').map(|(kind, _)| kind))
        .collect();
    match kinds.into_iter().collect::<Vec<_>>()[..] {
        [kind] => format!("{kind}/*"),
        _ => "*/*".to_owned(),
    }
}

/// A type as Android takes it: lower case, one `/` with something on both sides, printable ASCII without spaces. Anything else
/// is `application/octet-stream`.
pub(crate) fn normalized_media_type(media_type: &str) -> String {
    let normalized = media_type.trim().to_ascii_lowercase();
    let valid = normalized.matches('/').count() == 1
        && normalized
            .split_once('/')
            .is_some_and(|(kind, sub)| !kind.is_empty() && !sub.is_empty())
        && normalized.bytes().all(|byte| (0x21..=0x7e).contains(&byte));
    if valid {
        normalized
    } else {
        "application/octet-stream".to_owned()
    }
}

/// The copies the picker made, until they are added to a draft or dropped, by the handle the page knows each by. Only these
/// go into a draft by a handle, and only these can be deleted through `releasePickedMedia`; the native side deletes what is
/// left at the next launch. The page never names a path.
#[derive(Default)]
pub struct PickedFiles {
    kept: Mutex<HashMap<String, PathBuf>>,
    issued: AtomicU64,
}

impl PickedFiles {
    fn kept(&self) -> MutexGuard<'_, HashMap<String, PathBuf>> {
        self.kept.lock().unwrap_or_else(PoisonError::into_inner)
    }

    pub(crate) fn keep(&self, picked: Vec<Picked>) -> Vec<PickedMediaFile> {
        picked
            .into_iter()
            .map(|file| {
                let number = self.issued.fetch_add(1, Ordering::Relaxed) + 1;
                let handle = format!("picked-{number}");
                self.kept()
                    .insert(handle.clone(), PathBuf::from(&file.path));
                PickedMediaFile {
                    handle,
                    file_name: file.file_name,
                    media_type: file.media_type,
                    byte_count: file.byte_count,
                }
            })
            .collect()
    }

    /// Where the copy of `handle` is; none when the back end gave no such handle, or it was released.
    pub(crate) fn path(&self, handle: &str) -> Option<PathBuf> {
        self.kept().get(handle).cloned()
    }

    /// Deletes a copy, and the folder the picker made for it. False when it is none of the picker's.
    pub(crate) fn release(&self, handle: &str) -> bool {
        let Some(path) = self.kept().remove(handle) else {
            return false;
        };
        let _ = fs::remove_file(&path);
        // Each copy has a folder of its own; it is removed only when empty.
        if let Some(folder) = path.parent() {
            let _ = fs::remove_dir(folder);
        }
        true
    }
}

/// How many of the newest photos and videos the attach sheet's strip shows (#1062).
pub const RECENT_LIMIT: u32 = 20;

/// The most a thumbnail may be, as text: a 192-pixel JPEG is a few kilobytes.
const THUMBNAIL_MAX_CHARS: usize = 256 * 1024;

const THUMBNAIL_PREFIX: &str = "data:image/jpeg;base64,";

/// How much of the photo library the user let the app read.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum PhotoAccess {
    Full,
    /// Only what the user chose: the strip shows only that.
    Limited,
    Denied,
}

impl From<LibraryAccess> for PhotoAccess {
    fn from(access: LibraryAccess) -> Self {
        match access {
            LibraryAccess::Full => Self::Full,
            LibraryAccess::Limited => Self::Limited,
            LibraryAccess::Denied => Self::Denied,
        }
    }
}

/// One photo or video of the strip. The page names it by its token, never by the library's id.
#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct RecentMediaItem {
    pub token: String,
    pub video: bool,
    #[specta(type = Option<u32>)]
    pub duration_ms: Option<u64>,
    /// `data:image/jpeg;base64,…`, a small square.
    pub thumbnail: String,
}
redact!(RecentMediaItem);

/// The library ids behind the tokens of the newest listing. Only these can be taken (`pickRecentMedia`); a listing replaces
/// the one before it.
#[derive(Default)]
pub struct RecentOffers {
    offered: Mutex<HashMap<String, String>>,
    issued: AtomicU64,
}

impl RecentOffers {
    fn offered(&self) -> MutexGuard<'_, HashMap<String, String>> {
        self.offered.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Gives each a token, newest first, at most `RECENT_LIMIT`. One without a JPEG thumbnail of a sane size is left out.
    pub(crate) fn offer(&self, assets: Vec<RecentAsset>) -> Vec<RecentMediaItem> {
        let mut offered = self.offered();
        offered.clear();
        assets
            .into_iter()
            .filter(|asset| {
                !asset.id.is_empty()
                    && asset.thumbnail.starts_with(THUMBNAIL_PREFIX)
                    && asset.thumbnail.len() <= THUMBNAIL_MAX_CHARS
            })
            .take(RECENT_LIMIT as usize)
            .map(|asset| {
                let number = self.issued.fetch_add(1, Ordering::Relaxed) + 1;
                let token = format!("recent-{number}");
                offered.insert(token.clone(), asset.id);
                RecentMediaItem {
                    token,
                    video: asset.video,
                    duration_ms: asset.duration_ms,
                    thumbnail: asset.thumbnail,
                }
            })
            .collect()
    }

    /// Forgets the listing: access was taken away.
    pub(crate) fn clear(&self) {
        self.offered().clear();
    }

    /// The library's id behind a token of the newest listing.
    pub(crate) fn id(&self, token: &str) -> Option<String> {
        self.offered().get(token).cloned()
    }
}

/// What another app shared (Android), for the page: its text, and its files as the picker gives them.
#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct IncomingShare {
    pub text: Option<String>,
    pub files: Vec<PickedMediaFile>,
    /// Shared, but not readable.
    pub failed: u32,
}
redact!(IncomingShare);

/// The share that waits for the page: it can come before the page listens. A newer one replaces it, and the older one's
/// copies are deleted.
#[derive(Default)]
pub struct IncomingShares(Mutex<Option<IncomingShare>>);

impl IncomingShares {
    /// Keeps a share; its files become the picker's, so the page releases them as it releases those.
    pub(crate) fn put(&self, incoming: Incoming, picked: &PickedFiles) {
        let shared = IncomingShare {
            text: incoming.text.filter(|text| !text.trim().is_empty()),
            files: picked.keep(incoming.files),
            failed: incoming.failed,
        };
        let older = self
            .0
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .replace(shared);
        for file in older.into_iter().flat_map(|older| older.files) {
            picked.release(&file.handle);
        }
    }

    pub(crate) fn take(&self) -> Option<IncomingShare> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner).take()
    }
}

/// Keeps what other apps share for the page, and tells it. Android only.
pub(crate) fn launch(app: &AppHandle) {
    if !cfg!(target_os = "android") {
        return;
    }
    let handle = app.clone();
    tauri::async_runtime::spawn(async move {
        let share = handle.share();
        let listening = share.listen_incoming({
            let handle = handle.clone();
            move |incoming| {
                handle
                    .state::<IncomingShares>()
                    .put(incoming, &handle.state::<PickedFiles>());
                // The only failure is a window that is closing, which needs no event.
                let _ = ShareReceived {}.emit(&handle);
            }
        });
        // Without it nothing that is shared reaches the app; the copies are deleted at the next launch.
        let _ = listening.await;
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    fn file(media_type: &str) -> SharedFile {
        SharedFile {
            path: "/copy".into(),
            media_type: media_type.into(),
            file_name: "name".into(),
        }
    }

    #[test]
    fn a_share_names_one_type_for_all_it_holds() {
        assert_eq!(outbound_media_type(&[]), "text/plain");
        assert_eq!(outbound_media_type(&["image/png"]), "image/png");
        assert_eq!(
            outbound_media_type(&["image/png", " IMAGE/PNG "]),
            "image/png"
        );
        assert_eq!(outbound_media_type(&["image/png", "image/jpeg"]), "image/*");
        assert_eq!(outbound_media_type(&["image/png", "video/mp4"]), "*/*");
        assert_eq!(
            outbound_media_type(&["image/png", "nonsense"]),
            "*/*",
            "an invalid type counts as application/octet-stream"
        );
    }

    #[test]
    fn a_type_android_would_not_take_is_a_stream_of_bytes() {
        assert_eq!(normalized_media_type(" Text/Plain "), "text/plain");
        for invalid in [
            "",
            "text",
            "/plain",
            "text/",
            "a/b/c",
            "text/pl ain",
            "text/plä",
        ] {
            assert_eq!(
                normalized_media_type(invalid),
                "application/octet-stream",
                "{invalid:?}"
            );
        }
    }

    #[test]
    fn a_share_needs_visible_text_or_a_file() {
        let request = |text: Option<&str>, files: Vec<SharedFile>| {
            outbound(text.map(Into::into), files, "Share".into())
        };
        assert!(request(None, vec![]).is_none());
        assert!(request(Some(" \n"), vec![]).is_none());

        let text = request(Some("npub1"), vec![]).expect("text");
        assert_eq!(text.text.as_deref(), Some("npub1"));
        assert_eq!(text.media_type, "text/plain");

        let files = request(Some("  "), vec![file("Image/PNG"), file("x")]).expect("files");
        assert_eq!(files.text, None, "blank text is left out");
        assert_eq!(files.media_type, "*/*");
        assert_eq!(files.files[0].media_type, "image/png");
        assert_eq!(files.files[1].media_type, "application/octet-stream");
        assert_eq!(files.title, "Share");
    }

    #[test]
    fn only_what_the_picker_copied_can_be_deleted() {
        let root = tempfile::tempdir().expect("folder");
        let folder = root.path().join("one");
        fs::create_dir(&folder).expect("folder");
        let picked = folder.join("photo.jpg");
        fs::write(&picked, b"jpeg").expect("file");
        let other = root.path().join("database");
        fs::write(&other, b"secret").expect("file");

        let files = PickedFiles::default();
        let kept = files.keep(vec![Picked {
            path: picked.to_string_lossy().into_owned(),
            file_name: "photo.jpg".into(),
            media_type: "image/jpeg".into(),
            byte_count: 4,
        }]);
        assert_eq!(kept.len(), 1);
        assert_eq!(kept[0].byte_count, 4);
        assert!(
            !kept[0].handle.contains("photo") && !kept[0].handle.contains('/'),
            "the page is not told where the copy is"
        );
        assert_eq!(files.path(&kept[0].handle), Some(picked.clone()));

        // A path is no handle, though it names a file that exists.
        assert!(!files.release(&other.to_string_lossy()));
        assert!(!files.release(&picked.to_string_lossy()));
        assert_eq!(files.path(&other.to_string_lossy()), None);
        assert!(other.exists(), "not the picker's");
        assert!(picked.exists(), "named by its path, not by its handle");
        assert!(files.release(&kept[0].handle));
        assert!(!picked.exists());
        assert!(!folder.exists(), "its folder went with it");
        assert!(!files.release(&kept[0].handle), "once");
        assert_eq!(
            files.path(&kept[0].handle),
            None,
            "a released handle names nothing"
        );
    }

    #[test]
    fn every_picked_copy_has_a_handle_of_its_own() {
        let files = PickedFiles::default();
        let picked = |path: &str| Picked {
            path: path.into(),
            file_name: "same.jpg".into(),
            media_type: String::new(),
            byte_count: 1,
        };
        let kept = files.keep(vec![picked("/a/same.jpg"), picked("/b/same.jpg")]);
        let again = files.keep(vec![picked("/c/same.jpg")]);
        assert_ne!(kept[0].handle, kept[1].handle);
        assert_ne!(kept[1].handle, again[0].handle);
        assert_eq!(
            files.path(&again[0].handle),
            Some(PathBuf::from("/c/same.jpg"))
        );
    }

    #[test]
    fn a_share_from_another_app_waits_once_and_a_newer_one_replaces_it() {
        let root = tempfile::tempdir().expect("folder");
        let copy = |name: &str| {
            let folder = root.path().join(name);
            fs::create_dir(&folder).expect("folder");
            let path = folder.join(name);
            fs::write(&path, b"bytes").expect("file");
            Picked {
                path: path.to_string_lossy().into_owned(),
                file_name: name.into(),
                media_type: "image/png".into(),
                byte_count: 5,
            }
        };
        let picked = PickedFiles::default();
        let shares = IncomingShares::default();
        assert!(shares.take().is_none());

        let first = copy("first.png");
        let first_path = PathBuf::from(&first.path);
        shares.put(
            Incoming {
                text: Some("look".into()),
                files: vec![first],
                failed: 0,
            },
            &picked,
        );
        shares.put(
            Incoming {
                text: Some(" \n".into()),
                files: vec![copy("second.png")],
                failed: 2,
            },
            &picked,
        );
        assert!(!first_path.exists(), "the older share's copy is deleted");

        let waiting = shares.take().expect("the newer one");
        assert_eq!(waiting.text, None, "blank text is left out");
        assert_eq!(waiting.failed, 2);
        assert_eq!(waiting.files.len(), 1);
        assert!(shares.take().is_none(), "once");
        // Its files are released as the picker's are.
        let second = picked.path(&waiting.files[0].handle).expect("kept");
        assert!(picked.release(&waiting.files[0].handle));
        assert!(!second.exists());
    }

    fn asset(id: &str, thumbnail: &str) -> RecentAsset {
        RecentAsset {
            id: id.into(),
            video: false,
            duration_ms: None,
            thumbnail: thumbnail.into(),
        }
    }

    const JPEG: &str = "data:image/jpeg;base64,/9j/";

    #[test]
    fn the_strip_offers_the_newest_twenty_by_tokens_the_page_cannot_read_an_id_from() {
        let offers = RecentOffers::default();
        let assets: Vec<RecentAsset> = (0..25)
            .map(|n| asset(&format!("ASSET-{n}/L0/001"), JPEG))
            .collect();
        let items = offers.offer(assets);
        assert_eq!(items.len(), RECENT_LIMIT as usize);
        assert_eq!(RECENT_LIMIT, 20);
        for (n, item) in items.iter().enumerate() {
            assert!(!item.token.contains("ASSET"), "no library id in a token");
            assert_eq!(
                offers.id(&item.token),
                Some(format!("ASSET-{n}/L0/001")),
                "in the order the library gave, newest first"
            );
        }
        assert_eq!(offers.id("ASSET-0/L0/001"), None, "an id is no token");
    }

    #[test]
    fn a_new_listing_replaces_the_tokens_of_the_one_before() {
        let offers = RecentOffers::default();
        let first = offers.offer(vec![asset("a", JPEG)]);
        let second = offers.offer(vec![asset("a", JPEG)]);
        assert_ne!(first[0].token, second[0].token);
        assert_eq!(offers.id(&first[0].token), None);
        assert_eq!(offers.id(&second[0].token), Some("a".into()));
        offers.clear();
        assert_eq!(offers.id(&second[0].token), None, "access taken away");
    }

    #[test]
    fn only_a_jpeg_thumbnail_of_a_sane_size_is_shown() {
        let offers = RecentOffers::default();
        let huge = format!("{JPEG}{}", "A".repeat(THUMBNAIL_MAX_CHARS));
        let items = offers.offer(vec![
            asset("png", "data:image/png;base64,AAAA"),
            asset("remote", "https://example.com/a.jpg"),
            asset("huge", &huge),
            asset("", JPEG),
            asset("fine", JPEG),
        ]);
        assert_eq!(items.len(), 1);
        assert_eq!(offers.id(&items[0].token), Some("fine".into()));
    }

    #[test]
    fn the_access_is_told_as_the_system_gave_it() {
        assert_eq!(PhotoAccess::from(LibraryAccess::Full), PhotoAccess::Full);
        assert_eq!(
            PhotoAccess::from(LibraryAccess::Limited),
            PhotoAccess::Limited
        );
        assert_eq!(
            PhotoAccess::from(LibraryAccess::Denied),
            PhotoAccess::Denied
        );
    }

    #[test]
    fn the_files_name_nothing_in_debug_output() {
        let picked = PickedMediaFile {
            handle: "PRIVATE".into(),
            file_name: "PRIVATE".into(),
            media_type: "PRIVATE".into(),
            byte_count: 1,
        };
        let request = ShareRequest {
            text: Some("PRIVATE".into()),
            leases: vec!["PRIVATE".into()],
            title: String::new(),
        };
        assert!(!format!("{picked:?} {request:?} {:?}", file("PRIVATE")).contains("PRIVATE"));
    }
}
