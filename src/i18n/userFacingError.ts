// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Core/UserFacingError.swift,
// whitenoise-ios/whitenoise-ios/Devices/DeviceLinkPresentation.swift (DeviceGroupRefusal), and, for the errors iOS has no
// text for, whitenoise-mac/whitenoise-mac/Core/UserFacingError.swift. White Noise has no radio: pairing's are the earlier
// peoples.chat client's (core/src/app/pairing.rs on origin/main).
// The one place an error becomes text the user reads. The text depends on the error's code only: `details` can hold keys,
// ids and other people's words, and is never shown.
import {
  answeredError,
  type CommandError,
  commandErrorOf,
  type ErrorCode,
  type RuntimeError,
  type RuntimeErrorCode,
} from "../backend/backend";
import { asRuntimeError, runtimeErrorMessage } from "../runtime/runtimeError";
import { currentLanguage } from "./language";
import type { MessageKey } from "./translate";

type ErrorKey = Extract<MessageKey, `errors.${string}`>;
type Reason<Code extends ErrorCode, Field extends string> = Extract<CommandError, { code: Code }> extends infer E
  ? Field extends keyof E
    ? E[Field] & string
    : never
  : never;

/** The errors iOS explains itself. What a screen passes as its fallback does not replace these. */
const specific = {
  UserBlocked: "errors.user-blocked",
  BlockListUnavailable: "errors.block-list-unavailable",
  BlockPublicationUncertain: "errors.block-uncertain",
  ModerationReportingNotConfigured: "errors.reporting-unavailable",
  InvalidModerationReportConfig: "errors.reporting-unavailable",
  ModerationReportRateLimited: "errors.report-rate-limited",
  CannotReportSelf: "errors.cannot-report-self",
  InvalidReportedPublicKey: "errors.cannot-report-person",
  InvalidEditTarget: "errors.invalid-edit-target",
  MessageDraftRevisionConflict: "errors.draft-conflict",
  GroupSendQueueFull: "errors.send-queue-full",
  GroupUnrecoverableRepairRequired: "errors.rejoin-required",
  ReactionNotFound: "errors.reaction-not-found",
  EventTooLarge: "errors.too-large-other",
  NoUsableRelay: "errors.no-usable-relay",
  DuplicateIdentity: "errors.duplicate-identity",
  AccountUnlinked: "errors.account-unlinked",
  AccountSetupRecoveryRequired: "errors.setup-recovery-required",
  AccountSetupRetryRequired: "errors.setup-retry-required",
  AccountSetupKeyPackageRecoveryAvailable: "errors.setup-retry-required",
  AccountSetupResetNotApplicable: "errors.setup-not-recoverable",
  OnboardingRequired: "errors.onboarding-required",
  OnboardingActionUnavailable: "errors.onboarding-changed",
  AccountWorkerBusy: "errors.account-busy",
  AccountWorkerResponseTimedOut: "errors.account-timed-out",
  MissingKeyPackage: "errors.cant-get-messages",
  DirectoryLookupIncomplete: "errors.lookup-incomplete",
  FollowListUnavailable: "errors.follow-list-unavailable",
  FollowListTooLarge: "errors.follow-list-too-large",
  GroupRemoved: "errors.group-removed",
  GroupCatchingUp: "errors.group-catching-up",
  GroupCommitUndelivered: "errors.group-commit-undelivered",
  GroupCommitPending: "errors.group-commit-pending",
  GroupRecoveryUnsettled: "errors.recovery-unsettled",
  GroupRecoverySourceMismatch: "errors.recovery-mismatch",
  MediaAttachmentRejected: "errors.media-unreadable",
  AttachmentModeRequired: "errors.attachment-mode",
  AttachmentAccountSignedOut: "errors.attachment-signed-out",
  MediaUnfetchable: "errors.media-unfetchable",
  MediaDownloadFailed: "errors.media-download-failed",
  MediaReferenceStaleEpoch: "errors.media-stale",
  MediaReferenceEpochUnsettled: "errors.media-unsettled",
  InvalidSticker: "errors.sticker-invalid",
  StickerNotFound: "errors.sticker-not-found",
  StickerNetwork: "errors.sticker-network",
  StickerImport: "errors.sticker-import",
  StickerImportUnsupported: "errors.sticker-import",
  InvalidEmojiSet: "errors.emoji-set-invalid",
  EmojiSetNotFound: "errors.emoji-set-not-found",
  EmojiSetNetwork: "errors.emoji-set-network",
  EmojiSetChanged: "errors.emoji-set-changed",
  EmojiSetLimit: "errors.emoji-set-limit",
  EmojiImageTooLarge: "errors.emoji-too-large",
  EmojiImageUnsupported: "errors.emoji-unsupported",
  EmojiSetInstallCancelled: "errors.emoji-set-cancelled",
  StorageFull: "errors.storage-full",
  RadioPairing: "errors.radio-failed",
  RadioChannel: "errors.radio-channel-failed",
  Call: "errors.call-wrong-state",
} as const satisfies Partial<Record<ErrorCode, ErrorKey>>;

/**
 * The others, where iOS shows the screen's fallback, else `details` or "Please try again.". The Mac has a sentence for each.
 * The type has every code that `specific` lacks, so a new code in Rust is a type error here until it has a text.
 */
const general: Record<Exclude<ErrorCode, keyof typeof specific>, ErrorKey> = {
  Publish: "errors.publish",
  RatchetTreeBlobUploadFailed: "errors.publish",
  TransportClosed: "errors.transport-closed",
  UnknownAccount: "errors.unknown-account",
  AccountSessionBusy: "errors.account-busy",
  AccountCatchUp: "errors.account-catch-up",
  ConsentRequired: "errors.consent-required",
  SecretNotFound: "errors.secret-not-found",
  KeystoreUnavailable: "errors.keystore-unavailable",
  EmptyPassphrase: "errors.empty-passphrase",
  PassphraseTooShort: "errors.passphrase-too-short",
  // The poll's sheet says what is wrong, by field.
  PollRefused: "errors.something-went-wrong",
  // The composer says it in its own words, with what happened to the text.
  MessageTooLong: "errors.something-went-wrong",
  EncryptionFailed: "errors.encryption-failed",
  Io: "errors.io",
  ExternalSignerUnavailable: "errors.signer-unavailable",
  ExternalSignerMismatch: "errors.signer-mismatch",
  ExternalSignerRejected: "errors.signer-rejected",
  Nip46: "errors.signer-failed",
  InvalidKeyPackageEvent: "errors.cant-get-messages",
  MissingMemberInboxRoute: "errors.cant-get-messages",
  InvalidIdentity: "errors.invalid-identity",
  UnknownGroup: "errors.unknown-group",
  GroupInviteNotPending: "errors.invite-not-pending",
  CreatedGroupProjectionUnavailable: "errors.created-chat-pending",
  CreatedGroupMemberReportUnavailable: "errors.created-group-report",
  GroupHydrationPending: "errors.chat-loading",
  DirectConversationIndexNotReady: "errors.chats-loading",
  ChatPresentationNotReady: "errors.chats-loading",
  ConversationWindowNotReady: "errors.chats-loading",
  NotGroupAdmin: "errors.not-group-admin",
  AdminCannotSelfRemove: "errors.admin-cannot-leave",
  LeaveAlreadyRequested: "errors.leave-already-requested",
  LeaveNotBlocked: "errors.leave-not-blocked",
  WouldRemoveLastAdmin: "errors.last-admin",
  DisbandingUnsupportedMembers: "errors.disbanding-unsupported",
  DisbandingNotEnabled: "errors.disbanding-not-enabled",
  AccountDevicesActivationRefused: "errors.account-devices-refused",
  GroupDisbanding: "errors.group-disbanding",
  MemberNotInGroup: "errors.member-not-in-group",
  AlreadyAdmin: "errors.already-admin",
  NotAdmin: "errors.not-admin",
  InvalidMediaReference: "errors.media-invalid",
  StorageBusy: "errors.storage-busy",
  StorageClosed: "errors.stopping",
  RuntimeStopping: "errors.stopping",
  RuntimeBusy: "errors.runtime-busy",
  ConversationWindowTimedOut: "errors.window-timed-out",
  ConversationWindowMessageNotRetained: "errors.message-unavailable",
  ConversationWindowInvalidTarget: "errors.message-unavailable",
  ConversationWindowAnchorOutside: "errors.message-unavailable",
  ChatWindowAnchorOutside: "errors.message-unavailable",
  // Faults of the app or of MDK: nothing the user did can be corrected from the text.
  InvalidProductAnalyticsConfiguration: "errors.something-went-wrong",
  InvalidProductObservation: "errors.something-went-wrong",
  InvalidGroupMembershipPage: "errors.something-went-wrong",
  InvalidCachedIdentityPage: "errors.something-went-wrong",
  InvalidPublicEventReferences: "errors.something-went-wrong",
  InvalidChatPin: "errors.something-went-wrong",
  InvalidMessageDraft: "errors.something-went-wrong",
  InvalidHex: "errors.something-went-wrong",
  InvalidAppComponent: "errors.something-went-wrong",
  InvalidChatListQuery: "errors.something-went-wrong",
  ChatWindowInvalidLimit: "errors.something-went-wrong",
  ChatWindowStale: "errors.something-went-wrong",
  ChatWindowClosed: "errors.something-went-wrong",
  ChatWindowQuery: "errors.something-went-wrong",
  ConversationWindowInvalidLimit: "errors.something-went-wrong",
  ConversationWindowStale: "errors.something-went-wrong",
  ConversationWindowWrongGeneration: "errors.something-went-wrong",
  ConversationWindowClosed: "errors.something-went-wrong",
  ConversationWindowQuery: "errors.something-went-wrong",
  ConversationWindowPresentation: "errors.something-went-wrong",
  Runtime: "errors.something-went-wrong",
};

const tooLarge: Record<Reason<"EventTooLarge", "artifact">, ErrorKey> = {
  applicationMessage: "errors.too-large-message",
  welcome: "errors.too-large-welcome",
  commit: "errors.too-large-commit",
  other: "errors.too-large-other",
};

const signer: Record<Reason<"Nip46", "reason">, ErrorKey> = {
  rejected: "errors.signer-rejected",
  cancelled: "errors.signer-rejected",
  mismatch: "errors.signer-mismatch",
  loggedOut: "errors.signer-logged-out",
  permissionApprovalRequired: "errors.signer-permissions",
  timeout: "errors.signer-unavailable",
  unavailable: "errors.signer-unavailable",
  relayPublish: "errors.signer-unavailable",
  disconnected: "errors.signer-unavailable",
  busy: "errors.signer-unavailable",
  invalid: "errors.signer-failed",
  proxyConfig: "errors.signer-failed",
  unsupported: "errors.signer-failed",
  storage: "errors.signer-failed",
  requestNotFound: "errors.signer-failed",
};

const radioPairing: Record<Reason<"RadioPairing", "problem">, ErrorKey> = {
  cantPair: "errors.radio-cant-pair",
  portGone: "errors.radio-port-gone",
  noAnswer: "errors.radio-no-answer",
  portBusy: "errors.radio-port-busy",
  failed: "errors.radio-failed",
  bluetoothOff: "errors.radio-bluetooth-off",
  noPermission: "errors.radio-no-permission",
  notBonded: "errors.radio-not-bonded",
  usbRefused: "errors.radio-usb-refused",
};

const radioChannel: Record<Reason<"RadioChannel", "problem">, ErrorKey> = {
  noRadio: "errors.radio-channel-no-radio",
  unknownChannel: "errors.radio-channel-failed",
  empty: "errors.radio-channel-failed",
  tooLong: "errors.radio-channel-too-long",
  invalidText: "errors.radio-channel-failed",
  airtimeUsed: "errors.radio-channel-airtime",
  failed: "errors.radio-channel-failed",
};

const callProblems: Record<Reason<"Call", "problem">, ErrorKey> = {
  busy: "errors.call-busy",
  notFound: "errors.call-not-found",
  wrongState: "errors.call-wrong-state",
  notOneToOne: "errors.call-not-one-to-one",
  noMicrophone: "errors.call-no-microphone",
  badPicture: "errors.call-bad-picture",
  full: "errors.call-full",
  noScreenAccess: "errors.call-no-screen-access",
  screenUnavailable: "errors.call-screen-unavailable",
};

const deviceGroupRefusals =new Map<string, ErrorKey>([
  ["pairing_unsupported", "errors.devices-unsupported"],
  ["roster_unsupported", "errors.devices-unsupported"],
  ["pairing_in_progress", "errors.devices-linking"],
  ["no_link_in_progress", "errors.devices-no-link"],
  ["key_package_not_published", "errors.devices-key-unpublished"],
  ["unknown_prompt", "errors.devices-unknown-prompt"],
  ["link_unavailable", "errors.devices-link-unavailable"],
  ["device_already_linked", "errors.devices-already-linked"],
  ["sign_in_rejected", "errors.devices-sign-in-rejected"],
  ["too_many_devices", "errors.devices-too-many"],
  ["label_invalid", "errors.devices-label"],
  ["label_too_long", "errors.devices-label"],
  ["no_device_group", "errors.devices-no-group"],
  ["unknown_device", "errors.devices-unknown"],
  ["device_group_busy", "errors.devices-busy"],
  ["this_device", "errors.devices-this-device"],
  ["device_link_pending", "errors.devices-link-pending"],
  ["roster_unavailable", "errors.devices-roster-unavailable"],
  ["key_packages_unreachable", "errors.devices-unreachable"],
  ["sign_ins_unchecked", "errors.devices-unchecked"],
  ["device_group_exists", "errors.devices-group-exists"],
  ["sign_in_unknown", "errors.devices-sign-in-unknown"],
  ["sign_in_answered", "errors.devices-sign-in-answered"],
  ["sign_in_answered_elsewhere", "errors.devices-answered-elsewhere"],
  ["sign_in_unanswered", "errors.devices-unanswered"],
]);

/** Why MDK refused a device-group operation, read from `Runtime`'s details: `device group refused: <reason>`. */
export function deviceGroupRefusal(error: CommandError): string | undefined {
  if (error.code !== "Runtime") return undefined;
  return /device group refused:\s*([\p{L}\p{N}_]+)/u.exec(error.details)?.[1];
}

/** The text iOS has for this error, if it has one. */
function specificKey(error: CommandError): ErrorKey | undefined {
  switch (error.code) {
    case "MissingKeyPackage":
      return error.reason === "obsoleteOnly" ? "errors.key-package-obsolete" : specific.MissingKeyPackage;
    case "EventTooLarge":
      return tooLarge[error.artifact];
    case "MediaAttachmentRejected":
      return error.kind === "unsupportedFormat" ? "errors.media-unsupported" : specific.MediaAttachmentRejected;
    case "RadioPairing":
      return radioPairing[error.problem];
    case "RadioChannel":
      return radioChannel[error.problem];
    case "Call":
      return callProblems[error.problem];
    case "Runtime": {
      const reason = deviceGroupRefusal(error);
      return reason === undefined ? undefined : (deviceGroupRefusals.get(reason) ?? "errors.devices-failed");
    }
    default:
      return (specific as Partial<Record<ErrorCode, ErrorKey>>)[error.code];
  }
}

function generalKey(error: CommandError): ErrorKey {
  if (error.code === "Nip46") return signer[error.reason];
  return (general as Partial<Record<ErrorCode, ErrorKey>>)[error.code] ?? "errors.please-try-again";
}

/** The runtime owner's errors have their texts in `runtimeError.ts`; "other" is none of its own. */
function runtimeKey(error: RuntimeError): MessageKey | undefined {
  const key = runtimeErrorMessage(error);
  return key === "runtimeError.other" ? undefined : key;
}

/**
 * What to tell the user about a failure: a command's error, a `BackendError`, or anything thrown. `fallback` is the
 * screen's own text for failures without a text of their own.
 */
export function userFacingError(error: unknown, fallback?: string): string {
  const { t } = currentLanguage();
  const failure = commandErrorOf(error);
  const runtime = asRuntimeError(answeredError(error));
  const own = failure ? specificKey(failure) : runtime && runtimeKey(runtime);
  if (own) return capitalizingFirstLetter(t(own));
  // What is not a command's error is a fault of the app, and its text is not for the user.
  const unknown = runtime ? "errors.please-try-again" : "errors.something-went-wrong";
  const text = sanitized(fallback ?? t(failure ? generalKey(failure) : unknown));
  return text || t("errors.please-try-again");
}

/** A failure for a toast, banner or dialog: `toasts.error(presentError(…))`. */
export interface UserFacingError {
  title: string;
  message: string;
  /** The error's code: safe to show to support and to log. Absent when there is none. */
  diagnostic?: ErrorCode | RuntimeErrorCode;
}

export function presentError(title: string, error: unknown, fallback?: string): UserFacingError {
  const diagnostic = (commandErrorOf(error) ?? asRuntimeError(answeredError(error)))?.code;
  return {
    title: capitalizingFirstLetter(title),
    message: userFacingError(error, fallback),
    ...(diagnostic && { diagnostic }),
  };
}

/** A fallback can hold what the user typed: never show a secret key or a long hex value, and never a wall of text. */
function sanitized(raw: string): string {
  const text = raw.replace(/nsec1[a-z0-9]+/gi, "nsec1…").replace(/[0-9a-f]{64,}/gi, "…");
  return capitalizingFirstLetter([...text].slice(0, 4000).join("").trim());
}

function capitalizingFirstLetter(text: string): string {
  return text.replace(/\p{L}/u, (letter) => letter.toLocaleUpperCase(currentLanguage().locale));
}
