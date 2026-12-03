// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Conversation/ConversationViewModel.swift (acceptInvite,
// prepareInviteDecline, declineInvite) and whitenoise-ios/whitenoise-ios/Conversation/InviteDeclineCalls.swift
// Who invited the account to a group, and the account's answer.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { commandErrorOf, type GroupManagementState } from "../../../backend/backend";
import { unwrap } from "../../../backend/call";
import { useBackend } from "../../../backend/context";
import type { ConversationState } from "../../../backend/conversation";
import { useLoad } from "../../../backend/hooks";
import { presentError, t } from "../../../i18n";
import { toasts } from "../../../ui";
import { wasLeft } from "../../people/useDirectChat";
import { personLines, profileName, usableName } from "../../people/identity";
import {
  AdvisoryPrompter,
  advisoryDeclinedMessage,
  Cancelled,
  GroupChangeAdvisoryDeclined,
  performGroupChange,
} from "../lifecycle/advisory";
import { declinePlan, inviterId } from "./rules";

interface Inviter {
  /** Who invited, in lower case; null when nobody is recorded. */
  idHex: string | null;
  /** Their name; null when nobody is recorded, or their name could not be read. */
  name: string | null;
  /** What declining takes, as the group said when it was read. */
  management: GroupManagementState;
}

/** Who invited and what declining takes; all null while it is not known. */
export function useInviter(scopeId: string, groupIdHex: string, invited = true) {
  const { commands } = useBackend();
  const load = useCallback(async (): Promise<Inviter | null> => {
    // A chat that is no invitation has nobody to name.
    if (!invited) return null;
    const { details, managementState: management } = await unwrap(
      commands.groupConversationSnapshot(scopeId, groupIdHex),
    );
    const idHex = inviterId(details.group.welcomerAccountIdHex);
    if (idHex === null) return { idHex, name: null, management };
    const member = details.members.find(({ memberIdHex }) => memberIdHex.toLowerCase() === idHex);
    const name = usableName(member?.displayName);
    if (name !== null) return { idHex, name, management };
    // They may have left, or have no name in the group.
    try {
      const profile = await unwrap(commands.personProfile(member?.npub || idHex));
      const named = usableName(profile.displayName) ?? profileName(profile.profile) ?? personLines(null, profile.npub).title;
      return { idHex, name: named, management };
    } catch {
      return { idHex, name: null, management };
    }
  }, [commands, scopeId, groupIdHex, invited]);
  const { state } = useLoad(load);
  const known = state.status === "ready" ? state.data : null;
  return {
    loading: state.status === "loading",
    name: known?.name ?? null,
    idHex: known?.idHex ?? null,
    management: known?.management ?? null,
  };
}

/** Whether the account follows somebody, as last known here: null while it is not known, or when nobody is given. */
export function useFollowing(scopeId: string, accountIdHex: string | null) {
  const { commands } = useBackend();
  const load = useCallback(
    async () => (accountIdHex === null ? null : unwrap(commands.isFollowing(scopeId, accountIdHex))),
    [commands, scopeId, accountIdHex],
  );
  const { state } = useLoad(load);
  return state.status === "ready" ? state.data : null;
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
  const backend = useBackend();
  const { commands } = backend;
  const [inFlight, setInFlight] = useState<InvitationAction | null>(null);
  const [accepted, setAccepted] = useState(false);
  const [asksToStepDown, setAsksToStepDown] = useState(false);
  /** Found out when declining: the account is the group's only admin, and cannot decline. */
  const [onlyAdmin, setOnlyAdmin] = useState(false);
  const prompter = useMemo(() => new AdvisoryPrompter(), []);
  /** Aborted when the invitation is left: a question is no longer asked, nor its answer acted on. */
  const shown = useRef<AbortController | null>(null);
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
    const controller = new AbortController();
    shown.current = controller;
    return () => {
      current.current = false;
      controller.abort();
      prompter.cancelPending();
    };
  }, [prompter]);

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
    const signal = shown.current?.signal;
    try {
      if (steppingDown) {
        // A change of the group, which MDK can refuse while the group may be behind: asked, as every change is.
        const { managementState } = await performGroupChange(backend, scopeId, groupIdHex, { prompter, signal }, () =>
          unwrap(commands.selfDemoteAdmin(scopeId, groupIdHex)),
        );
        management.current = managementState;
      }
      await unwrap(commands.declineGroupInvite(scopeId, groupIdHex));
      latest.current.onDeclined();
    } catch (error) {
      if (error instanceof Cancelled || signal?.aborted) return;
      // Leaving the invitation cancels the change; only a chosen Wait says so. It is still to be answered.
      if (error instanceof GroupChangeAdvisoryDeclined) toasts.warning({ title: advisoryDeclinedMessage(error.advisory) });
      else failed(t("newGroup.decline-failed"), error);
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
          // The footer says why and keeps Accept alone (5.2.13).
          if (current.current) setOnlyAdmin(true);
      }
    });

  return {
    inFlight,
    /** Accepted, or found to be answered. The chat list says so a moment later. */
    accepted,
    accept: () => void accept(),
    decline: () => void decline(),
    asksToStepDown,
    onlyAdmin,
    /** Asks before stepping down, when MDK says the group may be behind. */
    prompter,
    stepDownAndDecline: () => void run("declining", () => finishDecline(true)),
    cancelStepDown: () => setAsksToStepDown(false),
  };
}
