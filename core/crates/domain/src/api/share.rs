// SPDX-License-Identifier: AGPL-3.0-only
// Translated from whitenoise-ios/whitenoise-ios/Core/ActivityShareSheet.swift, whitenoise-android's share/OutboundShare.kt
// (presentOutboundShareFailure: no target, or sharing did not open) and whitenoise-ios/whitenoise-ios/Components/
// WNPhotoSourcePicker.swift; save_to_photos from whitenoise-android's ui/conversation/media/MediaViewer.kt (the viewer's
// Save into the gallery) and MediaStoreSave.kt
//! The share sheet, the photo picker and the photo library. See plugins/share/README.md.

use serde::{Deserialize, Serialize};
use specta::Type;

use crate::{
    Core,
    media::{
        read::handoff::Handoffs,
        share::{
            PickedFiles, RECENT_LIMIT, RecentOffers, SharedFile, normalized_media_type, outbound,
        },
    },
    ports::{
        CoreEvent, Picker,
        picker::{OutboundFile, Picked, PickedMedia, PickerError, PickerSystem},
    },
};
pub use crate::{
    error::CommandError,
    media::share::{
        IncomingShare, MediaPickChosen, PhotoAccess, PickedMediaFile, PickingKind, RecentMediaItem,
        ShareRequest,
    },
};

crate::api! { $ share as share_api;
    /// What the system offers: a share sheet and a photo picker on phones; the open panel on a computer, and on a Mac with
    /// macOS 13 or later the Photos picker besides (#1078).
    fn share_capability(core) -> ShareCapability;

    /// Opens the share sheet with text, attachment copies, or both, and answers when it is gone. The copies are named by the
    /// leases `openAttachmentHandoff` gave, which must stay until then; where they are is the back end's to know.
    async fn share_out(core, request: ShareRequest) -> ShareOutcome;

    /// Adds the picture or film an `openAttachmentHandoff` lease lent to the phone's photo library: iOS asks for add-only access
    /// the first time, Android puts it in MediaStore's Pictures or Movies, as White Noise Android's viewer saves to the gallery.
    /// Only what both libraries show is sent there; anything else answers `unsupported`, before the system is asked.
    async fn save_to_photos(core, lease: String) -> SaveToPhotosOutcome;

    /// The system's picker of photos and videos, for at most `limit` (at least one). Each is copied into the app; release it
    /// with `releasePickedMedia` once it is in a draft or not wanted. On a Mac, `mediaPickChosen` tells what was chosen as soon
    /// as the picker closes, while the copies are made.
    async fn pick_media(core, limit: u32) -> Result<PickOutcome, CommandError>;

    /// The Mac's Photos picker for one photo, without videos, for a profile or group photo (#1095). Its copy is read and
    /// deleted here: the picture comes back as bytes, for the same crop and size checks a file from the open panel gets.
    async fn pick_photo(core) -> PhotoPick;

    /// The newest 20 photos and videos of the phone's library, for the attach sheet's strip (#1062). The first time, the system
    /// asks the user for access; with limited access only what the user chose is there. Each is named by a token, which
    /// `pickRecentMedia` takes until the next listing.
    async fn recent_media(core) -> Result<RecentOutcome, CommandError>;

    /// Copies one photo or video of the strip into the app, by the token `recentMedia` gave, as the picker copies what was
    /// picked: release it with `releasePickedMedia` once it is in a draft or not wanted. A token of an older listing, or none
    /// the back end gave, fails.
    async fn pick_recent_media(core, token: String) -> Result<PickOutcome, CommandError>;

    /// Deletes a picked copy, by the handle the picker's answer gave. False when it is none the picker gave, or was released
    /// already.
    fn release_picked_media(core, handle: String) -> bool;

    /// What another app shared and waits, once (Android). `shareReceived` says there is one. Its files are released as the
    /// picker's are.
    fn take_incoming_share(core) -> Option<IncomingShare>;
}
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

pub fn share_capability(core: &Core) -> ShareCapability {
    capability_of(core.picker().system())
}

fn capability_of(system: PickerSystem) -> ShareCapability {
    match system {
        PickerSystem::Phone => ShareCapability {
            share: true,
            pick_media: true,
            choose_files: false,
            pick_photo: false,
        },
        PickerSystem::Mac { photos_picker } => ShareCapability {
            share: false,
            pick_media: photos_picker,
            choose_files: true,
            pick_photo: photos_picker,
        },
        PickerSystem::OtherComputer => ShareCapability {
            share: false,
            pick_media: false,
            choose_files: true,
            pick_photo: false,
        },
    }
}

pub async fn share_out(core: &Core, request: ShareRequest) -> ShareOutcome {
    let handoffs = active_handoffs(core);
    share_via(core.picker(), handoffs.as_ref(), request).await
}

/// The copies lent to the account that is active now.
fn active_handoffs(core: &Core) -> Option<Handoffs> {
    let scope = core.session().active_scope()?;
    Some(scope.attachments().handoffs.clone())
}

async fn share_via(
    system: &dyn Picker,
    handoffs: Option<&Handoffs>,
    request: ShareRequest,
) -> ShareOutcome {
    let Some(files) = lent(handoffs, &request.leases) else {
        return ShareOutcome::NotLent;
    };
    let Some(outbound) = outbound(request.text, files, request.title) else {
        return ShareOutcome::Unsupported;
    };
    shared(system.share(outbound).await)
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

fn shared(answer: Result<bool, PickerError>) -> ShareOutcome {
    match answer {
        Ok(completed) => ShareOutcome::Shared { completed },
        Err(PickerError::NoTarget) => ShareOutcome::NoTarget,
        Err(PickerError::Unsupported) => ShareOutcome::Unsupported,
        Err(PickerError::Native | PickerError::Denied) => ShareOutcome::Failed,
    }
}

pub async fn save_to_photos(core: &Core, lease: String) -> SaveToPhotosOutcome {
    let handoffs = active_handoffs(core);
    save_via(core.picker(), handoffs.as_ref(), &lease).await
}

async fn save_via(
    system: &dyn Picker,
    handoffs: Option<&Handoffs>,
    lease: &str,
) -> SaveToPhotosOutcome {
    match for_photos(handoffs, lease) {
        Ok(file) => saved(system.save_to_photos(file).await),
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

fn saved(answer: Result<(), PickerError>) -> SaveToPhotosOutcome {
    match answer {
        Ok(()) => SaveToPhotosOutcome::Saved,
        Err(PickerError::Denied) => SaveToPhotosOutcome::Denied,
        Err(PickerError::Unsupported) => SaveToPhotosOutcome::Unsupported,
        Err(PickerError::Native | PickerError::NoTarget) => SaveToPhotosOutcome::Failed,
    }
}

pub async fn pick_media(core: &Core, limit: u32) -> Result<PickOutcome, CommandError> {
    let events = core.events();
    let chosen = Box::new(move |kinds: Vec<PickingKind>| {
        events.tell(CoreEvent::MediaPickChosen(MediaPickChosen { kinds }));
    });
    let answer = core.picker().pick_media(limit.max(1), chosen).await;
    Ok(pick_outcome(answer, core.picked_files()))
}

pub async fn pick_photo(core: &Core) -> PhotoPick {
    let answer = core.picker().pick_photo().await;
    tokio::task::spawn_blocking(move || photo_from(answer))
        .await
        .unwrap_or(PhotoPick::Failed)
}

/// The first picture of the picker's answer, read; every copy is deleted.
fn photo_from(answer: Result<PickedMedia, PickerError>) -> PhotoPick {
    let media = match answer {
        Ok(media) => media,
        Err(PickerError::Unsupported) => return PhotoPick::Unsupported,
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

fn read_photo(file: &Picked) -> PhotoPick {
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

/// What the picker answered, for the page: each copy by a handle of its own, in the order picked.
fn pick_outcome(answer: Result<PickedMedia, PickerError>, picked: &PickedFiles) -> PickOutcome {
    match answer {
        Ok(media) => PickOutcome::Picked {
            files: picked.keep(media.files),
            failed: media.failed,
        },
        Err(PickerError::Unsupported) => PickOutcome::Unsupported,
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

pub async fn recent_media(core: &Core) -> Result<RecentOutcome, CommandError> {
    Ok(recent_via(core.picker(), core.recent_offers()).await)
}

async fn recent_via(system: &dyn Picker, offers: &RecentOffers) -> RecentOutcome {
    match system.recent_media(RECENT_LIMIT).await {
        Ok(recent) => {
            let access = recent.access;
            let items = if access == PhotoAccess::Denied {
                offers.clear();
                Vec::new()
            } else {
                offers.offer(recent.items)
            };
            RecentOutcome::Recent { access, items }
        }
        Err(PickerError::Unsupported) => RecentOutcome::Unsupported,
        Err(_) => RecentOutcome::Failed,
    }
}

pub async fn pick_recent_media(core: &Core, token: String) -> Result<PickOutcome, CommandError> {
    let (offers, picked) = (core.recent_offers(), core.picked_files());
    Ok(pick_recent_via(core.picker(), offers, picked, &token).await)
}

async fn pick_recent_via(
    system: &dyn Picker,
    offers: &RecentOffers,
    picked: &PickedFiles,
    token: &str,
) -> PickOutcome {
    let Some(id) = offers.id(token) else {
        return PickOutcome::Failed;
    };
    match system.take_recent(id).await {
        Ok(media) => PickOutcome::Picked {
            files: picked.keep(media.files),
            failed: media.failed,
        },
        Err(PickerError::Unsupported) => PickOutcome::Unsupported,
        Err(_) => PickOutcome::Failed,
    }
}

pub fn release_picked_media(core: &Core, handle: String) -> bool {
    core.picked_files().release(&handle)
}

pub fn take_incoming_share(core: &Core) -> Option<IncomingShare> {
    core.incoming_shares().take()
}

#[cfg(test)]
mod tests {
    use std::sync::{Arc, Mutex};

    use super::*;
    use crate::{
        api::app::AppInfo,
        media::read::handoff::AttachmentHandoff,
        ports::{
            NoPicker,
            picker::{Incoming, RecentAsset, RecentMedia, testing::Scripted},
        },
        runtime::{
            MarmotHost, RuntimeOwner,
            testing::{self, MemorySecretStore},
        },
    };

    /// A core that asks nothing of its runtime, over this system, and the names of what it tells.
    fn core_over(system: Arc<Scripted>) -> (Core, Arc<Mutex<Vec<String>>>) {
        let config = testing::config(Vec::new(), MemorySecretStore::default());
        let about = AppInfo {
            version: "1.0.0".to_owned(),
            mdk_version: "1.0.0".to_owned(),
            mdk_commit: "0000000".to_owned(),
        };
        let told = Arc::new(Mutex::new(Vec::new()));
        let heard = told.clone();
        let sink = Arc::new(move |event: CoreEvent| {
            let name = match event {
                CoreEvent::MediaPickChosen(chosen) => format!("chosen {:?}", chosen.kinds),
                CoreEvent::ShareReceived(_) => "share received".to_owned(),
                _ => return,
            };
            heard.lock().expect("told").push(name);
        });
        let core = Core::builder(
            RuntimeOwner::new(MarmotHost::new(None, config)),
            about,
            sink,
        );
        (core.picker(system).build(), told)
    }

    fn video(path: &str) -> Picked {
        Picked {
            path: path.to_owned(),
            file_name: "IMG_0002.mov".into(),
            media_type: "video/quicktime".into(),
            byte_count: 180_000_000,
        }
    }

    #[tokio::test]
    async fn the_commands_ask_the_picker_the_core_was_given_and_keep_what_it_gave() {
        let root = tempfile::tempdir().unwrap();
        let copy = copy_in(root.path(), "A", "IMG_0001.jpeg", b"\xff\xd8\xff picture");
        let copied = std::path::PathBuf::from(&copy.path);
        let system = Arc::new(Scripted {
            system: PickerSystem::Phone,
            picked: Ok(PickedMedia {
                files: vec![copy],
                failed: 0,
            }),
            chosen: vec![PickingKind::Image],
            recent: Ok(RecentMedia {
                access: PhotoAccess::Limited,
                items: vec![RecentAsset {
                    id: "library-id".into(),
                    video: false,
                    duration_ms: None,
                    thumbnail: "data:image/jpeg;base64,/9j/".into(),
                }],
            }),
            ..Scripted::default()
        });
        let (core, told) = core_over(system.clone());
        assert!(share_capability(&core).share, "a phone");

        // The picker is asked for one at least; what it chose is told, and its copy is the page's by a handle.
        let PickOutcome::Picked { files, failed } = pick_media(&core, 0).await.expect("picked")
        else {
            panic!("picked");
        };
        assert_eq!((files.len(), failed), (1, 0));
        assert_eq!(*told.lock().expect("told"), ["chosen [Image]"]);
        assert_eq!(
            core.picked_files().path(&files[0].handle),
            Some(copied.clone())
        );
        assert!(release_picked_media(&core, files[0].handle.clone()));
        assert!(!copied.exists(), "released: the copy is deleted");
        assert!(
            !release_picked_media(&core, files[0].handle.clone()),
            "once"
        );

        // The strip names its photos by tokens; a token takes the library's own id.
        let RecentOutcome::Recent { access, items } = recent_media(&core).await.expect("listed")
        else {
            panic!("listed");
        };
        assert!(access == PhotoAccess::Limited);
        assert!(!items[0].token.contains("library-id"));
        let taken = pick_recent_media(&core, items[0].token.clone()).await;
        assert!(matches!(taken, Ok(PickOutcome::Picked { .. })));
        let forged = pick_recent_media(&core, "library-id".to_owned()).await;
        assert!(forged.expect("an answer") == PickOutcome::Failed);
        assert_eq!(
            system.asked(),
            ["pick 1", "recent 20", "take library-id"],
            "a token the back end did not give never reaches the library"
        );
    }

    #[tokio::test]
    async fn what_another_app_shared_waits_for_the_page_once_and_the_page_is_told() {
        let (core, told) = core_over(Arc::new(Scripted::default()));
        assert!(take_incoming_share(&core).is_none());
        core.share_received(Incoming {
            text: Some("look".into()),
            files: vec![video("/tmp/picked/B/IMG_0002.mov")],
            failed: 1,
        });
        assert_eq!(*told.lock().expect("told"), ["share received"]);
        let shared = take_incoming_share(&core).expect("a share");
        assert_eq!(shared.text.as_deref(), Some("look"));
        assert_eq!(shared.failed, 1);
        // Its file is the picker's: a draft takes it by its handle.
        assert_eq!(
            core.picked_files().path(&shared.files[0].handle),
            Some("/tmp/picked/B/IMG_0002.mov".into())
        );
        assert!(take_incoming_share(&core).is_none(), "once");
    }

    /// A picker's copy, in a folder of its own as the picker makes it.
    fn copy_in(root: &std::path::Path, folder: &str, name: &str, bytes: &[u8]) -> Picked {
        let folder = root.join(folder);
        std::fs::create_dir_all(&folder).unwrap();
        let path = folder.join(name);
        std::fs::write(&path, bytes).unwrap();
        Picked {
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
        assert!(photo_from(Err(PickerError::Unsupported)) == PhotoPick::Unsupported);
        assert!(photo_from(Err(PickerError::Native)) == PhotoPick::Failed);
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
        assert_eq!(shared(Err(PickerError::NoTarget)), ShareOutcome::NoTarget);
        assert_eq!(
            shared(Err(PickerError::Unsupported)),
            ShareOutcome::Unsupported
        );
        assert_eq!(shared(Err(PickerError::Native)), ShareOutcome::Failed);
    }

    #[test]
    fn phones_have_the_sheet_and_the_picker_and_computers_the_open_panel() {
        assert_eq!(
            capability_of(PickerSystem::Phone),
            ShareCapability {
                share: true,
                pick_media: true,
                choose_files: false,
                pick_photo: false,
            },
            "a phone's profile photo comes from the web view's file field, as before"
        );
        assert_eq!(
            capability_of(PickerSystem::Mac {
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
            capability_of(PickerSystem::Mac {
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
            capability_of(PickerSystem::OtherComputer),
            ShareCapability {
                share: false,
                pick_media: false,
                choose_files: true,
                pick_photo: false,
            },
            "Windows and Linux keep the open panel"
        );
    }

    #[test]
    fn what_the_picker_answered_reaches_the_page_by_handles() {
        let files = PickedFiles::default();
        let media = PickedMedia {
            files: vec![
                Picked {
                    path: "/tmp/picked/A/IMG_0001.jpeg".into(),
                    file_name: "IMG_0001.jpeg".into(),
                    media_type: "image/jpeg".into(),
                    byte_count: 2_400_000,
                },
                Picked {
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
            pick_outcome(Err(PickerError::Unsupported), &files),
            PickOutcome::Unsupported
        );
        assert_eq!(
            pick_outcome(Err(PickerError::Native), &files),
            PickOutcome::Failed
        );
    }

    #[tokio::test]
    async fn a_desktop_system_shares_nothing_and_picks_nothing() {
        let request = ShareRequest {
            text: Some("npub1".into()),
            leases: vec![],
            title: String::new(),
        };
        assert_eq!(
            share_via(&NoPicker, None, request).await,
            ShareOutcome::Unsupported
        );
        let empty = ShareRequest {
            text: None,
            leases: vec![],
            title: String::new(),
        };
        assert_eq!(
            share_via(&NoPicker, None, empty).await,
            ShareOutcome::Unsupported
        );
    }

    #[tokio::test]
    async fn a_computer_has_no_photo_library_and_takes_no_token() {
        let offers = RecentOffers::default();
        assert!(
            recent_via(&NoPicker, &offers).await == RecentOutcome::Unsupported,
            "a computer shows no strip"
        );
        let picked = PickedFiles::default();
        assert!(
            pick_recent_via(&NoPicker, &offers, &picked, "recent-1").await == PickOutcome::Failed,
            "a token the back end did not give never reaches the library"
        );
        let items = offers.offer(vec![RecentAsset {
            id: "library-id".into(),
            video: false,
            duration_ms: None,
            thumbnail: "data:image/jpeg;base64,/9j/".into(),
        }]);
        assert!(
            pick_recent_via(&NoPicker, &offers, &picked, &items[0].token).await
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
        assert_eq!(saved(Err(PickerError::Denied)), SaveToPhotosOutcome::Denied);
        assert_eq!(
            saved(Err(PickerError::Unsupported)),
            SaveToPhotosOutcome::Unsupported
        );
        assert_eq!(saved(Err(PickerError::Native)), SaveToPhotosOutcome::Failed);
        assert_eq!(
            shared(Err(PickerError::Denied)),
            ShareOutcome::Failed,
            "the sheet is never refused"
        );
    }

    #[tokio::test]
    async fn only_a_lent_picture_or_film_goes_to_the_photo_library() {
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
            save_via(&NoPicker, Some(&handoffs), "photo").await,
            SaveToPhotosOutcome::Unsupported
        );
        assert_eq!(
            save_via(&NoPicker, Some(&handoffs), "forged").await,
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
        let handoffs = Handoffs::default();
        handoffs.lend(handoff("one", "/handoffs/one/Report.pdf"));
        let request = |leases: &[&str]| ShareRequest {
            text: Some("look".into()),
            leases: leases.iter().map(|lease| (*lease).to_owned()).collect(),
            title: String::new(),
        };
        assert_eq!(
            share_via(&NoPicker, Some(&handoffs), request(&["/etc/passwd"])).await,
            ShareOutcome::NotLent,
            "refused before the sheet, which would say unsupported here"
        );
        assert_eq!(
            share_via(&NoPicker, None, request(&["one"])).await,
            ShareOutcome::NotLent
        );
        assert_eq!(
            share_via(&NoPicker, Some(&handoffs), request(&["one"])).await,
            ShareOutcome::Unsupported,
            "a lent copy goes on to the sheet, which a desktop system has not"
        );
    }
}
