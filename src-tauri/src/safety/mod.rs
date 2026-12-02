// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise's MDK v0.19.0: crates/marmot-uniffi/src/commands/user_blocks.rs and moderation.rs (records),
// conversions/history_notice.rs and conversions/product_analytics.rs (the consent).
//! What blocks, reports, notices and the diagnostics consent are on the wire. The commands are in commands/safety.rs. See
//! docs/safety.md.

pub(crate) mod blocks;
pub(crate) mod recovery;

use marmot_app as app;
use serde::{Deserialize, Serialize};
use specta::Type;

use crate::{
    ipc::{U64Text, redact},
    messages::SendAcceptDisposition,
    mutations::count,
};

/// Declares an enum, and how it converts from the MDK enum it mirrors.
macro_rules! mirror {
    ($(#[$meta:meta])* $name:ident from $native:path { $($(#[$variant_meta:meta])* $variant:ident),+ $(,)? }) => {
        $(#[$meta])*
        #[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Type)]
        #[serde(rename_all = "camelCase")]
        pub enum $name { $($(#[$variant_meta])* $variant),+ }

        impl From<$native> for $name {
            fn from(value: $native) -> Self {
                type Native = $native;
                match value { $(Native::$variant => Self::$variant),+ }
            }
        }
    };
}
pub(crate) use mirror;

#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct BlockedUser {
    pub public_key: String,
    /// In the encrypted part of the account's list. Others are in the part everybody can read: another app put them there.
    pub is_private: bool,
    #[specta(type = u32)]
    pub created_at_ms: i64,
}
redact!(BlockedUser);

impl From<app::BlockedUser> for BlockedUser {
    fn from(value: app::BlockedUser) -> Self {
        Self {
            public_key: value.public_key,
            is_private: value.is_private,
            created_at_ms: value.created_at_ms,
        }
    }
}

/// The whole list. A higher revision replaces it.
#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct BlockListSnapshot {
    pub revision: U64Text,
    pub users: Vec<BlockedUser>,
}
redact!(BlockListSnapshot);

impl From<app::BlockListSnapshot> for BlockListSnapshot {
    fn from(value: app::BlockListSnapshot) -> Self {
        Self {
            revision: U64Text(value.revision),
            users: value.users.into_iter().map(Into::into).collect(),
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum ReportReason {
    Nudity,
    Malware,
    Profanity,
    Illegal,
    Spam,
    Impersonation,
    Other,
}

impl From<ReportReason> for app::ReportReason {
    fn from(value: ReportReason) -> Self {
        match value {
            ReportReason::Nudity => Self::Nudity,
            ReportReason::Malware => Self::Malware,
            ReportReason::Profanity => Self::Profanity,
            ReportReason::Illegal => Self::Illegal,
            ReportReason::Spam => Self::Spam,
            ReportReason::Impersonation => Self::Impersonation,
            ReportReason::Other => Self::Other,
        }
    }
}

impl From<app::ReportReason> for ReportReason {
    fn from(value: app::ReportReason) -> Self {
        use app::ReportReason as Native;
        match value {
            Native::Nudity => Self::Nudity,
            Native::Malware => Self::Malware,
            Native::Profanity => Self::Profanity,
            Native::Illegal => Self::Illegal,
            Native::Spam => Self::Spam,
            Native::Impersonation => Self::Impersonation,
            Native::Other => Self::Other,
        }
    }
}

/// One person's report of one message.
#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ContentReport {
    pub report_id_hex: String,
    pub message_id_hex: String,
    pub message_author: String,
    pub reporter: String,
    pub reason: ReportReason,
    pub explanation: String,
    #[specta(type = u32)]
    pub reported_at: u64,
    /// An admin dismissed it.
    pub dismissed: bool,
}
redact!(ContentReport);

impl From<app::ContentReport> for ContentReport {
    fn from(value: app::ContentReport) -> Self {
        Self {
            report_id_hex: value.report_id_hex,
            message_id_hex: value.message_id_hex,
            message_author: value.message_author,
            reporter: value.reporter,
            reason: value.reason.into(),
            explanation: value.explanation,
            reported_at: value.reported_at,
            dismissed: value.dismissed,
        }
    }
}

#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ContentReportPage {
    pub reports: Vec<ContentReport>,
    /// What to ask the next page with. None after the last one.
    pub next_cursor: Option<String>,
}
redact!(ContentReportPage);

impl From<app::ContentReportPage> for ContentReportPage {
    fn from(value: app::ContentReportPage) -> Self {
        Self {
            reports: value.reports.into_iter().map(Into::into).collect(),
            next_cursor: value.next_cursor,
        }
    }
}

/// One admin's dismissal of a report. Several admins can dismiss the same one; none of them wins.
#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ReportDismissal {
    pub event_id_hex: String,
    pub admin: String,
    pub explanation: String,
    #[specta(type = u32)]
    pub created_at: u64,
}
redact!(ReportDismissal);

impl From<app::ReportDismissal> for ReportDismissal {
    fn from(value: app::ReportDismissal) -> Self {
        Self {
            event_id_hex: value.event_id_hex,
            admin: value.admin,
            explanation: value.explanation,
            created_at: value.created_at,
        }
    }
}

#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ReportDismissalPage {
    pub labels: Vec<ReportDismissal>,
    pub next_cursor: Option<String>,
}
redact!(ReportDismissalPage);

impl From<app::ReportDismissalPage> for ReportDismissalPage {
    fn from(value: app::ReportDismissalPage) -> Self {
        Self {
            labels: value.labels.into_iter().map(Into::into).collect(),
            next_cursor: value.next_cursor,
        }
    }
}

/// What the user did to report somebody to the moderation team.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum ModerationReportOrigin {
    Report,
    /// "Block and report". Blocking is a call of its own, and comes first.
    BlockAndReport,
}

impl From<ModerationReportOrigin> for app::ModerationReportOrigin {
    fn from(value: ModerationReportOrigin) -> Self {
        match value {
            ModerationReportOrigin::Report => Self::Report,
            ModerationReportOrigin::BlockAndReport => Self::BlockAndReport,
        }
    }
}

/// `acceptedPending` and `completionUnknown` are not failures: MDK keeps the report and tries again by itself. Never submit
/// it again for that.
#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ModerationReportOutcome {
    /// Local, and the same for the same report within ten minutes.
    pub report_id: String,
    pub accept_disposition: SendAcceptDisposition,
}
redact!(ModerationReportOutcome);

impl From<app::ModerationReportOutcome> for ModerationReportOutcome {
    fn from(value: app::ModerationReportOutcome) -> Self {
        use app::ModerationReportStatus as Native;
        Self {
            report_id: value.report_id,
            accept_disposition: match value.status {
                Native::Published => SendAcceptDisposition::Published,
                Native::AcceptedPending => SendAcceptDisposition::AcceptedPending,
                Native::CompletionUnknown => SendAcceptDisposition::CompletionUnknown,
            },
        }
    }
}

mirror! {
    /// Why MDK stopped trying to get history; the wording depends on it.
    HistoryNoticeCause from app::HistoryNoticeCause {
        DeliveryLoss,
        NotificationLoss,
        EpochGap,
        IncrementalHistory,
        ExplicitRepair,
        KnownEvent,
        MaintenanceBoundary,
        /// MDK no longer says it; an older one may have.
        UnprovenHistory,
        /// This device joined the group anew.
        BeforeRejoin,
    }
}

/// "History may be incomplete". It stays until the user dismisses it or MDK gets the history after all, and until then the
/// account's place on the relays does not move on.
#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct HistoryNotice {
    /// Changes whenever MDK starts to try again: never store it.
    pub notice_id: String,
    pub cause: HistoryNoticeCause,
    /// None when it is about the account as a whole.
    pub group_id_hex: Option<String>,
    #[specta(type = Option<u32>)]
    pub parked_at_ms: Option<u64>,
}
redact!(HistoryNotice);

impl From<app::HistoryNotice> for HistoryNotice {
    fn from(value: app::HistoryNotice) -> Self {
        Self {
            notice_id: value.notice_id,
            cause: value.cause.into(),
            group_id_hex: value.group_id_hex,
            parked_at_ms: value.parked_at_ms,
        }
    }
}

/// What MDK still fetches for the account, and every notice, oldest first.
#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct AccountRecoveryStatus {
    pub catching_up_group_ids_hex: Vec<String>,
    /// Invitations are still being fetched.
    pub inbox_catching_up: bool,
    pub notices: Vec<HistoryNotice>,
}
redact!(AccountRecoveryStatus);

impl From<app::AccountRecoveryStatus> for AccountRecoveryStatus {
    fn from(value: app::AccountRecoveryStatus) -> Self {
        Self {
            catching_up_group_ids_hex: value.catching_up_group_ids_hex,
            inbox_catching_up: value.inbox_catching_up,
            notices: value.notices.into_iter().map(Into::into).collect(),
        }
    }
}

mirror! {
    UsageDiagnosticsDecision from app::UsageDiagnosticsDecision {
        /// Nobody on this device answered, or what is shared changed since.
        AcceptanceRequired,
        Declined,
        Granted,
    }
}

mirror! {
    DiagnosticsExporterStatus from app::DiagnosticsExporterStatus {
        Disabled,
        ConsentRequired,
        Unconfigured,
        UnsupportedBuild,
        Ready,
        ConfigurationRejected,
    }
}

/// The answer to "may usage and diagnostics be shared", for the whole device.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct UsageDiagnosticsSettings {
    pub decision: UsageDiagnosticsDecision,
    /// Empty when nobody answered yet.
    pub policy_revision: String,
    pub registry_revision: String,
    #[specta(type = u32)]
    pub updated_at_ms: i64,
    /// Reliability metrics were shared before there was this question.
    pub previously_enabled: bool,
}

impl From<app::UsageDiagnosticsSettings> for UsageDiagnosticsSettings {
    fn from(value: app::UsageDiagnosticsSettings) -> Self {
        Self {
            decision: value.decision.into(),
            policy_revision: value.policy_revision,
            registry_revision: value.registry_revision,
            updated_at_ms: value.updated_at_ms,
            previously_enabled: value.previously_enabled,
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct UsageDiagnosticsStatus {
    pub consent: UsageDiagnosticsDecision,
    pub telemetry: DiagnosticsExporterStatus,
    pub product_analytics: DiagnosticsExporterStatus,
    pub queued_events: u32,
    pub dropped_events: u32,
    pub accepted_batches: u32,
    pub failed_batches: u32,
}

impl From<app::UsageDiagnosticsStatus> for UsageDiagnosticsStatus {
    fn from(value: app::UsageDiagnosticsStatus) -> Self {
        Self {
            consent: value.consent.into(),
            telemetry: value.telemetry.into(),
            product_analytics: value.product_analytics.into(),
            queued_events: count(value.queued_events),
            dropped_events: count(value.dropped_events),
            accepted_batches: count(value.accepted_batches),
            failed_batches: count(value.failed_batches),
        }
    }
}

#[cfg(test)]
mod tests;
