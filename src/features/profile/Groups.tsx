// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Group/GroupsInCommonSection.swift
// The groups both are in, and adding somebody to another one.
import { type ReactNode, useEffect, useRef, useState } from "react";
import type { MemberRef, SharedGroup } from "../../backend/backend";
import { unwrap } from "../../backend/call";
import { useBackend } from "../../backend/context";
import { useT, userFacingError } from "../../i18n";
import { Avatar, EmptyState, ErrorState, ListRow, LoadingState, Sheet, Spinner, toasts } from "../../ui";
import { groupName } from "../chats/text";
import { skippedFailure, startFailure } from "../people/startChat";
import type { useGroupsWith } from "./useProfile";

type Groups = ReturnType<typeof useGroupsWith>;

interface RowProps {
  groups: Groups;
  scopeId: string;
  member: MemberRef;
  name: string;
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
              avatar={<Avatar name={title} icon="users" size={40} />}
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

/** The groups the user is an admin of that the person is not in. A tap invites. */
function AddToGroupSheet({ groups: { state, groups, reload }, scopeId, member, name, onClose }: RowProps & { onClose: () => void }) {
  const t = useT();
  const { commands } = useBackend();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const shown = useRef(true);
  // What is here may be older than the sheet.
  useEffect(() => {
    shown.current = true;
    reload();
    return () => {
      shown.current = false;
    };
  }, [reload]);

  const add = async ({ groupIdHex, title }: SharedGroup) => {
    if (busy !== null) return;
    setBusy(groupIdHex);
    setError(null);
    const failure = await unwrap(commands.inviteMembers(scopeId, groupIdHex, [member.memberRef], [])).then(
      // Of one person: without a summary they could not be added, and nothing changed.
      ({ invite }) => (invite.summary ? null : skippedFailure(invite.memberOutcomes, name)),
      (problem: unknown) => startFailure(problem, name),
    );
    if (!shown.current) return;
    setBusy(null);
    if (failure === null) {
      toasts.success({ title: t("profile.added-to-group"), message: groupName(title) ?? undefined });
      reload();
      onClose();
      return;
    }
    const message = failure.kind === "error" ? failure.message : t("people.invite-detail", { name });
    setError(message);
    toasts.error({ title: t("profile.invite-failed"), message });
  };

  const addable = groups?.addable ?? [];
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
    </Sheet>
  );
}
