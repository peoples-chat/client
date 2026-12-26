// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise's MDK v0.19.0: crates/marmot-uniffi/src/conversions/group.rs (deliveries, changes that were
// not delivered, pending commits, quarantined groups, recovery).
//! Leaving, ending and recovering a group on the wire. The commands are in commands/group_lifecycle.rs. See
//! docs/group-lifecycle.md.

pub(crate) mod events;
pub(crate) mod rules;

use marmot_app as app;
use serde::Serialize;
use specta::Type;

use crate::{
    error::EventSizeClass,
    ipc::{U64Text, redact},
};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum GroupCommitRefusalCause {
    TooLarge,
    Rejected,
}

/// A relay of the group that refused a change for good.
#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct GroupCommitRefusedRelay {
    pub relay_url: String,
    pub cause: GroupCommitRefusalCause,
    /// For `tooLarge`, when it is known.
    pub size_class: Option<EventSizeClass>,
}
redact!(GroupCommitRefusedRelay);

impl From<app::GroupCommitRefusedRelay> for GroupCommitRefusedRelay {
    fn from(value: app::GroupCommitRefusedRelay) -> Self {
        let (cause, size_class) = match value.cause {
            app::GroupCommitRefusalCause::TooLarge { size_class } => (
                GroupCommitRefusalCause::TooLarge,
                size_class.map(Into::into),
            ),
            app::GroupCommitRefusalCause::Rejected => (GroupCommitRefusalCause::Rejected, None),
        };
        Self {
            relay_url: value.relay_url,
            cause,
            size_class,
        }
    }
}

fn refused_relays(values: Vec<app::GroupCommitRefusedRelay>) -> Vec<GroupCommitRefusedRelay> {
    values.into_iter().map(Into::into).collect()
}

/// A change of the account's that not every relay of the group has. Members who read only the others may not follow.
#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct GroupCommitDelivery {
    pub group_id_hex: String,
    /// MDK goes on sending it to these.
    pub owed_relay_urls: Vec<String>,
    pub relay_count: u32,
    /// When the first relay took it, in Unix seconds. Only after two minutes are group changes refused for what is owed.
    #[specta(type = u32)]
    pub since: u64,
    /// Until `acknowledgeGroupCommitUndelivered`.
    pub refused_relays: Vec<GroupCommitRefusedRelay>,
}
redact!(GroupCommitDelivery);

impl GroupCommitDelivery {
    pub(crate) fn new(group_id_hex: String, value: app::GroupCommitDelivery) -> Self {
        Self {
            group_id_hex,
            owed_relay_urls: value.owed_relay_urls,
            relay_count: value.relay_count,
            since: value.since,
            refused_relays: refused_relays(value.refused_relays),
        }
    }
}

/// A change of the account's that MDK gave up. Nobody got it, and nothing sends it again.
#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct GroupChangeNotDelivered {
    pub group_id_hex: String,
    /// What `acknowledgeChangeNotDelivered` takes.
    pub commit_id_hex: String,
    /// For a change that waited.
    pub queued_intent_id_hex: Option<String>,
    /// Such as `update_group_data`.
    pub intent_kind: String,
    /// `not_delivered`, `event_too_large` or `refused`.
    pub reason: String,
    /// When it was given up, in Unix seconds.
    #[specta(type = u32)]
    pub at: u64,
}
redact!(GroupChangeNotDelivered);

fn queued_intent(origin: app::GroupChangeOrigin) -> Option<String> {
    match origin {
        app::GroupChangeOrigin::Direct => None,
        app::GroupChangeOrigin::QueuedIntent { intent_id_hex } => Some(intent_id_hex),
    }
}

impl From<app::GroupChangeNotDelivered> for GroupChangeNotDelivered {
    fn from(value: app::GroupChangeNotDelivered) -> Self {
        Self {
            group_id_hex: value.group_id_hex,
            commit_id_hex: value.commit_id_hex,
            queued_intent_id_hex: queued_intent(value.origin),
            intent_kind: value.intent_kind,
            reason: value.reason,
            at: value.at,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum GroupPendingCommitState {
    Sending,
    /// After ten minutes some relay may have it and none says so. MDK never gives it up.
    Stuck,
}

/// The group's own change that is not confirmed yet. Until it is, others fail with `GroupCommitPending`.
#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct GroupPendingCommit {
    pub group_id_hex: String,
    pub commit_id_hex: String,
    pub queued_intent_id_hex: Option<String>,
    /// None: MDK made it on its own.
    pub intent_kind: Option<String>,
    /// Unix seconds. None: not tried yet.
    #[specta(type = Option<u32>)]
    pub first_attempt_at: Option<u64>,
    pub state: GroupPendingCommitState,
    /// May have it without saying so.
    pub unconfirmed_relay_urls: Vec<String>,
    /// Never reached.
    pub owed_relay_urls: Vec<String>,
    pub refused_relays: Vec<GroupCommitRefusedRelay>,
    pub relay_count: u32,
}
redact!(GroupPendingCommit);

impl GroupPendingCommit {
    pub(crate) fn new(group_id_hex: String, value: app::GroupPendingCommit) -> Self {
        Self {
            group_id_hex,
            commit_id_hex: value.commit_id_hex,
            queued_intent_id_hex: value.origin.and_then(queued_intent),
            intent_kind: value.intent_kind,
            first_attempt_at: value.first_attempt_at,
            state: match value.state {
                app::GroupPendingCommitState::Sending => GroupPendingCommitState::Sending,
                app::GroupPendingCommitState::Stuck => GroupPendingCommitState::Stuck,
            },
            unconfirmed_relay_urls: value.unconfirmed_relay_urls,
            owed_relay_urls: value.owed_relay_urls,
            refused_relays: refused_relays(value.refused_relays),
            relay_count: value.relay_count,
        }
    }
}

/// An invitation to replace this device's copy of a group.
#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct GroupRejoinInvitation {
    pub welcome_id_hex: String,
    /// Show who it is: a newer copy alone is no reason to trust it.
    pub welcomer_account_id_hex: String,
    pub epoch: U64Text,
    /// The copy that the offer was shown for. `confirmGroupRejoin` takes exactly this one.
    pub local_state_token: String,
}
redact!(GroupRejoinInvitation);

/// Whether a group could be brought back in step.
#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct GroupRecoveryStatus {
    pub group_id_hex: String,
    /// Says nothing about the membership.
    pub automatic_recovery_failed: bool,
    /// Lost invitations that are tried again.
    pub pending_reinvites: u32,
    /// The people have to be invited again.
    pub failed_reinvites: u32,
    pub rejoin_invitations: Vec<GroupRejoinInvitation>,
    pub history_may_be_incomplete: bool,
    /// The notices that say so, oldest first. Dismissing them is of the area `safety`.
    pub history_notice_ids: Vec<String>,
}
redact!(GroupRecoveryStatus);

impl From<app::GroupRecoveryStatus> for GroupRecoveryStatus {
    fn from(value: app::GroupRecoveryStatus) -> Self {
        Self {
            group_id_hex: value.group_id_hex,
            automatic_recovery_failed: value.automatic_recovery_failed,
            pending_reinvites: value.pending_reinvites,
            failed_reinvites: value.failed_reinvites,
            rejoin_invitations: value
                .rejoin_invitations
                .into_iter()
                .map(|offer| GroupRejoinInvitation {
                    welcome_id_hex: offer.welcome_id_hex,
                    welcomer_account_id_hex: offer.welcomer_account_id_hex,
                    epoch: U64Text(offer.epoch),
                    local_state_token: offer.local_state_token,
                })
                .collect(),
            history_may_be_incomplete: value.history_may_be_incomplete,
            history_notice_ids: value.history_notice_ids,
        }
    }
}

/// Why a stored group could not be opened.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum GroupHydrationQuarantineReason {
    OpenMlsLoadFailed,
    OpenMlsGroupMissing,
    MemberValidationFailed,
    GroupRecordLoadFailed,
    PendingCommitRecoveryFailed,
    /// A retry cannot clear it. The next start of the app does.
    RewindRestoreFailed,
    /// The stored group's MLS ciphersuite is not enabled in this build.
    UnsupportedCiphersuite,
}

impl From<app::AppGroupHydrationQuarantineReason> for GroupHydrationQuarantineReason {
    fn from(value: app::AppGroupHydrationQuarantineReason) -> Self {
        use app::AppGroupHydrationQuarantineReason as Native;
        match value {
            Native::OpenMlsLoadFailed => Self::OpenMlsLoadFailed,
            Native::OpenMlsGroupMissing => Self::OpenMlsGroupMissing,
            Native::MemberValidationFailed => Self::MemberValidationFailed,
            Native::GroupRecordLoadFailed => Self::GroupRecordLoadFailed,
            Native::PendingCommitRecoveryFailed => Self::PendingCommitRecoveryFailed,
            Native::RewindRestoreFailed => Self::RewindRestoreFailed,
            Native::UnsupportedCiphersuite => Self::UnsupportedCiphersuite,
        }
    }
}

/// A stored group that was left out so that the rest of the account could open. It is in no chat list.
#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct QuarantinedGroup {
    pub group_id_hex: String,
    pub reason: GroupHydrationQuarantineReason,
}
redact!(QuarantinedGroup);

impl From<app::AppQuarantinedGroup> for QuarantinedGroup {
    fn from(value: app::AppQuarantinedGroup) -> Self {
        Self {
            group_id_hex: value.group_id_hex,
            reason: value.reason.into(),
        }
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    fn refused() -> Vec<app::GroupCommitRefusedRelay> {
        let relay = |relay_url: &str, cause| app::GroupCommitRefusedRelay {
            relay_url: relay_url.into(),
            cause,
        };
        vec![
            relay(
                "wss://a.example",
                app::GroupCommitRefusalCause::TooLarge {
                    size_class: Some(app::EventSizeClass::From64To128Kib),
                },
            ),
            relay("wss://b.example", app::GroupCommitRefusalCause::Rejected),
        ]
    }

    #[test]
    fn a_delivery_says_who_refused_it_and_why() {
        let delivery = GroupCommitDelivery::new(
            "ab".into(),
            app::GroupCommitDelivery {
                owed_relay_urls: vec!["wss://c.example".into()],
                relay_count: 3,
                since: 7,
                refused_relays: refused(),
            },
        );
        assert_eq!(
            serde_json::to_value(&delivery).expect("serialise"),
            json!({
                "groupIdHex": "ab",
                "owedRelayUrls": ["wss://c.example"],
                "relayCount": 3,
                "since": 7,
                "refusedRelays": [
                    { "relayUrl": "wss://a.example", "cause": "tooLarge", "sizeClass": "from64To128Kib" },
                    { "relayUrl": "wss://b.example", "cause": "rejected", "sizeClass": null },
                ],
            })
        );
        assert_eq!(format!("{delivery:?}"), "GroupCommitDelivery { .. }");
    }

    #[test]
    fn a_change_that_was_given_up_names_the_intent_it_waited_as() {
        let native = |origin| app::GroupChangeNotDelivered {
            group_id_hex: "ab".into(),
            commit_id_hex: "cd".into(),
            origin,
            intent_kind: "invite".into(),
            reason: "not_delivered".into(),
            at: 7,
        };
        let queued = GroupChangeNotDelivered::from(native(app::GroupChangeOrigin::QueuedIntent {
            intent_id_hex: "ef".into(),
        }));
        assert_eq!(
            serde_json::to_value(queued).expect("serialise"),
            json!({
                "groupIdHex": "ab",
                "commitIdHex": "cd",
                "queuedIntentIdHex": "ef",
                "intentKind": "invite",
                "reason": "not_delivered",
                "at": 7,
            })
        );
        let direct = GroupChangeNotDelivered::from(native(app::GroupChangeOrigin::Direct));
        assert_eq!(direct.queued_intent_id_hex, None);
    }

    #[test]
    fn a_pending_change_says_where_it_stands() {
        let native = |state, origin| app::GroupPendingCommit {
            commit_id_hex: "cd".into(),
            origin,
            intent_kind: None,
            first_attempt_at: Some(7),
            state,
            unconfirmed_relay_urls: vec!["wss://a.example".into()],
            owed_relay_urls: vec![],
            refused_relays: refused(),
            relay_count: 2,
        };
        let stuck = GroupPendingCommit::new(
            "ab".into(),
            native(app::GroupPendingCommitState::Stuck, None),
        );
        assert_eq!(stuck.state, GroupPendingCommitState::Stuck);
        assert_eq!(stuck.queued_intent_id_hex, None);
        assert_eq!(stuck.refused_relays.len(), 2);
        let queued = app::GroupChangeOrigin::QueuedIntent {
            intent_id_hex: "ef".into(),
        };
        let sending = GroupPendingCommit::new(
            "ab".into(),
            native(app::GroupPendingCommitState::Sending, Some(queued)),
        );
        let wire = serde_json::to_value(sending).expect("serialise");
        assert_eq!(wire["state"], "sending");
        assert_eq!(wire["queuedIntentIdHex"], "ef");
        assert_eq!(wire["firstAttemptAt"], 7);
    }

    #[test]
    fn every_reason_of_a_quarantine_has_its_own_name() {
        use app::AppGroupHydrationQuarantineReason as Native;
        for (reason, wire) in [
            (Native::OpenMlsLoadFailed, "openMlsLoadFailed"),
            (Native::OpenMlsGroupMissing, "openMlsGroupMissing"),
            (Native::MemberValidationFailed, "memberValidationFailed"),
            (Native::GroupRecordLoadFailed, "groupRecordLoadFailed"),
            (
                Native::PendingCommitRecoveryFailed,
                "pendingCommitRecoveryFailed",
            ),
            (Native::RewindRestoreFailed, "rewindRestoreFailed"),
        ] {
            let group = QuarantinedGroup::from(app::AppQuarantinedGroup {
                group_id_hex: "ab".into(),
                reason,
            });
            let expected = json!({ "groupIdHex": "ab", "reason": wire });
            assert_eq!(serde_json::to_value(group).expect("serialise"), expected);
        }
    }

    #[test]
    fn a_rejoin_offer_keeps_what_the_decision_needs() {
        let status = GroupRecoveryStatus::from(app::GroupRecoveryStatus {
            group_id_hex: "ab".into(),
            automatic_recovery_failed: true,
            pending_reinvites: 1,
            failed_reinvites: 2,
            rejoin_invitations: vec![app::GroupRejoinInvitation {
                welcome_id_hex: "cd".into(),
                welcomer_account_id_hex: "ef".into(),
                epoch: u64::MAX,
                local_state_token: "01".repeat(32),
            }],
            history_may_be_incomplete: true,
            history_notice_ids: vec!["notice".into()],
        });
        let wire = serde_json::to_value(&status).expect("serialise");
        assert_eq!(wire["pendingReinvites"], 1);
        assert_eq!(wire["failedReinvites"], 2);
        assert_eq!(wire["historyNoticeIds"], json!(["notice"]));
        assert_eq!(
            wire["rejoinInvitations"][0],
            json!({
                "welcomeIdHex": "cd",
                "welcomerAccountIdHex": "ef",
                "epoch": u64::MAX.to_string(),
                "localStateToken": "01".repeat(32),
            })
        );
        assert_eq!(
            format!("{status:?} {:?}", status.rejoin_invitations[0]),
            "GroupRecoveryStatus { .. } GroupRejoinInvitation { .. }"
        );
    }
}
