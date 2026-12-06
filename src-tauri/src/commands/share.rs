// SPDX-License-Identifier: AGPL-3.0-only
// Translated from whitenoise-ios/whitenoise-ios/Core/ActivityShareSheet.swift, whitenoise-android's share/OutboundShare.kt
// (presentOutboundShareFailure: no target, or sharing did not open) and whitenoise-ios/whitenoise-ios/Components/
// WNPhotoSourcePicker.swift; save_to_photos from whitenoise-android's ui/conversation/media/MediaViewer.kt (the viewer's
// Save into the gallery) and MediaStoreSave.kt
//! The share sheet, the photo picker and the photo library. See plugins/share/README.md.

use serde::{Deserialize, Serialize};
use specta::Type;
use tauri::{AppHandle, Manager, Runtime, State};
use tauri_plugin_share::{Error, OutboundFile, ShareExt};

use crate::{
    error::CommandError,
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
}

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

/// What the system offers: a share sheet and a photo picker on phones, neither on a desktop system.
#[tauri::command]
#[specta::specta]
pub fn share_capability() -> ShareCapability {
    ShareCapability {
        share: cfg!(mobile),
        pick_media: cfg!(mobile),
        choose_files: cfg!(desktop),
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
/// with `releasePickedMedia` once it is in a draft or not wanted.
#[tauri::command]
#[specta::specta]
pub async fn pick_media(
    limit: u32,
    app: AppHandle,
    picked: State<'_, PickedFiles>,
) -> Result<PickOutcome, CommandError> {
    Ok(match app.share().pick_media(limit.max(1)).await {
        Ok(media) => PickOutcome::Picked {
            files: picked.keep(media.files),
            failed: media.failed,
        },
        Err(Error::Unsupported) => PickOutcome::Unsupported,
        Err(_) => PickOutcome::Failed,
    })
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

area_commands!($ share [share_capability, share_out, save_to_photos, pick_media, recent_media, pick_recent_media, release_picked_media, take_incoming_share]);

#[cfg(test)]
mod tests {
    use super::*;
    use crate::media::read::handoff::AttachmentHandoff;

    #[test]
    fn what_the_system_answered_is_told_as_it_was() {
        assert_eq!(shared(Ok(false)), ShareOutcome::Shared { completed: false });
        assert_eq!(shared(Ok(true)), ShareOutcome::Shared { completed: true });
        assert_eq!(shared(Err(Error::NoTarget)), ShareOutcome::NoTarget);
        assert_eq!(shared(Err(Error::Unsupported)), ShareOutcome::Unsupported);
        assert_eq!(shared(Err(Error::Native)), ShareOutcome::Failed);
    }

    #[test]
    fn a_desktop_system_has_no_share_sheet_or_photo_picker_but_its_open_panel() {
        assert_eq!(
            share_capability(),
            ShareCapability {
                share: false,
                pick_media: false,
                choose_files: true,
            }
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
