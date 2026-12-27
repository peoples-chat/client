// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise's MDK v0.19.0: the tests of crates/marmot-uniffi/src/conversions/device_link.rs,
// linked_device.rs, sign_in.rs, history_import.rs and compromise_warning.rs
//! What crosses the boundary.

use serde_json::{Value, json};

use super::*;

fn wire<T: Serialize>(value: T) -> Value {
    serde_json::to_value(value).expect("serialise")
}

fn slot(byte: &str) -> String {
    byte.repeat(32)
}

fn emoji() -> Vec<app::DeviceLinkEmoji> {
    // Seven, as the code has.
    let code = [
        ("🐶", "Dog"),
        ("🐱", "Cat"),
        ("🦁", "Lion"),
        ("🐎", "Horse"),
        ("🦄", "Unicorn"),
        ("🐷", "Pig"),
        ("🐘", "Elephant"),
    ];
    let code = code.map(|(emoji, description)| app::DeviceLinkEmoji {
        emoji: emoji.into(),
        description: description.into(),
    });
    code.to_vec()
}

fn code_wire() -> Value {
    emoji()
        .iter()
        .map(|e| json!({ "emoji": e.emoji, "description": e.description }))
        .collect()
}

#[test]
fn a_link_says_why_it_ended_on_both_sides() {
    use app::DeviceLinkEndReason as Reason;
    for (reason, name) in [
        (Reason::Cancelled, "cancelled"),
        (Reason::CancelledElsewhere, "cancelledElsewhere"),
        (Reason::CodesDiffer, "codesDiffer"),
        (Reason::VerificationFailed, "verificationFailed"),
        (Reason::TimedOut, "timedOut"),
        (Reason::AnsweredElsewhere, "answeredElsewhere"),
        (Reason::CannotLink, "cannotLink"),
        (Reason::Rejected, "rejected"),
        (Reason::LinkFailed, "linkFailed"),
    ] {
        let expected = json!({ "type": "ended", "reason": name });
        let new = app::NewDeviceLinkState::Ended { reason };
        assert_eq!(wire(NewDeviceLinkState::from(new)), expected);
        let prompt = app::DeviceLinkPromptState::Ended { reason };
        assert_eq!(wire(DeviceLinkPromptState::from(prompt)), expected);
    }
}

#[test]
fn a_new_devices_stages_stay_distinct_and_the_code_keeps_its_order() {
    use app::NewDeviceLinkState as State;
    for (state, expected) in [
        (
            State::WaitingForAnswer,
            json!({ "type": "waitingForAnswer" }),
        ),
        (
            State::Comparing { code: emoji() },
            json!({ "type": "comparing", "code": code_wire() }),
        ),
        (
            State::WaitingForOtherDevice,
            json!({ "type": "waitingForOtherDevice" }),
        ),
        (State::Joining, json!({ "type": "joining" })),
        (State::Linked, json!({ "type": "linked" })),
    ] {
        assert_eq!(wire(NewDeviceLinkState::from(state)), expected);
    }
}

#[test]
fn a_prompt_has_what_its_state_needs() {
    use app::DeviceLinkPromptState as State;
    let lacks = "app_component:0x8004";
    for (state, expected) in [
        (State::Preparing, json!({ "type": "preparing" })),
        (
            State::Comparing { code: emoji() },
            json!({ "type": "comparing", "code": code_wire() }),
        ),
        (
            State::CompetingRequests,
            json!({ "type": "competingRequests" }),
        ),
        (
            State::RateLimited { retry_at: 135 },
            json!({ "type": "rateLimited", "retryAt": 135 }),
        ),
        (
            State::CannotLink {
                missing: vec![lacks.into()],
            },
            json!({ "type": "cannotLink", "missing": [lacks] }),
        ),
        (State::TooManyDevices, json!({ "type": "tooManyDevices" })),
        (State::Linking, json!({ "type": "linking" })),
        (State::Linked, json!({ "type": "linked" })),
        (
            State::AddedElsewhere {
                device_label: "Tablet".into(),
                added_by_label: "Laptop".into(),
            },
            json!({ "type": "addedElsewhere", "deviceLabel": "Tablet", "addedByLabel": "Laptop" }),
        ),
    ] {
        assert_eq!(wire(DeviceLinkPromptState::from(state)), expected);
    }
}

#[test]
fn a_snapshot_has_the_prompts_the_moves_and_the_progress() {
    use app::DeviceGroupMoveState as State;
    let states = [
        (State::WaitingForWelcome, "waitingForWelcome"),
        (State::Joining, "joining"),
        (State::Made, "made"),
        (State::Failed, "failed"),
    ];
    let moved = |(state, _)| app::DeviceGroupMoveView {
        move_id: "move".into(),
        state,
        old_siblings: vec![app::DeviceGroupMoveSibling {
            slot_id_hex: slot("11"),
            label: "Desk".into(),
            question_suppressed: true,
        }],
        overridden_rejection_slots: vec![slot("22")],
    };
    let snapshot = DeviceLinkSnapshot::from(app::DeviceLinkSnapshot {
        new_device: Some(app::NewDeviceLinkState::Joining),
        prompts: vec![app::DeviceLinkPrompt {
            prompt_id: "prompt".into(),
            slot_id_hex: None,
            requested_at: 7,
            state: app::DeviceLinkPromptState::Preparing,
        }],
        moves: states.map(moved).to_vec(),
        device_group_stalled: true,
        chat_progress: vec![app::LinkChatProgress {
            slot_id_hex: slot("33"),
            on_new_device: true,
            total: 5,
            remaining: 2,
            closed: 4,
        }],
    });
    assert_eq!(format!("{snapshot:?}"), "DeviceLinkSnapshot { .. }");
    let moved = |(_, state)| {
        json!({
            "moveId": "move",
            "state": state,
            "oldSiblings": [{
                "slotIdHex": slot("11"),
                "label": "Desk",
                "questionSuppressed": true,
            }],
            "overriddenRejectionSlots": [slot("22")],
        })
    };
    assert_eq!(
        wire(snapshot),
        json!({
            "newDevice": { "type": "joining" },
            "prompts": [{
                "promptId": "prompt",
                "slotIdHex": null,
                "requestedAt": 7,
                "state": { "type": "preparing" },
            }],
            "moves": states.map(moved),
            "deviceGroupStalled": true,
            "chatProgress": [{
                "slotIdHex": slot("33"),
                "onNewDevice": true,
                "total": 5,
                "remaining": 2,
                "closed": 4,
            }],
        })
    );
}

#[test]
fn a_linked_device_keeps_its_status_and_settings() {
    use app::LinkedDeviceStatus as Status;
    for (status, name) in [
        (Status::Active, "active"),
        (Status::Inactive, "inactive"),
        (Status::Leaving, "leaving"),
        (Status::Moved, "moved"),
    ] {
        let device = LinkedDevice::from(app::LinkedDevice {
            slot_id_hex: slot("11"),
            is_this_device: false,
            label: "Phone".into(),
            client: "peoples.chat".into(),
            platform: "iOS".into(),
            linked_at: 10,
            linked_by_slot_id_hex: Some(slot("22")),
            status,
            add_to_all_chats: true,
            bring_history: false,
            keep_while_inactive: true,
            last_active_at: Some(20),
            inactive: false,
            removal_pending: true,
        });
        assert_eq!(format!("{device:?}"), "LinkedDevice { .. }");
        assert_eq!(
            wire(device),
            json!({
                "slotIdHex": slot("11"),
                "isThisDevice": false,
                "label": "Phone",
                "client": "peoples.chat",
                "platform": "iOS",
                "linkedAt": 10,
                "linkedBySlotIdHex": slot("22"),
                "status": name,
                "addToAllChats": true,
                "bringHistory": false,
                "keepWhileInactive": true,
                "lastActiveAt": 20,
                "inactive": false,
                "removalPending": true,
            })
        );
    }
}

#[test]
fn only_a_sign_in_that_was_linked_elsewhere_has_a_linker() {
    use app::UnrecognizedSignInState as State;
    let linked = |by: Option<String>| State::LinkedElsewhere {
        linked_by_slot_id_hex: by,
    };
    let linker = slot("33");
    for (state, name, linker) in [
        (State::Prompt, "prompt", None),
        (State::NotNow, "notNow", None),
        (linked(None), "linkedElsewhere", None),
        (
            linked(Some(linker.clone())),
            "linkedElsewhere",
            Some(linker),
        ),
        (State::RejectedElsewhere, "rejectedElsewhere", None),
    ] {
        let sign_in = UnrecognizedSignIn::from(app::UnrecognizedSignIn {
            slot_id_hex: slot("11"),
            client: "Phone".into(),
            appeared_at: 17,
            last_seen_at: 29,
            before_this_device: true,
            signed_in: false,
            state,
            previously_linked_here: true,
            other_pq_key: false,
        });
        assert_eq!(
            wire(sign_in),
            json!({
                "slotIdHex": slot("11"),
                "client": "Phone",
                "appearedAt": 17,
                "lastSeenAt": 29,
                "beforeThisDevice": true,
                "signedIn": false,
                "state": name,
                "linkedBySlotIdHex": linker,
                "previouslyLinkedHere": true,
            })
        );
    }
}

#[test]
fn what_the_front_end_sends_becomes_what_mdk_takes() {
    for (name, native) in [
        ("notNow", app::SignInResponse::NotNow),
        ("reject", app::SignInResponse::Reject),
        ("dismiss", app::SignInResponse::Dismiss),
    ] {
        let response: SignInResponse = serde_json::from_value(json!(name)).expect("a response");
        assert_eq!(app::SignInResponse::from(response), native);
    }
    let choices = json!({ "label": "  Phone ", "addToAllChats": true, "bringHistory": false });
    let choices: DeviceLinkChoices = serde_json::from_value(choices).expect("choices");
    assert_eq!(format!("{choices:?}"), "DeviceLinkChoices { .. }");
    let native = app::DeviceLinkChoices::from(choices);
    assert_eq!(native.label, "Phone");
    assert!(native.add_to_all_chats && !native.bring_history);
    let settings = json!({ "bringHistory": false });
    let settings: LinkedDeviceSettings = serde_json::from_value(settings).expect("settings");
    assert_eq!(settings.bring_history, Some(false));
    assert_eq!(settings.add_to_all_chats, None);
    assert_eq!(settings.keep_while_inactive, None);
}

#[test]
fn history_is_on_its_way_or_from_a_device() {
    for retrying in [false, true] {
        let import = ChatHistoryImport::from(app::ChatHistoryImport {
            group_id_hex: slot("ab"),
            state: app::ChatHistoryImportState::Receiving { retrying },
        });
        assert_eq!(
            wire(import),
            json!({
                "groupIdHex": slot("ab"),
                "state": { "type": "receiving", "retrying": retrying },
            })
        );
    }
    let import = ChatHistoryImport::from(app::ChatHistoryImport {
        group_id_hex: slot("cd"),
        state: app::ChatHistoryImportState::Imported {
            from: app::HistoryImportSource {
                device_slot_id_hex: slot("11"),
                device_label: "Desk".into(),
            },
            at: 71,
        },
    });
    assert_eq!(
        wire(import)["state"],
        json!({
            "type": "imported",
            "deviceSlotIdHex": slot("11"),
            "deviceLabel": "Desk",
            "at": 71,
        })
    );
}

#[test]
fn a_warning_names_the_slot_and_the_key_package_that_was_found() {
    use app::CompromiseWarningReason as Reason;
    for (reason, name, package) in [
        (Reason::RejectedSignIn, "rejectedSignIn", None),
        (
            Reason::ForeignOwnSlotKeyPackage,
            "foreignOwnSlotKeyPackage",
            Some(slot("22")),
        ),
    ] {
        let item = CompromiseWarningItem::from(app::CompromiseWarningItem {
            reason,
            slot_id_hex: slot("11"),
            key_package_ref_hex: package.clone(),
            occurred_at: 73,
        });
        assert_eq!(
            wire(item),
            json!({
                "reason": name,
                "slotIdHex": slot("11"),
                "keyPackageRefHex": package,
                "occurredAt": 73,
            })
        );
    }
}
