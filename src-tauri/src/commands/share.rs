// SPDX-License-Identifier: AGPL-3.0-only
// Translated from whitenoise-ios/whitenoise-ios/Core/ActivityShareSheet.swift, whitenoise-android's share/OutboundShare.kt
// (presentOutboundShareFailure: no target, or sharing did not open) and whitenoise-ios/whitenoise-ios/Components/
// WNPhotoSourcePicker.swift
//! The share sheet and the photo picker. See plugins/share/README.md.

use serde::{Deserialize, Serialize};
use specta::Type;
use tauri::{AppHandle, Runtime, State};
use tauri_plugin_share::{Error, ShareExt};

use crate::error::CommandError;
use crate::plugins::share::{
    IncomingShare, IncomingShares,PickedFiles, PickedMediaFile, ShareRequest, outbound};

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

/// Opens the share sheet with text, files, or both, and answers when it is gone. The files must stay until then.
#[tauri::command]
#[specta::specta]
pub async fn share_out(request: ShareRequest, app: AppHandle) -> ShareOutcome {
    share_via(&app, request).await
}

async fn share_via<R: Runtime>(app: &AppHandle<R>, request: ShareRequest) -> ShareOutcome {
    let Some(outbound) = outbound(request) else {
        return ShareOutcome::Unsupported;
    };
    shared(app.share().share(outbound).await)
}

fn shared(answer: Result<bool, Error>) -> ShareOutcome {
    match answer {
        Ok(completed) => ShareOutcome::Shared { completed },
        Err(Error::NoTarget) => ShareOutcome::NoTarget,
        Err(Error::Unsupported) => ShareOutcome::Unsupported,
        Err(Error::Native) => ShareOutcome::Failed,
    }
}

/// The system's picker of photos and videos, for at most `limit` (at least one). Each is copied into the app; release it
/// with `releasePickedMedia` once it is in a draft or not wanted.
#[tauri::command]
#[specta::specta]
pub async fn pick_media(limit: u32, app: AppHandle, picked: State<'_, PickedFiles>) -> Result<PickOutcome, CommandError> {
    Ok(match app.share().pick_media(limit.max(1)).await {
        Ok(media) => PickOutcome::Picked {
            files: picked.keep(media.files),
            failed: media.failed,
        },
        Err(Error::Unsupported) => PickOutcome::Unsupported,
        Err(_) => PickOutcome::Failed,
    })
}

/// Deletes a picked copy. False when it is none the picker gave, or was released already.
#[tauri::command]
#[specta::specta]
pub fn release_picked_media(path: String, picked: State<'_, PickedFiles>) -> bool {
    picked.release(&path)
}

/// What another app shared and waits, once (Android). `shareReceived` says there is one. Its files are released as the
/// picker's are.
#[tauri::command]
#[specta::specta]
pub fn take_incoming_share(incoming: State<'_, IncomingShares>) -> Option<IncomingShare> {
    incoming.take()
}

area_commands!($ share [share_capability, share_out, pick_media, release_picked_media, take_incoming_share]);

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn what_the_system_answered_is_told_as_it_was() {
        assert_eq!(
            shared(Ok(false)),
            ShareOutcome::Shared { completed: false }
        );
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
            files: vec![],
            title: String::new(),
        };
        assert_eq!(
            share_via(app.handle(), request).await,
            ShareOutcome::Unsupported
        );
        let empty = ShareRequest {
            text: None,
            files: vec![],
            title: String::new(),
        };
        assert_eq!(
            share_via(app.handle(), empty).await,
            ShareOutcome::Unsupported
        );
    }
}
