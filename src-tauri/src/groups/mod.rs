// SPDX-License-Identifier: AGPL-3.0-only
//! Groups: what they are on the wire, and what a member may do in them. The commands are in commands/groups.rs. See
//! docs/groups.md.

pub(crate) mod lifecycle;
mod record;
mod results;
pub(crate) mod rules;
mod state;

pub use record::{GroupEncryptedMedia, GroupMlsState, GroupRecord, MediaEndpoint, ProtocolProfile};
pub use results::{
    CreateGroupOptions, CreatedGroup, ExistingDirectConversation, GroupCreationResult,
    GroupInviteDeclineResult, GroupInviteResult, GroupMutationResult, InitialGroupImage,
    InviteMembersResult, MemberKeyPackagePrewarmSummary, MemberResolutionOutcome,
    MemberResolutionStatus, PendingWelcomeDelivery,
};
pub use state::{
    GroupConversationSnapshot, GroupDetails, GroupManagementState, GroupMemberActionState,
    GroupMemberDetails, GroupMemberIds, GroupRoster,
};
