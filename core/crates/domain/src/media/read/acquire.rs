// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Core/MarmotClient+Attachments.swift (asking for an attachment
// and waiting for it) and whitenoise-mac/whitenoise-mac/Features/Attachments/AttachmentViewModel.swift (needsRearmToDownload)
//! An attachment kept here, or downloaded first: what a page waits for before it shows, forwards or opens one. It asks
//! for the attachment as the user did, follows its download, and says why it is not there when it is not.

use std::future::Future;

use serde::{Deserialize, Serialize};
use specta::Type;

use super::{AttachmentLocalAsset, AttachmentTransferState, AttachmentTransferStatus};
use crate::{ipc::redact, subscriptions::OpenError};

/// More than this is never read.
pub const MAX_BYTES: u64 = 512 * 1024 * 1024;

/// Why an attachment that is not kept here is asked for.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum AttachmentDemand {
    /// It is on the screen.
    Automatic,
    /// An ordinary tap. It starts nothing again that failed, or was cancelled or removed.
    Explicit,
    /// The deliberate retry after a failure. It does.
    Retry,
}

/// What a page gets for an attachment.
#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum AttachmentAcquisition {
    /// It is kept here: its address takes `reference`. `wasLocal`: it was kept before it was asked for.
    Kept {
        reference: String,
        #[specta(type = u32)]
        byte_count: u64,
        was_local: bool,
    },
    /// It is not kept here, and was not asked for.
    NotKept,
    /// It is kept here, and larger than the preview shows.
    PreviewLimitExceeded {
        #[specta(type = u32)]
        byte_count: u64,
    },
    /// Larger than is ever read.
    TooLarge {
        #[specta(type = u32)]
        byte_count: u64,
    },
    /// It changed meanwhile: ask again.
    Stale,
    /// It cannot be had: the message is gone, it is paused, cancelled or removed.
    Unavailable,
    /// The device has no room. A retry asks for it again.
    StorageBlocked,
    /// This device has no key for it: it was sent before it joined, and no key came with the history.
    NoKey,
    /// The download failed, or gave up, for the network or the server. A retry may help.
    Failed,
}
redact!(AttachmentAcquisition);

impl AttachmentTransferState {
    /// Whether a download in this state can still become ready by itself.
    pub fn awaitable(self) -> bool {
        use AttachmentTransferState as State;
        matches!(
            self,
            State::Queued
                | State::Downloading
                | State::VerifyingCiphertext
                | State::Decrypting
                | State::VerifyingPlaintext
                | State::Ready
                | State::RetryScheduled
        )
    }

    /// Whether only a retry downloads it (White Noise's `needsRearmToDownload`). One without room is parked: a retry
    /// would throw away what it has.
    pub fn needs_retry(self) -> bool {
        use AttachmentTransferState as State;
        matches!(
            self,
            State::Failed
                | State::Cancelled
                | State::Removed
                | State::CleanedBySetting
                | State::RetryExhausted
                | State::PolicyBlocked
                | State::PreviouslyAcquiredUnavailable
                | State::CompletedUnretained
        )
    }
}

/// How the asking went.
pub enum Asked {
    /// An automatic ask: the download as it is now.
    Status(AttachmentTransferStatus),
    /// A tap or a retry: whether it could be asked for.
    Requested(bool),
}

/// The downloads of one attachment, as MDK has them.
pub trait Downloads: Send + Sync {
    type Follow: Follow;
    /// What is kept here of it.
    fn kept(&self) -> impl Future<Output = Result<AttachmentLocalAsset, OpenError>> + Send;
    fn ask(
        &self,
        demand: AttachmentDemand,
    ) -> impl Future<Output = Result<Asked, OpenError>> + Send;
    fn follow(&self) -> impl Future<Output = Result<Self::Follow, OpenError>> + Send;
}

/// A download followed: its state now, and at each change; none once it is no longer followed.
pub trait Follow: Send {
    fn next(
        &mut self,
    ) -> impl Future<Output = Result<Option<AttachmentTransferStatus>, OpenError>> + Send;
}

/// What a download's state says about waiting for it.
#[derive(Debug, PartialEq, Eq)]
pub enum Judged {
    Ready,
    /// It may still come.
    Waits,
    /// It will not come, for this reason.
    Ends(AttachmentAcquisition),
}

pub fn judged(status: &AttachmentTransferStatus) -> Judged {
    use AttachmentTransferState as State;
    match status.state {
        State::Ready => Judged::Ready,
        _ if status.key_unavailable => Judged::Ends(AttachmentAcquisition::NoKey),
        State::StorageBlocked => Judged::Ends(AttachmentAcquisition::StorageBlocked),
        State::Failed | State::RetryExhausted => Judged::Ends(AttachmentAcquisition::Failed),
        state if !state.awaitable() => Judged::Ends(AttachmentAcquisition::Unavailable),
        _ => Judged::Waits,
    }
}

fn checked(
    asset: AttachmentLocalAsset,
    preview_byte_limit: Option<u64>,
    was_local: bool,
) -> Option<AttachmentAcquisition> {
    let reference = asset.reference?;
    let byte_count = asset.byte_count;
    Some(if byte_count > MAX_BYTES {
        AttachmentAcquisition::TooLarge { byte_count }
    } else if preview_byte_limit.is_some_and(|limit| byte_count > limit) {
        AttachmentAcquisition::PreviewLimitExceeded { byte_count }
    } else {
        AttachmentAcquisition::Kept {
            reference,
            byte_count,
            was_local,
        }
    })
}

/// The attachment, downloaded first when it is not kept here and `demand` asks for it. Waiting ends when it is kept, or
/// when the download says it will not come; giving up waiting stops no download.
pub async fn acquire(
    downloads: &impl Downloads,
    demand: Option<AttachmentDemand>,
    preview_byte_limit: Option<u64>,
) -> Result<AttachmentAcquisition, OpenError> {
    if let Some(kept) = checked(downloads.kept().await?, preview_byte_limit, true) {
        return Ok(kept);
    }
    let Some(demand) = demand else {
        return Ok(AttachmentAcquisition::NotKept);
    };
    let awaitable = match downloads.ask(demand).await? {
        Asked::Status(status) if status.key_unavailable => {
            return Ok(AttachmentAcquisition::NoKey);
        }
        Asked::Status(status)
            if matches!(
                status.state,
                AttachmentTransferState::Failed | AttachmentTransferState::RetryExhausted
            ) =>
        {
            return Ok(AttachmentAcquisition::Failed);
        }
        Asked::Status(status) => status.state.awaitable(),
        Asked::Requested(requested) => requested,
    };
    if !awaitable {
        return Ok(AttachmentAcquisition::Unavailable);
    }
    let mut follow = downloads.follow().await?;
    loop {
        let Some(status) = follow.next().await? else {
            return Ok(AttachmentAcquisition::Unavailable);
        };
        match judged(&status) {
            Judged::Waits => {}
            Judged::Ready => break,
            Judged::Ends(end) => return Ok(end),
        }
    }
    drop(follow);
    Ok(checked(downloads.kept().await?, preview_byte_limit, false)
        .unwrap_or(AttachmentAcquisition::Stale))
}

#[cfg(test)]
#[path = "acquire_tests.rs"]
mod tests;
