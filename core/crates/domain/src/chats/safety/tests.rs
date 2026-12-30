// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise's MDK v0.19.0: the tests of crates/marmot-uniffi/src/commands/moderation.rs and
// conversions/{history_notice,product_analytics}.rs
use serde_json::{Value, json};

use super::*;

fn wire(value: impl Serialize) -> Value {
    serde_json::to_value(value).expect("serialise")
}

#[test]
fn every_reason_and_origin_keeps_its_meaning() {
    use app::ReportReason as Native;
    for (name, native) in [
        ("nudity", Native::Nudity),
        ("malware", Native::Malware),
        ("profanity", Native::Profanity),
        ("illegal", Native::Illegal),
        ("spam", Native::Spam),
        ("impersonation", Native::Impersonation),
        ("other", Native::Other),
    ] {
        let reason: ReportReason = serde_json::from_value(json!(name)).expect("a reason");
        assert_eq!(Native::from(reason), native);
        assert_eq!(wire(ReportReason::from(native)), name);
    }
    use app::ModerationReportOrigin as Origin;
    for (name, native) in [
        ("report", Origin::Report),
        ("blockAndReport", Origin::BlockAndReport),
    ] {
        let origin: ModerationReportOrigin = serde_json::from_value(json!(name)).expect("origin");
        assert_eq!(Origin::from(origin), native);
    }
}

#[test]
fn a_report_that_is_kept_is_not_a_failure() {
    use app::ModerationReportStatus as Status;
    for (status, name) in [
        (Status::Published, "published"),
        (Status::AcceptedPending, "acceptedPending"),
        (Status::CompletionUnknown, "completionUnknown"),
    ] {
        let outcome = ModerationReportOutcome::from(app::ModerationReportOutcome {
            report_id: "ab".repeat(16),
            status,
        });
        assert_eq!(
            wire(outcome),
            json!({ "reportId": "ab".repeat(16), "acceptDisposition": name })
        );
    }
}

#[test]
fn every_cause_of_a_notice_has_its_own_name() {
    use app::HistoryNoticeCause as Native;
    for (native, name) in [
        (Native::DeliveryLoss, "deliveryLoss"),
        (Native::NotificationLoss, "notificationLoss"),
        (Native::EpochGap, "epochGap"),
        (Native::IncrementalHistory, "incrementalHistory"),
        (Native::ExplicitRepair, "explicitRepair"),
        (Native::KnownEvent, "knownEvent"),
        (Native::MaintenanceBoundary, "maintenanceBoundary"),
        (Native::UnprovenHistory, "unprovenHistory"),
        (Native::BeforeRejoin, "beforeRejoin"),
    ] {
        assert_eq!(wire(HistoryNoticeCause::from(native)), name);
    }
}

#[test]
fn every_decision_and_exporter_state_has_its_own_name() {
    use app::UsageDiagnosticsDecision as Decision;
    for (native, name) in [
        (Decision::AcceptanceRequired, "acceptanceRequired"),
        (Decision::Declined, "declined"),
        (Decision::Granted, "granted"),
    ] {
        assert_eq!(wire(UsageDiagnosticsDecision::from(native)), name);
    }
    use app::DiagnosticsExporterStatus as Exporter;
    for (native, name) in [
        (Exporter::Disabled, "disabled"),
        (Exporter::ConsentRequired, "consentRequired"),
        (Exporter::Unconfigured, "unconfigured"),
        (Exporter::UnsupportedBuild, "unsupportedBuild"),
        (Exporter::Ready, "ready"),
        (Exporter::ConfigurationRejected, "configurationRejected"),
    ] {
        assert_eq!(wire(DiagnosticsExporterStatus::from(native)), name);
    }
}

#[test]
fn records_are_in_camel_case_and_not_in_debug_output() {
    let list = BlockListSnapshot::from(app::BlockListSnapshot {
        revision: u64::MAX,
        users: vec![app::BlockedUser {
            public_key: "PRIVATE".into(),
            is_private: true,
            created_at_ms: 1_800_000_000_000,
        }],
    });
    assert_eq!(
        wire(&list),
        json!({
            "revision": "18446744073709551615",
            "users": [{ "publicKey": "PRIVATE", "isPrivate": true, "createdAtMs": 1_800_000_000_000_u64 }],
        })
    );
    let report = ContentReport::from(app::ContentReport {
        report_id_hex: "PRIVATE_1".into(),
        message_id_hex: "PRIVATE_2".into(),
        message_author: "PRIVATE_3".into(),
        reporter: "PRIVATE_4".into(),
        reason: app::ReportReason::Spam,
        explanation: "PRIVATE_5".into(),
        reported_at: 5,
        dismissed: true,
    });
    assert_eq!(
        wire(&report),
        json!({
            "reportIdHex": "PRIVATE_1",
            "messageIdHex": "PRIVATE_2",
            "messageAuthor": "PRIVATE_3",
            "reporter": "PRIVATE_4",
            "reason": "spam",
            "explanation": "PRIVATE_5",
            "reportedAt": 5,
            "dismissed": true,
        })
    );
    let status = AccountRecoveryStatus::from(app::AccountRecoveryStatus {
        catching_up_group_ids_hex: vec!["PRIVATE".into()],
        inbox_catching_up: true,
        notices: vec![app::HistoryNotice {
            notice_id: "PRIVATE".into(),
            cause: app::HistoryNoticeCause::EpochGap,
            group_id_hex: Some("PRIVATE".into()),
            parked_at_ms: Some(7),
        }],
    });
    assert_eq!(
        wire(&status),
        json!({
            "catchingUpGroupIdsHex": ["PRIVATE"],
            "inboxCatchingUp": true,
            "notices": [{
                "noticeId": "PRIVATE",
                "cause": "epochGap",
                "groupIdHex": "PRIVATE",
                "parkedAtMs": 7,
            }],
        })
    );
    let shown = format!("{list:?} {report:?} {status:?} {:?}", list.users[0]);
    assert!(!shown.contains("PRIVATE"), "{shown}");
}
