// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise's MDK v0.19.0: crates/marmot-uniffi/src/conversions/group.rs (group records, MLS state).
//! A group as MDK keeps it.

use marmot_app as app;
use serde::Serialize;
use specta::Type;

use crate::{
    chats::list::{DisbandRequest, GroupLifecycleState},
    conversation::{EncryptedMediaVersion, lifecycle},
    ipc::{SelfMembership, U64Text, redact, saturating_u32},
};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum ProtocolProfile {
    Legacy,
    Current,
}

impl From<app::AppProtocolProfile> for ProtocolProfile {
    fn from(value: app::AppProtocolProfile) -> Self {
        match value {
            app::AppProtocolProfile::Legacy => Self::Legacy,
            app::AppProtocolProfile::Current => Self::Current,
        }
    }
}

/// A server for encrypted media.
#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct MediaEndpoint {
    pub locator_kind: String,
    pub base_url: String,
}
redact!(MediaEndpoint);

/// Whether and where the group keeps encrypted media.
#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct GroupEncryptedMedia {
    pub component_id: u32,
    pub component: String,
    /// Without it the group is text only.
    pub required: bool,
    /// None: not required, or of a version this app does not know.
    pub version: Option<EncryptedMediaVersion>,
    pub media_format: String,
    pub allowed_locator_kinds: Vec<String>,
    pub default_blob_endpoints: Vec<MediaEndpoint>,
    /// This app can send attachments here: the group asks for encrypted media, of a version the app knows, kept where
    /// the app can put it (White Noise: `ConversationViewModel.groupSupportsEncryptedMedia`).
    pub takes_media: bool,
}
redact!(GroupEncryptedMedia);

impl From<app::AppGroupEncryptedMediaComponent> for GroupEncryptedMedia {
    fn from(value: app::AppGroupEncryptedMediaComponent) -> Self {
        use cgka_traits::app_components::{
            GROUP_ENCRYPTED_MEDIA_V1_COMPONENT_ID as V1,
            GROUP_ENCRYPTED_MEDIA_V2_COMPONENT_ID as V2,
        };
        let version = match value.component_id {
            V1 if value.required => Some(EncryptedMediaVersion::V1),
            V2 if value.required => Some(EncryptedMediaVersion::V2),
            _ => None,
        };
        let takes_media = version.is_some()
            && value
                .allowed_locator_kinds
                .iter()
                .any(|kind| kind == "blossom-v1");
        Self {
            takes_media,
            component_id: value.component_id.into(),
            component: value.component,
            required: value.required,
            version,
            media_format: value.media_format,
            allowed_locator_kinds: value.allowed_locator_kinds,
            default_blob_endpoints: value
                .default_blob_endpoints
                .into_iter()
                .map(|endpoint| MediaEndpoint {
                    locator_kind: endpoint.locator_kind,
                    base_url: endpoint.base_url,
                })
                .collect(),
        }
    }
}

/// A group. The picture's keys stay in Rust.
#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct GroupRecord {
    pub group_id_hex: String,
    pub protocol_profile: ProtocolProfile,
    pub endpoint: String,
    /// The group has a profile, which may have no name and no description.
    pub profile_present: bool,
    pub name: String,
    pub description: String,
    pub admins: Vec<String>,
    pub relays: Vec<String>,
    pub nostr_group_id_hex: String,
    /// Where an unencrypted picture is. Never loaded by the web view.
    pub avatar_url: Option<String>,
    pub avatar_dim: Option<String>,
    pub avatar_thumbhash: Option<String>,
    /// Set when the group has an encrypted picture, which goes before `avatarUrl`. Pictures are shown through
    /// `avatarAsset`.
    pub image_hash_hex: Option<String>,
    pub encrypted_media: GroupEncryptedMedia,
    /// 0: messages stay.
    #[specta(type = u32)]
    pub disappearing_message_secs: u64,
    pub archived: bool,
    /// An invitation that was not answered.
    pub pending_confirmation: bool,
    /// This device's copy is frozen until it is repaired.
    pub unrecoverable: bool,
    pub self_membership: SelfMembership,
    /// The account asked to leave, and that is not over. Says nothing about `selfMembership`.
    pub leave_request_pending: bool,
    #[specta(type = Option<u32>)]
    pub leave_requested_at_ms: Option<u64>,
    /// The leave cannot finish: the account is the last active admin. It can be cancelled.
    pub leave_blocked: bool,
    /// Hide the composer. Also while another admin's request to end the group settles, when `disbandRequest` is none.
    pub disbanding: bool,
    pub disband_request: Option<DisbandRequest>,
    /// The group has ended. Hide the composer for good.
    pub disbanded: bool,
    pub welcomer_account_id_hex: Option<String>,
    pub via_welcome_message_id_hex: Option<String>,
}
redact!(GroupRecord);

impl From<app::AppGroupRecord> for GroupRecord {
    fn from(value: app::AppGroupRecord) -> Self {
        let avatar = value.avatar_url;
        let image = value.image;
        Self {
            group_id_hex: value.group_id_hex,
            protocol_profile: value.protocol_profile.into(),
            endpoint: value.endpoint,
            profile_present: value.profile.present,
            name: value.profile.name,
            description: value.profile.description,
            admins: value.admin_policy.admins,
            relays: value.nostr_routing.relays,
            nostr_group_id_hex: value.nostr_routing.nostr_group_id_hex,
            avatar_url: avatar.present.then_some(avatar.url),
            avatar_dim: avatar.dim,
            avatar_thumbhash: avatar.thumbhash,
            image_hash_hex: (image.present && !image.image_hash_hex.is_empty())
                .then(|| image.image_hash_hex.clone()),
            encrypted_media: value.encrypted_media.into(),
            disappearing_message_secs: value.message_retention.disappearing_message_secs,
            archived: value.archived,
            pending_confirmation: value.pending_confirmation,
            unrecoverable: value.unrecoverable,
            self_membership: value.self_membership.into(),
            leave_request_pending: value.leave_requested_at_ms.is_some(),
            leave_requested_at_ms: value.leave_requested_at_ms,
            leave_blocked: value.leave_blocked,
            disbanding: value.disbanding,
            disband_request: value.disband_request.map(Into::into),
            disbanded: value.disbanded,
            welcomer_account_id_hex: value.welcomer_account_id_hex,
            via_welcome_message_id_hex: value.via_welcome_message_id_hex,
        }
    }
}

/// The state of the group's encryption.
#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct GroupMlsState {
    pub group_id_hex: String,
    pub protocol_profile: ProtocolProfile,
    pub lifecycle_state: GroupLifecycleState,
    pub epoch: U64Text,
    /// Accounts, not devices.
    pub member_count: u32,
    pub unrecoverable: bool,
    pub required_app_components: Vec<u16>,
    pub disbanding_enabled: bool,
    pub disbanding: bool,
    /// The accounts whose app does not support ending the group.
    pub disbanding_blockers: Vec<String>,
    pub disband_request: Option<DisbandRequest>,
    /// MDK stopped retrying what kept failing: sends wait. Something new of another member, or a retry, resumes it.
    pub convergence_parked: bool,
}
redact!(GroupMlsState);

impl From<app::AppGroupMlsState> for GroupMlsState {
    fn from(value: app::AppGroupMlsState) -> Self {
        Self {
            group_id_hex: value.group_id_hex,
            protocol_profile: value.protocol_profile.into(),
            lifecycle_state: lifecycle(value.lifecycle_state),
            epoch: U64Text(value.epoch),
            member_count: saturating_u32(value.member_count),
            unrecoverable: value.unrecoverable,
            required_app_components: value.required_app_components,
            disbanding_enabled: value.disbanding_enabled,
            disbanding: value.disbanding,
            disbanding_blockers: value.disbanding_blockers,
            disband_request: value.disband_request.map(Into::into),
            convergence_parked: value.convergence_parked,
        }
    }
}

#[cfg(test)]
mod tests {
    use cgka_traits::app_components::{
        GROUP_ENCRYPTED_MEDIA_V1_COMPONENT_ID, GROUP_ENCRYPTED_MEDIA_V2_COMPONENT_ID,
    };

    use super::*;

    #[test]
    fn encrypted_media_has_a_version_only_when_it_is_required() {
        for (component_id, expected) in [
            (
                GROUP_ENCRYPTED_MEDIA_V1_COMPONENT_ID,
                Some(EncryptedMediaVersion::V1),
            ),
            (
                GROUP_ENCRYPTED_MEDIA_V2_COMPONENT_ID,
                Some(EncryptedMediaVersion::V2),
            ),
            (1, None),
        ] {
            let mut native = app::AppGroupEncryptedMediaComponent {
                component_id,
                component: "component".into(),
                required: true,
                media_format: "format".into(),
                allowed_locator_kinds: vec!["blossom-v1".into()],
                default_blob_endpoints: vec![app::AppBlobEndpoint {
                    locator_kind: "blossom-v1".into(),
                    base_url: "https://media.example/".into(),
                }],
                data_hex: String::new(),
            };
            let media = GroupEncryptedMedia::from(native.clone());
            assert_eq!(media.version, expected);
            assert_eq!(media.takes_media, expected.is_some());
            assert_eq!(
                media.default_blob_endpoints[0].base_url,
                "https://media.example/"
            );
            let mut elsewhere = native.clone();
            elsewhere.allowed_locator_kinds = vec!["other".into()];
            assert!(!GroupEncryptedMedia::from(elsewhere).takes_media);
            native.required = false;
            let media = GroupEncryptedMedia::from(native);
            assert_eq!(media.version, None);
            assert!(!media.takes_media);
        }
    }

    #[test]
    fn protocol_profiles_are_kept() {
        for (native, wire) in [
            (app::AppProtocolProfile::Legacy, "legacy"),
            (app::AppProtocolProfile::Current, "current"),
        ] {
            let profile = ProtocolProfile::from(native);
            assert_eq!(serde_json::to_value(profile).expect("serialise"), wire);
        }
    }
}
