// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Group/GroupDetailsViewModel.swift (invite, remove, setAdmin,
// selfDemote, saveGroupInfo, updateProfile, updateGroupImage, updateRetention, handleActionError, performGroupChange,
// refreshAfterFailedMutation) and whitenoise-ios/whitenoise-ios/Conversation/ConversationViewModel.swift
// (applyOptimisticAdminStatus, as setAdmin and selfDemote use it)
// A group's details as they are read, and the changes the details screen makes.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type {
  Backend,
  GroupConversationSnapshot,
  GroupMemberDetails,
  GroupMutationResult,
  SendSummary,
} from "../../../backend/backend";
import { unwrap } from "../../../backend/call";
import { useBackend } from "../../../backend/context";
import type { Loadable } from "../../../backend/hooks";
import { presentError, t } from "../../../i18n";
import { toasts } from "../../../ui";
import { noteLocalPrune } from "../../conversation/timeline/prunes";
import { wasLeft } from "../../people/useDirectChat";
import { AdvisoryPrompter, Cancelled, GroupChangeAdvisoryDeclined, performGroupChange } from "../lifecycle/advisory";
import { leftOutMessage, leftOutNotice } from "../memberResolution";
import {
  actionMessage,
  descriptionForUpdate,
  type InfoDraft,
  infoTextChanged,
  MembersUnavailable,
  publishMessage,
  validatedGroupName,
  withAdminStatus,
} from "./rules";

/** Somebody chosen in Add members: whom to ask for, and what they are called, if anything. */
export interface Invitee {
  accountIdHex: string;
  npub: string;
  memberRef: string;
  name: string | null;
}

export interface GroupDetailsModel {
  state: Loadable<GroupConversationSnapshot>;
  reload: () => void;
  /** Read again without showing the loading state; what fails keeps what was shown. */
  refresh: () => Promise<void>;
  /** A change is being made: the controls that make another wait. */
  busy: boolean;
  /** The last change's failure, in words; also when the user chose to wait. */
  actionError: string | null;
  prompter: AdvisoryPrompter;
  remove: (member: GroupMemberDetails) => Promise<void>;
  setAdmin: (member: GroupMemberDetails, admin: boolean) => Promise<void>;
  selfDemote: () => Promise<void>;
  /** Shows the account no longer an admin, as the leave flow steps it down; MDK's answer or a new read replaces it. */
  showSteppedDown: () => void;
  /** True when somebody was added; the people who were not are named in a notice. */
  invite: (people: readonly Invitee[]) => Promise<boolean>;
  saveInfo: (draft: InfoDraft) => Promise<boolean>;
  updateRetention: (seconds: number) => Promise<boolean>;
}

const snapshotOf = ({ details, managementState }: GroupMutationResult): GroupConversationSnapshot => ({
  details,
  managementState,
});

export function useGroupDetails(scopeId: string, groupIdHex: string): GroupDetailsModel {
  const backend = useBackend();
  const { commands } = backend;
  const [state, setState] = useState<Loadable<GroupConversationSnapshot>>({ status: "loading" });
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const prompter = useMemo(() => new AdvisoryPrompter(), []);
  const inFlight = useRef(false);
  /** Each read is newer than the last: an answer to an older one is dropped. */
  const reads = useRef(0);
  // The new picture is up and only the old one at an address is left to remove: a retry does only that.
  const pendingLegacyClear = useRef(false);
  const shown = useRef<AbortController | null>(null);

  const read = useCallback(
    async (showLoading: boolean) => {
      const id = ++reads.current;
      if (showLoading) setState({ status: "loading" });
      try {
        const data = await unwrap(commands.groupConversationSnapshot(scopeId, groupIdHex));
        if (id === reads.current) setState({ status: "ready", data });
      } catch (error) {
        if (id !== reads.current) return;
        // A refresh that fails keeps what is shown; the next one may work.
        if (showLoading) setState({ status: "failed", error });
        else setState((current) => (current.status === "ready" ? current : { status: "failed", error }));
      }
    },
    [commands, scopeId, groupIdHex],
  );

  useEffect(() => {
    const controller = new AbortController();
    shown.current = controller;
    setActionError(null);
    void read(true);
    return () => {
      controller.abort();
      prompter.cancelPending();
      reads.current += 1;
    };
  }, [read, prompter]);

  const reload = useCallback(() => void read(true), [read]);
  const showSteppedDown = useCallback(
    () =>
      setState((current) =>
        current.status === "ready"
          ? {
              status: "ready",
              data: withAdminStatus(current.data, current.data.managementState.myAccountIdHex, false),
            }
          : current,
      ),
    [],
  );
  const refresh = useCallback(() => read(false), [read]);

  const current = () => (state.status === "ready" ? state.data : null);

  function failed(error: unknown, title: string) {
    if (wasLeft(error) || error instanceof Cancelled || shown.current?.signal.aborted) return;
    const known = actionMessage(error);
    const message = known ?? presentError(title, error).message;
    setActionError(message);
    // Choosing Wait is no failure: the note says that nothing changed.
    if (error instanceof GroupChangeAdvisoryDeclined) return;
    toasts.error(known === null ? presentError(title, error) : { title, message });
  }

  /** One change at a time, through the advisory loop; a failure reads the group again. */
  async function change<Data>(
    work: (backend: Backend) => Promise<Data>,
    {
      progress,
      failure,
      isInvite = false,
      optimistic,
    }: {
      progress: string;
      failure: string;
      isInvite?: boolean;
      /** What is shown until MDK answers; a failure puts back what was shown before, then reads the group again. */
      optimistic?: (snapshot: GroupConversationSnapshot) => GroupConversationSnapshot;
    },
  ): Promise<{ data: Data } | null> {
    if (inFlight.current) return null;
    inFlight.current = true;
    setBusy(true);
    setActionError(null);
    const before = state.status === "ready" ? state : null;
    const guess = before && optimistic ? ({ status: "ready", data: optimistic(before.data) } as const) : null;
    if (guess) setState(guess);
    toasts.warning({ title: progress, message: t("groupDetails.publishing") });
    try {
      const signal = shown.current?.signal;
      const data = await performGroupChange(backend, scopeId, groupIdHex, { prompter, signal, isInvite }, () =>
        work(backend),
      );
      return { data };
    } catch (error) {
      // Only the guess is taken back: a read that came in meanwhile stays.
      if (guess) setState((current) => (current === guess && before ? before : current));
      await refresh();
      failed(error, failure);
      return null;
    } finally {
      inFlight.current = false;
      if (!shown.current?.signal.aborted) setBusy(false);
    }
  }

  const applied = (result: GroupMutationResult) => setState({ status: "ready", data: snapshotOf(result) });

  async function remove(member: GroupMemberDetails) {
    const done = await change(
      ({ commands }) => unwrap(commands.removeMembers(scopeId, groupIdHex, [member.memberIdHex])),
      { progress: t("groupDetails.removing-member"), failure: t("groupDetails.remove-failed") },
    );
    if (!done) return;
    applied(done.data);
    toasts.warning({ title: t("groupDetails.member-removed"), message: publishMessage(done.data.summary) });
  }

  async function setAdmin(member: GroupMemberDetails, admin: boolean) {
    const done = await change(
      ({ commands }) =>
        unwrap(
          admin
            ? commands.promoteAdmin(scopeId, groupIdHex, member.memberIdHex)
            : commands.demoteAdmin(scopeId, groupIdHex, member.memberIdHex),
        ),
      {
        progress: t(admin ? "groupDetails.making-admin" : "groupDetails.removing-admin"),
        failure: t("groupDetails.admin-failed"),
        optimistic: (snapshot) => withAdminStatus(snapshot, member.memberIdHex, admin),
      },
    );
    if (!done) return;
    applied(done.data);
    const message = publishMessage(done.data.summary);
    if (admin) toasts.success({ title: t("groupDetails.made-admin"), message });
    else toasts.warning({ title: t("groupDetails.admin-removed"), message });
  }

  async function selfDemote() {
    const done = await change(({ commands }) => unwrap(commands.selfDemoteAdmin(scopeId, groupIdHex)), {
      progress: t("groupDetails.stepping-down"),
      failure: t("groupDetails.step-down-failed"),
      optimistic: (snapshot) => withAdminStatus(snapshot, snapshot.managementState.myAccountIdHex, false),
    });
    if (!done) return;
    applied(done.data);
    toasts.warning({ title: t("groupDetails.stepped-down"), message: publishMessage(done.data.summary) });
  }

  /** Adds those who can be added (GroupDetailsViewModel's invite). Nobody: it fails, naming them. */
  async function invite(people: readonly Invitee[]): Promise<boolean> {
    if (people.length === 0) return false;
    const knownName = (account: string) => {
      const id = account.trim().toLowerCase();
      return people.find(({ accountIdHex, npub }) => accountIdHex.toLowerCase() === id || npub === id)?.name ?? null;
    };
    const done = await change(
      async ({ commands }) => {
        const refs = people.map(({ memberRef }) => memberRef);
        const result = await unwrap(commands.inviteMembers(scopeId, groupIdHex, refs, []));
        // No summary: nobody was available, and nothing was published.
        if (!result.invite.summary) {
          throw new MembersUnavailable(leftOutMessage(result.invite.memberOutcomes, knownName));
        }
        return { ...result, summary: result.invite.summary };
      },
      { progress: t("groupDetails.inviting"), failure: t("groupDetails.invite-failed"), isInvite: true },
    );
    if (!done) return false;
    const { invite: { memberOutcomes }, summary } = done.data;
    setState({ status: "ready", data: snapshotOf(done.data) });
    const notice = leftOutNotice(memberOutcomes, knownName);
    if (notice) toasts.warning(notice);
    else toasts.success({ title: t("groupDetails.invited", { count: people.length }), message: publishMessage(summary) });
    return true;
  }

  /** A change that answers only how it was sent: the group is read again after it. */
  async function published(summary: SendSummary, title: string) {
    await refresh();
    toasts.success({ title, message: publishMessage(summary) });
  }

  /** The name and description first, then the picture; true when everything was saved. */
  async function saveInfo(draft: InfoDraft): Promise<boolean> {
    const snapshot = current();
    if (!snapshot) return false;
    const { group } = snapshot.details;
    const publishesText = infoTextChanged(draft, group);
    if (publishesText) {
      const name = validatedGroupName(draft.name);
      if (name === null) return false;
      const description = descriptionForUpdate(draft.description);
      const done = await change(
        ({ commands }) => unwrap(commands.updateGroupProfile(scopeId, groupIdHex, name, description)),
        { progress: t("groupDetails.updating-info"), failure: t("groupDetails.info-failed") },
      );
      if (!done) return false;
      await published(done.data, t("groupDetails.info-updated"));
    }
    const { image } = draft;
    if (image.type === "unchanged") return true;
    const done = await change(
      async ({ commands }) => {
        let summary: SendSummary | null = null;
        if (!pendingLegacyClear.current) {
          if (image.type === "replaced") {
            summary = await unwrap(commands.updateGroupImage(scopeId, groupIdHex, image.photo.data, image.photo.mediaType));
          } else if (group.imageHashHex !== null) {
            summary = await unwrap(commands.clearGroupImage(scopeId, groupIdHex));
          }
        }
        // A picture at an address goes before the encrypted one: it is removed once the new one is up.
        if (group.avatarUrl !== null) {
          pendingLegacyClear.current = true;
          summary = await unwrap(commands.updateGroupAvatarUrl(scopeId, groupIdHex, null, null, null));
        }
        pendingLegacyClear.current = false;
        return summary;
      },
      { progress: t("groupDetails.updating-info"), failure: t("groupDetails.image-failed") },
    );
    if (!done) {
      if (publishesText) {
        setActionError((error) => error && t("groupDetails.info-saved-image-failed", { error }));
      }
      return false;
    }
    if (done.data) {
      await published(
        done.data,
        t(image.type === "replaced" ? "groupDetails.image-updated" : "groupDetails.image-removed"),
      );
    }
    return true;
  }

  /** MDK deletes what is older than a new, shorter timer at once. */
  async function updateRetention(seconds: number): Promise<boolean> {
    const snapshot = current();
    if (!snapshot) return false;
    if (seconds === snapshot.details.group.disappearingMessageSecs) return true;
    const done = await change(
      ({ commands }) => unwrap(commands.updateMessageRetention(scopeId, groupIdHex, seconds)),
      { progress: t("groupDetails.updating-timer"), failure: t("groupDetails.timer-failed") },
    );
    if (!done) return false;
    // MDK pruned what the new timer no longer keeps, and an open conversation is not told.
    noteLocalPrune(scopeId, groupIdHex);
    await published(done.data, t("groupDetails.timer-updated"));
    return true;
  }

  return {
    state,
    reload,
    refresh,
    busy,
    actionError,
    prompter,
    remove,
    setAdmin,
    selfDemote,
    showSteppedDown,
    invite,
    saveInfo,
    updateRetention,
  };
}
