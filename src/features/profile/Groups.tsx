// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Group/GroupsInCommonSection.swift
// The groups both are in, and adding somebody to another one.
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import type { MemberRef, MemberResolutionOutcome, SharedGroup } from "../../backend/backend";
import { unwrap } from "../../backend/call";
import { useBackend } from "../../backend/context";
import { useT, userFacingError } from "../../i18n";
import { Avatar, EmptyState, ErrorState, ListRow, LoadingState, Sheet, Spinner, toasts } from "../../ui";
import { noteToSelfName } from "../chats/noteToSelf";
import { groupName } from "../chats/text";
import { AdvisoryPrompt } from "../groups/details/AdvisoryPrompt";
import {
  AdvisoryPrompter,
  advisoryDeclinedMessage,
  Cancelled,
  GroupChangeAdvisoryDeclined,
  performGroupChange,
} from "../groups/lifecycle/advisory";
import { leftOutMessage, missingKeyPackageMessage } from "../groups/memberResolution";
import { wasLeft } from "../people/useDirectChat";
import type { useGroupsWith } from "./useProfile";

type Groups = ReturnType<typeof useGroupsWith>;

interface RowProps {
  groups: Groups;
  scopeId: string;
  member: MemberRef;
  /** What they are called here, also their short key. */
  name: string;
  /** Their name, which says why they were not added; null when they are known by their key only. */
  knownName: string | null;
  /** Nobody adds somebody they blocked to a group; the groups both are in stay open. */
  blocked: boolean;
}

const isGroup = ({ isDirectMessage }: SharedGroup) => !isDirectMessage;

export function GroupsInCommonRow({ onOpenChat, ...row }: RowProps & { onOpenChat: (groupIdHex: string) => void }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const { groups, state, reload } = row.groups;
  const shared = groups?.shared.filter(isGroup) ?? [];
  if (groups === null && state.status === "failed") {
    return <ListRow icon="users" label={t("profile.groups-failed")} value={t("ui.retry")} data-testid="groups" onClick={reload} />;
  }
  if (groups === null) return <ListRow icon="users" label={t("profile.groups-in-common")} trailing={<Spinner />} data-testid="groups" />;
  if (shared.length === 0) {
    return <ListRow icon="users" label={t("profile.groups-in-common")} value={t("profile.none")} data-testid="groups" />;
  }
  return (
    <>
      <ListRow
        icon="users"
        label={t("profile.groups-in-common")}
        value={
          <>
            <span aria-hidden="true">{shared.length}</span>
            <span className="ui-visually-hidden">{t("profile.groups-count", { count: shared.length })}</span>
          </>
        }
        chevron
        data-testid="groups"
        onClick={() => setOpen(true)}
      />
      {open && (
        <Sheet title={t("profile.groups-in-common")} onClose={() => setOpen(false)} data-testid="groups-sheet">
          <GroupList groups={shared} chevron onSelect={(group) => onOpenChat(group.groupIdHex)} />
          <AddToGroupRow {...row} another />
        </Sheet>
      )}
    </>
  );
}

function GroupList({
  groups,
  chevron,
  disabled,
  trailing,
  onSelect,
}: {
  groups: SharedGroup[];
  chevron?: boolean;
  disabled?: boolean;
  trailing?: (group: SharedGroup) => ReactNode;
  onSelect: (group: SharedGroup) => void;
}) {
  const t = useT();
  return (
    <ul className="people-rows">
      {groups.map((group) => {
        const title = groupName(group.title) ?? t("chats.unnamed-group");
        return (
          <li key={group.groupIdHex}>
            <ListRow
              avatar={<Avatar name={title} publicKey={group.groupIdHex} group size={40} />}
              label={title}
              subtitle={t("profile.members", { count: group.memberCount })}
              chevron={chevron}
              disabled={disabled}
              trailing={trailing?.(group)}
              data-testid={`group-${group.groupIdHex}`}
              onClick={() => onSelect(group)}
            />
          </li>
        );
      })}
    </ul>
  );
}

export function AddToGroupRow({ another = false, ...row }: RowProps & { another?: boolean }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  return (
    <>
      <ListRow
        icon="plus"
        label={t(another ? "profile.add-to-another" : "profile.add-to-group")}
        disabled={row.blocked}
        data-testid={another ? "add-to-another" : "add-to-group"}
        onClick={() => setOpen(true)}
      />
      {open && !row.blocked && <AddToGroupSheet {...row} onClose={() => setOpen(false)} />}
    </>
  );
}

/** Of one person: without a summary they could not be added, and nothing changed. */
class MembersUnavailable extends Error {
  readonly outcomes: MemberResolutionOutcome[];

  constructor(outcomes: MemberResolutionOutcome[]) {
    super("members unavailable");
    this.name = "MembersUnavailable";
    this.outcomes = outcomes;
  }
}

/** What the sheet says when the person was not added: a note after Wait, else why, which a toast says too. */
function addFailure(error: unknown, name: string | null): { message: string; toast: boolean } {
  if (error instanceof GroupChangeAdvisoryDeclined) return { message: advisoryDeclinedMessage(error.advisory), toast: false };
  const knownName = () => name;
  if (error instanceof MembersUnavailable) return { message: leftOutMessage(error.outcomes, knownName), toast: true };
  return { message: missingKeyPackageMessage(error, knownName) ?? userFacingError(error), toast: true };
}

/** The groups the user is an admin of that the person is not in. A tap invites. */
export function AddToGroupSheet({
  groups: { state, groups, reload },
  scopeId,
  member,
  name,
  knownName,
  onClose,
}: RowProps & { onClose: () => void }) {
  const t = useT();
  const backend = useBackend();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const prompter = useMemo(() => new AdvisoryPrompter(), []);
  const shown = useRef<AbortController | null>(null);
  // What is here may be older than the sheet.
  useEffect(() => {
    const controller = new AbortController();
    shown.current = controller;
    reload();
    return () => {
      controller.abort();
      prompter.cancelPending();
    };
  }, [reload, prompter]);

  const add = async ({ groupIdHex, title }: SharedGroup) => {
    if (busy !== null) return;
    const signal = shown.current?.signal;
    setBusy(groupIdHex);
    setError(null);
    const failure = await performGroupChange(backend, scopeId, groupIdHex, { prompter, isInvite: true, signal }, async () => {
      const { invite } = await unwrap(backend.commands.inviteMembers(scopeId, groupIdHex, [member.memberRef], []));
      if (!invite.summary) throw new MembersUnavailable(invite.memberOutcomes);
    }).then(
      () => null,
      (problem: unknown) => problem,
    );
    if (signal?.aborted || failure instanceof Cancelled || wasLeft(failure)) return;
    setBusy(null);
    if (failure === null) {
      toasts.success({ title: t("profile.added-to-group"), message: groupName(title) ?? undefined });
      reload();
      onClose();
      return;
    }
    const { message, toast } = addFailure(failure, knownName);
    setError(message);
    if (toast) toasts.error({ title: t("profile.invite-failed"), message });
  };

  // Nobody is added to the note to self (#395): the group of the account alone, by that name.
  const addable = (groups?.addable ?? []).filter(
    ({ title, memberCount }) => !(title === noteToSelfName && memberCount === 1),
  );
  return (
    <Sheet title={t("profile.add-to-group")} dismissible={busy === null} onClose={onClose} data-testid="add-to-group-sheet">
      {state.status === "loading" && busy === null && <LoadingState />}
      {state.status === "failed" && (
        <ErrorState title={t("profile.groups-failed")} message={userFacingError(state.error)} onRetry={reload} />
      )}
      {state.status === "ready" && addable.length === 0 && error === null && (
        <EmptyState icon="users" title={t("profile.no-groups")}>
          {t("profile.no-groups-hint")}
        </EmptyState>
      )}
      {state.status === "ready" && addable.length > 0 && (
        <>
          <GroupList
            groups={addable}
            disabled={busy !== null}
            trailing={({ groupIdHex }) =>
              busy === groupIdHex && (
                <span className="person-busy" role="img" aria-label={t("profile.adding")}>
                  <Spinner />
                </span>
              )
            }
            onSelect={(group) => void add(group)}
          />
          <p className="profile-hint">{t("profile.adds-person", { name })}</p>
        </>
      )}
      {error !== null && (
        <p className="profile-error" role="alert" data-testid="add-failed">
          {error}
        </p>
      )}
      <AdvisoryPrompt prompter={prompter} />
    </Sheet>
  );
}
