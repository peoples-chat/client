// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise's MDK v0.19.0: crates/marmot-uniffi/src/conversions/device_link.rs, linked_device.rs,
// sign_in.rs, history_import.rs and compromise_warning.rs
//! The account's devices on the wire. The commands are in commands/devices.rs. See docs/devices.md.

pub(crate) mod chats;
pub(crate) mod events;
pub(crate) mod requests;

use marmot_app as app;
use serde::{Deserialize, Serialize};
use specta::Type;

use crate::ipc::redact;

/// One emoji of the code both screens show.
#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct DeviceLinkEmoji {
    pub emoji: String,
    /// In English, for screen readers. Users compare the pictures.
    pub description: String,
}
redact!(DeviceLinkEmoji);

impl From<app::DeviceLinkEmoji> for DeviceLinkEmoji {
    fn from(value: app::DeviceLinkEmoji) -> Self {
        Self {
            emoji: value.emoji,
            description: value.description,
        }
    }
}

fn code(value: Vec<app::DeviceLinkEmoji>) -> Vec<DeviceLinkEmoji> {
    value.into_iter().map(Into::into).collect()
}

/// Why a link ended.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum DeviceLinkEndReason {
    Cancelled,
    /// The other device cancelled, or its user chose not now.
    CancelledElsewhere,
    CodesDiffer,
    /// The exchange failed a check, so the code cannot be trusted.
    VerificationFailed,
    TimedOut,
    /// Another device of the account is linking the sign-in.
    AnsweredElsewhere,
    /// The sign-in's client cannot join the device group.
    CannotLink,
    /// The sign-in was rejected on one of the account's devices.
    Rejected,
    /// Both users confirmed, but the new device was not added. What was begun may still have to be cleaned up.
    LinkFailed,
    /// The other device needs an update before it can join a post-quantum device group.
    UpdateOtherDevice,
}

impl From<app::DeviceLinkEndReason> for DeviceLinkEndReason {
    fn from(value: app::DeviceLinkEndReason) -> Self {
        use app::DeviceLinkEndReason as Native;
        match value {
            Native::Cancelled => Self::Cancelled,
            Native::CancelledElsewhere => Self::CancelledElsewhere,
            Native::CodesDiffer => Self::CodesDiffer,
            Native::VerificationFailed => Self::VerificationFailed,
            Native::TimedOut => Self::TimedOut,
            Native::AnsweredElsewhere => Self::AnsweredElsewhere,
            Native::CannotLink => Self::CannotLink,
            Native::Rejected => Self::Rejected,
            Native::LinkFailed => Self::LinkFailed,
            Native::UpdateOtherDevice => Self::UpdateOtherDevice,
        }
    }
}

/// This device's own link, as a new device.
#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum NewDeviceLinkState {
    /// Nobody answered yet: the user opens the app on a device that is signed in.
    WaitingForAnswer,
    /// Both screens show the code.
    Comparing {
        code: Vec<DeviceLinkEmoji>,
    },
    /// Confirmed here; the other device's user has not yet.
    WaitingForOtherDevice,
    /// Both confirmed. The other device is adding this one.
    Joining,
    Linked,
    Ended {
        reason: DeviceLinkEndReason,
    },
}
redact!(NewDeviceLinkState);

impl From<app::NewDeviceLinkState> for NewDeviceLinkState {
    fn from(value: app::NewDeviceLinkState) -> Self {
        use app::NewDeviceLinkState as Native;
        match value {
            Native::WaitingForAnswer => Self::WaitingForAnswer,
            Native::Comparing { code: emoji } => Self::Comparing { code: code(emoji) },
            Native::WaitingForOtherDevice => Self::WaitingForOtherDevice,
            Native::Joining => Self::Joining,
            Native::Linked => Self::Linked,
            Native::Ended { reason } => Self::Ended {
                reason: reason.into(),
            },
        }
    }
}

/// Where another device's request to be linked stands.
#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum DeviceLinkPromptState {
    /// The code is not there yet.
    Preparing,
    /// Both screens show the code.
    Comparing {
        code: Vec<DeviceLinkEmoji>,
    },
    /// Several devices asked at once, so none can be linked.
    CompetingRequests,
    /// This device answered too many requests. It tries again at `retryAt`, in Unix seconds.
    RateLimited {
        #[specta(type = u32)]
        retry_at: u64,
    },
    /// The other client lacks what `missing` names. For diagnostics, not for the screen.
    CannotLink {
        missing: Vec<String>,
    },
    /// The new device needs an update before it can join.
    UpdateNewDevice,
    /// This device needs an update before it can link the new one.
    UpdateThisDevice,
    /// The account has 20 devices.
    TooManyDevices,
    /// The user chose to link it. It has up to an hour to confirm and join.
    Linking,
    Linked,
    /// Another device added it. A name that is not known is empty.
    AddedElsewhere {
        device_label: String,
        added_by_label: String,
    },
    Ended {
        reason: DeviceLinkEndReason,
    },
}
redact!(DeviceLinkPromptState);

impl From<app::DeviceLinkPromptState> for DeviceLinkPromptState {
    fn from(value: app::DeviceLinkPromptState) -> Self {
        use app::DeviceLinkPromptState as Native;
        match value {
            Native::Preparing => Self::Preparing,
            Native::Comparing { code: emoji } => Self::Comparing { code: code(emoji) },
            Native::CompetingRequests => Self::CompetingRequests,
            Native::RateLimited { retry_at } => Self::RateLimited { retry_at },
            Native::CannotLink { missing } => Self::CannotLink { missing },
            Native::UpdateNewDevice => Self::UpdateNewDevice,
            Native::UpdateThisDevice => Self::UpdateThisDevice,
            Native::TooManyDevices => Self::TooManyDevices,
            Native::Linking => Self::Linking,
            Native::Linked => Self::Linked,
            Native::AddedElsewhere {
                device_label,
                added_by_label,
            } => Self::AddedElsewhere {
                device_label,
                added_by_label,
            },
            Native::Ended { reason } => Self::Ended {
                reason: reason.into(),
            },
        }
    }
}

/// Another device's request to be linked.
#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct DeviceLinkPrompt {
    /// What `linkDevice` and `declineDeviceLink` take. Of this run of the app only.
    pub prompt_id: String,
    /// The device's slot, once its key package was found.
    pub slot_id_hex: Option<String>,
    #[specta(type = u32)]
    pub requested_at: u64,
    pub state: DeviceLinkPromptState,
}
redact!(DeviceLinkPrompt);

impl From<app::DeviceLinkPrompt> for DeviceLinkPrompt {
    fn from(value: app::DeviceLinkPrompt) -> Self {
        Self {
            prompt_id: value.prompt_id,
            slot_id_hex: value.slot_id_hex,
            requested_at: value.requested_at,
            state: value.state.into(),
        }
    }
}

/// How far this device's move to another device group is. Only `made` is done.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum DeviceGroupMoveState {
    WaitingForWelcome,
    Joining,
    Made,
    Failed,
}

impl From<app::DeviceGroupMoveState> for DeviceGroupMoveState {
    fn from(value: app::DeviceGroupMoveState) -> Self {
        use app::DeviceGroupMoveState as Native;
        match value {
            Native::WaitingForWelcome => Self::WaitingForWelcome,
            Native::Joining => Self::Joining,
            Native::Made => Self::Made,
            Native::Failed => Self::Failed,
        }
    }
}

/// A device of the group this one moved from, to help the user recognize it. No reason to trust it.
#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct DeviceGroupMoveSibling {
    pub slot_id_hex: String,
    pub label: String,
    /// The user is not asked whether its sign-in was them.
    pub question_suppressed: bool,
}
redact!(DeviceGroupMoveSibling);

impl From<app::DeviceGroupMoveSibling> for DeviceGroupMoveSibling {
    fn from(value: app::DeviceGroupMoveSibling) -> Self {
        Self {
            slot_id_hex: value.slot_id_hex,
            label: value.label,
            question_suppressed: value.question_suppressed,
        }
    }
}

#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct DeviceGroupMoveView {
    pub move_id: String,
    pub state: DeviceGroupMoveState,
    pub old_siblings: Vec<DeviceGroupMoveSibling>,
    /// Slots that were rejected here and are devices in the group it moved to.
    pub overridden_rejection_slots: Vec<String>,
}
redact!(DeviceGroupMoveView);

impl From<app::DeviceGroupMoveView> for DeviceGroupMoveView {
    fn from(value: app::DeviceGroupMoveView) -> Self {
        Self {
            move_id: value.move_id,
            state: value.state.into(),
            old_siblings: value.old_siblings.into_iter().map(Into::into).collect(),
            overridden_rejection_slots: value.overridden_rejection_slots,
        }
    }
}

/// How many of the chats a linked device is to be added to are left. On the new device: those it has yet to join.
#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct LinkChatProgress {
    pub slot_id_hex: String,
    pub on_new_device: bool,
    pub total: u32,
    pub remaining: u32,
    /// The approver's chats that take no device of the account, left out of `total` (MDK v0.20.0).
    pub closed: u32,
}
redact!(LinkChatProgress);

impl From<app::LinkChatProgress> for LinkChatProgress {
    fn from(value: app::LinkChatProgress) -> Self {
        Self {
            slot_id_hex: value.slot_id_hex,
            on_new_device: value.on_new_device,
            total: value.total,
            remaining: value.remaining,
            closed: value.closed,
        }
    }
}

/// Linking as this device shows it.
#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct DeviceLinkSnapshot {
    pub new_device: Option<NewDeviceLinkState>,
    pub prompts: Vec<DeviceLinkPrompt>,
    pub moves: Vec<DeviceGroupMoveView>,
    /// This device cannot catch up with the others: offer `resetDeviceGroupForRepair` and a new link.
    pub device_group_stalled: bool,
    pub chat_progress: Vec<LinkChatProgress>,
}
redact!(DeviceLinkSnapshot);

impl From<app::DeviceLinkSnapshot> for DeviceLinkSnapshot {
    fn from(value: app::DeviceLinkSnapshot) -> Self {
        Self {
            new_device: value.new_device.map(Into::into),
            prompts: value.prompts.into_iter().map(Into::into).collect(),
            moves: value.moves.into_iter().map(Into::into).collect(),
            device_group_stalled: value.device_group_stalled,
            chat_progress: value.chat_progress.into_iter().map(Into::into).collect(),
        }
    }
}

/// What the user chose for a device that is linked. Offer both settings on.
#[derive(Clone, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct DeviceLinkChoices {
    /// At most 64 bytes, and not blank.
    pub label: String,
    /// Adds it to the chats of the account's devices.
    pub add_to_all_chats: bool,
    /// Brings it the history of those.
    pub bring_history: bool,
}
redact!(DeviceLinkChoices);

impl From<DeviceLinkChoices> for app::DeviceLinkChoices {
    fn from(value: DeviceLinkChoices) -> Self {
        Self {
            label: value.label.trim().to_owned(),
            add_to_all_chats: value.add_to_all_chats,
            bring_history: value.bring_history,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum LinkedDeviceStatus {
    Active,
    /// The other devices marked it.
    Inactive,
    /// It is signing out.
    Leaving,
    /// It moved to another device group.
    Moved,
}

impl From<app::LinkedDeviceStatus> for LinkedDeviceStatus {
    fn from(value: app::LinkedDeviceStatus) -> Self {
        use app::LinkedDeviceStatus as Native;
        match value {
            Native::Active => Self::Active,
            Native::Inactive => Self::Inactive,
            Native::Leaving => Self::Leaving,
            Native::Moved => Self::Moved,
        }
    }
}

/// One of the account's own devices. Never another account's. Times are Unix seconds.
#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct LinkedDevice {
    /// What the commands about it take.
    pub slot_id_hex: String,
    pub is_this_device: bool,
    /// The name the user gave it. This, the client and the platform are empty until set.
    pub label: String,
    pub client: String,
    pub platform: String,
    #[specta(type = u32)]
    pub linked_at: u64,
    /// None for the first.
    pub linked_by_slot_id_hex: Option<String>,
    pub status: LinkedDeviceStatus,
    pub add_to_all_chats: bool,
    pub bring_history: bool,
    /// Inactivity never removes it.
    pub keep_while_inactive: bool,
    /// None for this device, and until another was heard.
    #[specta(type = Option<u32>)]
    pub last_active_at: Option<u64>,
    /// This device has not heard it for 30 days. `status` has what the devices agreed on.
    pub inactive: bool,
    /// Removed here, and the others have not taken that yet.
    pub removal_pending: bool,
}
redact!(LinkedDevice);

impl From<app::LinkedDevice> for LinkedDevice {
    fn from(value: app::LinkedDevice) -> Self {
        Self {
            slot_id_hex: value.slot_id_hex,
            is_this_device: value.is_this_device,
            label: value.label,
            client: value.client,
            platform: value.platform,
            linked_at: value.linked_at,
            linked_by_slot_id_hex: value.linked_by_slot_id_hex,
            status: value.status.into(),
            add_to_all_chats: value.add_to_all_chats,
            bring_history: value.bring_history,
            keep_while_inactive: value.keep_while_inactive,
            last_active_at: value.last_active_at,
            inactive: value.inactive,
            removal_pending: value.removal_pending,
        }
    }
}

/// The settings of a device that change. What is absent stays.
#[derive(Clone, Copy, Debug, Default, Deserialize, Type)]
#[serde(rename_all = "camelCase", default)]
pub struct LinkedDeviceSettings {
    pub add_to_all_chats: Option<bool>,
    pub bring_history: Option<bool>,
    pub keep_while_inactive: Option<bool>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum UnrecognizedSignInState {
    /// Waiting for an answer.
    Prompt,
    /// Listed, without a question.
    NotNow,
    /// Another device linked it. `dismiss` ends the question here.
    LinkedElsewhere,
    /// Another device rejected it. `dismiss` ends the question here.
    RejectedElsewhere,
}

/// A sign-in of the account that this device does not know. Times are Unix seconds.
#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct UnrecognizedSignIn {
    /// What `answerSignIn` takes.
    pub slot_id_hex: String,
    /// What it says it is; empty when it says nothing.
    pub client: String,
    #[specta(type = u32)]
    pub appeared_at: u64,
    #[specta(type = u32)]
    pub last_seen_at: u64,
    /// It was there before this device: ask whether the user still has it, not whether it was them.
    pub before_this_device: bool,
    /// It stays listed after it signed out.
    pub signed_in: bool,
    pub state: UnrecognizedSignInState,
    /// For `linkedElsewhere`, when it is known.
    pub linked_by_slot_id_hex: Option<String>,
    /// A device this one linked is missing from the list. False says nothing.
    pub previously_linked_here: bool,
}
redact!(UnrecognizedSignIn);

impl From<app::UnrecognizedSignIn> for UnrecognizedSignIn {
    fn from(value: app::UnrecognizedSignIn) -> Self {
        use app::UnrecognizedSignInState as Native;
        let (state, linked_by_slot_id_hex) = match value.state {
            Native::Prompt => (UnrecognizedSignInState::Prompt, None),
            Native::NotNow => (UnrecognizedSignInState::NotNow, None),
            Native::LinkedElsewhere {
                linked_by_slot_id_hex,
            } => (
                UnrecognizedSignInState::LinkedElsewhere,
                linked_by_slot_id_hex,
            ),
            Native::RejectedElsewhere => (UnrecognizedSignInState::RejectedElsewhere, None),
        };
        Self {
            slot_id_hex: value.slot_id_hex,
            client: value.client,
            appeared_at: value.appeared_at,
            last_seen_at: value.last_seen_at,
            before_this_device: value.before_this_device,
            signed_in: value.signed_in,
            state,
            linked_by_slot_id_hex,
            previously_linked_here: value.previously_linked_here,
        }
    }
}

/// The user's answer about a sign-in.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum SignInResponse {
    /// Keeps it listed, without a question.
    NotNow,
    /// It was not the user.
    Reject,
    /// Ends a question another device answered.
    Dismiss,
}

impl From<SignInResponse> for app::SignInResponse {
    fn from(value: SignInResponse) -> Self {
        match value {
            SignInResponse::NotNow => Self::NotNow,
            SignInResponse::Reject => Self::Reject,
            SignInResponse::Dismiss => Self::Dismiss,
        }
    }
}

/// Where a chat's history from another device stands.
#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum ChatHistoryImportState {
    /// It is on its way. `retrying`: an attempt failed, and MDK tries again.
    Receiving { retrying: bool },
    Imported {
        device_slot_id_hex: String,
        /// Empty when the device has no name or is not linked any more: show "another device".
        device_label: String,
        /// In Unix seconds.
        #[specta(type = u32)]
        at: u64,
    },
}
redact!(ChatHistoryImportState);

#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ChatHistoryImport {
    pub group_id_hex: String,
    pub state: ChatHistoryImportState,
}
redact!(ChatHistoryImport);

impl From<app::ChatHistoryImport> for ChatHistoryImport {
    fn from(value: app::ChatHistoryImport) -> Self {
        use app::ChatHistoryImportState as Native;
        Self {
            group_id_hex: value.group_id_hex,
            state: match value.state {
                Native::Receiving { retrying } => ChatHistoryImportState::Receiving { retrying },
                Native::Imported { from, at } => ChatHistoryImportState::Imported {
                    device_slot_id_hex: from.device_slot_id_hex,
                    device_label: from.device_label,
                    at,
                },
            },
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum CompromiseWarningReason {
    /// A sign-in the user said was not them, on any device.
    RejectedSignIn,
    /// A key package in this device's place that it did not make. It has replaced it.
    ForeignOwnSlotKeyPackage,
}

/// Something that says that somebody else has the account's key.
#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct CompromiseWarningItem {
    pub reason: CompromiseWarningReason,
    pub slot_id_hex: String,
    /// For `foreignOwnSlotKeyPackage`.
    pub key_package_ref_hex: Option<String>,
    /// In Unix seconds.
    #[specta(type = u32)]
    pub occurred_at: u64,
}
redact!(CompromiseWarningItem);

impl From<app::CompromiseWarningItem> for CompromiseWarningItem {
    fn from(value: app::CompromiseWarningItem) -> Self {
        use app::CompromiseWarningReason as Native;
        Self {
            reason: match value.reason {
                Native::RejectedSignIn => CompromiseWarningReason::RejectedSignIn,
                Native::ForeignOwnSlotKeyPackage => {
                    CompromiseWarningReason::ForeignOwnSlotKeyPackage
                }
            },
            slot_id_hex: value.slot_id_hex,
            key_package_ref_hex: value.key_package_ref_hex,
            occurred_at: value.occurred_at,
        }
    }
}

/// A signed-in account to which other devices ask to be linked.
#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct DeviceLinkRequests {
    pub account_id_hex: String,
    /// The prompts that wait for the user. Never empty.
    pub prompt_ids: Vec<String>,
}
redact!(DeviceLinkRequests);

#[cfg(test)]
mod tests;
