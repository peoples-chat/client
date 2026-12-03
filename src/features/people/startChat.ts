// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Recipients/DirectChatStarter.swift
// (StartChatFailurePresentation, StartChatPrompt) and GroupMemberOutcomePresentation.swift (message), and
// whitenoise-mac/whitenoise-mac/Core/ChatCreationFailure.swift (needsAppUpdate, WhiteNoiseInvite)
// Why a chat with one person could not be started, by what the user can do about it.
import { commandErrorOf, type MemberResolutionOutcome } from "../../backend/backend";
import { t, userFacingError } from "../../i18n";
import { needsAppUpdateMessage, notAddedMessage, notAddedReason } from "../groups/memberResolution";

export type StartFailure =
  /** The person has nothing a message could be sent to: invite them. */
  | { kind: "invite" }
  /** Anything else, also an outdated app: it can be tried again. */
  | { kind: "error"; message: string };

/** `name` is what the person is known by, if by anything. */
export function startFailure(error: unknown, name: string | null): StartFailure {
  const known = commandErrorOf(error);
  switch (known?.code) {
    case "MissingKeyPackage":
      return known.reason === "obsoleteOnly" ? { kind: "error", message: needsAppUpdateMessage(name) } : { kind: "invite" };
    // Whom it names was found before: what is wrong is what they published. Drawn as 5.2.8, an inbox without a relay
    // that can be used is the same card.
    case "InvalidKeyPackageEvent":
    case "InvalidIdentity":
    case "MissingMemberInboxRoute":
      return { kind: "invite" };
    default:
      return { kind: "error", message: userFacingError(error) };
  }
}

/**
 * For a separate chat, which was not created because its one member could not be added. Who has nothing a message could be
 * sent to is invited, as for a refusal that says so; the rest is said as for a group.
 */
export function skippedFailure(outcomes: MemberResolutionOutcome[], name: string | null): StartFailure {
  const reason = outcomes.map(({ status }) => notAddedReason(status)).find((one) => one !== null);
  switch (reason) {
    case undefined:
      return { kind: "error", message: t("errors.something-went-wrong") };
    case "notOnApp":
    case "noCompatibleKey":
    case "noInbox":
      return { kind: "invite" };
    default:
      return { kind: "error", message: notAddedMessage(reason, name) };
  }
}

/** The chat an error says was made nevertheless: to open, and not to make again. */
export function createdDespite(error: unknown): string | null {
  const known = commandErrorOf(error);
  switch (known?.code) {
    case "CreatedGroupProjectionUnavailable":
    case "CreatedGroupMemberReportUnavailable":
      return known.groupIdHex;
    default:
      return null;
  }
}
