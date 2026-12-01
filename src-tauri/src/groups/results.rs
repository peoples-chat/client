// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise's MDK v0.19.0: crates/marmot-uniffi/src/commands/group.rs (options), conversions/group.rs
// (outcomes, results) and conversions/chat_list.rs (existing direct conversations).
//! What creating and changing a group takes, and what it answers.

use marmot_app as app;
use serde::{Deserialize, Serialize};
use specta::Type;

use super::{
    record::GroupRecord,
    state::{GroupConversationSnapshot, GroupDetails, GroupManagementState},
};
use crate::{
    chats::{ChatListRow, GroupLifecycleState},
    error::{CommandError, EventSizeClass},
    ipc::{SelfMembership, redact},
    messages::SendSummary,
    people::decode_picture,
};

/// A picture for a new group. MDK encrypts it, and uses `sourceUrl` only when a member's app knows pictures at an address
/// but no encrypted ones.
#[derive(Clone, Default, PartialEq, Eq, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct InitialGroupImage {
    /// Base64.
    pub data: String,
    pub media_type: String,
    pub source_url: Option<String>,
    pub dim: Option<String>,
    pub thumbhash: Option<String>,
}
redact!(InitialGroupImage);

#[derive(Clone, Default, PartialEq, Eq, Deserialize, Type)]
#[serde(rename_all = "camelCase", default)]
pub struct CreateGroupOptions {
    pub description: Option<String>,
    pub initial_image: Option<InitialGroupImage>,
    /// 0: messages stay, and members' apps need not know of disappearing ones.
    #[specta(type = u32)]
    pub disappearing_message_secs: u64,
}
redact!(CreateGroupOptions);

impl TryFrom<CreateGroupOptions> for app::AppCreateGroupOptions {
    type Error = CommandError;

    fn try_from(options: CreateGroupOptions) -> Result<Self, CommandError> {
        let initial_image = options
            .initial_image
            .map(|image| {
                Ok::<_, CommandError>(app::AppInitialGroupImage {
                    plaintext: decode_picture(&image.data)?,
                    media_type: image.media_type,
                    source_url: image.source_url,
                    dim: image.dim,
                    thumbhash: image.thumbhash,
                })
            })
            .transpose()?;
        Ok(Self {
            description: options.description.unwrap_or_default(),
            initial_image,
            disappearing_message_secs: options.disappearing_message_secs,
            ..Default::default()
        })
    }
}

/// A direct chat that is there already.
#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ExistingDirectConversation {
    pub group_id_hex: String,
    /// It can be opened instead of creating another one.
    pub reusable: bool,
    pub lifecycle_state: GroupLifecycleState,
    pub self_membership: SelfMembership,
    pub pending_confirmation: bool,
    pub leave_request_pending: bool,
    pub disbanding: bool,
    pub archived: bool,
    /// Unix seconds.
    #[specta(type = u32)]
    pub activity_sort_at: u64,
}
redact!(ExistingDirectConversation);

impl From<app::ExistingDirectConversation> for ExistingDirectConversation {
    fn from(value: app::ExistingDirectConversation) -> Self {
        Self {
            group_id_hex: value.group_id_hex,
            reusable: value.reusable,
            lifecycle_state: value.lifecycle_state.into(),
            self_membership: value.self_membership.into(),
            pending_confirmation: value.pending_confirmation,
            leave_request_pending: value.leave_request_pending,
            disbanding: value.disbanding,
            archived: value.archived,
            activity_sort_at: value.activity_sort_at,
        }
    }
}

/// How many of the people that were picked MDK has what it needs to add.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct MemberKeyPackagePrewarmSummary {
    pub requested_members: u32,
    pub unique_members: u32,
    pub reused_members: u32,
    pub network_resolved_members: u32,
}

impl From<app::MemberKeyPackagePrewarmSummary> for MemberKeyPackagePrewarmSummary {
    fn from(value: app::MemberKeyPackagePrewarmSummary) -> Self {
        let count = |value: u64| u32::try_from(value).unwrap_or(u32::MAX);
        Self {
            requested_members: count(value.requested_members),
            unique_members: count(value.unique_members),
            reused_members: count(value.reused_members),
            network_resolved_members: count(value.network_resolved_members),
        }
    }
}

/// Whether somebody could be added. Not whether the invitation reached them.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum MemberResolutionStatus {
    Selected,
    MissingKeyPackage,
    /// All their key packages are of an outdated app.
    ObsoleteKeyPackage,
    InvalidKeyPackage,
    IncompatibleKeyPackage,
    /// No relay to send them an invitation over.
    MissingInboxRoute,
    /// The relays did not answer. It can be tried again.
    Incomplete,
}

impl From<app::MemberResolutionStatus> for MemberResolutionStatus {
    fn from(value: app::MemberResolutionStatus) -> Self {
        use app::MemberResolutionStatus as Native;
        match value {
            Native::Selected => Self::Selected,
            Native::MissingKeyPackage => Self::MissingKeyPackage,
            Native::ObsoleteKeyPackage => Self::ObsoleteKeyPackage,
            Native::InvalidKeyPackage => Self::InvalidKeyPackage,
            Native::IncompatibleKeyPackage => Self::IncompatibleKeyPackage,
            Native::MissingInboxRoute => Self::MissingInboxRoute,
            Native::Incomplete => Self::Incomplete,
        }
    }
}

#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct MemberResolutionOutcome {
    pub account_id_hex: String,
    pub status: MemberResolutionStatus,
    pub selected_device_count: u32,
}
redact!(MemberResolutionOutcome);

fn outcomes(values: Vec<app::MemberResolutionOutcome>) -> Vec<MemberResolutionOutcome> {
    values
        .into_iter()
        .map(|value| MemberResolutionOutcome {
            account_id_hex: value.account_id_hex,
            status: value.status.into(),
            selected_device_count: value.selected_device_count,
        })
        .collect()
}

/// A new group, and its row as the chat list has it.
#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct CreatedGroup {
    pub group_id_hex: String,
    pub chat_list_row: ChatListRow,
}
redact!(CreatedGroup);

/// The group without those who could not be added. `created` is none when that is everybody who was asked for.
#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct GroupCreationResult {
    pub created: Option<CreatedGroup>,
    /// In the order of the request.
    pub member_outcomes: Vec<MemberResolutionOutcome>,
}
redact!(GroupCreationResult);

impl From<app::GroupMemberResult<app::CreatedGroup>> for GroupCreationResult {
    fn from(value: app::GroupMemberResult<app::CreatedGroup>) -> Self {
        Self {
            created: value.operation.map(|created| CreatedGroup {
                group_id_hex: hex::encode(created.group_id.as_slice()),
                chat_list_row: created.chat_list_row.into(),
            }),
            member_outcomes: outcomes(value.member_outcomes),
        }
    }
}

/// `summary` is none when nobody could be added: nothing was changed.
#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct InviteMembersResult {
    pub summary: Option<SendSummary>,
    /// In the order of the request.
    pub member_outcomes: Vec<MemberResolutionOutcome>,
}
redact!(InviteMembersResult);

impl From<app::GroupMemberResult<app::SendSummary>> for InviteMembersResult {
    fn from(value: app::GroupMemberResult<app::SendSummary>) -> Self {
        Self {
            summary: value.operation.map(Into::into),
            member_outcomes: outcomes(value.member_outcomes),
        }
    }
}

/// An invitation of members, and the group after it.
#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct GroupInviteResult {
    pub invite: InviteMembersResult,
    pub details: GroupDetails,
    pub management_state: GroupManagementState,
}
redact!(GroupInviteResult);

impl GroupInviteResult {
    pub(crate) fn new(invite: InviteMembersResult, after: GroupConversationSnapshot) -> Self {
        Self {
            invite,
            details: after.details,
            management_state: after.management_state,
        }
    }
}

/// A change, and the group after it.
#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct GroupMutationResult {
    pub summary: SendSummary,
    pub details: GroupDetails,
    pub management_state: GroupManagementState,
}
redact!(GroupMutationResult);

impl GroupMutationResult {
    pub(crate) fn new(summary: app::SendSummary, after: GroupConversationSnapshot) -> Self {
        Self {
            summary: summary.into(),
            details: after.details,
            management_state: after.management_state,
        }
    }
}

#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct GroupInviteDeclineResult {
    pub group: GroupRecord,
    pub summary: SendSummary,
}
redact!(GroupInviteDeclineResult);

impl From<app::GroupInviteDeclineResult> for GroupInviteDeclineResult {
    fn from(value: app::GroupInviteDeclineResult) -> Self {
        Self {
            group: value.group.into(),
            summary: value.summary.into(),
        }
    }
}

/// An invitation that is still owed to somebody who was added. MDK goes on sending it.
#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct PendingWelcomeDelivery {
    pub group_id_hex: String,
    pub message_id_hex: String,
    pub recipient_hex: String,
    /// Unix seconds.
    #[specta(type = u32)]
    pub recorded_at: u64,
    /// Set when a relay refused it for its size, as far as that is known. It may have been delivered all the same.
    pub size_class: Option<EventSizeClass>,
}
redact!(PendingWelcomeDelivery);

impl From<app::PendingWelcomeDelivery> for PendingWelcomeDelivery {
    fn from(value: app::PendingWelcomeDelivery) -> Self {
        Self {
            group_id_hex: value.group_id_hex,
            message_id_hex: value.message_id_hex,
            recipient_hex: value.recipient_hex,
            recorded_at: value.recorded_at,
            size_class: value.size_class.map(Into::into),
        }
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    fn options(value: serde_json::Value) -> Result<app::AppCreateGroupOptions, CommandError> {
        serde_json::from_value::<CreateGroupOptions>(value)
            .expect("the options' shape")
            .try_into()
    }

    #[test]
    fn no_options_are_a_plain_group() {
        let plain = options(json!({})).expect("options");
        assert_eq!(plain, app::AppCreateGroupOptions::default());
    }

    #[test]
    fn every_option_reaches_mdk() {
        let full = options(json!({
            "description": "About",
            "initialImage": {
                "data": "AQID",
                "mediaType": "image/png",
                "sourceUrl": "https://pictures.example/a.png",
                "dim": "1x1",
                "thumbhash": "hash",
            },
            "disappearingMessageSecs": 3600,
        }))
        .expect("options");
        assert_eq!(full.description, "About");
        assert_eq!(full.disappearing_message_secs, 3600);
        let image = full.initial_image.expect("an image");
        assert_eq!(image.plaintext, [1, 2, 3]);
        assert_eq!(image.media_type, "image/png");
        assert_eq!(
            image.source_url.as_deref(),
            Some("https://pictures.example/a.png")
        );
        assert_eq!(image.dim.as_deref(), Some("1x1"));
        assert_eq!(image.thumbhash.as_deref(), Some("hash"));
        assert!(full.initial_admins.is_empty() && full.relays.is_none());
    }

    #[test]
    fn a_picture_that_is_not_base64_is_refused() {
        let image = json!({ "data": "not base64!", "mediaType": "image/png" });
        let refused = options(json!({ "initialImage": image })).expect_err("refused");
        assert_eq!(refused.code(), "InvalidMediaReference");
    }

    #[test]
    fn every_status_has_its_own_name() {
        use app::MemberResolutionStatus as Native;
        for (native, wire) in [
            (Native::Selected, "selected"),
            (Native::MissingKeyPackage, "missingKeyPackage"),
            (Native::ObsoleteKeyPackage, "obsoleteKeyPackage"),
            (Native::InvalidKeyPackage, "invalidKeyPackage"),
            (Native::IncompatibleKeyPackage, "incompatibleKeyPackage"),
            (Native::MissingInboxRoute, "missingInboxRoute"),
            (Native::Incomplete, "incomplete"),
        ] {
            let status = MemberResolutionStatus::from(native);
            assert_eq!(serde_json::to_value(status).expect("serialise"), wire);
        }
    }

    #[test]
    fn an_owed_invitation_keeps_what_is_known_of_its_size() {
        let native = |size_class| app::PendingWelcomeDelivery {
            group_id_hex: "ab".into(),
            message_id_hex: "cd".into(),
            recipient_hex: "ef".into(),
            recorded_at: 7,
            size_class,
        };
        let size = app::EventSizeClass::From64To128Kib;
        let owed = PendingWelcomeDelivery::from(native(Some(size)));
        assert_eq!(
            serde_json::to_value(owed).expect("serialise"),
            json!({
                "groupIdHex": "ab",
                "messageIdHex": "cd",
                "recipientHex": "ef",
                "recordedAt": 7,
                "sizeClass": "from64To128Kib",
            })
        );
        assert!(
            PendingWelcomeDelivery::from(native(None))
                .size_class
                .is_none()
        );
    }

    #[test]
    fn names_and_pictures_are_not_in_debug_output() {
        let image = InitialGroupImage {
            data: "PRIVATE".into(),
            ..Default::default()
        };
        let options = CreateGroupOptions {
            description: Some("PRIVATE".into()),
            ..Default::default()
        };
        assert_eq!(
            format!("{image:?} {options:?}"),
            "InitialGroupImage { .. } CreateGroupOptions { .. }"
        );
    }
}
