// SPDX-License-Identifier: AGPL-3.0-only
// Translated from whitenoise-ios/whitenoise-ios/Conversation/MediaFileUpload.swift (MediaFileUploadRunner,
// MediaUploadProgressStore, MediaFileUploadErrorMapping)
//! An account's transfers into drafts and to media servers, by the name the front end gave each, and the uploads that wait
//! for their send. What an upload answers stays here: its references hold the keys of the attachments.

use std::{
    collections::{HashMap, VecDeque},
    sync::{
        Arc, Mutex, MutexGuard, PoisonError,
        atomic::{AtomicBool, Ordering},
    },
};

use marmot_app::{MediaAttachmentReference, MediaFileTransferControl};
use serde::Serialize;
use specta::Type;

use super::limits;
use crate::{error::CommandError, ipc::redact, scope::AccountScope};

/// Uploads kept for their send. An older one has to be uploaded again.
const KEPT: usize = 32;

/// How far a transfer is.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct TransferProgress {
    /// Only grows. A copy counts the bytes copied; an upload counts copying, encrypting and sending, each over the whole file.
    #[specta(type = u32)]
    pub processed_bytes: u64,
    /// 0 to 1. Null for an upload of more than one attachment: MDK counts only the furthest one.
    pub fraction: Option<f64>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Phase {
    /// Into a draft.
    Copy,
    /// To the media servers.
    Upload,
}

struct Transfer {
    control: Arc<MediaFileTransferControl>,
    /// Set only when the app asked for the cancel: from MDK v0.22.0 the control also says cancelled after MDK stopped a
    /// transfer that failed, such as one a media server refused.
    asked_to_cancel: Arc<AtomicBool>,
    phase: Phase,
    byte_counts: Vec<u64>,
    /// A video the phone encodes before it is copied (#1085): how far its encode is, 0 to 1.
    encoded: Option<f64>,
}

struct Kept {
    group_id_hex: String,
    references: Vec<MediaAttachmentReference>,
}

#[derive(Default)]
struct State {
    ended: bool,
    bound: bool,
    transfers: HashMap<String, Transfer>,
    last: u64,
    kept: VecDeque<(u64, Kept)>,
}

#[derive(Clone, Default)]
pub(crate) struct Uploads(Arc<Mutex<State>>);
redact!(Uploads);

impl Uploads {
    fn state(&self) -> MutexGuard<'_, State> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }

    pub(crate) fn progress(&self, transfer_id: &str) -> Option<TransferProgress> {
        let state = self.state();
        let transfer = state.transfers.get(transfer_id)?;
        let processed_bytes = transfer.control.processed_bytes();
        let fraction = match (transfer.phase, transfer.byte_counts.as_slice()) {
            (Phase::Upload, counts) => limits::upload_fraction(processed_bytes, counts),
            (Phase::Copy, [count]) => limits::copy_fraction(processed_bytes, *count),
            (Phase::Copy, _) => None,
        };
        let fraction = match transfer.encoded {
            Some(encoded) => Some(limits::encode_then_copy_fraction(encoded, fraction)),
            None => fraction,
        };
        Some(TransferProgress {
            processed_bytes,
            fraction,
        })
    }

    /// Cancels a transfer. One that is not under way is no error.
    pub(crate) fn cancel(&self, transfer_id: &str) {
        if let Some(transfer) = self.state().transfers.get(transfer_id) {
            transfer.asked_to_cancel.store(true, Ordering::SeqCst);
            transfer.control.cancel();
        }
    }

    /// The transfer is under way until what is answered is dropped. A name in use is refused.
    pub(crate) fn start(
        &self,
        transfer_id: String,
        phase: Phase,
        byte_counts: Vec<u64>,
    ) -> Result<Transferring, CommandError> {
        let mut state = self.state();
        if transfer_id.is_empty() || state.transfers.contains_key(&transfer_id) {
            return Err(CommandError::Runtime {
                details: "a transfer needs a name of its own".to_owned(),
            });
        }
        let control = Arc::new(MediaFileTransferControl::default());
        let asked_to_cancel = Arc::new(AtomicBool::new(state.ended));
        if state.ended {
            control.cancel();
        }
        state.transfers.insert(
            transfer_id.clone(),
            Transfer {
                control: control.clone(),
                asked_to_cancel: asked_to_cancel.clone(),
                phase,
                byte_counts,
                encoded: None,
            },
        );
        Ok(Transferring {
            uploads: self.clone(),
            transfer_id,
            control,
            asked_to_cancel,
        })
    }

    /// Keeps an upload's references for its send, and answers with their number.
    pub(crate) fn keep(
        &self,
        group_id_hex: String,
        references: Vec<MediaAttachmentReference>,
    ) -> u64 {
        let mut state = self.state();
        state.last += 1;
        let id = state.last;
        if state.ended {
            return id;
        }
        if state.kept.len() == KEPT {
            state.kept.pop_front();
        }
        state.kept.push_back((
            id,
            Kept {
                group_id_hex,
                references,
            },
        ));
        id
    }

    /// The references of an upload for this chat. None when it is not known, or of another chat.
    pub(crate) fn references(
        &self,
        upload_id: u64,
        group_id_hex: &str,
    ) -> Option<Vec<MediaAttachmentReference>> {
        let state = self.state();
        let (_, kept) = state.kept.iter().find(|(id, _)| *id == upload_id)?;
        (kept.group_id_hex == group_id_hex).then(|| kept.references.clone())
    }

    /// Forgets an upload that was sent or will not be.
    pub(crate) fn forget(&self, upload_id: u64) {
        self.state().kept.retain(|(id, _)| *id != upload_id);
    }

    /// The scope's end cancels the transfers and forgets the uploads.
    pub(crate) fn bind(&self, scope: &AccountScope) {
        if std::mem::replace(&mut self.state().bound, true) {
            return;
        }
        let uploads = self.clone();
        scope.add_cancellation(move || uploads.end());
    }

    fn end(&self) {
        let mut state = self.state();
        state.ended = true;
        for transfer in state.transfers.values() {
            transfer.asked_to_cancel.store(true, Ordering::SeqCst);
            transfer.control.cancel();
        }
        state.kept.clear();
    }

    #[cfg(test)]
    pub(crate) fn kept_count(&self) -> usize {
        self.state().kept.len()
    }
}

/// A transfer under way.
pub(crate) struct Transferring {
    uploads: Uploads,
    transfer_id: String,
    control: Arc<MediaFileTransferControl>,
    asked_to_cancel: Arc<AtomicBool>,
}

impl Transferring {
    pub(crate) fn control(&self) -> Arc<MediaFileTransferControl> {
        self.control.clone()
    }

    /// The sizes, once they are known.
    pub(crate) fn set_byte_counts(&self, byte_counts: Vec<u64>) {
        if let Some(transfer) = self.uploads.state().transfers.get_mut(&self.transfer_id) {
            transfer.byte_counts = byte_counts;
        }
    }

    /// What hears how far a video's encode is: from then on the transfer's fraction counts the encode first, then the
    /// copy. It only grows.
    pub(crate) fn encode_reporter(&self) -> super::shrink::Reporter {
        let (uploads, transfer_id) = (self.uploads.clone(), self.transfer_id.clone());
        std::sync::Arc::new(move |fraction: f64| {
            if let Some(transfer) = uploads.state().transfers.get_mut(&transfer_id) {
                let fraction = fraction.clamp(0.0, 1.0);
                transfer.encoded = Some(transfer.encoded.map_or(fraction, |was| was.max(fraction)));
            }
        })
    }

    /// The video went as it was: the fraction counts the copy alone again.
    pub(crate) fn clear_encode(&self) {
        if let Some(transfer) = self.uploads.state().transfers.get_mut(&self.transfer_id) {
            transfer.encoded = None;
        }
    }

    /// MDK has no error of its own for a cancelled transfer. Its control tells, but from v0.22.0 it is also set when MDK
    /// stopped a transfer that failed: only a cancel the app asked for (the person, or the account closing) counts.
    pub(crate) fn was_cancelled(&self) -> bool {
        self.asked_to_cancel.load(Ordering::SeqCst)
    }
}

impl Drop for Transferring {
    fn drop(&mut self) {
        self.uploads.state().transfers.remove(&self.transfer_id);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn reference(name: &str) -> MediaAttachmentReference {
        serde_json::from_value(serde_json::json!({
            "locators": [],
            "ciphertext_sha256": "00",
            "plaintext_sha256": "11",
            "nonce_hex": "22",
            "file_name": name,
            "media_type": "image/jpeg",
            "version": "mip04-v2",
            "source_epoch": 1,
            "dim": null,
            "thumbhash": null,
        }))
        .expect("a reference")
    }

    #[test]
    fn a_transfer_has_a_name_of_its_own_while_it_runs() {
        let uploads = Uploads::default();
        let first = uploads
            .start("t".to_owned(), Phase::Copy, vec![100])
            .expect("started");
        assert!(uploads.start("t".to_owned(), Phase::Copy, vec![1]).is_err());
        assert!(uploads.start(String::new(), Phase::Copy, vec![1]).is_err());
        assert_eq!(
            uploads.progress("t"),
            Some(TransferProgress {
                processed_bytes: 0,
                fraction: Some(0.0)
            })
        );
        uploads.cancel("t");
        assert!(first.was_cancelled());
        drop(first);
        assert_eq!(uploads.progress("t"), None);
        uploads.cancel("t");
        assert!(
            uploads
                .start("t".to_owned(), Phase::Upload, vec![1, 2])
                .is_ok()
        );
    }

    #[test]
    fn a_video_s_encode_shows_on_its_copy_s_ring() {
        let uploads = Uploads::default();
        let copy = uploads
            .start("v".to_owned(), Phase::Copy, Vec::new())
            .expect("started");
        assert_eq!(uploads.progress("v").and_then(|p| p.fraction), None);
        let report = copy.encode_reporter();
        report(0.5);
        let half = uploads
            .progress("v")
            .and_then(|p| p.fraction)
            .expect("a fraction");
        assert!((half - 0.45).abs() < 1e-9, "{half}");
        report(0.2);
        let still = uploads
            .progress("v")
            .and_then(|p| p.fraction)
            .expect("a fraction");
        assert!((still - 0.45).abs() < 1e-9, "it only grows: {still}");
        report(1.0);
        copy.set_byte_counts(vec![100]);
        let done = uploads
            .progress("v")
            .and_then(|p| p.fraction)
            .expect("a fraction");
        assert!((done - 0.9).abs() < 1e-9, "{done}");
        copy.clear_encode();
        assert_eq!(uploads.progress("v").and_then(|p| p.fraction), Some(0.0));
        drop(copy);
        report(0.7);
        assert_eq!(
            uploads.progress("v"),
            None,
            "a report after the end is dropped"
        );
    }

    #[test]
    fn an_upload_of_several_has_no_fraction() {
        let uploads = Uploads::default();
        let _one = uploads
            .start("one".to_owned(), Phase::Upload, vec![100])
            .expect("started");
        let _two = uploads
            .start("two".to_owned(), Phase::Upload, vec![100, 100])
            .expect("started");
        assert_eq!(uploads.progress("one").and_then(|p| p.fraction), Some(0.0));
        assert_eq!(uploads.progress("two").map(|p| p.fraction), Some(None));
    }

    #[test]
    fn uploads_are_kept_for_their_chat_and_the_oldest_go() {
        let uploads = Uploads::default();
        let id = uploads.keep("aa".to_owned(), vec![reference("a.jpg")]);
        assert_eq!(uploads.references(id, "aa").map(|refs| refs.len()), Some(1));
        assert_eq!(uploads.references(id, "bb"), None);
        for _ in 0..KEPT {
            uploads.keep("aa".to_owned(), Vec::new());
        }
        assert_eq!(uploads.references(id, "aa"), None);
        assert_eq!(uploads.kept_count(), KEPT);
        let last = uploads.keep("aa".to_owned(), Vec::new());
        uploads.forget(last);
        assert_eq!(uploads.references(last, "aa"), None);
    }

    #[test]
    fn the_end_cancels_and_forgets() {
        let uploads = Uploads::default();
        let running = uploads
            .start("t".to_owned(), Phase::Upload, vec![1])
            .expect("started");
        uploads.keep("aa".to_owned(), Vec::new());
        uploads.end();
        assert!(running.was_cancelled());
        assert_eq!(uploads.kept_count(), 0);
        let late = uploads
            .start("u".to_owned(), Phase::Copy, vec![1])
            .expect("started");
        assert!(
            late.was_cancelled(),
            "what starts after the end is cancelled at once"
        );
        let id = uploads.keep("aa".to_owned(), Vec::new());
        assert_eq!(uploads.references(id, "aa"), None);
    }
}
