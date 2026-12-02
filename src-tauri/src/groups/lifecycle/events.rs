// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise's MDK v0.19.0: crates/marmot-uniffi/src/conversions/event.rs (as far as
// whitenoise-ios/whitenoise-ios/Core/GroupChangeNotice.swift and Conversation/GroupRecoveryModel.swift use it)
//! What MDK says about groups without having been asked: that a change was not made, that a group is out of step until the
//! next start, and that a group's state has to be read again. Everything else stays in Rust.

use cgka_traits::engine::{GroupEvent, GroupHydrationQuarantineReason};
use marmot_app::MarmotAppEvent;
use serde::{Deserialize, Serialize};
use specta::Type;
use tauri::{AppHandle, Manager};
use tauri_specta::Event;

use crate::{error::OversizedArtifact, ipc::redact, runtime::AppRuntime};

/// What the user should hear about. Ids name the change, so that one that is told again is shown once.
#[derive(Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum GroupNotice {
    /// What waited for the group to settle was dropped.
    IntentRefused {
        intent_id_hex: String,
        /// Such as `invite`.
        intent_kind: String,
        /// Such as `not_group_admin`.
        reason: String,
        /// For `event_too_large`.
        artifact: Option<OversizedArtifact>,
    },
    /// A change was given up after its call returned. `groupChangesNotDelivered` keeps it until it is acknowledged.
    ChangeNotDelivered {
        commit_id_hex: String,
        intent_kind: String,
        reason: String,
    },
    /// Another change went before the account's. `outcome` is what MDK did about it; after `reissued` nothing is lost.
    ChangeSuperseded {
        commit_id_hex: String,
        kind: String,
        outcome: String,
    },
    /// The group stays out of step until the app starts again.
    RewindRestoreFailed,
}
redact!(GroupNotice);

#[derive(Clone, PartialEq, Eq, Serialize, Deserialize, Type, Event)]
#[serde(rename_all = "camelCase")]
pub struct GroupNoticeRaised {
    pub account_id_hex: String,
    pub group_id_hex: String,
    pub notice: GroupNotice,
}
redact!(GroupNoticeRaised);

/// Read the recovery status and the group again. Also sent when syncing stopped or goes on, which no window shows.
#[derive(Clone, PartialEq, Eq, Serialize, Deserialize, Type, Event)]
#[serde(rename_all = "camelCase")]
pub struct GroupStateUpdated {
    pub account_id_hex: String,
    pub group_id_hex: String,
}
redact!(GroupStateUpdated);

/// What the front end is told of one of MDK's events.
#[derive(Debug, PartialEq, Eq)]
pub(crate) enum Told {
    Notice(GroupNoticeRaised),
    Updated(GroupStateUpdated),
}

pub(crate) fn told(event: MarmotAppEvent) -> Option<Told> {
    match event {
        MarmotAppEvent::GroupStateUpdated {
            account_id_hex,
            group_id,
            ..
        } => Some(Told::Updated(GroupStateUpdated {
            account_id_hex,
            group_id_hex: hex::encode(group_id.as_slice()),
        })),
        MarmotAppEvent::GroupChangeSuperseded {
            account_id_hex,
            group_id,
            commit_id_hex,
            kind,
            outcome,
            ..
        } => Some(Told::Notice(GroupNoticeRaised {
            account_id_hex,
            group_id_hex: hex::encode(group_id.as_slice()),
            notice: GroupNotice::ChangeSuperseded {
                commit_id_hex,
                kind: kind.as_str().to_owned(),
                outcome: outcome.as_str().to_owned(),
            },
        })),
        MarmotAppEvent::GroupEvent(raised) => {
            let (group_id, notice) = match raised.event {
                GroupEvent::QueuedIntentRefused {
                    group_id,
                    intent_id,
                    intent_kind,
                    reason,
                    artifact,
                    ..
                } => (
                    group_id,
                    GroupNotice::IntentRefused {
                        intent_id_hex: hex::encode(intent_id.as_slice()),
                        intent_kind,
                        reason,
                        artifact: artifact.map(Into::into),
                    },
                ),
                GroupEvent::GroupChangeNotDelivered {
                    group_id,
                    commit_id,
                    intent_kind,
                    reason,
                    ..
                } => (
                    group_id,
                    GroupNotice::ChangeNotDelivered {
                        commit_id_hex: hex::encode(commit_id.as_slice()),
                        intent_kind,
                        reason,
                    },
                ),
                GroupEvent::GroupHydrationQuarantined {
                    group_id,
                    reason: GroupHydrationQuarantineReason::RewindRestoreFailed,
                    ..
                } => (group_id, GroupNotice::RewindRestoreFailed),
                _ => return None,
            };
            Some(Told::Notice(GroupNoticeRaised {
                account_id_hex: raised.account_id_hex,
                group_id_hex: hex::encode(group_id.as_slice()),
                notice,
            }))
        }
        _ => None,
    }
}

/// Starts telling. It ends with the app.
pub(crate) fn launch(app: &AppHandle) {
    let handle = app.clone();
    let runtime = app.state::<AppRuntime>().inner().clone();
    tauri::async_runtime::spawn(follow(runtime, move |told| {
        // The only failure is an app that is closing.
        let _ = match told {
            Told::Notice(raised) => raised.emit(&handle),
            Told::Updated(updated) => updated.emit(&handle),
        };
    }));
}

/// Follows every runtime the app opens, one after the other.
pub(crate) async fn follow(runtime: AppRuntime, tell: impl Fn(Told)) {
    let hear = |event| {
        if let Some(told) = told(event) {
            tell(told);
        }
    };
    follow_events(runtime, hear).await;
}

/// The same for what another area is told.
pub(crate) async fn follow_events(runtime: AppRuntime, hear: impl Fn(MarmotAppEvent)) {
    let mut states = runtime.subscribe();
    loop {
        states.borrow_and_update();
        // The lease is not held while waiting: the runtime could not be suspended.
        let events = runtime
            .lease()
            .ok()
            .map(|lease| lease.runtime.subscribe_events());
        if let Some(mut events) = events {
            while let Some(event) = events.recv().await {
                hear(event);
            }
        }
        if states.changed().await.is_err() {
            return;
        }
    }
}

#[cfg(test)]
mod tests {
    use cgka_traits::{GroupId, MessageId};
    use marmot_app::RuntimeGroupEvent;
    use serde_json::json;

    use super::*;

    fn group() -> GroupId {
        GroupId::new(vec![0xab, 0xcd])
    }

    fn notice(event: GroupEvent) -> Option<serde_json::Value> {
        let event = MarmotAppEvent::GroupEvent(RuntimeGroupEvent {
            account_id_hex: "me".into(),
            account_label: "label".into(),
            event,
        });
        told(event).map(|told| match told {
            Told::Notice(raised) => {
                assert_eq!(
                    (raised.account_id_hex.as_str(), raised.group_id_hex.as_str()),
                    ("me", "abcd")
                );
                assert_eq!(
                    format!("{raised:?} {:?}", raised.notice),
                    "GroupNoticeRaised { .. } GroupNotice { .. }"
                );
                serde_json::to_value(raised.notice).expect("serialise")
            }
            Told::Updated(_) => panic!("not a notice"),
        })
    }

    #[test]
    fn changes_that_were_not_made_are_told() {
        let refused = notice(GroupEvent::QueuedIntentRefused {
            group_id: group(),
            intent_id: MessageId::new(vec![1]),
            intent_kind: "invite".into(),
            reason: "event_too_large".into(),
            artifact: Some(marmot_app::OversizedArtifact::Welcome),
            size_class: None,
        });
        assert_eq!(
            refused,
            Some(json!({
                "type": "intentRefused",
                "intentIdHex": "01",
                "intentKind": "invite",
                "reason": "event_too_large",
                "artifact": "welcome",
            }))
        );
        let given_up = notice(GroupEvent::GroupChangeNotDelivered {
            group_id: group(),
            commit_id: MessageId::new(vec![2]),
            intent_kind: "update_group_data".into(),
            reason: "not_delivered".into(),
        });
        assert_eq!(
            given_up,
            Some(json!({
                "type": "changeNotDelivered",
                "commitIdHex": "02",
                "intentKind": "update_group_data",
                "reason": "not_delivered",
            }))
        );
    }

    #[test]
    fn only_a_quarantine_that_a_retry_cannot_clear_is_told() {
        use GroupHydrationQuarantineReason as Reason;
        let quarantined = |reason| {
            notice(GroupEvent::GroupHydrationQuarantined {
                group_id: group(),
                reason,
            })
        };
        assert_eq!(
            quarantined(Reason::RewindRestoreFailed),
            Some(json!({ "type": "rewindRestoreFailed" }))
        );
        assert_eq!(quarantined(Reason::OpenMlsLoadFailed), None);
        assert_eq!(notice(GroupEvent::GroupCreated { group_id: group() }), None);
    }

    #[test]
    fn a_groups_new_state_is_told_by_its_id_only() {
        let updated = told(MarmotAppEvent::GroupStateUpdated {
            account_id_hex: "me".into(),
            account_label: "label".into(),
            group_id: group(),
        });
        assert_eq!(
            updated,
            Some(Told::Updated(GroupStateUpdated {
                account_id_hex: "me".into(),
                group_id_hex: "abcd".into(),
            }))
        );
    }
}
