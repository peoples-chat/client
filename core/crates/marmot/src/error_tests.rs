// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise's MDK v0.19.0: the tests of crates/marmot-uniffi/src/errors.rs.
use std::{collections::BTreeSet, io, sync::Arc};

use cgka_traits::{GroupId, MemberId, error::AccountDevicesActivationRefusal as Refusal};
use marmot_app::AccountError;
use serde_json::{Value, json};

use super::*;

fn wire(error: impl Into<CommandError>) -> Value {
    serde_json::to_value(error.into()).expect("serialise")
}

fn account_home(error: AccountHomeError) -> AppError {
    AppError::AccountHome(error)
}

fn engine(error: EngineError) -> AppError {
    AppError::Account(AccountError::Engine(error))
}

#[test]
fn refusals_without_data_keep_their_own_code() {
    use marmot_app::ProductAnalyticsError as Analytics;
    for (error, code) in [
        (AppError::UserBlocked, "UserBlocked"),
        (AppError::BlockListUnavailable, "BlockListUnavailable"),
        (
            AppError::BlockPublicationUncertain,
            "BlockPublicationUncertain",
        ),
        (AppError::FollowListUnavailable, "FollowListUnavailable"),
        (AppError::FollowListTooLarge, "FollowListTooLarge"),
        (
            AppError::ModerationReportingNotConfigured,
            "ModerationReportingNotConfigured",
        ),
        (
            AppError::InvalidReportedPublicKey,
            "InvalidReportedPublicKey",
        ),
        (AppError::CannotReportSelf, "CannotReportSelf"),
        (
            AppError::ModerationReportRateLimited,
            "ModerationReportRateLimited",
        ),
        (AppError::InvalidEditTarget, "InvalidEditTarget"),
        (AppError::ReactionNotFound, "ReactionNotFound"),
        (
            AppError::ProductAnalytics(Analytics::ConsentRequired),
            "ConsentRequired",
        ),
        (
            AppError::ProductAnalytics(Analytics::InvalidConfiguration),
            "InvalidProductAnalyticsConfiguration",
        ),
        (
            AppError::ProductAnalytics(Analytics::InvalidEvent),
            "InvalidProductObservation",
        ),
        (AppError::GroupInviteNotPending, "GroupInviteNotPending"),
        (
            AppError::ChatPresentationNotReady,
            "ChatPresentationNotReady",
        ),
        (
            AppError::DirectConversationIndexNotReady,
            "DirectConversationIndexNotReady",
        ),
        (
            AppError::MessageDraftRevisionConflict,
            "MessageDraftRevisionConflict",
        ),
        (AppError::NoUsableRelay, "NoUsableRelay"),
        (AppError::TransportClosed, "TransportClosed"),
        (AppError::RuntimeBusy, "RuntimeBusy"),
        (AppError::RuntimeStopping, "RuntimeStopping"),
        (AppError::AccountSessionBusy, "AccountSessionBusy"),
        (AppError::AccountWorkerBusy, "AccountWorkerBusy"),
        (
            AppError::AccountWorkerResponseTimedOut,
            "AccountWorkerResponseTimedOut",
        ),
        (
            AppError::AccountSetupRecoveryRequired,
            "AccountSetupRecoveryRequired",
        ),
        (
            AppError::AccountSetupRetryRequired,
            "AccountSetupRetryRequired",
        ),
        (
            AppError::AccountSetupResetNotApplicable,
            "AccountSetupResetNotApplicable",
        ),
        (
            AppError::AccountSetupKeyPackageRecoveryAvailable,
            "AccountSetupKeyPackageRecoveryAvailable",
        ),
        (
            AppError::OnboardingActionUnavailable,
            "OnboardingActionUnavailable",
        ),
        (AppError::OnboardingRequired, "OnboardingRequired"),
        (AppError::AttachmentModeRequired, "AttachmentModeRequired"),
        (
            AppError::AttachmentAccountSignedOut,
            "AttachmentAccountSignedOut",
        ),
        (AppError::ExternalSignerMismatch, "ExternalSignerMismatch"),
        (AppError::ExternalSignerRejected, "ExternalSignerRejected"),
        (AppError::StickerNotFound, "StickerNotFound"),
        (
            AppError::StickerExternalSignerImportUnsupported,
            "StickerImportUnsupported",
        ),
        (AppError::EmojiSetNotFound, "EmojiSetNotFound"),
        (
            AppError::EmojiSetInstallCancelled,
            "EmojiSetInstallCancelled",
        ),
        (
            account_home(AccountHomeError::EmptyPassphrase),
            "EmptyPassphrase",
        ),
    ] {
        assert_eq!(wire(error), json!({ "code": code }));
    }
}

#[test]
fn errors_that_explain_themselves_carry_the_details() {
    let text = || "the reason".to_owned();
    for (error, code) in [
        (
            AppError::InvalidModerationReportConfig(text()),
            "InvalidModerationReportConfig",
        ),
        (AppError::InvalidChatPin(text()), "InvalidChatPin"),
        (AppError::InvalidMessageDraft(text()), "InvalidMessageDraft"),
        (
            AppError::InvalidEncryptedMedia(text()),
            "InvalidMediaReference",
        ),
        (AppError::UnsafeMediaFetch(text()), "InvalidMediaReference"),
        (AppError::MediaUnfetchable(text()), "MediaUnfetchable"),
        (AppError::MediaDownloadFailed(text()), "MediaDownloadFailed"),
        (
            AppError::InvalidKeyPackageEvent(text()),
            "InvalidKeyPackageEvent",
        ),
        (AppError::Publish(text()), "Publish"),
        (AppError::InvalidSticker(text()), "InvalidSticker"),
        (AppError::StickerRelay(text()), "StickerNetwork"),
        (AppError::StickerImport(text()), "StickerImport"),
        (AppError::InvalidEmojiSet(text()), "InvalidEmojiSet"),
        (AppError::EmojiSetNetwork(text()), "EmojiSetNetwork"),
        (AppError::EmojiImageTooLarge(text()), "EmojiImageTooLarge"),
        (
            AppError::EmojiImageUnsupported(text()),
            "EmojiImageUnsupported",
        ),
        (AppError::EmojiSetLimit(text()), "EmojiSetLimit"),
        (AppError::InvalidAppComponent(text()), "InvalidAppComponent"),
        (
            account_home(AccountHomeError::EncryptedSecretExport(text())),
            "EncryptionFailed",
        ),
    ] {
        assert_eq!(
            wire(error),
            json!({ "code": code, "details": "the reason" })
        );
    }
}

#[test]
fn errors_about_something_name_it() {
    let id = || "ab".repeat(16);
    for (error, expected) in [
        (
            account_home(AccountHomeError::UnknownAccount("alice".into())),
            json!({ "code": "UnknownAccount", "accountRef": "alice" }),
        ),
        (
            account_home(AccountHomeError::AccountExists("alice".into())),
            json!({ "code": "DuplicateIdentity", "account": "alice" }),
        ),
        (
            account_home(AccountHomeError::AccountUnlinked("alice".into())),
            json!({ "code": "AccountUnlinked", "accountRef": "alice" }),
        ),
        (
            AppError::ExternalSignerUnavailable("alice".into()),
            json!({ "code": "ExternalSignerUnavailable", "account": "alice" }),
        ),
        (
            AppError::MissingMemberInboxRoute("alice".into()),
            json!({ "code": "MissingMemberInboxRoute", "account": "alice" }),
        ),
        (
            AppError::DirectoryLookupIncomplete("alice".into()),
            json!({ "code": "DirectoryLookupIncomplete", "account": "alice" }),
        ),
        (
            AppError::UnknownGroup(id()),
            json!({ "code": "UnknownGroup", "groupIdHex": id() }),
        ),
        (
            AppError::CreatedGroupProjectionUnavailable(id()),
            json!({ "code": "CreatedGroupProjectionUnavailable", "groupIdHex": id() }),
        ),
        (
            AppError::CreatedGroupMemberReportUnavailable(id()),
            json!({ "code": "CreatedGroupMemberReportUnavailable", "groupIdHex": id() }),
        ),
        (
            AppError::GroupDisbanding(id()),
            json!({ "code": "GroupDisbanding", "groupIdHex": id() }),
        ),
        (
            AppError::GroupRemoved(id()),
            json!({ "code": "GroupRemoved", "groupIdHex": id() }),
        ),
        (
            AppError::GroupCatchingUp(id()),
            json!({ "code": "GroupCatchingUp", "groupIdHex": id() }),
        ),
        (
            AppError::GroupCommitUndelivered(id()),
            json!({ "code": "GroupCommitUndelivered", "groupIdHex": id() }),
        ),
        (
            AppError::GroupCommitPending(id()),
            json!({ "code": "GroupCommitPending", "groupIdHex": id() }),
        ),
        (
            AppError::EmojiSetChanged {
                current_event_id_hex: "ab".into(),
            },
            json!({ "code": "EmojiSetChanged", "currentEventIdHex": "ab" }),
        ),
    ] {
        assert_eq!(wire(error), expected);
    }
}

#[test]
fn page_limits_are_mdks() {
    for (error, expected) in [
        (
            AppError::InvalidGroupMembershipPage("too many".into()),
            json!({ "code": "InvalidGroupMembershipPage", "maxGroups": 100 }),
        ),
        (
            AppError::InvalidCachedIdentityPage("too many".into()),
            json!({ "code": "InvalidCachedIdentityPage", "maxAccounts": 100 }),
        ),
        (
            AppError::InvalidPublicEventReferences("too many".into()),
            json!({ "code": "InvalidPublicEventReferences", "maxReferences": 16 }),
        ),
    ] {
        assert_eq!(wire(error), expected);
    }
}

#[test]
fn a_missing_key_package_says_why() {
    use marmot_app::MissingKeyPackageReason as Native;
    for (reason, sent, label) in [
        (Native::NotFound, "notFound", "not_found"),
        (Native::ObsoleteOnly, "obsoleteOnly", "obsolete_only"),
    ] {
        let error = CommandError::from(AppError::MissingKeyPackage {
            account: "alice".into(),
            reason,
        });
        assert_eq!(
            error.to_string(),
            format!("missing key package for alice [{label}]")
        );
        assert_eq!(
            wire(error),
            json!({ "code": "MissingKeyPackage", "account": "alice", "reason": sent })
        );
    }
}

#[test]
fn invalid_identities_and_hex_are_told_apart() {
    for (error, details) in [
        (AppError::InvalidPublicKey, "invalid nostr public key"),
        (
            AppError::UnexpectedPrivateKey,
            "this operation does not accept a private key",
        ),
        (
            AppError::IdentityKeyMismatch,
            "public identity does not match the imported private key",
        ),
    ] {
        assert_eq!(
            wire(error),
            json!({ "code": "InvalidIdentity", "details": details })
        );
    }
    let malformed = hex::decode("not-hex").expect_err("not hex");
    assert_eq!(wire(AppError::Hex(malformed))["code"], "InvalidHex");
}

#[test]
fn an_oversized_event_says_what_it_was_and_about_how_large() {
    use marmot_app::{EventSizeClass as Size, OversizedArtifact as Artifact};
    for (artifact, sent) in [
        (Artifact::Commit, "commit"),
        (Artifact::Welcome, "welcome"),
        (Artifact::ApplicationMessage, "applicationMessage"),
        (Artifact::Other, "other"),
    ] {
        assert_eq!(
            wire(AppError::EventTooLarge {
                artifact,
                size_class: Size::of_bytes(1024),
            }),
            json!({ "code": "EventTooLarge", "artifact": sent, "sizeClass": "under64Kib" })
        );
    }
    for (native, sent, label) in [
        (Size::From64To128Kib, "from64To128Kib", "from_64_to_128_kib"),
        (
            Size::From128To256Kib,
            "from128To256Kib",
            "from_128_to_256_kib",
        ),
        (
            Size::From256To512Kib,
            "from256To512Kib",
            "from_256_to_512_kib",
        ),
        (
            Size::From512KibTo1Mib,
            "from512KibTo1Mib",
            "from_512_kib_to_1_mib",
        ),
        (Size::From1To2Mib, "from1To2Mib", "from_1_to_2_mib"),
        (Size::From2To4Mib, "from2To4Mib", "from_2_to_4_mib"),
        (Size::Over4Mib, "over4Mib", "over_4_mib"),
    ] {
        let size = EventSizeClass::from(native);
        assert_eq!(serde_json::to_value(size).expect("serialise"), sent);
        assert_eq!(size.to_string(), label);
    }
}

#[test]
fn media_epochs_cross_as_text_in_full() {
    assert_eq!(
        wire(AppError::MediaReferenceStaleEpoch {
            source_epoch: u64::MAX,
            current_epoch: 3,
        }),
        json!({
            "code": "MediaReferenceStaleEpoch",
            "sourceEpoch": "18446744073709551615",
            "currentEpoch": "3",
        })
    );
    assert_eq!(
        wire(AppError::MediaReferenceEpochUnsettled { source_epoch: 4 }),
        json!({ "code": "MediaReferenceEpochUnsettled", "sourceEpoch": "4" })
    );
}

#[test]
fn a_rejected_attachment_names_its_category() {
    use marmot_app::{MediaAttachmentRejection, MediaAttachmentRejectionKind as Native};
    for (kind, sent) in [
        (Native::InvalidStructure, "invalidStructure"),
        (Native::UnsupportedFormat, "unsupportedFormat"),
        (Native::MissingField, "missingField"),
        (Native::DuplicateField, "duplicateField"),
        (Native::MalformedField, "malformedField"),
    ] {
        // Our label is MDK's own.
        assert_eq!(
            MediaAttachmentRejectionKind::from(kind).to_string(),
            kind.as_str()
        );
        assert_eq!(
            wire(AppError::MediaAttachmentRejected(
                MediaAttachmentRejection {
                    kind,
                    detail: "why".into(),
                }
            )),
            json!({ "code": "MediaAttachmentRejected", "kind": sent, "details": "why" })
        );
    }
}

#[test]
fn remote_signer_failures_keep_their_reason_and_wording() {
    use marmot_app::Nip46Error as Native;
    let error = CommandError::from(AppError::Nip46(Native::PermissionApprovalRequired));
    assert_eq!(
        error.to_string(),
        "remote signer permissions require approval"
    );
    assert_eq!(
        wire(error),
        json!({ "code": "Nip46", "reason": "permissionApprovalRequired" })
    );
    assert_eq!(
        wire(Native::LoggedOut),
        json!({ "code": "Nip46", "reason": "loggedOut" })
    );
}

#[test]
fn key_store_and_disk_failures_are_told_apart() {
    let text = || "reason".to_owned();
    for (error, code) in [
        (AccountHomeError::SecretNotFound(text()), "SecretNotFound"),
        (
            AccountHomeError::SecretStoreNotInitialized(text()),
            "KeystoreUnavailable",
        ),
        (
            AccountHomeError::SecretStoreUnavailable(text()),
            "KeystoreUnavailable",
        ),
        (AccountHomeError::SecretStore(text()), "KeystoreUnavailable"),
        (AccountHomeError::Io(io::Error::other("write")), "Io"),
    ] {
        assert_eq!(CommandError::from(account_home(error)).code(), code);
    }
    let direct = AppError::Io(io::Error::new(io::ErrorKind::PermissionDenied, "append"));
    assert_eq!(CommandError::from(direct).code(), "Io");
}

#[test]
fn a_failed_catch_up_is_not_a_runtime_error() {
    let error = CommandError::from(AppError::AccountCatchUp(
        marmot_app::AccountCatchUpFailure::new(
            "runtime catch-up failed: account_session".into(),
            marmot_app::SyncFailureClassification::UNKNOWN,
        ),
    ));
    assert_eq!(error.code(), "AccountCatchUp");
    assert!(error.to_string().contains("account_session"));
}

#[test]
fn storage_failures_go_by_kind_directly_and_through_the_engine() {
    for (storage, code) in [
        (
            (|| StorageError::Busy("database is locked".into())) as fn() -> StorageError,
            "StorageBusy",
        ),
        (|| StorageError::Closed("closed".into()), "StorageClosed"),
        (|| StorageError::Capacity("no room".into()), "StorageFull"),
        (|| StorageError::Backend("disk full".into()), "Runtime"),
        (|| StorageError::NotFound, "Runtime"),
    ] {
        assert_eq!(
            CommandError::from(AppError::Storage(storage())).code(),
            code
        );
        assert_eq!(
            CommandError::from(engine(EngineError::Storage(storage()))).code(),
            code
        );
    }
}

#[test]
fn engine_errors_name_their_group_in_hex() {
    let group_id = GroupId::new(vec![0x11; 16]);
    let member = MemberId::new(vec![0x22; 32]);
    let group = || group_id.clone();
    for (error, code) in [
        (EngineError::UnknownGroup(group()), "UnknownGroup"),
        (
            EngineError::GroupNotHydrated(group()),
            "GroupHydrationPending",
        ),
        (
            EngineError::NotGroupAdmin { group_id: group() },
            "NotGroupAdmin",
        ),
        (
            EngineError::AdminCannotSelfRemove { group_id: group() },
            "AdminCannotSelfRemove",
        ),
        (
            EngineError::LeaveAlreadyRequested { group_id: group() },
            "LeaveAlreadyRequested",
        ),
        (
            EngineError::LeaveNotBlocked { group_id: group() },
            "LeaveNotBlocked",
        ),
        (
            EngineError::AdminDepletion { group_id: group() },
            "WouldRemoveLastAdmin",
        ),
        (
            EngineError::DisbandingNotEnabled { group_id: group() },
            "DisbandingNotEnabled",
        ),
        (
            EngineError::QueuedOutboundAtCapacity { group_id: group() },
            "GroupSendQueueFull",
        ),
        (
            EngineError::GroupUnrecoverableRepairRequired { group_id: group() },
            "GroupUnrecoverableRepairRequired",
        ),
        (
            EngineError::GroupRecoveryUnsettled { group_id: group() },
            "GroupRecoveryUnsettled",
        ),
        (
            EngineError::GroupRecoverySourceMismatch { group_id: group() },
            "GroupRecoverySourceMismatch",
        ),
    ] {
        assert_eq!(
            wire(engine(error)),
            json!({ "code": code, "groupIdHex": "11".repeat(16) })
        );
    }
    assert_eq!(
        wire(engine(EngineError::UnknownMember {
            group_id: group(),
            member: member.clone(),
        })),
        json!({
            "code": "MemberNotInGroup",
            "groupIdHex": "11".repeat(16),
            "memberIdHex": "22".repeat(32),
        })
    );
    assert_eq!(
        wire(engine(EngineError::DisbandingUnsupportedMembers {
            group_id: group(),
            members: vec![member, MemberId::new(vec![0x33; 32])],
        })),
        json!({
            "code": "DisbandingUnsupportedMembers",
            "groupIdHex": "11".repeat(16),
            "memberIdsHex": ["22".repeat(32), "33".repeat(32)],
        })
    );
}

#[test]
fn a_refused_account_devices_activation_keeps_its_reason() {
    for (reason, sent) in [
        (Refusal::NotAdmin, "notAdmin"),
        (Refusal::AlreadyRequired, "alreadyEnabled"),
        (Refusal::LegacyProfile, "legacyGroup"),
        (Refusal::UnsupportedLeaves, "membersNeedUpdate"),
        (Refusal::LeafCarriesData, "devicesNeedReplacement"),
        (Refusal::LeafLimitExceeded, "deviceLimitExceeded"),
    ] {
        assert_eq!(
            wire(engine(EngineError::AccountDevicesActivationRefused {
                group_id: GroupId::new(vec![0x22; 16]),
                reason,
            })),
            json!({
                "code": "AccountDevicesActivationRefused",
                "groupIdHex": "22".repeat(16),
                "reason": sent,
            })
        );
    }
}

#[test]
fn errors_without_a_code_of_their_own_are_runtime_errors() {
    let bug = EngineError::InvalidTransition(cgka_traits::engine_state::InvalidTransition {
        from: "Leaving",
        to: "AppMessage",
        reason: "leave request is current",
    });
    assert_eq!(CommandError::from(engine(bug)).code(), "Runtime");
    assert_eq!(
        wire(AppError::ExperimentalDeviceGroupsRequired),
        json!({ "code": "Runtime", "details": "experimental_device_groups_required" })
    );
}

#[test]
fn chat_window_errors_keep_retry_and_close_apart() {
    use ChatListWindowError as Window;
    for (error, code) in [
        (Window::InvalidLimit, "ChatWindowInvalidLimit"),
        (Window::StaleWindow, "ChatWindowStale"),
        (Window::AnchorOutsideWindow, "ChatWindowAnchorOutside"),
        (Window::Closed, "ChatWindowClosed"),
        (
            Window::App(Arc::new(AppError::Storage(StorageError::Busy(
                "busy".into(),
            )))),
            "StorageBusy",
        ),
        (
            Window::App(Arc::new(AppError::RuntimeStopping)),
            "RuntimeStopping",
        ),
    ] {
        assert_eq!(CommandError::from(error).code(), code);
    }
}

#[test]
fn chat_list_queries_say_why_they_are_refused() {
    use marmot_app::ChatListQueryError as Native;
    for (native, sent, label) in [
        (Native::TooDeep, "tooDeep", "too_deep"),
        (Native::TooManyNodes, "tooManyNodes", "too_many_nodes"),
        (
            Native::TooManyGroupIds,
            "tooManyGroupIds",
            "too_many_group_ids",
        ),
        (Native::TextTooLong, "textTooLong", "text_too_long"),
        (
            Native::ChildOutOfRange,
            "childOutOfRange",
            "child_out_of_range",
        ),
        (
            Native::ChildNotAfterParent,
            "childNotAfterParent",
            "child_not_after_parent",
        ),
        (Native::SharedChild, "sharedChild", "shared_child"),
        (
            Native::UnreachableNode,
            "unreachableNode",
            "unreachable_node",
        ),
        (
            Native::MessageTextInWindow,
            "messageTextInWindow",
            "message_text_in_window",
        ),
    ] {
        let expected = json!({ "code": "InvalidChatListQuery", "reason": sent });
        let error = CommandError::from(native);
        assert_eq!(
            error.to_string(),
            format!("invalid chat-list query: {label}")
        );
        assert_eq!(wire(error), expected);
        assert_eq!(wire(AppError::InvalidChatListQuery(native)), expected);
    }
}

#[test]
fn conversation_window_errors_keep_retry_revision_and_close_apart() {
    use ConversationOpenError as Open;
    use ConversationWindowError as Window;
    for (error, code) in [
        (Window::InvalidLimit, "ConversationWindowInvalidLimit"),
        (Window::StaleWindow, "ConversationWindowStale"),
        (
            Window::AnchorOutsideWindow,
            "ConversationWindowAnchorOutside",
        ),
        (Window::NotReady, "ConversationWindowNotReady"),
        (Window::Closed, "ConversationWindowClosed"),
        (
            Window::Query(Arc::new(Open::MessageNotFound)),
            "ConversationWindowMessageNotRetained",
        ),
        (
            Window::Query(Arc::new(Open::InvalidLimit)),
            "ConversationWindowQuery",
        ),
        (
            Window::Query(Arc::new(Open::InvalidAnchorPosition)),
            "ConversationWindowQuery",
        ),
        (
            Window::Query(Arc::new(Open::AnchorScopeMismatch)),
            "ConversationWindowQuery",
        ),
        (
            Window::App(Arc::new(AppError::MessageDraftRevisionConflict)),
            "MessageDraftRevisionConflict",
        ),
    ] {
        assert_eq!(CommandError::from(error).code(), code);
    }
}

/// MarmotKit's column of MDK's own table: the code follows what an error is, however the lower layers wrapped it.
#[test]
fn lower_stack_errors_are_mapped_by_kind_not_by_wrapping() {
    let rows = marmot_app::error_kind_table::lower_stack_rows();
    assert!(!rows.is_empty());
    let mismatches: Vec<String> = rows
        .into_iter()
        .filter_map(|row| {
            let code = CommandError::from(&row.error).code();
            (code != row.expected.marmotkit)
                .then(|| format!("{}: {code}, expected {}", row.name, row.expected.marmotkit))
        })
        .collect();
    assert!(mismatches.is_empty(), "{}", mismatches.join("\n"));
}

#[test]
fn the_wording_is_mdks() {
    for (error, text) in [
        (
            CommandError::from(AppError::GroupInviteNotPending),
            "group invite is not pending",
        ),
        (
            CommandError::from(AppError::DirectoryLookupIncomplete("alice".into())),
            "directory lookup did not complete",
        ),
        (
            CommandError::from(&EngineError::GroupRecoveryUnsettled {
                group_id: GroupId::new(vec![1]),
            }),
            "group recovery requires a settled source",
        ),
        (
            CommandError::AccountDevicesActivationRefused {
                group_id_hex: "ab".into(),
                reason: AccountDevicesActivation::MembersNeedUpdate,
            },
            "group ab cannot turn on account-devices now: MembersNeedUpdate",
        ),
        (
            CommandError::ConversationWindowTimedOut,
            "conversation operation timed out; accepted commands may still complete",
        ),
    ] {
        assert_eq!(error.to_string(), text);
    }
}

#[test]
fn every_code_is_listed_once_and_is_what_is_sent() {
    let unique: BTreeSet<_> = CommandError::CODES.iter().collect();
    assert_eq!(unique.len(), CommandError::CODES.len());
    let error = CommandError::AlreadyAdmin {
        group_id_hex: "ab".into(),
        member_id_hex: "cd".into(),
    };
    assert!(CommandError::CODES.contains(&error.code()));
    assert_eq!(
        wire(error),
        json!({ "code": "AlreadyAdmin", "groupIdHex": "ab", "memberIdHex": "cd" })
    );
}

#[test]
fn debug_output_shows_the_code_and_nothing_private() {
    let error = CommandError::from(AppError::Publish("nsec1secret at /Users/alice".into()));
    assert_eq!(format!("{error:?}"), "Publish");
    assert_eq!(
        format!("{:#?}", Err::<(), _>(error)),
        "Err(\n    Publish,\n)"
    );
}
