// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Conversation/ConversationViewModel.swift (acceptInvite,
// prepareInviteDecline, declineInvite) and whitenoise-ios/whitenoise-ios/Conversation/InviteDeclineCalls.swift
// Who invited the account to a group, and the account's answer.
import { useCallback, useEffect, useRef, useState } from "react";
import { commandErrorOf, type GroupManagementState } from "../../../backend/backend";
import { unwrap } from "../../../backend/call";
import { useBackend } from "../../../backend/context";
import type { ConversationState } from "../../../backend/conversation";
import { useLoad } from "../../../backend/hooks";
import { presentError, t } from "../../../i18n";
import { toasts } from "../../../ui";
import { wasLeft } from "../../people/useDirectChat";
import { personLines, profileName, usableName } from "../../people/identity";
import { declinePlan, inviterId } from "./rules";

/** The name of who invited; null while it is not known, or when nobody is recorded. */
export function useInviter(scopeId: string, groupIdHex: string, invited = true) {
  const { commands } = useBackend();
  const load = useCallback(async (): Promise<string | null> => {
    // A chat that is no invitation has nobody to name.
    if (!invited) return null;
    const { details } = await unwrap(commands.groupConversationSnapshot(scopeId, groupIdHex));
    const id = inviterId(details.group.welcomerAccountIdHex);
    if (id === null) return null;
    const member = details.members.find(({ memberIdHex }) => memberIdHex.toLowerCase() === id);
    const name = usableName(member?.displayName);
    if (name !== null) return name;
    // They may have left, or have no name in the group.
    const profile = await unwrap(commands.personProfile(member?.npub || id));
    return usableName(profile.displayName) ?? profileName(profile.profile) ?? personLines(null, profile.npub).title;
  }, [commands, scopeId, groupIdHex, invited]);
  const { state } = useLoad(load);
  return { loading: state.status === "loading", name: state.status === "ready" ? state.data : null };
}

export type InvitationAction = "accepting" | "declining";

const busyRetryMs = 300;
const wait = (milliseconds: number) => new Promise((resolve) => setTimeout(resolve, milliseconds));

export function useInvitation({
  scopeId,
  groupIdHex,
  capabilities,
  onAccepted,
  onDeclined,
}: {
  scopeId: string;
  groupIdHex: string;
  /** What the open conversation says the account may do, for when the group cannot be read. */
  capabilities: ConversationState["header"]["capabilities"] | null;
  onAccepted: () => void;
  onDeclined: () => void;
}) {
  const { commands } = useBackend();
  const [inFlight, setInFlight] = useState<InvitationAction | null>(null);
  const [accepted, setAccepted] = useState(false);
  const [asksToStepDown, setAsksToStepDown] = useState(false);
  /** At once: an answer is given once, and not two different ones. */
  const running = useRef(false);
  const current = useRef(true);
  /** The last that was read, and the one after the account stepped down: a later read that fails does not undo it. */
  const management = useRef<GroupManagementState | null>(null);
  const latest = useRef({ onAccepted, onDeclined });
  useEffect(() => {
    latest.current = { onAccepted, onDeclined };
  });
  useEffect(() => {
    current.current = true;
    return () => {
      current.current = false;
    };
  }, []);

  /** Whether the invitation still waits for an answer; true too when that cannot be read. */
  const refresh = async (): Promise<boolean> => {
    try {
      const { details, managementState } = await unwrap(commands.groupConversationSnapshot(scopeId, groupIdHex));
      management.current = managementState;
      return details.group.pendingConfirmation;
    } catch {
      return true;
    }
  };

  async function run(action: InvitationAction, work: () => Promise<void>) {
    if (running.current) return;
    running.current = true;
    setInFlight(action);
    await work();
    running.current = false;
    if (current.current) setInFlight(null);
  }

  /** Not once the account was switched: the user left what they asked for. */
  function failed(title: string, error: unknown) {
    if (!wasLeft(error)) toasts.error(presentError(title, error));
  }

  function answered() {
    setAccepted(true);
    latest.current.onAccepted();
  }

  const accept = () =>
    run("accepting", async () => {
      for (let attempt = 0; attempt < 2; attempt += 1) {
        try {
          await unwrap(commands.acceptGroupInvite(scopeId, groupIdHex));
          answered();
          return;
        } catch (error) {
          const code = commandErrorOf(error)?.code;
          const uncertain =
            code === "AccountWorkerBusy" || code === "AccountWorkerResponseTimedOut" || code === "GroupInviteNotPending";
          if (uncertain && !(await refresh())) {
            answered();
            return;
          }
          if (code === "AccountWorkerBusy" && attempt === 0) {
            await wait(busyRetryMs);
            continue;
          }
          if (code === "GroupInviteNotPending") toasts.warning({ title: t("newGroup.no-longer-available") });
          else if (code === "AccountWorkerResponseTimedOut") failed(t("newGroup.confirm-failed"), error);
          else failed(t("newGroup.accept-failed"), error);
          return;
        }
      }
    });

  async function finishDecline(steppingDown: boolean) {
    try {
      if (steppingDown) {
        const { managementState } = await unwrap(commands.selfDemoteAdmin(scopeId, groupIdHex));
        management.current = managementState;
      }
      await unwrap(commands.declineGroupInvite(scopeId, groupIdHex));
      latest.current.onDeclined();
    } catch (error) {
      failed(t("newGroup.decline-failed"), error);
    }
  }

  const decline = () =>
    run("declining", async () => {
      await refresh();
      // The user left the invitation before it was known what declining takes.
      if (!current.current) return;
      switch (declinePlan(management.current ?? capabilities)) {
        case "decline":
          await finishDecline(false);
          return;
        case "stepDownFirst":
          setAsksToStepDown(true);
          return;
        case "blocked":
          toasts.error({ title: t("newGroup.decline-failed"), message: t("newGroup.only-admin") });
      }
    });

  return {
    inFlight,
    /** Accepted, or found to be answered. The chat list says so a moment later. */
    accepted,
    accept: () => void accept(),
    decline: () => void decline(),
    asksToStepDown,
    stepDownAndDecline: () => void run("declining", () => finishDecline(true)),
    cancelStepDown: () => setAsksToStepDown(false),
  };
}
