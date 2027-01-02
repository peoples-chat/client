// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-mac/whitenoise-mac/Views/ComposerViews.swift (PendingMediaDraftStrip: what is
// staged, the refused files beside it, the upload states), whitenoise-ios/whitenoise-ios/Conversation/MediaComposerViews.swift
// (PhotoLibraryPickerView: one at a time, in the order picked; the first error beside the rest), ConversationView.swift
// (appendMediaDraft, addFileAttachments: new sound replaces the earlier sound and the text) and MessageMediaAttachment.swift
// (MediaDraftProcessor.draftsKept)
//! The files a composer adds to its draft: what is taken before a file is read (`media/write/admission.rs`), the tiles of
//! those on their way in and how far each is, what was refused, and new sound in place of the earlier sound and the text.
//! The page reads a file only once it was taken, and brings it by its tile (`stage`).

use std::time::Duration;

use serde::Serialize;
use specta::Type;

use super::{Composer, Drafts, Inner};
use crate::{
    conversation::SelectedMessageDraftAttachment,
    ipc::redact,
    media::write::{
        DraftAttachmentRequest, DraftAttachmentStaging,
        admission::{AttachmentCandidate, RejectionReason, admit},
        kinds::MediaAttachmentKind,
        prepare::AttachmentSource,
        quality::MediaQuality,
    },
    subscriptions::OpenError,
};

/// How often the copy of a file on its way in is asked how far it is, as White Noise's progress store does.
pub const PROGRESS_EVERY: Duration = Duration::from_millis(250);

/// A file on its way into the draft, or one the Mac's picker is still copying (#1078).
#[derive(Clone, PartialEq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct StagingTile {
    pub id: String,
    /// None for a pasted picture, and while the picker copies it.
    pub name: Option<String>,
    pub kind: MediaAttachmentKind,
    /// 0 to 1, once known.
    pub progress: Option<f64>,
    /// The picker is still copying it: it has no name yet.
    pub copying: bool,
}
redact!(StagingTile);

/// A file that was refused. It stays until it is dismissed, files are added again, or the message is sent.
#[derive(Clone, PartialEq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct AttachmentRejection {
    pub id: String,
    /// None for a pasted picture.
    pub name: Option<String>,
    pub kind: MediaAttachmentKind,
    pub reason: RejectionReason,
}
redact!(AttachmentRejection);

/// A tile as the composer keeps it.
#[derive(Clone)]
pub(super) struct Tile {
    pub(super) shown: StagingTile,
    /// What it may take of the message's bound.
    cost: u64,
    /// Taken out before its file came: it is not added.
    withdrawn: bool,
    media_type: String,
}

/// A new name: 32 hexadecimal digits.
pub(super) fn new_id() -> String {
    hex::encode(random_bytes())
}

fn random_bytes() -> [u8; 16] {
    let mut bytes = [0u8; 16];
    getrandom::fill(&mut bytes).expect("the system's randomness");
    bytes
}

/// An attachment's name in the draft, and a forward's client token: a random UUID, as White Noise makes them.
pub(crate) fn new_uuid() -> String {
    let mut bytes = random_bytes();
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    let digits = hex::encode(bytes);
    format!(
        "{}-{}-{}-{}-{}",
        &digits[..8],
        &digits[8..12],
        &digits[12..16],
        &digits[16..20],
        &digits[20..]
    )
}

pub(super) fn is_audio(attachment: &SelectedMessageDraftAttachment) -> bool {
    MediaAttachmentKind::of_source(Some(&attachment.media_type), Some(&attachment.file_name))
        == MediaAttachmentKind::Audio
}

impl Inner {
    /// How many more the message can take, at least one: what the photo picker is opened for.
    pub(super) fn room(&self, most: u32) -> u32 {
        let taken = self.attachments.len() + self.staging.len();
        most.saturating_sub(u32::try_from(taken).unwrap_or(u32::MAX))
            .max(1)
    }

    fn rejection(
        name: Option<String>,
        kind: MediaAttachmentKind,
        reason: RejectionReason,
    ) -> AttachmentRejection {
        AttachmentRejection {
            id: new_id(),
            name,
            kind,
            reason,
        }
    }

    fn tile_mut(&mut self, id: &str) -> Option<&mut Tile> {
        self.staging.iter_mut().find(|tile| tile.shown.id == id)
    }
}

impl<D: Drafts> Composer<D> {
    /// Tiles for what the Mac's picker is still copying (#1078), shown as soon as it closes; a video's copy can take a
    /// while. `add` takes their place when the files come, or `remove` takes them away. Answers their ids, in this order.
    pub fn reserve(&self, kinds: &[MediaAttachmentKind]) -> Vec<String> {
        let mut inner = self.lock();
        let ids: Vec<String> = kinds.iter().map(|_| new_id()).collect();
        for (id, kind) in ids.iter().zip(kinds) {
            inner.staging.push(Tile {
                shown: StagingTile {
                    id: id.clone(),
                    name: None,
                    kind: *kind,
                    progress: None,
                    copying: true,
                },
                cost: 0,
                withdrawn: false,
                media_type: String::new(),
            });
        }
        self.publish(&inner);
        ids
    }

    /// Takes files in this order: each answer is the tile the page brings its file by (`stage`), or none when it was not
    /// taken. What does not fit is refused at once, the refusals of earlier files go, and new sound takes the place of the
    /// text. `inline`: the files come as bytes from the web view. `replacing`: the tiles `reserve` gave them, in the same
    /// order; a file whose tile was taken out meanwhile is not taken.
    pub fn add(
        &self,
        candidates: &[AttachmentCandidate],
        inline: bool,
        replacing: &[String],
    ) -> Vec<Option<String>> {
        let limits = self.drafts.limits();
        let mut inner = self.lock();
        let reserved = |inner: &Inner, id: &str| {
            inner
                .staging
                .iter()
                .any(|tile| tile.shown.copying && tile.shown.id == id)
        };
        let wanted: Vec<bool> = (0..candidates.len())
            .map(|index| replacing.get(index).is_none_or(|id| reserved(&inner, id)))
            .collect();
        inner
            .staging
            .retain(|tile| !(tile.shown.copying && replacing.contains(&tile.shown.id)));
        let taken: Vec<&AttachmentCandidate> = candidates
            .iter()
            .zip(&wanted)
            .filter_map(|(candidate, wanted)| wanted.then_some(candidate))
            .collect();
        let mut answers = vec![None; candidates.len()];
        if taken.is_empty() {
            self.publish(&inner);
            return answers;
        }
        // New sound is measured beside what stays: not the sound it replaces.
        let adding_audio = taken.iter().any(|candidate| {
            candidate.name.is_some() && candidate.kind() == MediaAttachmentKind::Audio
        });
        let adding: Vec<u64> = inner
            .staging
            .iter()
            .filter(|tile| !adding_audio || tile.shown.kind != MediaAttachmentKind::Audio)
            .map(|tile| tile.cost)
            .collect();
        let existing: Vec<u64> = inner
            .attachments
            .iter()
            .filter(|attachment| !adding_audio || !is_audio(attachment))
            .map(|attachment| u64::from(attachment.plaintext_size))
            .collect();
        let owned: Vec<AttachmentCandidate> =
            taken.iter().map(|candidate| (*candidate).clone()).collect();
        let admitted = admit(&owned, &limits, &existing, &adding, inline);
        let mut rejections = Vec::new();
        let mut sound = false;
        let places = wanted
            .iter()
            .enumerate()
            .filter_map(|(index, wanted)| wanted.then_some(index));
        for ((place, candidate), answer) in places.zip(owned).zip(admitted) {
            let kind = if candidate.name.is_none() {
                MediaAttachmentKind::Image
            } else {
                candidate.kind()
            };
            match answer {
                Err(reason) => rejections.push(Inner::rejection(candidate.name, kind, reason)),
                Ok(cost) => {
                    let id = new_id();
                    sound |= kind == MediaAttachmentKind::Audio;
                    inner.staging.push(Tile {
                        shown: StagingTile {
                            id: id.clone(),
                            name: candidate.name.clone(),
                            kind,
                            progress: None,
                            copying: false,
                        },
                        cost,
                        withdrawn: false,
                        media_type: candidate.media_type.clone(),
                    });
                    answers[place] = Some(id);
                }
            }
        }
        inner.rejections = rejections;
        if sound && !inner.shown.text.is_empty() {
            // Sound goes alone: the text goes, as for a voice note.
            inner.shown = Default::default();
            inner.text_revision += 1;
            self.edited(&mut inner);
        } else {
            self.publish(&inner);
        }
        answers
    }

    /// Adds the file of tile `id`, which `add` took, to the draft after what it has. Sound takes the place of the earlier
    /// sound and of the text first. What is refused stays beside the others; a tile taken out meanwhile adds nothing.
    pub async fn stage(&self, id: &str, source: AttachmentSource, quality: MediaQuality) {
        let tile = {
            let inner = self.lock();
            inner
                .staging
                .iter()
                .find(|tile| tile.shown.id == id && !tile.shown.copying)
                .cloned()
        };
        let Some(tile) = tile else {
            return;
        };
        let (lease, current) = match self.begin_change().await {
            Ok(change) => change,
            Err(error) => {
                self.settle(&tile, Err(error));
                return;
            }
        };
        let outcome = async {
            if self.withdrawn(&tile.shown.id) {
                return Ok(DraftAttachmentStaging::Cancelled);
            }
            let draft = if tile.shown.kind == MediaAttachmentKind::Audio {
                self.cleared_for_audio(current).await?
            } else {
                current
            };
            let request = DraftAttachmentRequest {
                attachment_id: new_uuid(),
                source,
                file_name: tile.shown.name.clone(),
                media_type: Some(tile.media_type.clone()).filter(|value| !value.is_empty()),
                quality,
                voice: false,
                duration_seconds: None,
                waveform_samples: Vec::new(),
            };
            self.follow_progress(&tile.shown.id);
            self.drafts
                .stage(draft.revision, request, tile.shown.id.clone())
                .await
        }
        .await;
        self.settle(&tile, outcome);
        self.end_change(lease).await;
    }

    /// The tile goes as its file comes into the draft, in the same change of what is shown, or with what refused it.
    fn settle(&self, tile: &Tile, outcome: Result<DraftAttachmentStaging, OpenError>) {
        let mut inner = self.lock();
        inner
            .staging
            .retain(|other| other.shown.id != tile.shown.id);
        let reason = match outcome {
            Ok(DraftAttachmentStaging::Staged { draft }) => {
                inner.adopt(&draft);
                None
            }
            Ok(DraftAttachmentStaging::Cancelled) => None,
            Ok(DraftAttachmentStaging::Refused { refusal }) => {
                Some(RejectionReason::Refused { refusal })
            }
            Err(error) => Some(RejectionReason::Failed { error }),
        };
        if let Some(reason) = reason {
            let rejection = Inner::rejection(tile.shown.name.clone(), tile.shown.kind, reason);
            inner.rejections.push(rejection);
        }
        self.publish(&inner);
    }

    fn withdrawn(&self, id: &str) -> bool {
        self.lock()
            .staging
            .iter()
            .find(|tile| tile.shown.id == id)
            .is_none_or(|tile| tile.withdrawn)
    }

    /// Before sound goes into the draft: the earlier sound and the text leave it, as White Noise's `appendMediaDraft` has
    /// it.
    pub(super) async fn cleared_for_audio(
        &self,
        current: crate::conversation::SelectedMessageDraft,
    ) -> Result<crate::conversation::SelectedMessageDraft, OpenError> {
        let Some(draft) = &current.draft else {
            return Ok(current);
        };
        let sounds: Vec<String> = draft
            .media_attachments
            .iter()
            .filter(|attachment| is_audio(attachment))
            .map(|attachment| attachment.id.clone())
            .collect();
        if sounds.is_empty() && draft.content.is_empty() {
            return Ok(current);
        }
        let reply_to = draft.reply_to_message_id_hex.clone();
        let cleared = self
            .drafts
            .remove(current.revision, String::new(), reply_to, sounds)
            .await?;
        let mut inner = self.lock();
        inner.adopt(&cleared);
        self.publish(&inner);
        Ok(cleared)
    }

    /// Asks how far the copy of tile `id` is until the tile is gone.
    fn follow_progress(&self, id: &str) {
        let id = id.to_owned();
        self.spawn(move |this| async move {
            let mut last = None;
            loop {
                tokio::time::sleep(PROGRESS_EVERY).await;
                if this.lock().tile_mut(&id).is_none() {
                    return;
                }
                let fraction = this
                    .drafts
                    .progress(id.clone())
                    .await
                    .and_then(|progress| progress.fraction);
                if fraction.is_none() || fraction == last {
                    continue;
                }
                last = fraction;
                let mut inner = this.lock();
                let Some(tile) = inner.tile_mut(&id) else {
                    return;
                };
                tile.shown.progress = fraction;
                this.publish(&inner);
            }
        });
    }

    /// Takes an attachment out of the draft. One still on its way in is cancelled, and a tile of the picker goes.
    pub async fn remove_attachment(&self, id: &str) -> Result<(), OpenError> {
        let on_its_way = {
            let mut inner = self.lock();
            let copying = inner
                .staging
                .iter()
                .any(|tile| tile.shown.id == id && tile.shown.copying);
            if copying {
                inner.staging.retain(|tile| tile.shown.id != id);
                self.publish(&inner);
                return Ok(());
            }
            match inner.tile_mut(id) {
                Some(tile) => {
                    tile.withdrawn = true;
                    true
                }
                None => false,
            }
        };
        if on_its_way {
            self.drafts.cancel(id.to_owned()).await;
            return Ok(());
        }
        let (lease, current) = self.begin_change().await?;
        let removed = async {
            let Some(draft) = &current.draft else {
                return Ok(());
            };
            self.drafts
                .remove(
                    current.revision,
                    draft.content.clone(),
                    draft.reply_to_message_id_hex.clone(),
                    vec![id.to_owned()],
                )
                .await
                .map(drop)
        }
        .await;
        self.end_change(lease).await;
        removed
    }

    /// A refusal the user has read.
    pub fn dismiss(&self, id: &str) {
        let mut inner = self.lock();
        inner.rejections.retain(|rejection| rejection.id != id);
        self.publish(&inner);
    }
}
