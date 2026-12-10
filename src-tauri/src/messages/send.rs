// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise's MDK v0.19.0: crates/marmot-uniffi/src/commands/local_submissions.rs (acceptance, status)
// and conversions/message.rs (discarding).
//! Sends.

use marmot_app as app;
use serde::Serialize;
use specta::Type;

use crate::ipc::{redact, saturating_u32};

/// This device took the message. It says nothing about relays.
#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct LocalSendAcceptance {
    pub client_token: String,
    pub message_id_hex: String,
}
redact!(LocalSendAcceptance);

impl From<app::LocalSendAcceptance> for LocalSendAcceptance {
    fn from(value: app::LocalSendAcceptance) -> Self {
        Self {
            client_token: value.client_token,
            message_id_hex: value.message_id_hex,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum SendAcceptDisposition {
    /// It reached a relay during this send.
    Published,
    /// Kept to be published later. Not a failure.
    AcceptedPending,
    /// A relay may have it and did not answer. Show it as unresolved and do not send it again as a new message.
    CompletionUnknown,
}

impl From<cgka_traits::SendAcceptDisposition> for SendAcceptDisposition {
    fn from(value: cgka_traits::SendAcceptDisposition) -> Self {
        use cgka_traits::SendAcceptDisposition as Native;
        match value {
            Native::Published => Self::Published,
            Native::AcceptedPending => Self::AcceptedPending,
            Native::CompletionUnknown => Self::CompletionUnknown,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum SendMaintenanceDisposition {
    Ready,
    PostJoinRotationPendingRetryable,
}

impl From<cgka_traits::SendMaintenanceDisposition> for SendMaintenanceDisposition {
    fn from(value: cgka_traits::SendMaintenanceDisposition) -> Self {
        use cgka_traits::SendMaintenanceDisposition as Native;
        match value {
            Native::Ready => Self::Ready,
            Native::PostJoinRotationPendingRetryable => Self::PostJoinRotationPendingRetryable,
        }
    }
}

/// How a send went that MDK finished.
#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct SendSummary {
    /// How many events were published.
    pub published: u32,
    pub message_ids: Vec<String>,
    pub accept_disposition: SendAcceptDisposition,
    pub maintenance_disposition: SendMaintenanceDisposition,
}
redact!(SendSummary);

impl From<app::SendSummary> for SendSummary {
    fn from(value: app::SendSummary) -> Self {
        Self {
            published: saturating_u32(value.published),
            message_ids: value.message_ids,
            accept_disposition: value.accept_disposition.into(),
            maintenance_disposition: value.maintenance_disposition.into(),
        }
    }
}

/// How far a send got on this device. Whether it was delivered comes with the conversation.
#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum LocalSendStatus {
    Queued,
    /// MDK's engine has it, and goes on with it after a restart. Also one that relays refused, which has failed: the
    /// message's `invalidationStatus` says so.
    EngineOwned,
    Completed {
        summary: SendSummary,
    },
    /// It failed before the engine had it. Sending it again takes a new token.
    Rejected,
}
redact!(LocalSendStatus);

impl From<app::LocalSendStatus> for LocalSendStatus {
    fn from(value: app::LocalSendStatus) -> Self {
        use app::LocalSendStatus as Native;
        match value {
            Native::Queued { .. } => Self::Queued,
            Native::EngineOwned { .. } => Self::EngineOwned,
            Native::Completed(summary) => Self::Completed {
                summary: summary.into(),
            },
            // New in MDK v0.20.0 or later, for sends to a member list, which the app does not make: also final, and
            // nothing reached the group.
            Native::Rejected | Native::RefusedNewMembers => Self::Rejected,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum DiscardFailedSendOutcome {
    /// The send is gone from this device. Nothing was published.
    Discarded,
    /// The engine may still publish a send of this group, and this could be it. Nothing changed; try again later.
    StillSending,
    /// No failed send of one's own has this id. Nothing changed.
    NotFailedSend,
}

impl From<app::DiscardFailedSendOutcome> for DiscardFailedSendOutcome {
    fn from(value: app::DiscardFailedSendOutcome) -> Self {
        use app::DiscardFailedSendOutcome as Native;
        match value {
            Native::Discarded => Self::Discarded,
            Native::StillSending => Self::StillSending,
            Native::NotFailedSend => Self::NotFailedSend,
        }
    }
}

#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct DiscardFailedSendResult {
    pub outcome: DiscardFailedSendOutcome,
    /// The encrypted files of the discarded send, for whatever keeps decrypted ones.
    pub media_ciphertext_sha256: Vec<String>,
    /// Discarded, but not yet wiped from the database's log. The next secure deletion in the group does that.
    pub erasure_pending: bool,
}
redact!(DiscardFailedSendResult);

impl From<app::DiscardFailedSendResult> for DiscardFailedSendResult {
    fn from(value: app::DiscardFailedSendResult) -> Self {
        Self {
            outcome: value.outcome.into(),
            media_ciphertext_sha256: value.media_ciphertext_sha256,
            erasure_pending: value.erasure_pending,
        }
    }
}

#[cfg(test)]
mod tests {
    use serde_json::{Value, json};

    use super::*;

    fn wire(value: impl Serialize) -> Value {
        serde_json::to_value(value).expect("serialise")
    }

    #[test]
    fn every_status_keeps_its_name_and_a_completed_one_its_summary() {
        use app::LocalSendStatus as Native;
        for (native, name) in [
            (
                Native::Queued {
                    message_id_hex: "a".into(),
                },
                "queued",
            ),
            (
                Native::EngineOwned {
                    message_id_hex: "a".into(),
                },
                "engineOwned",
            ),
            (Native::Rejected, "rejected"),
            (Native::RefusedNewMembers, "rejected"),
        ] {
            assert_eq!(wire(LocalSendStatus::from(native)), json!({ "type": name }));
        }
        let completed = LocalSendStatus::from(Native::Completed(app::SendSummary {
            published: 3,
            message_ids: vec!["first".into(), "second".into()],
            accept_disposition: cgka_traits::SendAcceptDisposition::CompletionUnknown,
            maintenance_disposition:
                cgka_traits::SendMaintenanceDisposition::PostJoinRotationPendingRetryable,
        }));
        assert_eq!(format!("{completed:?}"), "LocalSendStatus { .. }");
        assert_eq!(
            wire(completed),
            json!({
                "type": "completed",
                "summary": {
                    "published": 3,
                    "messageIds": ["first", "second"],
                    "acceptDisposition": "completionUnknown",
                    "maintenanceDisposition": "postJoinRotationPendingRetryable",
                },
            })
        );
    }

    #[test]
    fn every_disposition_keeps_its_name() {
        use cgka_traits::SendAcceptDisposition as Accept;
        for (native, name) in [
            (Accept::Published, "published"),
            (Accept::AcceptedPending, "acceptedPending"),
            (Accept::CompletionUnknown, "completionUnknown"),
        ] {
            assert_eq!(wire(SendAcceptDisposition::from(native)), name);
        }
        let ready = cgka_traits::SendMaintenanceDisposition::Ready;
        assert_eq!(wire(SendMaintenanceDisposition::from(ready)), "ready");
    }

    #[test]
    fn a_discarded_send_says_what_to_purge() {
        use app::DiscardFailedSendOutcome as Native;
        for (native, name) in [
            (Native::Discarded, "discarded"),
            (Native::StillSending, "stillSending"),
            (Native::NotFailedSend, "notFailedSend"),
        ] {
            assert_eq!(wire(DiscardFailedSendOutcome::from(native)), name);
        }
        let result = DiscardFailedSendResult::from(app::DiscardFailedSendResult {
            outcome: Native::Discarded,
            media_ciphertext_sha256: vec!["hash".into()],
            erasure_pending: true,
        });
        assert_eq!(format!("{result:?}"), "DiscardFailedSendResult { .. }");
        assert_eq!(
            wire(result),
            json!({
                "outcome": "discarded",
                "mediaCiphertextSha256": ["hash"],
                "erasurePending": true,
            })
        );
    }
}
