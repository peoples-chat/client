// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise's MDK v0.19.0: crates/marmot-uniffi/src/errors.rs, with the payload enums of its
// nip46.rs, conversions/chat_window.rs, conversions/group.rs and conversions/media.rs.
//! The one error every command returns: a code the front end branches on, and that code's data.
//!
//! The codes are MarmotKit's variant names. On the wire an error is `{ "code": "UnknownGroup", "groupIdHex": "…" }`.
//! `Display` and the fields can name accounts and groups, so neither is for logs or for the screen: log `code()`
//! (`Debug` shows nothing else) and let the front end choose the text.

use cgka_traits::{StorageError, error::EngineError};
use marmot_account::AccountHomeError;
use marmot_app::{AppError, ChatListWindowError, ConversationOpenError, ConversationWindowError};
use serde::{Deserialize, Serialize};
use specta::Type;

use pc_wire::{U64Text, saturating_u32};

/// Declares a payload enum, what it is called in error texts, and the MDK enum it mirrors.
macro_rules! payload {
    ($(#[$meta:meta])* $name:ident from $native:path { $($(#[$variant_meta:meta])* $variant:ident = $label:literal),+ $(,)? }) => {
        $(#[$meta])*
        #[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
        #[serde(rename_all = "camelCase")]
        pub enum $name { $($(#[$variant_meta])* $variant),+ }

        impl From<$native> for $name {
            fn from(value: $native) -> Self {
                type Native = $native;
                match value { $(Native::$variant => Self::$variant),+ }
            }
        }

        impl std::fmt::Display for $name {
            fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
                formatter.write_str(match self { $(Self::$variant => $label),+ })
            }
        }
    };
}

payload! {
    /// Why a completed KeyPackage lookup found nothing to invite. It describes the searched relays only.
    MissingKeyPackageReason from marmot_app::MissingKeyPackageReason {
        /// No KeyPackage publication was found.
        NotFound = "not_found",
        /// Only legacy KeyPackages were found: the recipient must update their app.
        ObsoleteOnly = "obsolete_only",
    }
}

payload! {
    /// What MDK was publishing when a relay refused the event as too large.
    OversizedArtifact from marmot_app::OversizedArtifact {
        /// A group change such as an invite, a removal or an update.
        Commit = "commit",
        /// The Welcome that lets an invitee join.
        Welcome = "welcome",
        /// A chat message or another application message.
        ApplicationMessage = "application_message",
        /// Any other transport event.
        Other = "other",
    }
}

payload! {
    /// A coarse size of an event a relay refused as too large. It says nothing about the relay's limit.
    EventSizeClass from marmot_app::EventSizeClass {
        Under64Kib = "under_64_kib",
        From64To128Kib = "from_64_to_128_kib",
        From128To256Kib = "from_128_to_256_kib",
        From256To512Kib = "from_256_to_512_kib",
        From512KibTo1Mib = "from_512_kib_to_1_mib",
        From1To2Mib = "from_1_to_2_mib",
        From2To4Mib = "from_2_to_4_mib",
        Over4Mib = "over_4_mib",
    }
}

payload! {
    /// The category of an attachment's rejection.
    MediaAttachmentRejectionKind from marmot_app::MediaAttachmentRejectionKind {
        /// Not a decodable encrypted-media tag.
        InvalidStructure = "invalid_structure",
        /// No format, or one this build does not implement. Show "unsupported", not "corrupt".
        UnsupportedFormat = "unsupported_format",
        /// A required field is absent or empty.
        MissingField = "missing_field",
        /// A field that may appear once appears more often.
        DuplicateField = "duplicate_field",
        /// A field has an invalid value.
        MalformedField = "malformed_field",
    }
}

payload! {
    /// Whether the account can turn on account-devices in a group. It is about the whole group and names nobody.
    AccountDevicesActivation from marmot_app::AppAccountDevicesActivation {
        /// The account is an admin and every device in the group is ready.
        Eligible = "Eligible",
        /// Only an admin can turn it on.
        NotAdmin = "NotAdmin",
        /// The group already has it, for good.
        AlreadyEnabled = "AlreadyEnabled",
        /// The group is on the legacy protocol profile and never gets it.
        LegacyGroup = "LegacyGroup",
        /// At least one device in the group runs a client without support.
        MembersNeedUpdate = "MembersNeedUpdate",
        /// At least one device has to replace its leaf or rejoin.
        DevicesNeedReplacement = "DevicesNeedReplacement",
        /// At least one account has more devices in the group than the limit.
        DeviceLimitExceeded = "DeviceLimitExceeded",
    }
}

payload! {
    /// Why a chat-list query was refused. Nothing was read.
    ChatListQueryError from marmot_app::ChatListQueryError {
        /// More than 8 nested levels.
        TooDeep = "too_deep",
        /// More than 64 nodes.
        TooManyNodes = "too_many_nodes",
        /// More than 500 group ids across all nodes.
        TooManyGroupIds = "too_many_group_ids",
        /// A child index is past the end of the node list.
        ChildOutOfRange = "child_out_of_range",
        /// A child index is at or before its parent's index.
        ChildNotAfterParent = "child_not_after_parent",
        /// A node is the child of more than one node.
        SharedChild = "shared_child",
        /// A node after the root is nobody's child.
        UnreachableNode = "unreachable_node",
        /// More than 1024 bytes of text across all nodes.
        TextTooLong = "text_too_long",
        /// A window was opened with a message-text node.
        MessageTextInWindow = "message_text_in_window",
    }
}

payload! {
    /// Remote signer failures. They carry nothing private.
    Nip46Error from marmot_app::Nip46Error {
        Invalid = "invalid NIP-46 configuration or protocol response",
        ProxyConfig = "invalid proxy configuration",
        Unavailable = "remote signer unavailable",
        RelayPublish = "remote signer request publication failed",
        Rejected = "remote signer rejected the request",
        Mismatch = "remote signer identity or signed event mismatch",
        Timeout = "remote signer request timed out",
        Cancelled = "remote signer request cancelled",
        LoggedOut = "remote signer session logged out",
        Unsupported = "remote signer does not support the method",
        PermissionApprovalRequired = "remote signer permissions require approval",
        Storage = "remote signer credential storage failed",
        Busy = "remote signer is busy",
        Disconnected = "remote signer disconnected",
        RequestNotFound = "remote signer request not found",
    }
}

/// What is wrong with a new poll, by the field it is in: the question, or the options.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum PollIssue {
    MissingQuestion,
    QuestionTooLong,
    TooFewOptions,
    TooManyOptions,
    OptionTooLong,
    DuplicateOption,
}

impl std::fmt::Display for PollIssue {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str(match self {
            Self::MissingQuestion => "missing question",
            Self::QuestionTooLong => "question too long",
            Self::TooFewOptions => "too few options",
            Self::TooManyOptions => "too many options",
            Self::OptionTooLong => "option too long",
            Self::DuplicateOption => "duplicate option",
        })
    }
}

/// Declares the error with its codes as text, so that a code can never differ from the variant's name.
macro_rules! command_error {
    ($($(#[$meta:meta])* $code:ident $({ $($(#[$field_meta:meta])* $field:ident: $type:ty),+ $(,)? })?,)+) => {
        /// What a command failed with.
        #[derive(Clone, PartialEq, Eq, thiserror::Error, Serialize, Type)]
        #[serde(tag = "code", rename_all_fields = "camelCase")]
        pub enum CommandError {
            $($(#[$meta])* $code $({ $($(#[$field_meta])* $field: $type),+ })?,)+
        }

        impl CommandError {
            /// Every code, in the order of declaration.
            pub const CODES: &'static [&'static str] = &[$(stringify!($code)),+];

            /// The variant's name. The only part of an error that may be logged.
            pub fn code(&self) -> &'static str {
                match self { $(Self::$code { .. } => stringify!($code)),+ }
            }
        }
    };
}

command_error! {
    #[error("user is blocked")]
    UserBlocked,
    #[error("block list synchronization unavailable")]
    BlockListUnavailable,
    #[error("block list publication outcome uncertain")]
    BlockPublicationUncertain,
    /// No valid moderation-report destination is installed; nothing was published.
    #[error("moderation reporting is not configured")]
    ModerationReportingNotConfigured,
    /// The moderation-report destination was rejected as a whole.
    #[error("invalid moderation report configuration: {details}")]
    InvalidModerationReportConfig { details: String },
    #[error("reported user public key is invalid")]
    InvalidReportedPublicKey,
    #[error("an account cannot report itself")]
    CannotReportSelf,
    /// A local cap per account; retry later.
    #[error("too many moderation reports; try again later")]
    ModerationReportRateLimited,
    /// The edit target is missing, not a chat message, somebody else's, deleted or withdrawn; nothing was published.
    #[error("edit target must be an available self-authored chat message")]
    InvalidEditTarget,
    #[error("usage and diagnostics consent required")]
    ConsentRequired,
    #[error("invalid product analytics configuration")]
    InvalidProductAnalyticsConfiguration,
    #[error("unregistered or invalid product observation")]
    InvalidProductObservation,
    #[error("identity already exists: {account}")]
    DuplicateIdentity { account: String },
    #[error("unknown account: {account_ref}")]
    UnknownAccount { account_ref: String },
    #[error("unknown group: {group_id_hex}")]
    UnknownGroup { group_id_hex: String },
    /// The group is terminal or no longer has a pending invitation.
    #[error("group invite is not pending")]
    GroupInviteNotPending,
    /// The group exists, but its chat row was not stored. Refresh; creating again would make a duplicate.
    #[error("group was created but its local chat projection is unavailable: {group_id_hex}")]
    CreatedGroupProjectionUnavailable { group_id_hex: String },
    #[error("group was created but its original member report is unavailable: {group_id_hex}")]
    CreatedGroupMemberReportUnavailable { group_id_hex: String },
    #[error("group membership page exceeds the maximum of {max_groups} groups")]
    InvalidGroupMembershipPage { max_groups: u32 },
    #[error("cached identity page exceeds the maximum of {max_accounts} accounts")]
    InvalidCachedIdentityPage { max_accounts: u32 },
    #[error("public event preview batch exceeds the maximum of {max_references} references")]
    InvalidPublicEventReferences { max_references: u32 },
    /// The group exists but is still loading. Retryable, and not `UnknownGroup`.
    #[error("group hydration pending: {group_id_hex}")]
    GroupHydrationPending { group_id_hex: String },
    /// Retryable. Not the same as "no direct chat", so that no duplicate is created.
    #[error("direct conversation index is not ready; retry after account hydration")]
    DirectConversationIndexNotReady,
    #[error("chat presentation preparation is incomplete; retry after local maintenance")]
    ChatPresentationNotReady,
    #[error("invalid chat pin: {details}")]
    InvalidChatPin { details: String },
    #[error("invalid message draft: {details}")]
    InvalidMessageDraft { details: String },
    /// The media data does not match the group's media policy, or an upload request is unusable.
    #[error("invalid media reference: {details}")]
    InvalidMediaReference { details: String },
    /// The attachment's key belongs to an epoch the group left. Upload the file again; nothing was published.
    #[error(
        "media reference was encrypted at epoch {source_epoch} but the group has moved off it (now at epoch {current_epoch}); upload it again"
    )]
    MediaReferenceStaleEpoch { source_epoch: U64Text, current_epoch: U64Text },
    /// The group's epoch is unsettled; sync and send again. Nothing was published.
    #[error(
        "the group's epoch is unsettled, so media encrypted at epoch {source_epoch} cannot be sent yet; sync and send again"
    )]
    MediaReferenceEpochUnsettled { source_epoch: U64Text },
    /// An attachment's tag is invalid. Never a reason to hide the message that carries it.
    #[error("invalid media attachment [{kind}]: {details}")]
    MediaAttachmentRejected { kind: MediaAttachmentRejectionKind, details: String },
    /// The reference is valid but there is nowhere this client may fetch it from. Nothing was dialed.
    #[error("media is unfetchable under the current locator policy: {details}")]
    MediaUnfetchable { details: String },
    /// Fetching, verifying or decrypting failed after a location was chosen.
    #[error("media download failed: {details}")]
    MediaDownloadFailed { details: String },
    #[error("invalid hex: {details}")]
    InvalidHex { details: String },
    #[error("invalid nostr identity: {details}")]
    InvalidIdentity { details: String },
    /// An event exists for the recipient but is not a valid KeyPackage.
    #[error("invalid key package event: {details}")]
    InvalidKeyPackageEvent { details: String },
    /// A completed lookup found no KeyPackage to invite.
    #[error("missing key package for {account} [{reason}]")]
    MissingKeyPackage { account: String, reason: MissingKeyPackageReason },
    /// The invitee has no inbox relay this device can safely use.
    #[error("member {account} has no valid Marmot inbox relay")]
    MissingMemberInboxRoute { account: String },
    /// The lookup ran out of time or relays. Nothing is known to be missing; offer a retry.
    #[error("directory lookup did not complete")]
    DirectoryLookupIncomplete { account: String },
    #[error("publish failed: {details}")]
    Publish { details: String },
    /// Every target refused this for its size. Not proof that nobody has it; keep retries and confirmed state.
    #[error("event too large: {artifact} ({size_class})")]
    EventTooLarge { artifact: OversizedArtifact, size_class: EventSizeClass },
    /// None of the group's relays may be used; nothing was sent. Do not offer a retry.
    #[error("no usable relay")]
    NoUsableRelay,
    /// Uploading an external ratchet-tree blob failed and inline delivery did not fit.
    #[error("ratchet tree blob upload failed")]
    RatchetTreeBlobUploadFailed,
    /// No current follow list was found. Retrying is safe; publishing from an assumed empty list is not.
    #[error("current account follow list is unavailable")]
    FollowListUnavailable,
    /// The list is larger than MDK reads, so a change could drop follows. Nothing was published.
    #[error("current account follow list is too large to update")]
    FollowListTooLarge,
    #[error("transport closed")]
    TransportClosed,
    /// Another process or runtime owns the root. Retryable; never open a second runtime.
    #[error("marmot runtime root is already in use")]
    RuntimeBusy,
    /// Another worker owns the account's session. Retry only after it closes.
    #[error("marmot account session is already in use")]
    AccountSessionBusy,
    /// Recovery needs the user's explicit consent.
    #[error("incomplete account setup requires explicit recovery")]
    AccountSetupRecoveryRequired,
    #[error("durable account setup can be resumed by retrying")]
    AccountSetupRetryRequired,
    #[error("onboarding action is unavailable or stale")]
    OnboardingActionUnavailable,
    #[error("account must complete interactive onboarding")]
    OnboardingRequired,
    #[error("account is not eligible for incomplete-setup reset")]
    AccountSetupResetNotApplicable,
    #[error("recoverable KeyPackage setup state exists; retry instead of resetting")]
    AccountSetupKeyPackageRecoveryAvailable,
    #[error("marmot runtime is shutting down")]
    RuntimeStopping,
    #[error("host-managed attachment mode required")]
    AttachmentModeRequired,
    /// A signed-out account cannot approve automatic downloads.
    #[error("automatic attachment approval requires a signed-in account")]
    AttachmentAccountSignedOut,
    /// An account's catch-up failed, as opposed to a runtime error.
    #[error("account catch-up failed: {details}")]
    AccountCatchUp { details: String },
    #[error("local account is not an admin of group {group_id_hex}")]
    NotGroupAdmin { group_id_hex: String },
    #[error("admin must self-demote before leaving group {group_id_hex}")]
    AdminCannotSelfRemove { group_id_hex: String },
    /// A leave is already under way: show its progress, not a failure.
    #[error("a leave request is already pending for group {group_id_hex}")]
    LeaveAlreadyRequested { group_id_hex: String },
    /// There is no blocked leave to cancel: show the leave's progress.
    #[error("the leave for group {group_id_hex} is not blocked")]
    LeaveNotBlocked { group_id_hex: String },
    #[error("operation would remove the last admin from group {group_id_hex}")]
    WouldRemoveLastAdmin { group_id_hex: String },
    #[error("group {group_id_hex} cannot enable disbanding until all members support it")]
    DisbandingUnsupportedMembers { group_id_hex: String, member_ids_hex: Vec<String> },
    #[error("group {group_id_hex} has not enabled disbanding")]
    DisbandingNotEnabled { group_id_hex: String },
    /// `reason` is never `eligible`.
    #[error("group {group_id_hex} cannot turn on account-devices now: {reason}")]
    AccountDevicesActivationRefused { group_id_hex: String, reason: AccountDevicesActivation },
    #[error("group {group_id_hex} is disbanding or disbanded")]
    GroupDisbanding { group_id_hex: String },
    /// The group goes on without this device.
    #[error("this device was removed from group {group_id_hex}")]
    GroupRemoved { group_id_hex: String },
    /// Group changes wait until this device caught up; retry then.
    #[error("group {group_id_hex} is still catching up on missed changes")]
    GroupCatchingUp { group_id_hex: String },
    /// Retry once every relay accepted the last change, or after acknowledging that they did not.
    #[error("group {group_id_hex}'s last change has not reached every relay yet")]
    GroupCommitUndelivered { group_id_hex: String },
    /// Retry once the last change confirms.
    #[error("group {group_id_hex}'s last change is still being sent")]
    GroupCommitPending { group_id_hex: String },
    #[error("member {member_id_hex} is not in group {group_id_hex}")]
    MemberNotInGroup { group_id_hex: String, member_id_hex: String },
    #[error("member {member_id_hex} is already an admin of group {group_id_hex}")]
    AlreadyAdmin { group_id_hex: String, member_id_hex: String },
    #[error("member {member_id_hex} is not an admin of group {group_id_hex}")]
    NotAdmin { group_id_hex: String, member_id_hex: String },
    /// The database was locked for longer than MDK retries. Transient.
    #[error("storage busy: {details}")]
    StorageBusy { details: String },
    /// The store was closed. A shutdown, not a failure, and never retryable on this handle.
    #[error("storage closed: {details}")]
    StorageClosed { details: String },
    /// The device has no room; retry once it has.
    #[error("storage full: {details}")]
    StorageFull { details: String },
    /// This account has no private key here.
    #[error("account secret not found: {details}")]
    SecretNotFound { details: String },
    /// The platform's key store is locked or unavailable.
    #[error("account keystore unavailable: {details}")]
    KeystoreUnavailable { details: String },
    #[error("passphrase cannot be empty")]
    EmptyPassphrase,
    /// Ours: the password of a protected copy of a key has at least `minimum` characters, as a reader counts them.
    #[error("passphrase is shorter than {minimum} characters")]
    PassphraseTooShort { minimum: u32 },
    /// Ours: a new poll is not sent, and `issue` says what to change.
    #[error("poll refused: {issue}")]
    PollRefused { issue: PollIssue },
    /// Ours: a text of more than `maximum` characters, as a reader counts them, is not sent. It is never shortened.
    #[error("message longer than {maximum} characters")]
    MessageTooLong { maximum: u32 },
    #[error("encrypted secret-key export failed: {details}")]
    EncryptionFailed { details: String },
    #[error("io error: {details}")]
    Io { details: String },
    /// Prompt the user to reconnect their signer.
    #[error("external signer unavailable for account {account}")]
    ExternalSignerUnavailable { account: String },
    /// The signer is for another account. Not retryable.
    #[error("external signer public key does not match account")]
    ExternalSignerMismatch,
    #[error("{reason}")]
    Nip46 { reason: Nip46Error },
    #[error("external signer request was rejected or cancelled")]
    ExternalSignerRejected,
    /// The message was not accepted. Do not retry on a timer; let the user resend.
    #[error("group {group_id_hex} has too many messages waiting to be sent")]
    GroupSendQueueFull { group_id_hex: String },
    /// Another member has to re-admit this device. Do not retry automatically.
    #[error("group {group_id_hex} is unrecoverable and needs to be re-joined before sending")]
    GroupUnrecoverableRepairRequired { group_id_hex: String },
    #[error("invalid sticker data: {details}")]
    InvalidSticker { details: String },
    #[error("sticker pack or asset is unavailable")]
    StickerNotFound,
    #[error("sticker network operation failed: {details}")]
    StickerNetwork { details: String },
    #[error("sticker import failed: {details}")]
    StickerImport { details: String },
    #[error("Signal sticker import is unavailable for external-signing accounts")]
    StickerImportUnsupported,
    /// The set, its address or an entry is malformed, or none of it could be installed.
    #[error("invalid emoji set: {details}")]
    InvalidEmojiSet { details: String },
    #[error("emoji set or emoji is unavailable")]
    EmojiSetNotFound,
    #[error("emoji set network operation failed: {details}")]
    EmojiSetNetwork { details: String },
    /// Over 4 MiB, 4096 px per side, or 200 animation frames.
    #[error("emoji image is too large: {details}")]
    EmojiImageTooLarge { details: String },
    /// Not PNG/APNG, GIF, WebP or JPEG, malformed, or not what its MIME type says.
    #[error("emoji image is unsupported: {details}")]
    EmojiImageUnsupported { details: String },
    #[error("emoji set limit reached: {details}")]
    EmojiSetLimit { details: String },
    /// The stored set is not the one the user was shown: show it again. Nothing was downloaded.
    #[error("emoji set changed; current version {current_event_id_hex}")]
    EmojiSetChanged { current_event_id_hex: String },
    #[error("emoji set install was cancelled")]
    EmojiSetInstallCancelled,
    /// The account's other devices unlinked this one: wipe it, then link it again.
    #[error("this device was unlinked from the account: {account_ref}")]
    AccountUnlinked { account_ref: String },
    /// Recovery waits for the group to settle.
    #[error("group recovery requires a settled source")]
    GroupRecoveryUnsettled { group_id_hex: String },
    /// Recovery has to start again, not retry.
    #[error("group recovery requires a fresh challenge")]
    GroupRecoverySourceMismatch { group_id_hex: String },
    /// A radio could not be paired, listed or forgotten (radio/pairing.rs). Nothing on the radio changed.
    #[error("radio pairing failed: {problem}")]
    RadioPairing {
        problem: pc_wire::problems::RadioPairingProblem,
    },
    /// A radio's channels could not be read, or a message not sent to one (radio/channels.rs, #509). Nothing went on
    /// the air.
    #[error("radio channel: {problem}")]
    RadioChannel {
        problem: pc_wire::problems::RadioChannelProblem,
    },
    /// A call command was refused (calls/machine.rs). Nothing changed.
    #[error("call refused: {problem:?}")]
    Call {
        problem: pc_wire::problems::CallProblem,
    },
    /// Everything without a code of its own.
    #[error("marmot runtime error: {details}")]
    Runtime { details: String },
    /// The operation was not started; safe to retry later.
    #[error("marmot account worker is busy catching up; operation was not started")]
    AccountWorkerBusy,
    /// The operation may have completed: refresh before retrying.
    #[error("marmot account worker response timed out; operation completion is unknown")]
    AccountWorkerResponseTimedOut,
    #[error("chat window requests require 1 to 100 rows")]
    ChatWindowInvalidLimit,
    #[error("chat window changed; use the latest sequence")]
    ChatWindowStale,
    #[error("visible anchor must belong to the retained window")]
    ChatWindowAnchorOutside,
    #[error("chat window is closed; reopen it")]
    ChatWindowClosed,
    #[error("chat window query failed: {details}")]
    ChatWindowQuery { details: String },
    /// Fix the query rather than retrying it.
    #[error("invalid chat-list query: {reason}")]
    InvalidChatListQuery { reason: ChatListQueryError },
    #[error("conversation window requests require 1 to 200 rows")]
    ConversationWindowInvalidLimit,
    #[error("selected draft changed; refresh before retrying")]
    MessageDraftRevisionConflict,
    #[error("conversation changed; refresh the sequence before retrying")]
    ConversationWindowStale,
    #[error("revision belongs to another conversation window generation")]
    ConversationWindowWrongGeneration,
    #[error("visible anchor must belong to the retained conversation window")]
    ConversationWindowAnchorOutside,
    #[error("conversation window closed; reopen it")]
    ConversationWindowClosed,
    #[error("conversation capture temporarily unavailable; retry pending")]
    ConversationWindowNotReady,
    #[error("conversation operation timed out; accepted commands may still complete")]
    ConversationWindowTimedOut,
    #[error("conversation opening mode and message target disagree")]
    ConversationWindowInvalidTarget,
    #[error("conversation query failed: {details}")]
    ConversationWindowQuery { details: String },
    #[error("conversation presentation failed: {details}")]
    ConversationWindowPresentation { details: String },
    /// The target disappeared; an open window stays usable.
    #[error("conversation target message is no longer retained")]
    ConversationWindowMessageNotRetained,
    #[error("invalid app component: {details}")]
    InvalidAppComponent { details: String },
    /// No such reaction here; nothing was published. After a refresh this may be treated as done.
    #[error("no matching reaction to remove")]
    ReactionNotFound,
}

impl std::fmt::Debug for CommandError {
    /// The code and nothing else, so that `{:?}` in a log or a panic shows no id, path or text.
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str(self.code())
    }
}

impl From<AppError> for CommandError {
    fn from(value: AppError) -> Self {
        Self::from(&value)
    }
}

/// Directory failures map through the `AppError` they convert to, so either way gives the same code.
impl From<marmot_app::DirectoryError> for CommandError {
    fn from(value: marmot_app::DirectoryError) -> Self {
        Self::from(AppError::from(value))
    }
}

impl From<marmot_app::Nip46Error> for CommandError {
    fn from(value: marmot_app::Nip46Error) -> Self {
        Self::Nip46 {
            reason: value.into(),
        }
    }
}

impl From<&AppError> for CommandError {
    fn from(value: &AppError) -> Self {
        // What an error is decides its code, not which layers wrapped it.
        if let Some(cause) = value.as_oversized_event() {
            return Self::EventTooLarge {
                artifact: cause.artifact.into(),
                size_class: cause.size_class.into(),
            };
        }
        if let Some(error) = value.as_engine_error() {
            return Self::from(error);
        }
        match value {
            AppError::InvalidAppComponent(details) => Self::InvalidAppComponent {
                details: details.clone(),
            },
            AppError::UserBlocked => Self::UserBlocked,
            AppError::BlockListUnavailable => Self::BlockListUnavailable,
            AppError::BlockPublicationUncertain => Self::BlockPublicationUncertain,
            AppError::ModerationReportingNotConfigured => Self::ModerationReportingNotConfigured,
            AppError::InvalidModerationReportConfig(details) => {
                Self::InvalidModerationReportConfig {
                    details: details.clone(),
                }
            }
            AppError::InvalidReportedPublicKey => Self::InvalidReportedPublicKey,
            AppError::CannotReportSelf => Self::CannotReportSelf,
            AppError::ModerationReportRateLimited => Self::ModerationReportRateLimited,
            AppError::InvalidEditTarget => Self::InvalidEditTarget,
            AppError::ReactionNotFound => Self::ReactionNotFound,
            AppError::ProductAnalytics(marmot_app::ProductAnalyticsError::ConsentRequired) => {
                Self::ConsentRequired
            }
            AppError::ProductAnalytics(marmot_app::ProductAnalyticsError::InvalidConfiguration) => {
                Self::InvalidProductAnalyticsConfiguration
            }
            AppError::ProductAnalytics(marmot_app::ProductAnalyticsError::InvalidEvent) => {
                Self::InvalidProductObservation
            }
            AppError::AccountHome(AccountHomeError::UnknownAccount(account_ref)) => {
                Self::UnknownAccount {
                    account_ref: account_ref.clone(),
                }
            }
            AppError::AccountHome(AccountHomeError::AccountExists(account)) => {
                Self::DuplicateIdentity {
                    account: account.clone(),
                }
            }
            AppError::AccountHome(AccountHomeError::AccountUnlinked(account_ref)) => {
                Self::AccountUnlinked {
                    account_ref: account_ref.clone(),
                }
            }
            // A root with device groups, opened with device groups off.
            AppError::ExperimentalDeviceGroupsRequired => Self::Runtime {
                details: "experimental_device_groups_required".to_owned(),
            },
            AppError::AccountHome(error @ AccountHomeError::SecretNotFound(_)) => {
                Self::SecretNotFound {
                    details: error.to_string(),
                }
            }
            AppError::AccountHome(
                error @ (AccountHomeError::SecretStoreNotInitialized(_)
                | AccountHomeError::SecretStoreUnavailable(_)
                | AccountHomeError::SecretStore(_)),
            ) => Self::KeystoreUnavailable {
                details: error.to_string(),
            },
            AppError::AccountHome(AccountHomeError::EmptyPassphrase) => Self::EmptyPassphrase,
            AppError::AccountHome(AccountHomeError::EncryptedSecretExport(details)) => {
                Self::EncryptionFailed {
                    details: details.clone(),
                }
            }
            AppError::Io(error) => Self::Io {
                details: error.to_string(),
            },
            AppError::AccountHome(error @ AccountHomeError::Io(_)) => Self::Io {
                details: error.to_string(),
            },
            AppError::UnknownGroup(group_id_hex) => Self::UnknownGroup {
                group_id_hex: group_id_hex.clone(),
            },
            AppError::GroupInviteNotPending => Self::GroupInviteNotPending,
            AppError::CreatedGroupProjectionUnavailable(group_id_hex) => {
                Self::CreatedGroupProjectionUnavailable {
                    group_id_hex: group_id_hex.clone(),
                }
            }
            AppError::CreatedGroupMemberReportUnavailable(group_id_hex) => {
                Self::CreatedGroupMemberReportUnavailable {
                    group_id_hex: group_id_hex.clone(),
                }
            }
            AppError::InvalidGroupMembershipPage(_) => Self::InvalidGroupMembershipPage {
                max_groups: saturating_u32(marmot_app::MAX_GROUP_MEMBER_IDS_PAGE_SIZE),
            },
            AppError::ChatPresentationNotReady => Self::ChatPresentationNotReady,
            AppError::InvalidChatListQuery(error) => Self::InvalidChatListQuery {
                reason: (*error).into(),
            },
            AppError::DirectConversationIndexNotReady => Self::DirectConversationIndexNotReady,
            AppError::InvalidCachedIdentityPage(_) => Self::InvalidCachedIdentityPage {
                max_accounts: saturating_u32(marmot_app::MAX_CACHED_IDENTITY_PAGE_SIZE),
            },
            AppError::InvalidPublicEventReferences(_) => Self::InvalidPublicEventReferences {
                max_references: saturating_u32(marmot_app::MAX_PUBLIC_EVENT_REFERENCES),
            },
            AppError::InvalidChatPin(details) => Self::InvalidChatPin {
                details: details.clone(),
            },
            AppError::GroupDisbanding(group_id_hex) => Self::GroupDisbanding {
                group_id_hex: group_id_hex.clone(),
            },
            AppError::GroupRemoved(group_id_hex) => Self::GroupRemoved {
                group_id_hex: group_id_hex.clone(),
            },
            AppError::GroupCatchingUp(group_id_hex) => Self::GroupCatchingUp {
                group_id_hex: group_id_hex.clone(),
            },
            AppError::GroupCommitUndelivered(group_id_hex) => Self::GroupCommitUndelivered {
                group_id_hex: group_id_hex.clone(),
            },
            AppError::GroupCommitPending(group_id_hex) => Self::GroupCommitPending {
                group_id_hex: group_id_hex.clone(),
            },
            AppError::MessageDraftRevisionConflict => Self::MessageDraftRevisionConflict,
            AppError::InvalidMessageDraft(details) => Self::InvalidMessageDraft {
                details: details.clone(),
            },
            AppError::InvalidEncryptedMedia(details) | AppError::UnsafeMediaFetch(details) => {
                Self::InvalidMediaReference {
                    details: details.clone(),
                }
            }
            AppError::MediaReferenceStaleEpoch {
                source_epoch,
                current_epoch,
            } => Self::MediaReferenceStaleEpoch {
                source_epoch: U64Text(*source_epoch),
                current_epoch: U64Text(*current_epoch),
            },
            AppError::MediaReferenceEpochUnsettled { source_epoch } => {
                Self::MediaReferenceEpochUnsettled {
                    source_epoch: U64Text(*source_epoch),
                }
            }
            AppError::MediaAttachmentRejected(rejection) => Self::MediaAttachmentRejected {
                kind: rejection.kind.into(),
                details: rejection.detail.clone(),
            },
            AppError::MediaUnfetchable(details) => Self::MediaUnfetchable {
                details: details.clone(),
            },
            AppError::MediaDownloadFailed(details) => Self::MediaDownloadFailed {
                details: details.clone(),
            },
            AppError::Hex(error) => Self::InvalidHex {
                details: error.to_string(),
            },
            AppError::MissingKeyPackage { account, reason } => Self::MissingKeyPackage {
                account: account.clone(),
                reason: (*reason).into(),
            },
            AppError::MissingMemberInboxRoute(account) => Self::MissingMemberInboxRoute {
                account: account.clone(),
            },
            AppError::DirectoryLookupIncomplete(account) => Self::DirectoryLookupIncomplete {
                account: account.clone(),
            },
            AppError::InvalidPublicKey => Self::InvalidIdentity {
                details: "invalid nostr public key".into(),
            },
            AppError::UnexpectedPrivateKey => Self::InvalidIdentity {
                details: "this operation does not accept a private key".into(),
            },
            AppError::IdentityKeyMismatch => Self::InvalidIdentity {
                details: "public identity does not match the imported private key".into(),
            },
            AppError::InvalidKeyPackageEvent(details) => Self::InvalidKeyPackageEvent {
                details: details.clone(),
            },
            AppError::Publish(details) => Self::Publish {
                details: details.clone(),
            },
            AppError::EventTooLarge {
                artifact,
                size_class,
            } => Self::EventTooLarge {
                artifact: (*artifact).into(),
                size_class: (*size_class).into(),
            },
            AppError::NoUsableRelay => Self::NoUsableRelay,
            AppError::RatchetTreeBlobUploadFailed => Self::RatchetTreeBlobUploadFailed,
            AppError::FollowListUnavailable => Self::FollowListUnavailable,
            AppError::FollowListTooLarge => Self::FollowListTooLarge,
            AppError::TransportClosed => Self::TransportClosed,
            AppError::RuntimeBusy => Self::RuntimeBusy,
            AppError::AccountSessionBusy => Self::AccountSessionBusy,
            AppError::AccountWorkerBusy => Self::AccountWorkerBusy,
            AppError::AccountWorkerResponseTimedOut => Self::AccountWorkerResponseTimedOut,
            AppError::AccountSetupRecoveryRequired => Self::AccountSetupRecoveryRequired,
            AppError::OnboardingActionUnavailable => Self::OnboardingActionUnavailable,
            AppError::OnboardingRequired => Self::OnboardingRequired,
            AppError::AccountSetupRetryRequired => Self::AccountSetupRetryRequired,
            AppError::AccountSetupResetNotApplicable => Self::AccountSetupResetNotApplicable,
            AppError::AccountSetupKeyPackageRecoveryAvailable => {
                Self::AccountSetupKeyPackageRecoveryAvailable
            }
            AppError::RuntimeStopping => Self::RuntimeStopping,
            AppError::AttachmentModeRequired => Self::AttachmentModeRequired,
            AppError::AttachmentAccountSignedOut => Self::AttachmentAccountSignedOut,
            AppError::AccountCatchUp(failure) => Self::AccountCatchUp {
                details: failure.to_string(),
            },
            AppError::Storage(error) => Self::from_storage(error, value),
            AppError::ExternalSignerUnavailable(account) => Self::ExternalSignerUnavailable {
                account: account.clone(),
            },
            AppError::ExternalSignerMismatch => Self::ExternalSignerMismatch,
            AppError::Nip46(error) => Self::from(error.clone()),
            AppError::ExternalSignerRejected => Self::ExternalSignerRejected,
            AppError::InvalidSticker(details) => Self::InvalidSticker {
                details: details.clone(),
            },
            AppError::StickerNotFound => Self::StickerNotFound,
            AppError::StickerRelay(details) => Self::StickerNetwork {
                details: details.clone(),
            },
            AppError::StickerImport(details) => Self::StickerImport {
                details: details.clone(),
            },
            AppError::StickerExternalSignerImportUnsupported => Self::StickerImportUnsupported,
            AppError::InvalidEmojiSet(details) => Self::InvalidEmojiSet {
                details: details.clone(),
            },
            AppError::EmojiSetNotFound => Self::EmojiSetNotFound,
            AppError::EmojiSetNetwork(details) => Self::EmojiSetNetwork {
                details: details.clone(),
            },
            AppError::EmojiImageTooLarge(details) => Self::EmojiImageTooLarge {
                details: details.clone(),
            },
            AppError::EmojiImageUnsupported(details) => Self::EmojiImageUnsupported {
                details: details.clone(),
            },
            AppError::EmojiSetLimit(details) => Self::EmojiSetLimit {
                details: details.clone(),
            },
            AppError::EmojiSetChanged {
                current_event_id_hex,
            } => Self::EmojiSetChanged {
                current_event_id_hex: current_event_id_hex.clone(),
            },
            AppError::EmojiSetInstallCancelled => Self::EmojiSetInstallCancelled,
            other => Self::Runtime {
                details: other.to_string(),
            },
        }
    }
}

impl From<&EngineError> for CommandError {
    fn from(value: &EngineError) -> Self {
        let hex_of = |id: &cgka_traits::GroupId| hex::encode(id.as_slice());
        match value {
            EngineError::GroupRecoveryUnsettled { group_id } => Self::GroupRecoveryUnsettled {
                group_id_hex: hex_of(group_id),
            },
            EngineError::GroupRecoverySourceMismatch { group_id } => {
                Self::GroupRecoverySourceMismatch {
                    group_id_hex: hex_of(group_id),
                }
            }
            EngineError::UnknownGroup(group_id) => Self::UnknownGroup {
                group_id_hex: hex_of(group_id),
            },
            EngineError::GroupNotHydrated(group_id) => Self::GroupHydrationPending {
                group_id_hex: hex_of(group_id),
            },
            EngineError::NotGroupAdmin { group_id } => Self::NotGroupAdmin {
                group_id_hex: hex_of(group_id),
            },
            EngineError::AdminCannotSelfRemove { group_id } => Self::AdminCannotSelfRemove {
                group_id_hex: hex_of(group_id),
            },
            EngineError::LeaveAlreadyRequested { group_id } => Self::LeaveAlreadyRequested {
                group_id_hex: hex_of(group_id),
            },
            EngineError::LeaveNotBlocked { group_id } => Self::LeaveNotBlocked {
                group_id_hex: hex_of(group_id),
            },
            EngineError::AdminDepletion { group_id } => Self::WouldRemoveLastAdmin {
                group_id_hex: hex_of(group_id),
            },
            EngineError::DisbandingUnsupportedMembers { group_id, members } => {
                Self::DisbandingUnsupportedMembers {
                    group_id_hex: hex_of(group_id),
                    member_ids_hex: members
                        .iter()
                        .map(|member| hex::encode(member.as_slice()))
                        .collect(),
                }
            }
            EngineError::DisbandingNotEnabled { group_id } => Self::DisbandingNotEnabled {
                group_id_hex: hex_of(group_id),
            },
            EngineError::AccountDevicesActivationRefused { group_id, reason } => {
                Self::AccountDevicesActivationRefused {
                    group_id_hex: hex_of(group_id),
                    reason: marmot_app::AppAccountDevicesActivation::from(Some(*reason)).into(),
                }
            }
            EngineError::UnknownMember { group_id, member } => Self::MemberNotInGroup {
                group_id_hex: hex_of(group_id),
                member_id_hex: hex::encode(member.as_slice()),
            },
            EngineError::QueuedOutboundAtCapacity { group_id } => Self::GroupSendQueueFull {
                group_id_hex: hex_of(group_id),
            },
            EngineError::GroupUnrecoverableRepairRequired { group_id } => {
                Self::GroupUnrecoverableRepairRequired {
                    group_id_hex: hex_of(group_id),
                }
            }
            EngineError::Storage(error) => Self::from_storage(error, value),
            other => Self::Runtime {
                details: other.to_string(),
            },
        }
    }
}

impl CommandError {
    /// A storage failure by kind; one without a code is reported as the error that carried it.
    fn from_storage(error: &StorageError, carrier: &dyn std::fmt::Display) -> Self {
        let details = error.to_string();
        if error.is_transient() {
            Self::StorageBusy { details }
        } else if error.is_closed() {
            Self::StorageClosed { details }
        } else if matches!(error, StorageError::Capacity(_)) {
            Self::StorageFull { details }
        } else {
            Self::Runtime {
                details: carrier.to_string(),
            }
        }
    }
}

impl From<marmot_app::ChatListQueryError> for CommandError {
    fn from(value: marmot_app::ChatListQueryError) -> Self {
        Self::InvalidChatListQuery {
            reason: value.into(),
        }
    }
}

impl From<ChatListWindowError> for CommandError {
    fn from(value: ChatListWindowError) -> Self {
        use ChatListWindowError as Window;
        match value {
            Window::InvalidLimit => Self::ChatWindowInvalidLimit,
            Window::StaleWindow => Self::ChatWindowStale,
            Window::AnchorOutsideWindow => Self::ChatWindowAnchorOutside,
            Window::Closed => Self::ChatWindowClosed,
            Window::App(error) => Self::from(error.as_ref()),
            Window::Query(error) => Self::ChatWindowQuery {
                details: error.to_string(),
            },
        }
    }
}

impl From<ConversationWindowError> for CommandError {
    fn from(value: ConversationWindowError) -> Self {
        use ConversationWindowError as Window;
        match value {
            Window::InvalidLimit => Self::ConversationWindowInvalidLimit,
            Window::StaleWindow => Self::ConversationWindowStale,
            Window::AnchorOutsideWindow => Self::ConversationWindowAnchorOutside,
            Window::Closed => Self::ConversationWindowClosed,
            Window::NotReady => Self::ConversationWindowNotReady,
            Window::App(error) => Self::from(error.as_ref()),
            Window::Query(error)
                if matches!(error.as_ref(), ConversationOpenError::MessageNotFound) =>
            {
                Self::ConversationWindowMessageNotRetained
            }
            Window::Query(error) => Self::ConversationWindowQuery {
                details: error.to_string(),
            },
            Window::Presentation(error) => Self::ConversationWindowPresentation {
                details: error.to_string(),
            },
        }
    }
}

#[cfg(test)]
#[path = "error_tests.rs"]
mod tests;
