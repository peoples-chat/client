// SPDX-License-Identifier: AGPL-3.0-only
// Translated from whitenoise-ios/whitenoise-ios/Core/ActivityShareSheet.swift, whitenoise-android's share/OutboundShare.kt
// (presentOutboundShareFailure: no target, or sharing did not open) and whitenoise-ios/whitenoise-ios/Components/
// WNPhotoSourcePicker.swift; save_to_photos from whitenoise-android's ui/conversation/media/MediaViewer.kt (the viewer's
// Save into the gallery) and MediaStoreSave.kt
//! The share sheet, the photo picker and the photo library. See plugins/share/README.md.

use serde::{Deserialize, Serialize};
use specta::Type;
use tauri::{AppHandle, Manager, Runtime, State};
use tauri_plugin_share::{Error, OutboundFile, PickedMedia, ShareExt};
use tauri_specta::Event;

use crate::{
    error::CommandError,
    events::MediaPickChosen,
    media::read::handoff::Handoffs,
    plugins::share::{
        IncomingShare, IncomingShares, PhotoAccess, PickedFiles, PickedMediaFile, RECENT_LIMIT,
        RecentMediaItem, RecentOffers, ShareRequest, SharedFile, normalized_media_type, outbound,
    },
    scope::SessionState,
};

/// What the system offers here.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ShareCapability {
    /// The system's share sheet.
    pub share: bool,
    /// The system's picker of photos and videos, which gives files instead of bytes.
    pub pick_media: bool,
    /// The computer's open panel for attachments, `chooseAttachmentFiles`, in place of the web view's file field.
    pub choose_files: bool,
    /// `pickPhoto`: the Mac's Photos picker for a profile or group photo (#1095). A phone's comes from the web view's file
    /// field, which offers its photo library already.
    pub pick_photo: bool,
}

/// What `pickPhoto` gave: the picture's own bytes, for the page's crop and size checks, as a file's.
#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum PhotoPick {
    /// `data` is the picture in base64; `mediaType` is empty when the system did not say.
    #[serde(rename_all = "camelCase")]
    Picked {
        file_name: String,
        media_type: String,
        data: String,
    },
    /// The user closed the picker without one.
    Cancelled,
    /// Larger than any profile photo is read (`MAX_PHOTO_BYTES`): it is not read into the page.
    TooLarge,
    Unsupported,
    Failed,
}
crate::ipc::redact!(PhotoPick);

/// The page's `maximumEncodedBytes` (src/features/onboarding/cropper.ts), after White Noise's
/// AvatarImageCropEditor.swift: a larger picture is refused before it is read.
pub const MAX_PHOTO_BYTES: u64 = 25 * 1024 * 1024;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Type)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum ShareOutcome {
    /// The sheet is gone. `completed`: the user chose where it went (iOS); Android cannot say, and answers true.
    Shared { completed: bool },
    /// Android: no other app takes it.
    NoTarget,
    /// No share sheet here, or nothing to see in the request.
    Unsupported,
    /// The sheet did not open.
    Failed,
    /// A lease is none the back end lent, or it was released: nothing was shared.
    NotLent,
}

/// What `saveToPhotos` did.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Type)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum SaveToPhotosOutcome {
    /// It is in the photo library.
    Saved,
    /// The user refused the photo library (iOS), or it needs more than add-only access (Android 9 and older). The page
    /// offers the share sheet instead.
    Denied,
    /// No photo library here (a computer), or it is no picture or film. The page offers the share sheet instead.
    Unsupported,
    /// The library did not take it.
    Failed,
    /// The lease is none the back end lent, or it was released: nothing was saved.
    NotLent,
}

#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum PickOutcome {
    /// In the order picked; none when the user cancelled. `failed`: picked, but not readable.
    Picked {
        files: Vec<PickedMediaFile>,
        failed: u32,
    },
    Unsupported,
    Failed,
}
crate::ipc::redact!(PickOutcome);

/// What the system offers: a share sheet and a photo picker on phones; the open panel on a computer, and on a Mac with
/// macOS 13 or later the Photos picker besides (#1078).
#[tauri::command]
#[specta::specta]
pub fn share_capability() -> ShareCapability {
    capability_of(this_system())
}

/// The kinds of system, as far as sharing and picking go.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum System {
    /// iOS and Android.
    Phone,
    /// `photos_picker`: macOS 13 or later, which has `PHPickerViewController`.
    Mac { photos_picker: bool },
    /// Windows and Linux.
    OtherComputer,
}

fn this_system() -> System {
    if cfg!(mobile) {
        System::Phone
    } else if cfg!(target_os = "macos") {
        System::Mac {
            photos_picker: tauri_plugin_share::can_pick_media(),
        }
    } else {
        System::OtherComputer
    }
}

fn capability_of(system: System) -> ShareCapability {
    match system {
        System::Phone => ShareCapability {
            share: true,
            pick_media: true,
            choose_files: false,
            pick_photo: false,
        },
        System::Mac { photos_picker } => ShareCapability {
            share: false,
            pick_media: photos_picker,
            choose_files: true,
            pick_photo: photos_picker,
        },
        System::OtherComputer => ShareCapability {
            share: false,
            pick_media: false,
            choose_files: true,
            pick_photo: false,
        },
    }
}

/// Opens the share sheet with text, attachment copies, or both, and answers when it is gone. The copies are named by the
/// leases `openAttachmentHandoff` gave, which must stay until then; where they are is the back end's to know.
#[tauri::command]
#[specta::specta]
pub async fn share_out(request: ShareRequest, app: AppHandle) -> ShareOutcome {
    let handoffs = app
        .try_state::<SessionState>()
        .and_then(|session| session.active_scope())
        .map(|scope| scope.attachments().handoffs.clone());
    share_via(&app, handoffs.as_ref(), request).await
}

async fn share_via<R: Runtime>(
    app: &AppHandle<R>,
    handoffs: Option<&Handoffs>,
    request: ShareRequest,
) -> ShareOutcome {
    let Some(files) = lent(handoffs, &request.leases) else {
        return ShareOutcome::NotLent;
    };
    let Some(outbound) = outbound(request.text, files, request.title) else {
        return ShareOutcome::Unsupported;
    };
    shared(app.share().share(outbound).await)
}

/// The copies the leases lent, in their order; none when one of them is no lease that is lent now. As White Noise's
/// `PrivateShareLeases`, nothing but a lent copy goes out.
fn lent(handoffs: Option<&Handoffs>, leases: &[String]) -> Option<Vec<SharedFile>> {
    leases
        .iter()
        .map(|lease| {
            let handoff = handoffs?.lent(lease)?;
            Some(SharedFile {
                path: handoff.path,
                media_type: handoff.media_type,
                file_name: handoff.file_name,
            })
        })
        .collect()
}

fn shared(answer: Result<bool, Error>) -> ShareOutcome {
    match answer {
        Ok(completed) => ShareOutcome::Shared { completed },
        Err(Error::NoTarget) => ShareOutcome::NoTarget,
        Err(Error::Unsupported) => ShareOutcome::Unsupported,
        Err(Error::Native | Error::Denied) => ShareOutcome::Failed,
    }
}

/// Adds the picture or film an `openAttachmentHandoff` lease lent to the phone's photo library: iOS asks for add-only access
/// the first time, Android puts it in MediaStore's Pictures or Movies, as White Noise Android's viewer saves to the gallery.
/// Only what both libraries show is sent there; anything else answers `unsupported`, before the system is asked.
#[tauri::command]
#[specta::specta]
pub async fn save_to_photos(lease: String, app: AppHandle) -> SaveToPhotosOutcome {
    let handoffs = app
        .try_state::<SessionState>()
        .and_then(|session| session.active_scope())
        .map(|scope| scope.attachments().handoffs.clone());
    save_via(&app, handoffs.as_ref(), &lease).await
}

async fn save_via<R: Runtime>(
    app: &AppHandle<R>,
    handoffs: Option<&Handoffs>,
    lease: &str,
) -> SaveToPhotosOutcome {
    match for_photos(handoffs, lease) {
        Ok(file) => saved(app.share().save_to_photos(file).await),
        Err(refused) => refused,
    }
}

/// The lent copy, when it is a picture or film the photo library takes.
fn for_photos(
    handoffs: Option<&Handoffs>,
    lease: &str,
) -> Result<OutboundFile, SaveToPhotosOutcome> {
    let Some(file) = lent(handoffs, &[lease.to_owned()]).and_then(|mut files| files.pop()) else {
        return Err(SaveToPhotosOutcome::NotLent);
    };
    let media_type = normalized_media_type(&file.media_type);
    if !PHOTO_LIBRARY_TYPES.contains(&media_type.as_str()) {
        return Err(SaveToPhotosOutcome::Unsupported);
    }
    Ok(OutboundFile {
        path: file.path,
        media_type,
        file_name: file.file_name,
    })
}

/// The pictures and films that the photo libraries of iOS and Android both show. Anything else goes to the share sheet.
const PHOTO_LIBRARY_TYPES: &[&str] = &[
    "image/jpeg",
    "image/png",
    "image/gif",
    "image/heic",
    "image/heif",
    "image/webp",
    "video/mp4",
    "video/quicktime",
    "video/x-m4v",
];

fn saved(answer: Result<(), Error>) -> SaveToPhotosOutcome {
    match answer {
        Ok(()) => SaveToPhotosOutcome::Saved,
        Err(Error::Denied) => SaveToPhotosOutcome::Denied,
        Err(Error::Unsupported) => SaveToPhotosOutcome::Unsupported,
        Err(Error::Native | Error::NoTarget) => SaveToPhotosOutcome::Failed,
    }
}

/// The system's picker of photos and videos, for at most `limit` (at least one). Each is copied into the app; release it
/// with `releasePickedMedia` once it is in a draft or not wanted. On a Mac, `mediaPickChosen` tells what was chosen as soon
/// as the picker closes, while the copies are made.
#[tauri::command]
#[specta::specta]
pub async fn pick_media(
    limit: u32,
    app: AppHandle,
    picked: State<'_, PickedFiles>,
) -> Result<PickOutcome, CommandError> {
    let chosen = |kinds: Vec<tauri_plugin_share::PickingKind>| {
        let _ = chosen_event(kinds).emit(&app);
    };
    Ok(pick_outcome(
        app.share().pick_media(limit.max(1), chosen).await,
        &picked,
    ))
}

/// The Mac's Photos picker for one photo, without videos, for a profile or group photo (#1095). Its copy is read and
/// deleted here: the picture comes back as bytes, for the same crop and size checks a file from the open panel gets.
#[tauri::command]
#[specta::specta]
pub async fn pick_photo(app: AppHandle) -> PhotoPick {
    let answer = app.share().pick_photo().await;
    tauri::async_runtime::spawn_blocking(move || photo_from(answer))
        .await
        .unwrap_or(PhotoPick::Failed)
}

/// The first picture of the picker's answer, read; every copy is deleted.
fn photo_from(answer: Result<PickedMedia, Error>) -> PhotoPick {
    let media = match answer {
        Ok(media) => media,
        Err(Error::Unsupported) => return PhotoPick::Unsupported,
        Err(_) => return PhotoPick::Failed,
    };
    let mut files = media.files.into_iter();
    let first = files.next();
    for rest in files {
        forget_copy(&rest.path);
    }
    let Some(file) = first else {
        // Picked, but it could not be copied.
        return if media.failed > 0 {
            PhotoPick::Failed
        } else {
            PhotoPick::Cancelled
        };
    };
    let pick = read_photo(&file);
    forget_copy(&file.path);
    pick
}

fn read_photo(file: &tauri_plugin_share::Picked) -> PhotoPick {
    use base64::Engine as _;
    use std::io::Read as _;
    let Ok(opened) = std::fs::File::open(&file.path) else {
        return PhotoPick::Failed;
    };
    // One byte more than allowed tells that it is too large, without reading the rest.
    let mut bytes = Vec::new();
    if opened
        .take(MAX_PHOTO_BYTES + 1)
        .read_to_end(&mut bytes)
        .is_err()
    {
        return PhotoPick::Failed;
    }
    if bytes.len() as u64 > MAX_PHOTO_BYTES {
        return PhotoPick::TooLarge;
    }
    let media_type = if file.media_type.trim().is_empty() {
        String::new()
    } else {
        normalized_media_type(&file.media_type)
    };
    PhotoPick::Picked {
        file_name: file.file_name.clone(),
        media_type,
        data: base64::engine::general_purpose::STANDARD.encode(bytes),
    }
}

/// Deletes a picker's copy, and the folder it made for it when that is empty, as `releasePickedMedia` does.
fn forget_copy(path: &str) {
    let path = std::path::Path::new(path);
    let _ = std::fs::remove_file(path);
    if let Some(folder) = path.parent() {
        let _ = std::fs::remove_dir(folder);
    }
}

fn chosen_event(kinds: Vec<tauri_plugin_share::PickingKind>) -> MediaPickChosen {
    MediaPickChosen {
        kinds: kinds.into_iter().map(Into::into).collect(),
    }
}

/// What the picker answered, for the page: each copy by a handle of its own, in the order picked.
fn pick_outcome(answer: Result<PickedMedia, Error>, picked: &PickedFiles) -> PickOutcome {
    match answer {
        Ok(media) => PickOutcome::Picked {
            files: picked.keep(media.files),
            failed: media.failed,
        },
        Err(Error::Unsupported) => PickOutcome::Unsupported,
        Err(_) => PickOutcome::Failed,
    }
}

#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum RecentOutcome {
    /// The newest photos and videos access lets the app see, newest first; none when it is denied.
    Recent {
        access: PhotoAccess,
        items: Vec<RecentMediaItem>,
    },
    /// No photo library here: a computer.
    Unsupported,
    Failed,
}
crate::ipc::redact!(RecentOutcome);

/// The newest 20 photos and videos of the phone's library, for the attach sheet's strip (#1062). The first time, the system
/// asks the user for access; with limited access only what the user chose is there. Each is named by a token, which
/// `pickRecentMedia` takes until the next listing.
#[tauri::command]
#[specta::specta]
pub async fn recent_media(
    app: AppHandle,
    offers: State<'_, RecentOffers>,
) -> Result<RecentOutcome, CommandError> {
    Ok(recent_via(&app, &offers).await)
}

async fn recent_via<R: Runtime>(app: &AppHandle<R>, offers: &RecentOffers) -> RecentOutcome {
    match app.share().recent_media(RECENT_LIMIT).await {
        Ok(recent) => {
            let access = PhotoAccess::from(recent.access);
            let items = if access == PhotoAccess::Denied {
                offers.clear();
                Vec::new()
            } else {
                offers.offer(recent.items)
            };
            RecentOutcome::Recent { access, items }
        }
        Err(Error::Unsupported) => RecentOutcome::Unsupported,
        Err(_) => RecentOutcome::Failed,
    }
}

/// Copies one photo or video of the strip into the app, by the token `recentMedia` gave, as the picker copies what was
/// picked: release it with `releasePickedMedia` once it is in a draft or not wanted. A token of an older listing, or none
/// the back end gave, fails.
#[tauri::command]
#[specta::specta]
pub async fn pick_recent_media(
    token: String,
    app: AppHandle,
    offers: State<'_, RecentOffers>,
    picked: State<'_, PickedFiles>,
) -> Result<PickOutcome, CommandError> {
    Ok(pick_recent_via(&app, &offers, &picked, &token).await)
}

async fn pick_recent_via<R: Runtime>(
    app: &AppHandle<R>,
    offers: &RecentOffers,
    picked: &PickedFiles,
    token: &str,
) -> PickOutcome {
    let Some(id) = offers.id(token) else {
        return PickOutcome::Failed;
    };
    match app.share().take_recent(id).await {
        Ok(media) => PickOutcome::Picked {
            files: picked.keep(media.files),
            failed: media.failed,
        },
        Err(Error::Unsupported) => PickOutcome::Unsupported,
        Err(_) => PickOutcome::Failed,
    }
}

/// Deletes a picked copy, by the handle the picker's answer gave. False when it is none the picker gave, or was released
/// already.
#[tauri::command]
#[specta::specta]
pub fn release_picked_media(handle: String, picked: State<'_, PickedFiles>) -> bool {
    picked.release(&handle)
}

/// What another app shared and waits, once (Android). `shareReceived` says there is one. Its files are released as the
/// picker's are.
#[tauri::command]
#[specta::specta]
pub fn take_incoming_share(incoming: State<'_, IncomingShares>) -> Option<IncomingShare> {
    incoming.take()
}

area_commands!($ share [share_capability, share_out, save_to_photos, pick_media, pick_photo, recent_media, pick_recent_media, release_picked_media, take_incoming_share]);

#[cfg(test)]
mod tests {
    use super::*;
    use crate::media::read::handoff::AttachmentHandoff;

    /// A picker's copy, in a folder of its own as the picker makes it.
    fn copy_in(
        root: &std::path::Path,
        folder: &str,
        name: &str,
        bytes: &[u8],
    ) -> tauri_plugin_share::Picked {
        let folder = root.join(folder);
        std::fs::create_dir_all(&folder).unwrap();
        let path = folder.join(name);
        std::fs::write(&path, bytes).unwrap();
        tauri_plugin_share::Picked {
            path: path.to_string_lossy().into_owned(),
            file_name: name.into(),
            media_type: "image/JPEG".into(),
            byte_count: bytes.len() as u64,
        }
    }

    #[test]
    fn a_picked_photo_reaches_the_page_as_bytes_and_its_copy_is_deleted() {
        use base64::Engine as _;
        let root = tempfile::tempdir().unwrap();
        let picked = copy_in(root.path(), "A", "IMG_0001.jpeg", b"\xff\xd8\xff picture");
        let path = std::path::PathBuf::from(&picked.path);
        let pick = photo_from(Ok(PickedMedia {
            files: vec![picked],
            failed: 0,
        }));
        assert!(
            pick == PhotoPick::Picked {
                file_name: "IMG_0001.jpeg".into(),
                media_type: "image/jpeg".into(),
                data: base64::engine::general_purpose::STANDARD.encode(b"\xff\xd8\xff picture"),
            }
        );
        assert!(!path.exists(), "the copy is deleted");
        assert!(!root.path().join("A").exists(), "and its folder");
    }

    #[test]
    fn a_photo_larger_than_a_profile_photo_may_be_is_not_read() {
        let root = tempfile::tempdir().unwrap();
        let large = vec![0u8; usize::try_from(MAX_PHOTO_BYTES).unwrap() + 1];
        let picked = copy_in(root.path(), "A", "IMG_0002.png", &large);
        let path = std::path::PathBuf::from(&picked.path);
        let pick = photo_from(Ok(PickedMedia {
            files: vec![picked],
            failed: 0,
        }));
        assert!(pick == PhotoPick::TooLarge);
        assert!(!path.exists(), "the copy is deleted all the same");

        let exactly = vec![0u8; usize::try_from(MAX_PHOTO_BYTES).unwrap()];
        let picked = copy_in(root.path(), "B", "IMG_0003.png", &exactly);
        assert!(matches!(
            photo_from(Ok(PickedMedia {
                files: vec![picked],
                failed: 0
            })),
            PhotoPick::Picked { .. }
        ));
    }

    #[test]
    fn no_photo_is_cancelled_or_failed_and_only_a_mac_has_the_picker() {
        let none = PickedMedia {
            files: vec![],
            failed: 0,
        };
        assert!(photo_from(Ok(none)) == PhotoPick::Cancelled);
        let unreadable = PickedMedia {
            files: vec![],
            failed: 1,
        };
        assert!(photo_from(Ok(unreadable)) == PhotoPick::Failed);
        assert!(photo_from(Err(Error::Unsupported)) == PhotoPick::Unsupported);
        assert!(photo_from(Err(Error::Native)) == PhotoPick::Failed);
        let root = tempfile::tempdir().unwrap();
        let gone = copy_in(root.path(), "A", "IMG_0004.jpeg", b"x");
        std::fs::remove_file(&gone.path).unwrap();
        assert!(
            photo_from(Ok(PickedMedia {
                files: vec![gone],
                failed: 0
            })) == PhotoPick::Failed
        );
    }

    #[test]
    fn what_the_system_answered_is_told_as_it_was() {
        assert_eq!(shared(Ok(false)), ShareOutcome::Shared { completed: false });
        assert_eq!(shared(Ok(true)), ShareOutcome::Shared { completed: true });
        assert_eq!(shared(Err(Error::NoTarget)), ShareOutcome::NoTarget);
        assert_eq!(shared(Err(Error::Unsupported)), ShareOutcome::Unsupported);
        assert_eq!(shared(Err(Error::Native)), ShareOutcome::Failed);
    }

    #[test]
    fn phones_have_the_sheet_and_the_picker_and_computers_the_open_panel() {
        assert_eq!(
            capability_of(System::Phone),
            ShareCapability {
                share: true,
                pick_media: true,
                choose_files: false,
                pick_photo: false,
            },
            "a phone's profile photo comes from the web view's file field, as before"
        );
        assert_eq!(
            capability_of(System::Mac {
                photos_picker: true
            }),
            ShareCapability {
                share: false,
                pick_media: true,
                choose_files: true,
                pick_photo: true,
            },
            "a Mac has the Photos picker besides Files, for attachments and photos"
        );
        assert_eq!(
            capability_of(System::Mac {
                photos_picker: false
            }),
            ShareCapability {
                share: false,
                pick_media: false,
                choose_files: true,
                pick_photo: false,
            },
            "before macOS 13: the open panel for both"
        );
        assert_eq!(
            capability_of(System::OtherComputer),
            ShareCapability {
                share: false,
                pick_media: false,
                choose_files: true,
                pick_photo: false,
            },
            "Windows and Linux keep the open panel"
        );
    }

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
        assert_eq!(
            chosen_event(vec![PickingKind::Image, PickingKind::Video]),
            MediaPickChosen {
                kinds: vec![
                    crate::events::PickingKind::Image,
                    crate::events::PickingKind::Video
                ]
            }
        );
    }

    #[test]
    fn this_computer_has_no_share_sheet_but_its_open_panel_and_on_a_mac_the_photos_picker() {
        let capability = share_capability();
        assert!(!capability.share);
        assert!(capability.choose_files);
        // The Macs this is built and tested on run macOS 13 or later; Windows and Linux have no picker.
        assert_eq!(capability.pick_media, cfg!(target_os = "macos"));
        assert_eq!(
            this_system(),
            if cfg!(target_os = "macos") {
                System::Mac {
                    photos_picker: true,
                }
            } else {
                System::OtherComputer
            }
        );
    }

    #[test]
    fn what_the_picker_answered_reaches_the_page_by_handles() {
        let files = PickedFiles::default();
        let media = PickedMedia {
            files: vec![
                tauri_plugin_share::Picked {
                    path: "/tmp/picked/A/IMG_0001.jpeg".into(),
                    file_name: "IMG_0001.jpeg".into(),
                    media_type: "image/jpeg".into(),
                    byte_count: 2_400_000,
                },
                tauri_plugin_share::Picked {
                    path: "/tmp/picked/B/IMG_0002.mov".into(),
                    file_name: "IMG_0002.mov".into(),
                    media_type: "video/quicktime".into(),
                    byte_count: 180_000_000,
                },
            ],
            failed: 1,
        };
        let PickOutcome::Picked {
            files: given,
            failed,
        } = pick_outcome(Ok(media), &files)
        else {
            panic!("picked");
        };
        assert_eq!(failed, 1);
        assert_eq!(
            given
                .iter()
                .map(|file| (
                    file.file_name.as_str(),
                    file.media_type.as_str(),
                    file.byte_count
                ))
                .collect::<Vec<_>>(),
            [
                ("IMG_0001.jpeg", "image/jpeg", 2_400_000),
                ("IMG_0002.mov", "video/quicktime", 180_000_000)
            ],
            "in the order picked"
        );
        assert!(given.iter().all(|file| !file.handle.contains('/')));
        assert_eq!(
            files.path(&given[1].handle),
            Some("/tmp/picked/B/IMG_0002.mov".into())
        );

        assert_eq!(
            pick_outcome(Ok(PickedMedia::default()), &files),
            PickOutcome::Picked {
                files: vec![],
                failed: 0
            },
            "cancelled"
        );
        assert_eq!(
            pick_outcome(Err(Error::Unsupported), &files),
            PickOutcome::Unsupported
        );
        assert_eq!(
            pick_outcome(Err(Error::Native), &files),
            PickOutcome::Failed
        );
    }

    #[tokio::test]
    async fn a_desktop_system_shares_nothing_and_picks_nothing() {
        let app = tauri::test::mock_builder()
            .plugin(tauri_plugin_share::init())
            .manage(PickedFiles::default())
            .build(tauri::test::mock_context(tauri::test::noop_assets()))
            .expect("app");
        let request = ShareRequest {
            text: Some("npub1".into()),
            leases: vec![],
            title: String::new(),
        };
        assert_eq!(
            share_via(app.handle(), None, request).await,
            ShareOutcome::Unsupported
        );
        let empty = ShareRequest {
            text: None,
            leases: vec![],
            title: String::new(),
        };
        assert_eq!(
            share_via(app.handle(), None, empty).await,
            ShareOutcome::Unsupported
        );
    }

    #[tokio::test]
    async fn a_computer_has_no_photo_library_and_takes_no_token() {
        let app = tauri::test::mock_builder()
            .plugin(tauri_plugin_share::init())
            .build(tauri::test::mock_context(tauri::test::noop_assets()))
            .expect("app");
        let offers = RecentOffers::default();
        assert!(
            recent_via(app.handle(), &offers).await == RecentOutcome::Unsupported,
            "a computer shows no strip"
        );
        let picked = PickedFiles::default();
        assert!(
            pick_recent_via(app.handle(), &offers, &picked, "recent-1").await
                == PickOutcome::Failed,
            "a token the back end did not give never reaches the library"
        );
        let items = offers.offer(vec![tauri_plugin_share::RecentAsset {
            id: "library-id".into(),
            video: false,
            duration_ms: None,
            thumbnail: "data:image/jpeg;base64,/9j/".into(),
        }]);
        assert!(
            pick_recent_via(app.handle(), &offers, &picked, &items[0].token).await
                == PickOutcome::Unsupported,
            "a token it gave goes on to the library, which a computer has not"
        );
    }

    fn handoff(lease: &str, path: &str) -> AttachmentHandoff {
        AttachmentHandoff {
            lease: lease.into(),
            path: path.into(),
            byte_count: 4,
            media_type: "application/pdf".into(),
            file_name: "Report.pdf".into(),
        }
    }

    #[test]
    fn a_lease_gives_the_copy_the_back_end_lent() {
        let handoffs = Handoffs::default();
        handoffs.lend(handoff("one", "/handoffs/one/Report.pdf"));
        handoffs.lend(handoff("two", "/handoffs/two/Report.pdf"));
        let files = lent(Some(&handoffs), &["two".into(), "one".into()]).expect("lent");
        assert_eq!(
            files
                .iter()
                .map(|file| file.path.as_str())
                .collect::<Vec<_>>(),
            ["/handoffs/two/Report.pdf", "/handoffs/one/Report.pdf"],
            "in the order named, from where the back end put them"
        );
        assert_eq!(files[0].file_name, "Report.pdf");
        assert_eq!(files[0].media_type, "application/pdf");
        assert_eq!(lent(None, &[]), Some(vec![]), "text alone needs no lease");
    }

    #[test]
    fn a_path_or_a_lease_the_back_end_did_not_lend_shares_nothing() {
        let handoffs = Handoffs::default();
        handoffs.lend(handoff("one", "/handoffs/one/Report.pdf"));
        for named in [
            vec!["/handoffs/one/Report.pdf".to_owned()],
            vec!["/Users/me/Library/secret.key".to_owned()],
            vec!["one".to_owned(), "forged".to_owned()],
            vec![String::new()],
        ] {
            assert_eq!(lent(Some(&handoffs), &named), None, "{named:?}");
        }
        assert_eq!(lent(None, &["one".into()]), None, "no account, no lease");
    }

    #[test]
    fn what_the_photo_library_answered_is_told_as_it_was() {
        assert_eq!(saved(Ok(())), SaveToPhotosOutcome::Saved);
        assert_eq!(saved(Err(Error::Denied)), SaveToPhotosOutcome::Denied);
        assert_eq!(
            saved(Err(Error::Unsupported)),
            SaveToPhotosOutcome::Unsupported
        );
        assert_eq!(saved(Err(Error::Native)), SaveToPhotosOutcome::Failed);
        assert_eq!(
            shared(Err(Error::Denied)),
            ShareOutcome::Failed,
            "the sheet is never refused"
        );
    }

    #[tokio::test]
    async fn only_a_lent_picture_or_film_goes_to_the_photo_library() {
        let app = tauri::test::mock_builder()
            .plugin(tauri_plugin_share::init())
            .build(tauri::test::mock_context(tauri::test::noop_assets()))
            .expect("app");
        let handoffs = Handoffs::default();
        let lend = |lease: &str, media_type: &str| {
            handoffs.lend(AttachmentHandoff {
                media_type: media_type.into(),
                ..handoff(lease, &format!("/handoffs/{lease}/file"))
            });
        };
        lend("photo", "Image/JPEG");
        lend("film", "video/quicktime");
        lend("pdf", "application/pdf");
        lend("svg", "image/svg+xml");
        lend("blank", "");
        let check = |lease: &str| for_photos(Some(&handoffs), lease);
        assert_eq!(check("/etc/passwd"), Err(SaveToPhotosOutcome::NotLent));
        assert_eq!(
            check("/handoffs/photo/file"),
            Err(SaveToPhotosOutcome::NotLent)
        );
        assert_eq!(check(""), Err(SaveToPhotosOutcome::NotLent));
        assert_eq!(
            for_photos(None, "photo"),
            Err(SaveToPhotosOutcome::NotLent),
            "no account, no lease"
        );
        for other in ["pdf", "svg", "blank"] {
            assert_eq!(
                check(other),
                Err(SaveToPhotosOutcome::Unsupported),
                "{other}: for the share sheet, not the photo library"
            );
        }
        let photo = check("photo").expect("a picture");
        assert_eq!(
            photo.path, "/handoffs/photo/file",
            "from where the back end put it"
        );
        assert_eq!(photo.media_type, "image/jpeg");
        assert_eq!(photo.file_name, "Report.pdf");
        assert_eq!(check("film").expect("a film").media_type, "video/quicktime");

        // A lent picture goes on to the library, which a computer has not.
        assert_eq!(
            save_via(app.handle(), Some(&handoffs), "photo").await,
            SaveToPhotosOutcome::Unsupported
        );
        assert_eq!(
            save_via(app.handle(), Some(&handoffs), "forged").await,
            SaveToPhotosOutcome::NotLent
        );
    }

    #[test]
    fn the_photo_library_takes_what_both_phones_show() {
        for taken in [
            "image/jpeg",
            "image/png",
            "image/gif",
            "image/heic",
            "video/mp4",
            "video/quicktime",
        ] {
            assert!(PHOTO_LIBRARY_TYPES.contains(&taken), "{taken}");
        }
        for refused in [
            "image/svg+xml",
            "image/bmp",
            "video/webm",
            "audio/mpeg",
            "application/pdf",
        ] {
            assert!(!PHOTO_LIBRARY_TYPES.contains(&refused), "{refused}");
        }
    }

    #[tokio::test]
    async fn a_share_naming_what_was_not_lent_never_reaches_the_sheet() {
        let app = tauri::test::mock_builder()
            .plugin(tauri_plugin_share::init())
            .build(tauri::test::mock_context(tauri::test::noop_assets()))
            .expect("app");
        let handoffs = Handoffs::default();
        handoffs.lend(handoff("one", "/handoffs/one/Report.pdf"));
        let request = |leases: &[&str]| ShareRequest {
            text: Some("look".into()),
            leases: leases.iter().map(|lease| (*lease).to_owned()).collect(),
            title: String::new(),
        };
        assert_eq!(
            share_via(app.handle(), Some(&handoffs), request(&["/etc/passwd"])).await,
            ShareOutcome::NotLent,
            "refused before the sheet, which would say unsupported here"
        );
        assert_eq!(
            share_via(app.handle(), None, request(&["one"])).await,
            ShareOutcome::NotLent
        );
        assert_eq!(
            share_via(app.handle(), Some(&handoffs), request(&["one"])).await,
            ShareOutcome::Unsupported,
            "a lent copy goes on to the sheet, which a desktop system has not"
        );
    }
}
