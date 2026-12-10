// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise's whitenoise-mac/whitenoise-mac/Features/Devices/ClosedChatsViewModel.swift (the closed
// chats and their reasons, which chats are listed, when to read again) and GroupAccountDevicesViewModel.swift (a chat's
// readiness record); and from MDK v0.22.0: crates/marmot-uniffi/src/conversions/device_link.rs and group.rs
// (ChatClosedToLinkedDevicesFfi, AccountDevicesReadinessFfi)
//! Chat by chat, whether the account's linked devices are in it, and why not. See docs/devices.md.

use std::collections::HashMap;

use marmot_app as app;
use serde::Serialize;
use specta::Type;

use crate::{error::AccountDevicesActivation, ipc::redact};

/// Why a chat takes no device of the account, linked or not.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum ClosedChatReason {
    /// The chat has not turned linked devices on. `activation` says what that waits on.
    AccountDevicesOff,
    /// The chat names no relays a new device's invitation can go through.
    ChatRelays,
    /// The chat already holds the account's limit of 20 devices. Removing a device frees one.
    DeviceLimitReached,
}

impl From<app::ChatClosedToLinkedDevicesReason> for ClosedChatReason {
    fn from(value: app::ChatClosedToLinkedDevicesReason) -> Self {
        use app::ChatClosedToLinkedDevicesReason as Native;
        match value {
            Native::AccountDevicesOff => Self::AccountDevicesOff,
            Native::ChatRelays => Self::ChatRelays,
            Native::DeviceLimitReached => Self::DeviceLimitReached,
        }
    }
}

/// What one account's devices hold back in a chat.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum AccountDevicesBlock {
    /// One of its devices runs an app that has to be updated.
    NeedsUpdate,
    /// One of its devices has to rejoin the chat.
    NeedsReplacement,
    /// It has more devices in the chat than the limit of 20.
    DeviceLimitExceeded,
}

impl From<app::AppAccountDevicesBlock> for AccountDevicesBlock {
    fn from(value: app::AppAccountDevicesBlock) -> Self {
        use app::AppAccountDevicesBlock as Native;
        match value {
            Native::NeedsUpdate => Self::NeedsUpdate,
            Native::NeedsReplacement => Self::NeedsReplacement,
            Native::DeviceLimitExceeded => Self::DeviceLimitExceeded,
        }
    }
}

/// An account that holds linked devices back in a chat. Names no device, and says not how many.
#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct AccountDevicesBlocker {
    pub account_id_hex: String,
    pub block: AccountDevicesBlock,
}
redact!(AccountDevicesBlocker);

/// What turning linked devices on in one chat waits on, as far as this account may be told.
#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct AccountDevicesReadiness {
    /// The chat's reason, for every member. `notAdmin` comes after every other reason.
    pub activation: AccountDevicesActivation,
    /// What this account's own devices hold back, if anything.
    pub own_account: Option<AccountDevicesBlock>,
    /// The accounts that hold it back. Filled for an admin only: empty says nothing to anyone else.
    pub blocking_accounts: Vec<AccountDevicesBlocker>,
}
redact!(AccountDevicesReadiness);

impl From<app::AppAccountDevicesReadiness> for AccountDevicesReadiness {
    fn from(value: app::AppAccountDevicesReadiness) -> Self {
        Self {
            activation: value.activation.into(),
            own_account: value.own_account.map(Into::into),
            blocking_accounts: value
                .blocking_accounts
                .into_iter()
                .map(|blocker| AccountDevicesBlocker {
                    account_id_hex: blocker.account_id_hex,
                    block: blocker.block.into(),
                })
                .collect(),
        }
    }
}

/// Where one chat stands for the account's linked devices.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Type)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum LinkedDeviceChatState {
    /// As many of the account's devices are in the chat as it has active devices.
    Arrived,
    /// Fewer are. MDK says not why: the device may still be added, be offline, or not meet the chat's requirements.
    Waiting,
    /// No device of the account can be added.
    Closed {
        reason: ClosedChatReason,
        /// The chat's reason for whether linked devices can be turned on: what `accountDevicesOff` waits on,
        /// `alreadyEnabled` for the other reasons.
        activation: AccountDevicesActivation,
    },
}

#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct LinkedDeviceChat {
    pub group_id_hex: String,
    pub state: LinkedDeviceChatState,
    /// How many of the account's devices are in the chat, this one included.
    pub devices_here: u32,
}
redact!(LinkedDeviceChat);

/// The account's chats, in the order of the chat list, and how many are in each state.
#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct LinkedDeviceChats {
    /// The account's active devices, this one included, that each chat is measured against. 0 until this device is
    /// linked, and then `chats` is empty.
    pub devices: u32,
    pub chats: Vec<LinkedDeviceChat>,
    pub arrived: u32,
    pub waiting: u32,
    pub closed: u32,
}
redact!(LinkedDeviceChats);

/// The devices a chat is measured against: active, and not being removed. An inactive device is added to no chat.
pub(crate) fn counted_devices(devices: &[app::LinkedDevice]) -> u32 {
    let counted = devices.iter().filter(|device| {
        device.status == app::LinkedDeviceStatus::Active && !device.removal_pending
    });
    u32::try_from(counted.count()).unwrap_or(u32::MAX)
}

/// The chats a linked device can be in: those the account is a member of, has accepted, and that are not disbanded.
pub(crate) fn measured_chats(rows: &[app::ChatListRow]) -> impl Iterator<Item = &str> {
    rows.iter()
        .filter(|row| {
            row.self_membership == app::SelfMembership::Member
                && !row.pending_confirmation
                && row.lifecycle_state != cgka_traits::GroupLifecycleState::Disbanded
        })
        .map(|row| row.group_id_hex.as_str())
}

/// Each chat's state, from MDK's closed chats and how many of the account's devices each chat holds.
pub(crate) fn linked_device_chats<'a>(
    devices: u32,
    chats: impl IntoIterator<Item = (&'a str, u32)>,
    closed: Vec<app::ChatClosedToLinkedDevices>,
) -> LinkedDeviceChats {
    let mut list = LinkedDeviceChats {
        devices,
        chats: Vec::new(),
        arrived: 0,
        waiting: 0,
        closed: 0,
    };
    if devices == 0 {
        return list;
    }
    let mut closed: HashMap<String, app::ChatClosedToLinkedDevices> = closed
        .into_iter()
        .map(|chat| (chat.group_id_hex.to_ascii_lowercase(), chat))
        .collect();
    for (group_id_hex, devices_here) in chats {
        let state = match closed.remove(&group_id_hex.to_ascii_lowercase()) {
            Some(chat) => {
                list.closed += 1;
                LinkedDeviceChatState::Closed {
                    reason: chat.reason.into(),
                    activation: chat.activation.into(),
                }
            }
            None if devices_here >= devices => {
                list.arrived += 1;
                LinkedDeviceChatState::Arrived
            }
            None => {
                list.waiting += 1;
                LinkedDeviceChatState::Waiting
            }
        };
        list.chats.push(LinkedDeviceChat {
            group_id_hex: group_id_hex.to_owned(),
            state,
            devices_here,
        });
    }
    list
}

#[cfg(test)]
mod tests {
    use serde_json::{Value, json};

    use super::*;

    fn wire(value: impl Serialize) -> Value {
        serde_json::to_value(value).expect("serialise")
    }

    fn closed(
        group: &str,
        reason: app::ChatClosedToLinkedDevicesReason,
        activation: app::AppAccountDevicesActivation,
    ) -> app::ChatClosedToLinkedDevices {
        app::ChatClosedToLinkedDevices {
            group_id_hex: group.to_owned(),
            reason,
            activation,
        }
    }

    #[test]
    fn each_reason_mdk_gives_for_a_closed_chat_is_kept() {
        use app::ChatClosedToLinkedDevicesReason as Native;
        for (native, wired) in [
            (Native::AccountDevicesOff, "accountDevicesOff"),
            (Native::ChatRelays, "chatRelays"),
            (Native::DeviceLimitReached, "deviceLimitReached"),
        ] {
            assert_eq!(wire(ClosedChatReason::from(native)), json!(wired));
        }
    }

    #[test]
    fn each_activation_reason_is_kept_with_a_closed_chat() {
        use app::AppAccountDevicesActivation as Native;
        for (native, wired) in [
            (Native::Eligible, "eligible"),
            (Native::NotAdmin, "notAdmin"),
            (Native::AlreadyEnabled, "alreadyEnabled"),
            (Native::LegacyGroup, "legacyGroup"),
            (Native::MembersNeedUpdate, "membersNeedUpdate"),
            (Native::DevicesNeedReplacement, "devicesNeedReplacement"),
            (Native::DeviceLimitExceeded, "deviceLimitExceeded"),
        ] {
            let off = app::ChatClosedToLinkedDevicesReason::AccountDevicesOff;
            let list = linked_device_chats(2, [("aa", 1)], vec![closed("aa", off, native)]);
            assert_eq!(
                wire(&list.chats[0].state),
                json!({ "type": "closed", "reason": "accountDevicesOff", "activation": wired })
            );
        }
    }

    #[test]
    fn a_readiness_record_keeps_each_block_and_the_blocking_accounts() {
        use app::AppAccountDevicesBlock as Native;
        for (native, wired) in [
            (Native::NeedsUpdate, "needsUpdate"),
            (Native::NeedsReplacement, "needsReplacement"),
            (Native::DeviceLimitExceeded, "deviceLimitExceeded"),
        ] {
            let readiness = AccountDevicesReadiness::from(app::AppAccountDevicesReadiness {
                activation: app::AppAccountDevicesActivation::MembersNeedUpdate,
                own_account: Some(native),
                blocking_accounts: vec![app::AppAccountDevicesBlocker {
                    account_id_hex: "bob".to_owned(),
                    block: native,
                }],
            });
            assert_eq!(
                wire(&readiness),
                json!({
                    "activation": "membersNeedUpdate",
                    "ownAccount": wired,
                    "blockingAccounts": [{ "accountIdHex": "bob", "block": wired }],
                })
            );
            assert_eq!(format!("{readiness:?}"), "AccountDevicesReadiness { .. }");
        }
        let ready = AccountDevicesReadiness::from(app::AppAccountDevicesReadiness {
            activation: app::AppAccountDevicesActivation::Eligible,
            own_account: None,
            blocking_accounts: Vec::new(),
        });
        let expected =
            json!({ "activation": "eligible", "ownAccount": null, "blockingAccounts": [] });
        assert_eq!(wire(ready), expected);
    }

    #[test]
    fn a_chat_has_arrived_when_it_holds_every_active_device_and_waits_otherwise() {
        use app::{
            AppAccountDevicesActivation as Activation, ChatClosedToLinkedDevicesReason as Reason,
        };
        let list = linked_device_chats(
            3,
            [("aa", 3), ("bb", 2), ("CC", 1), ("dd", 4), ("ee", 1)],
            vec![
                closed("cc", Reason::ChatRelays, Activation::AlreadyEnabled),
                closed("ee", Reason::DeviceLimitReached, Activation::AlreadyEnabled),
                // Not one of the chats measured: left out.
                closed("ff", Reason::AccountDevicesOff, Activation::NotAdmin),
            ],
        );
        assert_eq!(
            wire(&list),
            json!({
                "devices": 3,
                "chats": [
                    { "groupIdHex": "aa", "state": { "type": "arrived" }, "devicesHere": 3 },
                    { "groupIdHex": "bb", "state": { "type": "waiting" }, "devicesHere": 2 },
                    {
                        "groupIdHex": "CC",
                        "state": { "type": "closed", "reason": "chatRelays", "activation": "alreadyEnabled" },
                        "devicesHere": 1,
                    },
                    { "groupIdHex": "dd", "state": { "type": "arrived" }, "devicesHere": 4 },
                    {
                        "groupIdHex": "ee",
                        "state": { "type": "closed", "reason": "deviceLimitReached", "activation": "alreadyEnabled" },
                        "devicesHere": 1,
                    },
                ],
                "arrived": 2,
                "waiting": 1,
                "closed": 2,
            })
        );
        assert_eq!(format!("{:?}", list), "LinkedDeviceChats { .. }");
    }

    #[test]
    fn a_device_that_is_not_linked_has_no_chats_to_wait_for() {
        let list = linked_device_chats(0, [("aa", 1)], Vec::new());
        let expected =
            json!({ "devices": 0, "chats": [], "arrived": 0, "waiting": 0, "closed": 0 });
        assert_eq!(wire(list), expected);
    }

    fn device(status: app::LinkedDeviceStatus, removal_pending: bool) -> app::LinkedDevice {
        app::LinkedDevice {
            slot_id_hex: "ab".repeat(32),
            is_this_device: false,
            label: String::new(),
            client: String::new(),
            platform: String::new(),
            linked_at: 0,
            linked_by_slot_id_hex: None,
            status,
            add_to_all_chats: true,
            bring_history: true,
            keep_while_inactive: false,
            last_active_at: None,
            inactive: false,
            removal_pending,
        }
    }

    #[test]
    fn only_active_devices_that_are_not_being_removed_are_counted() {
        use app::LinkedDeviceStatus as Status;
        let devices = [
            device(Status::Active, false),
            device(Status::Active, false),
            device(Status::Active, true),
            device(Status::Inactive, false),
            device(Status::Leaving, false),
            device(Status::Moved, false),
        ];
        assert_eq!(counted_devices(&devices), 2);
        assert_eq!(counted_devices(&[]), 0);
    }
}
