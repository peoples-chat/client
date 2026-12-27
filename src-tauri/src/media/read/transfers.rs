// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise's MDK v0.19.0: crates/marmot-uniffi/src/conversions/attachment_controls.rs, and the receive
// half of commands/attachment_controls.rs
//! Downloads of attachments: how far they are, and what can be done with them.

use std::sync::Arc;

use marmot_app as app;
use serde::{Deserialize, Serialize};
use specta::Type;

use crate::{
    ipc::redact,
    runtime::{RuntimeError, RuntimeErrorCode},
    subscriptions::{OpenError, Received, SubscriptionSource},
};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum AttachmentControl {
    /// Stops a download, also after a restart. What is kept here already stays.
    Cancel,
    /// Starts a download again that ended.
    Retry,
    /// Removes the bytes from this device.
    Remove,
}

impl From<AttachmentControl> for app::AttachmentControl {
    fn from(value: AttachmentControl) -> Self {
        match value {
            AttachmentControl::Cancel => Self::Cancel,
            AttachmentControl::Retry => Self::Retry,
            AttachmentControl::Remove => Self::Remove,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum AttachmentTransferState {
    /// The message is gone, hidden or expired, or the attachment is none.
    Unavailable,
    NotRequested,
    Queued,
    Downloading,
    VerifyingCiphertext,
    Decrypting,
    VerifyingPlaintext,
    /// It can be read here.
    Ready,
    RetryScheduled,
    Failed,
    Cancelled,
    /// Automatic downloads are not allowed now.
    Paused,
    Removed,
    PolicyBlocked,
    PreviouslyAcquiredUnavailable,
    CompletedUnretained,
    RetryExhausted,
    /// The device has no room. It goes on when there is, or with a retry.
    StorageBlocked,
    /// The setting "Keep media" removed it. It can be downloaded again.
    CleanedBySetting,
}

impl From<app::AttachmentTransferState> for AttachmentTransferState {
    fn from(value: app::AttachmentTransferState) -> Self {
        use app::AttachmentTransferState as Native;
        match value {
            Native::NotRequested => Self::NotRequested,
            Native::Queued => Self::Queued,
            Native::Downloading => Self::Downloading,
            Native::VerifyingCiphertext => Self::VerifyingCiphertext,
            Native::Decrypting => Self::Decrypting,
            Native::VerifyingPlaintext => Self::VerifyingPlaintext,
            Native::Ready => Self::Ready,
            Native::RetryScheduled => Self::RetryScheduled,
            Native::Failed => Self::Failed,
            Native::Cancelled => Self::Cancelled,
            Native::Paused => Self::Paused,
            Native::Removed => Self::Removed,
            Native::PolicyBlocked => Self::PolicyBlocked,
            Native::PreviouslyAcquiredUnavailable => Self::PreviouslyAcquiredUnavailable,
            Native::CompletedUnretained => Self::CompletedUnretained,
            Native::RetryExhausted => Self::RetryExhausted,
            Native::StorageBlocked => Self::StorageBlocked,
            Native::CleanedBySetting => Self::CleanedBySetting,
        }
    }
}

#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct AttachmentTransferStatus {
    /// For `controlAttachment`, also before the bytes are there.
    pub reference: Option<String>,
    pub state: AttachmentTransferState,
    /// Another one starts counting again.
    #[specta(type = u32)]
    pub attempt: u64,
    /// Encrypted bytes, as `total`.
    #[specta(type = u32)]
    pub received: u64,
    #[specta(type = Option<u32>)]
    pub total: Option<u64>,
    /// Unix seconds.
    #[specta(type = Option<u32>)]
    pub retry_at: Option<u64>,
    /// This device holds no key for it: it was sent in an epoch this device was not in, and no key for it came with the
    /// history from the account's other device. The download waits (`retryScheduled`) and then ends (`failed`); neither
    /// waiting nor a retry is likely to help.
    pub key_unavailable: bool,
}
redact!(AttachmentTransferStatus);

/// MDK v0.22.0 says no more than the state. It prepares the key before the first download, and puts a job off without
/// starting it while it has none (storage-sqlite `defer_attachment_preparation`); only a started download counts an
/// attempt (`progress_epoch`). So a job that waits or failed without ever having started had no key.
fn key_unavailable(state: app::AttachmentTransferState, attempt: u64) -> bool {
    use app::AttachmentTransferState as Native;
    matches!(state, Native::RetryScheduled | Native::Failed) && attempt == 0
}

impl From<Option<app::AttachmentTransferStatus>> for AttachmentTransferStatus {
    fn from(value: Option<app::AttachmentTransferStatus>) -> Self {
        match value {
            None => Self {
                reference: None,
                state: AttachmentTransferState::Unavailable,
                attempt: 0,
                received: 0,
                total: None,
                retry_at: None,
                key_unavailable: false,
            },
            Some(status) => Self {
                reference: status.reference.map(|reference| reference.to_opaque()),
                key_unavailable: key_unavailable(status.state, status.attempt),
                state: status.state.into(),
                attempt: status.attempt,
                received: status.received,
                total: status.total,
                retry_at: status.retry_at,
            },
        }
    }
}

/// All the attachments asked for, in their order, each time.
#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct AttachmentTransferSnapshot {
    pub items: Vec<AttachmentTransferStatus>,
}
redact!(AttachmentTransferSnapshot);

type Rows = Vec<Option<app::AttachmentTransferStatus>>;

impl From<Rows> for AttachmentTransferSnapshot {
    fn from(rows: Rows) -> Self {
        Self {
            items: rows.into_iter().map(Into::into).collect(),
        }
    }
}

#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct AutomaticAttachmentRequest {
    pub status: AttachmentTransferStatus,
    pub newly_queued: bool,
}
redact!(AutomaticAttachmentRequest);

impl From<app::AutomaticAttachmentRequest> for AutomaticAttachmentRequest {
    fn from(value: app::AutomaticAttachmentRequest) -> Self {
        Self {
            status: value.status.into(),
            newly_queued: value.newly_queued,
        }
    }
}

/// Follows the downloads of some attachments. Dropping it stops the following, not the downloads.
pub(crate) struct TransferSource(Arc<app::RuntimeAttachmentTransferSubscription>);

impl TransferSource {
    /// With what it shows at first.
    pub(crate) async fn start(
        native: Arc<app::RuntimeAttachmentTransferSubscription>,
    ) -> Result<(Self, Rows), OpenError> {
        let source = Self(native);
        match source.0.next().await? {
            Some(rows) => Ok((source, rows)),
            None => Err(RuntimeError::new(RuntimeErrorCode::RuntimeUnavailable).into()),
        }
    }
}

impl SubscriptionSource for TransferSource {
    type Item = Rows;
    /// MDK keeps the latest state only.
    const IN_FLIGHT: usize = 1;

    async fn recv(&mut self) -> Received<Rows> {
        match self.0.next().await {
            Ok(Some(rows)) => Received::Item(rows),
            Ok(None) => Received::Ended(None),
            Err(error) => Received::Ended(Some(error.into())),
        }
    }
}

impl Drop for TransferSource {
    fn drop(&mut self) {
        self.0.close();
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::{super::access::tests::LOCATOR, *};

    fn wire(status: Option<app::AttachmentTransferStatus>) -> serde_json::Value {
        serde_json::to_value(AttachmentTransferStatus::from(status)).expect("serialise")
    }

    fn native(state: app::AttachmentTransferState) -> app::AttachmentTransferStatus {
        app::AttachmentTransferStatus {
            reference: None,
            automatic_media_type: None,
            state,
            attempt: 0,
            received: 0,
            total: None,
            retry_at: None,
            policy_block_reason: None,
        }
    }

    #[test]
    fn every_state_keeps_its_name_and_none_is_unavailable() {
        use app::AttachmentTransferState as Native;
        assert_eq!(
            wire(None),
            json!({ "reference": null, "state": "unavailable", "attempt": 0, "received": 0, "total": null, "retryAt": null, "keyUnavailable": false })
        );
        for (state, name) in [
            (Native::NotRequested, "notRequested"),
            (Native::Queued, "queued"),
            (Native::Downloading, "downloading"),
            (Native::VerifyingCiphertext, "verifyingCiphertext"),
            (Native::Decrypting, "decrypting"),
            (Native::VerifyingPlaintext, "verifyingPlaintext"),
            (Native::Ready, "ready"),
            (Native::RetryScheduled, "retryScheduled"),
            (Native::Failed, "failed"),
            (Native::Cancelled, "cancelled"),
            (Native::Paused, "paused"),
            (Native::Removed, "removed"),
            (Native::PolicyBlocked, "policyBlocked"),
            (
                Native::PreviouslyAcquiredUnavailable,
                "previouslyAcquiredUnavailable",
            ),
            (Native::CompletedUnretained, "completedUnretained"),
            (Native::RetryExhausted, "retryExhausted"),
            (Native::StorageBlocked, "storageBlocked"),
            (Native::CleanedBySetting, "cleanedBySetting"),
        ] {
            assert_eq!(wire(Some(native(state)))["state"], name);
        }
    }

    #[test]
    fn a_retry_keeps_its_reference_and_how_far_it_was() {
        let status = app::AttachmentTransferStatus {
            reference: Some(app::AttachmentAssetRef::from_opaque(LOCATOR).expect("a reference")),
            attempt: 3,
            received: 23,
            total: Some(47),
            retry_at: Some(71),
            ..native(app::AttachmentTransferState::RetryScheduled)
        };
        let request = AutomaticAttachmentRequest::from(app::AutomaticAttachmentRequest {
            status: Some(status),
            newly_queued: true,
        });
        assert!(!format!("{request:?} {:?}", request.status).contains("0011"));
        assert_eq!(
            serde_json::to_value(request).expect("serialise"),
            json!({ "newlyQueued": true, "status": {
                "reference": LOCATOR, "state": "retryScheduled", "attempt": 3, "received": 23, "total": 47, "retryAt": 71,
                "keyUnavailable": false,
            }})
        );
    }

    #[test]
    fn a_download_put_off_or_failed_before_it_ever_started_had_no_key() {
        use app::AttachmentTransferState as Native;
        let says = |state, attempt| {
            let status = app::AttachmentTransferStatus {
                attempt,
                ..native(state)
            };
            wire(Some(status))["keyUnavailable"].clone()
        };
        for state in [Native::RetryScheduled, Native::Failed] {
            assert_eq!(says(state, 0), true, "{state:?}, never started");
            assert_eq!(says(state, 1), false, "{state:?}, the network failed");
        }
        for state in [
            Native::NotRequested,
            Native::Queued,
            Native::Ready,
            Native::Cancelled,
            Native::RetryExhausted,
            Native::PolicyBlocked,
            Native::Paused,
        ] {
            assert_eq!(says(state, 0), false, "{state:?}");
        }
    }

    #[test]
    fn controls_are_the_native_ones() {
        for (name, expected) in [
            ("cancel", "Cancel"),
            ("retry", "Retry"),
            ("remove", "Remove"),
        ] {
            let control: AttachmentControl =
                serde_json::from_value(json!(name)).expect("a control");
            assert_eq!(
                format!("{:?}", app::AttachmentControl::from(control)),
                expected
            );
        }
    }
}
