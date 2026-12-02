// SPDX-License-Identifier: AGPL-3.0-only
// The interface between the screens and the back end. It is derived from the generated bindings, so a command or event
// added in Rust is a type error in every implementation that lacks it.
import {
  type AttachmentLocalTarget,
  type ChannelId,
  type CommandError,
  type commands,
  errorCodes,
  type events,
  type OpenedSubscription,
  type OpenError,
  type SubscriptionMessage,
} from "./bindings";

export type {
  AccountAttention_Serialize as AccountAttention,
  AccountAttentionEntry,
  AccountAttentionState,
  AccountItem_Serialize as AccountItem,
  AccountKeyPackage,
  AccountKeyPackageLocalState,
  AccountKeyPackageRelayEvent,
  AccountList_Serialize as AccountList,
  AccountNext,
  AccountOnboarding_Serialize as AccountOnboarding,
  AccountOnboardingState_Serialize as AccountOnboardingState,
  AccountRecoveryStatus_Serialize as AccountRecoveryStatus,
  AccountRelayLists,
  AccountScopeInfo,
  AccountSetupReadiness,
  AppFocusChanged,
  AppInfo,
  AttachmentBodyRemoval,
  AttachmentBodyRemovalPage,
  AttachmentCategory,
  AttachmentControl,
  AttachmentDownloadPolicy,
  AttachmentEntry_Serialize as AttachmentEntry,
  AttachmentHandoff,
  AttachmentHandoffOpening,
  AttachmentHandoffProgress,
  AttachmentHandoffReleaseOutcome,
  AttachmentHistoryChange,
  AttachmentHistoryVersion_Serialize as AttachmentHistoryVersion,
  AttachmentKeepMedia,
  AttachmentLocalAsset_Serialize as AttachmentLocalAsset,
  AttachmentLocalTarget,
  AttachmentMigrationState,
  AttachmentPageRead_Serialize as AttachmentPageRead,
  AttachmentRefusal,
  AttachmentSource,
  AttachmentStorageUsage,
  AttachmentTransferSnapshot_Serialize as AttachmentTransferSnapshot,
  AttachmentTransferState,
  AttachmentTransferStatus_Serialize as AttachmentTransferStatus,
  AutomaticAttachmentRequest_Serialize as AutomaticAttachmentRequest,
  AvatarAsset_Serialize as AvatarAsset,
  BegunOnboarding_Serialize as BegunOnboarding,
  Biometry,
  BlockedUser,
  BlockListSnapshot,
  CachedIdentity_Serialize as CachedIdentity,
  CameraAccess,
  CancelledOnboarding,
  ChannelId,
  ChatAttachmentUsage,
  ChatHistoryImport,
  ChatHistoryImportState,
  ChatListAnchorOutcome,
  ChatListCondition,
  ChatListFilterNode,
  ChatListMessagePreview_Serialize as ChatListMessagePreview,
  ChatListPageDirection,
  ChatListQueryError,
  ChatListRow_Serialize as ChatListRow,
  ChatListRowActions,
  ChatListView,
  ChatListViewQuery,
  ChatListWindowUpdate_Serialize as ChatListWindowUpdate,
  ChatNotificationSettings_Serialize as ChatNotificationSettings,
  ChatPinState,
  ChatStorageCursor,
  ChatStoragePage_Serialize as ChatStoragePage,
  CommandError,
  CompromiseWarningItem_Serialize as CompromiseWarningItem,
  CompromiseWarningReason,
  ContentReport,
  ContentReportPage_Serialize as ContentReportPage,
  ConversationAnchorKind,
  ConversationAnchorOutcome_Serialize as ConversationAnchorOutcome,
  ConversationChoice_Serialize as ConversationChoice,
  ConversationHeader_Serialize as ConversationHeader,
  ConversationIdentity_Serialize as ConversationIdentity,
  ConversationMessage_Serialize as ConversationMessage,
  ConversationOpenTarget,
  ConversationPageDirection,
  ConversationParticipation,
  ConversationReactions_Serialize as ConversationReactions,
  ConversationWindowRevision,
  ConversationWindowUpdate_Serialize as ConversationWindowUpdate,
  CreatedGroup_Serialize as CreatedGroup,
  CreatedIdentity_Serialize as CreatedIdentity,
  CreateGroupOptions_Deserialize as CreateGroupOptions,
  DefaultRelayLists,
  DeviceGroupMoveSibling,
  DeviceGroupMoveState,
  DeviceGroupMoveView,
  DeviceLinkChoices,
  DeviceLinkEmoji,
  DeviceLinkEndReason,
  DeviceLinkPrompt_Serialize as DeviceLinkPrompt,
  DeviceLinkPromptState,
  DeviceLinkRequests,
  DeviceLinkSnapshot_Serialize as DeviceLinkSnapshot,
  DevicesChanged,
  DevicesPart,
  DeviceUnlinked,
  DiagnosticsExporterStatus,
  DiscardFailedSendOutcome,
  DiscardFailedSendResult,
  DraftAttachmentRequest_Deserialize as DraftAttachmentRequest,
  DraftAttachmentStaging_Serialize as DraftAttachmentStaging,
  DraftAttachmentUpload_Serialize as DraftAttachmentUpload,
  EmojiSet_Serialize as EmojiSet,
  EmojiSetAsset_Serialize as EmojiSetAsset,
  EmojiSetInstallProgress,
  EmojiSetInstallResult_Serialize as EmojiSetInstallResult,
  EmojiSetSyncResult,
  EmojiSkip_Serialize as EmojiSkip,
  EmojiSkipReason,
  ExistingDirectConversation,
  FollowAvailability_Serialize as FollowAvailability,
  FollowAvailabilityPage_Serialize as FollowAvailabilityPage,
  FollowAvailabilityRefreshPhase,
  FollowAvailabilityRefreshStatus_Serialize as FollowAvailabilityRefreshStatus,
  DisbandFailureReason,
  DisbandRequest,
  GroupChangeNotDelivered_Serialize as GroupChangeNotDelivered,
  GroupCommitDelivery_Serialize as GroupCommitDelivery,
  GroupCommitRefusalCause,
  GroupCommitRefusedRelay_Serialize as GroupCommitRefusedRelay,
  GroupConversationSnapshot_Serialize as GroupConversationSnapshot,
  GroupCreationResult_Serialize as GroupCreationResult,
  GroupDetails_Serialize as GroupDetails,
  GroupHydrationQuarantineReason,
  GroupInviteDeclineResult_Serialize as GroupInviteDeclineResult,
  GroupInviteResult_Serialize as GroupInviteResult,
  GroupManagementState_Serialize as GroupManagementState,
  GroupMemberActionState,
  GroupMemberDetails_Serialize as GroupMemberDetails,
  GroupMemberIds,
  GroupMlsState_Serialize as GroupMlsState,
  GroupMutationResult_Serialize as GroupMutationResult,
  GroupNotice_Serialize as GroupNotice,
  GroupNoticeRaised_Serialize as GroupNoticeRaised,
  GroupPendingCommit_Serialize as GroupPendingCommit,
  GroupPendingCommitState,
  GroupRecord_Serialize as GroupRecord,
  GroupRecoveryStatus,
  GroupRejoinInvitation,
  GroupRoster_Serialize as GroupRoster,
  GroupStateUpdated,
  QuarantinedGroup,
  GroupsWithPerson_Serialize as GroupsWithPerson,
  HistoryNotice_Serialize as HistoryNotice,
  HistoryNoticeCause,
  InitialGroupImage_Deserialize as InitialGroupImage,
  InstalledCustomEmoji_Serialize as InstalledCustomEmoji,
  InstalledCustomEmojiAsset_Serialize as InstalledCustomEmojiAsset,
  InviteMembersResult_Serialize as InviteMembersResult,
  KnownPerson_Serialize as KnownPerson,
  LinkChatProgress,
  LinkedDevice_Serialize as LinkedDevice,
  LinkedDeviceSettings_Deserialize as LinkedDeviceSettings,
  LinkedDeviceStatus,
  LocalCleanupReport_Serialize as LocalCleanupReport,
  LocalSendAcceptance,
  LocalSendStatus,
  MarkdownBlock_Serialize as MarkdownBlock,
  MarkdownDocument_Serialize as MarkdownDocument,
  MarkdownInline_Serialize as MarkdownInline,
  MatchedField,
  MatchQuality,
  MediaAttachmentOutcome_Serialize as MediaAttachmentOutcome,
  MediaAttachmentReference_Serialize as MediaAttachmentReference,
  MediaAutoDownloadLevel,
  MediaAutoDownloadLevels,
  MediaAutoDownloadType,
  MediaQuality,
  MediaUploadLimits,
  MemberKeyPackagePrewarmSummary,
  MemberRef,
  MemberResolutionOutcome,
  MemberResolutionStatus,
  MessageDraftAttachmentInput,
  MessagesExpired,
  MessageTag,
  ModerationReportOrigin,
  ModerationReportOutcome,
  NewDeviceLinkState,
  Nip05Verification,
  NotificationSettings,
  OnboardingAction,
  OnboardingDeviceDiscovery,
  OnboardingDevicePackage_Serialize as OnboardingDevicePackage,
  OnboardingFinding_Serialize as OnboardingFinding,
  OnboardingIssue,
  OnboardingRelayRepair_Serialize as OnboardingRelayRepair,
  OnboardingRelayTag_Serialize as OnboardingRelayTag,
  OnboardingRelayTagChange_Serialize as OnboardingRelayTagChange,
  OnboardingRepairProposal_Serialize as OnboardingRepairProposal,
  OnboardingSingleDeviceNotice_Serialize as OnboardingSingleDeviceNotice,
  OnboardingSnapshot_Serialize as OnboardingSnapshot,
  OnboardingStatus,
  OnboardingStep,
  OnboardingStepState_Serialize as OnboardingStepState,
  OpenedSubscription,
  OpenError,
  PendingWelcomeDelivery_Serialize as PendingWelcomeDelivery,
  LockCapability,
  PersonProfile_Serialize as PersonProfile,
  PhoneSystem,
  SceneChange,
  ScenePhase,
  ScreenPrivacy,
  PollProjection_Serialize as PollProjection,
  PollType,
  PollVote,
  PollVotePage,
  PresentedChatRow_Serialize as PresentedChatRow,
  PushError,
  PushErrorCode,
  PushPlatform,
  PushRegistration_Serialize as PushRegistration,
  PushStatus_Serialize as PushStatus,
  RecipientResolution_Serialize as RecipientResolution,
  RecoveredOnboarding,
  RelayEndpointClassification_Serialize as RelayEndpointClassification,
  RelayEndpointPolicy,
  RelayHealth,
  RelayLiveness_Serialize as RelayLiveness,
  RelayStatus,
  RemovedAccount_Serialize as RemovedAccount,
  ReportDismissal,
  ReportDismissalPage_Serialize as ReportDismissalPage,
  ReportReason,
  RestoredAccount_Serialize as RestoredAccount,
  RetainedAttachmentSummary,
  RetainedAttachmentsCursor,
  RetainedAttachmentsPage_Serialize as RetainedAttachmentsPage,
  RetentionSweepGroupOutcome_Serialize as RetentionSweepGroupOutcome,
  RetentionSweepReport_Serialize as RetentionSweepReport,
  RetentionSweepStatus,
  RuntimeError,
  RuntimeErrorCode,
  RuntimePhase,
  ScopeError,
  SecureDeleteExpiredResult,
  SelectedMessageDraft_Serialize as SelectedMessageDraft,
  SelectedMessageDraftAttachment_Serialize as SelectedMessageDraftAttachment,
  SelectedMessageDraftContent_Serialize as SelectedMessageDraftContent,
  SelfMembership,
  SendSummary,
  SharedGroup_Serialize as SharedGroup,
  SignInResponse,
  SignedInAccount_Serialize as SignedInAccount,
  SignedOutAccount_Serialize as SignedOutAccount,
  Sticker_Serialize as Sticker,
  StickerAsset_Serialize as StickerAsset,
  StickerPack_Serialize as StickerPack,
  StickerRef,
  StickerSyncResult,
  SubscriptionMessage,
  TimelineEditHistoryPage,
  TimelineEditVersion,
  TimelineMessageQuery_Deserialize as TimelineMessageQuery,
  TimelineMessageRecord_Serialize as TimelineMessageRecord,
  TimelinePage_Serialize as TimelinePage,
  TimelineReplyPreview_Serialize as TimelineReplyPreview,
  TimelineUserReaction,
  TransferProgress_Serialize as TransferProgress,
  UploadedAttachment_Serialize as UploadedAttachment,
  UnrecognizedSignIn_Serialize as UnrecognizedSignIn,
  UnrecognizedSignInState,
  UsageDiagnosticsDecision,
  UsageDiagnosticsSettings,
  UsageDiagnosticsStatus,
  UserEmojiList_Serialize as UserEmojiList,
  UserProfile_Serialize as UserProfile,
  UserSearchResult_Serialize as UserSearchResult,
  UserSearchState_Serialize as UserSearchState,
  WipeOutcome_Serialize as WipeOutcome,
} from "./bindings";
export { errorCodes };

export type Commands = typeof commands;
export type RuntimeState = Awaited<ReturnType<Commands["runtimeState"]>>;
export type CommandName = keyof Commands;

/** The commands that can fail with a `CommandError`. */
export type FallibleCommandName = {
  [Name in CommandName]: { status: "error"; error: CommandError } extends Awaited<ReturnType<Commands[Name]>>
    ? Name
    : never;
}[CommandName];

/** What a command that can fail answers: `{ status: "ok", data }` or `{ status: "error", error }`. It does not throw. */
export type CommandResult<Data> = { status: "ok"; data: Data } | { status: "error"; error: CommandError };

/** What a command that opens a scope or a subscription answers when it can fail with an `OpenError`. */
export type OpenCommandResult<Data> = { status: "ok"; data: Data } | { status: "error"; error: OpenError };

/** What a command that opens a subscription answers. */
export type OpenResult<T> = OpenCommandResult<OpenedSubscription<T>>;

/** What the screens branch on. `Record<ErrorCode, …>` is complete or a type error. */
export type ErrorCode = CommandError["code"];

/** What a `BackendError` carries; anything else itself. */
export function answeredError(error: unknown): unknown {
  return typeof error === "object" && error !== null && "answered" in error ? error.answered : error;
}

/** The command's error in what a command answered or code threw, if it is one. */
export function commandErrorOf(error: unknown): CommandError | undefined {
  const inner = answeredError(error);
  if (typeof inner !== "object" || inner === null || !("code" in inner)) return undefined;
  return (errorCodes as readonly unknown[]).includes(inner.code) ? (inner as CommandError) : undefined;
}

type Payloads = {
  [Name in keyof typeof events]: (typeof events)[Name] extends {
    listen(handler: (event: { payload: infer Payload }) => void): unknown;
  }
    ? Payload
    : never;
};

export type EventName = keyof Payloads;
export type EventPayload<Name extends EventName> = Payloads[Name];
export type Unlisten = () => void;

export interface Backend {
  /** Calls to the back end: `await backend.commands.appInfo()`. */
  commands: Commands;
  /** Runs `handler` for every event of that name until the returned function is called. */
  listen<Name extends EventName>(name: Name, handler: (payload: EventPayload<Name>) => void): Promise<Unlisten>;
  /** A channel to open a subscription with. Screens use `followSubscription`, which takes care of its rules. */
  channel<T>(handler: (message: SubscriptionMessage<T>) => void): ChannelId;
  /** The address of a picture Rust serves. Screens use `avatarSrc` and `profilePictureSrc`, which know the paths. */
  avatarUrl(path: string): string;
  /** The address of a sticker's or a custom emoji's picture, by the `pictureId` a command of that scope answered. */
  stickerUrl(scopeId: string, pictureId: string): string;
  /** The address of an attachment that is kept here. Screens use `keptAttachment` and `acquireAttachment`. */
  attachmentUrl(
    scopeId: string,
    groupIdHex: string,
    target: AttachmentLocalTarget,
    reference: string,
    mediaType: string,
  ): string;
  /** The bytes of a GIF at GIPHY, which learns of it. Only when the user asked for it, or chose to load all of them. */
  remoteGif(url: string, signal: AbortSignal): Promise<Uint8Array<ArrayBuffer>>;
}
