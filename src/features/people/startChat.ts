// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Recipients/DirectChatStarter.swift
// (StartChatFailurePresentation, StartChatPrompt) and GroupMemberOutcomePresentation.swift (message), and
// whitenoise-mac/whitenoise-mac/Core/ChatCreationFailure.swift (needsAppUpdate, WhiteNoiseInvite)
// Why a chat with one person could not be started, by what the user can do about it.
import { commandErrorOf, type MemberResolutionOutcome } from "../../backend/backend";
import { t, userFacingError } from "../../i18n";
import { needsAppUpdateMessage } from "../groups/memberResolution";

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
    // Whom it names was found before: what is wrong is what they published.
    case "InvalidKeyPackageEvent":
    case "InvalidIdentity":
      return { kind: "invite" };
    default:
      return { kind: "error", message: userFacingError(error) };
  }
}

/** For a separate chat, which was not created because its one member could not be added. */
export function skippedFailure(outcomes: MemberResolutionOutcome[], name: string | null): StartFailure {
  const status = outcomes.find((outcome) => outcome.status !== "selected")?.status;
  switch (status) {
    case "missingKeyPackage":
    case "invalidKeyPackage":
      return { kind: "invite" };
    case "obsoleteKeyPackage":
    case "incompatibleKeyPackage":
      return { kind: "error", message: needsAppUpdateMessage(name) };
    case "missingInboxRoute":
      return { kind: "error", message: name ? t("people.no-inbox", { name }) : t("people.no-inbox-unnamed") };
    case "incomplete":
      return { kind: "error", message: name ? t("people.incomplete", { name }) : t("people.incomplete-unnamed") };
    default:
      return { kind: "error", message: t("errors.something-went-wrong") };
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
