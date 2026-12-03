// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Group/GroupDetailsView.swift (groupIdentitySection,
// sharedMediaSection, showMediaLibrary, settingsSection with its Notifications row, membersSection with Add People and
// the AddMembersSheet it presents,
// technicalDetailsSection, destructiveActionRows, swipeActions, confirmations), drawn as
// m-group-details and the details column of d-group
// A group's details beside or over its conversation.
import { useCallback, useEffect, useId, useState } from "react";
import { useApp } from "../../../app/context";
import type { GroupConversationSnapshot, GroupMemberDetails } from "../../../backend/backend";
import { useBackend } from "../../../backend/context";
import { useBackendEvent } from "../../../backend/hooks";
import { avatarSrc } from "../../../backend/people";
import { useT, userFacingError } from "../../../i18n";
import { DetailsHeader } from "../../../shell/headers";
import {
  Avatar,
  Button,
  ConfirmDialog,
  CopyRow,
  ErrorState,
  Icon,
  IconButton,
  ListRow,
  LoadingState,
  Menu,
  type MenuItem,
  SearchField,
  SectionHeading,
} from "../../../ui";
import { titleOf } from "../../chats/preview";
import { ChatNotificationsRow } from "../../notifications/ChatNotifications";
import { type ChatScope, useChatRow, useChatScope } from "../../chats/useChats";
import { normalizedName } from "../new/rules";
import { secondLines } from "../../people/identity";
import { PersonAvatar } from "../../people/PersonAvatar";
import { useDistinctions } from "../../people/useDistinctions";
import { useNicknames } from "../../profile/nicknames";
import { LeaveSection } from "../lifecycle/LeaveSection";
import { AddMembersSheet } from "./AddMembersSheet";
import { AdvisoryPrompt } from "./AdvisoryPrompt";
import "./details.css";
import { ModerationSection } from "../../safety/GroupReports";
import { EditGroupSheet } from "./EditGroupSheet";
import {
  actionStateOf,
  canEditGroup,
  canInviteMembers,
  canSelfDemote,
  excludedInviteAccountIds,
  filteredMembers,
  isDisbandingOrDisbanded,
  type MemberAction,
  memberActions,
  memberName,
  orderedMembers,
  ownName,
  previewCount,
  showsSelfDemote,
  timerLabel,
  visibleMembers,
} from "./rules";
import { useKnownNames } from "./useKnownNames";
import { SharedMediaLibrary } from "../../search/SharedMediaLibrary";
import { SharedMediaSection } from "../../search/SharedMediaSection";
import { TimerSheet } from "./TimerSheet";
import { type GroupDetailsModel, useGroupDetails } from "./useGroupDetails";

export function GroupDetails({ id }: { id: string }) {
  const t = useT();
  const { state, reload } = useChatScope();
  const { presentChat } = useApp();
  // The shared media library, pushed over the details in their column (GroupDetailsView's showMediaLibrary).
  const [library, setLibrary] = useState(false);
  // Reopens the conversation at the message; the details and the library go with it (jumpToMessage).
  const goToMessage = useCallback(
    (messageIdHex: string) => presentChat({ groupIdHex: id, messageIdHex }),
    [presentChat, id],
  );
  const scope = state.status === "ready" ? state.data : null;
  if (library && scope) {
    return (
      <>
        <DetailsHeader title={t("search.shared-media")} onBack={() => setLibrary(false)} />
        <SharedMediaLibrary scopeId={scope.scopeId} groupIdHex={id} onGoToMessage={goToMessage} />
      </>
    );
  }
  return (
    <>
      <DetailsHeader title={t("groupDetails.title")} />
      {state.status === "failed" ? (
        <ErrorState title={userFacingError(state.error)} onRetry={reload} />
      ) : scope ? (
        <Details scope={scope} groupIdHex={id} onOpenLibrary={() => setLibrary(true)} onGoToMessage={goToMessage} />
      ) : (
        <LoadingState />
      )}
    </>
  );
}

interface LibraryLinks {
  onOpenLibrary: () => void;
  onGoToMessage: (messageIdHex: string) => void;
}

type Dialog =
  | { type: "edit" }
  | { type: "add" }
  | { type: "timer" }
  | { type: "remove"; member: GroupMemberDetails }
  | { type: "selfDemote" };

function Details({ scope, groupIdHex, ...links }: { scope: ChatScope; groupIdHex: string } & LibraryLinks) {
  const model = useGroupDetails(scope.scopeId, groupIdHex);
  const chat = useChatRow(scope.scopeId, groupIdHex);
  const { refresh } = model;
  // The windows follow every change of the group: when its row changes, the group is read again.
  useEffect(() => {
    if (chat) void refresh();
  }, [chat, refresh]);
  // And when MDK tells of the group's new state, as a member's committed leave (applyGroupUpdate, refreshMembers): one
  // who declined the invitation is no longer counted.
  useBackendEvent("groupStateUpdated", (event) => {
    if (event.accountIdHex === scope.accountIdHex && event.groupIdHex === groupIdHex) void refresh();
  });

  const { state } = model;
  if (state.status === "loading") return <LoadingState />;
  if (state.status === "failed") {
    return <ErrorState title={userFacingError(state.error)} onRetry={model.reload} />;
  }
  return <Loaded scope={scope} snapshot={state.data} model={model} {...links} />;
}

function Loaded({
  scope,
  snapshot,
  model,
  onOpenLibrary,
  onGoToMessage,
}: {
  scope: ChatScope;
  snapshot: GroupConversationSnapshot;
  model: GroupDetailsModel;
} & LibraryLinks) {
  const t = useT();
  const backend = useBackend();
  const { group, members } = snapshot.details;
  const management = snapshot.managementState;
  const chat = useChatRow(scope.scopeId, group.groupIdHex);
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const isAdmin = canEditGroup(group, management);
  const { busy } = model;
  // As the list and the conversation call it; the group's own name until the row is there.
  const title = chat ? titleOf(chat, t) : (normalizedName(group.name) || t("chats.unnamed-group"));
  const imageSrc = avatarSrc(backend, scope.scopeId, chat?.avatarAsset ?? null);
  const description = group.description.trim();

  return (
    <div className="group-details" aria-busy={busy} data-testid="group-details">
      <section className="group-details-identity" aria-labelledby="group-details-name">
        {isAdmin && imageSrc === null ? (
          <button
            type="button"
            className="group-details-avatar"
            aria-label={t("groupDetails.set-image")}
            disabled={busy}
            data-testid="group-details-set-image"
            onClick={() => setDialog({ type: "edit" })}
          >
            <Avatar name={title} icon="users" size={84} src={imageSrc} />
          </button>
        ) : (
          <Avatar name={title} icon="users" size={84} src={imageSrc} label={imageSrc ? t("groupDetails.photo") : undefined} />
        )}
        <h3 id="group-details-name" className="group-details-name" data-testid="group-details-name">
          {title}
        </h3>
        <p className="group-details-count">{t("groupDetails.member-count", { count: members.length })}</p>
        {description !== "" ? (
          <p className="group-details-description" data-testid="group-details-description">
            {description}
          </p>
        ) : (
          isAdmin && (
            <Button
              emphasis="text"
              size="compact"
              disabled={busy}
              data-testid="group-details-add-description"
              onClick={() => setDialog({ type: "edit" })}
            >
              {t("groupDetails.add-description")}
            </Button>
          )
        )}
        {isAdmin && (
          <Button
            emphasis="secondary"
            size="compact"
            disabled={busy}
            data-testid="group-details-edit"
            onClick={() => setDialog({ type: "edit" })}
          >
            {t("groupDetails.edit")}
          </Button>
        )}
      </section>

      <SharedMediaSection
        scopeId={scope.scopeId}
        groupIdHex={group.groupIdHex}
        onSeeAll={onOpenLibrary}
        onGoToMessage={onGoToMessage}
      />

      <ListRow
        icon="timer"
        label={t("groupDetails.timer")}
        value={timerLabel(group.disappearingMessageSecs)}
        chevron={isAdmin}
        disabled={busy}
        onClick={isAdmin ? () => setDialog({ type: "timer" }) : undefined}
        data-testid="group-details-timer"
      />
      <ChatNotificationsRow scopeId={scope.scopeId} groupIdHex={group.groupIdHex} revision={chat?.row.muted} />

      <Members
        scopeId={scope.scopeId}
        snapshot={snapshot}
        busy={busy}
        onAdd={canInviteMembers(group, management) ? () => setDialog({ type: "add" }) : null}
        onAction={(member, action) => {
          if (action === "remove") setDialog({ type: "remove", member });
          else if (action === "selfDemote") setDialog({ type: "selfDemote" });
          else void model.setAdmin(member, action === "promote");
        }}
      />

      {showsSelfDemote(group, management) && (
        <ListRow
          icon="shield"
          danger
          label={t("groupDetails.step-down")}
          disabled={busy || !canSelfDemote(management)}
          onClick={() => setDialog({ type: "selfDemote" })}
          data-testid="group-details-step-down"
        />
      )}

      <ModerationSection scopeId={scope.scopeId} groupIdHex={group.groupIdHex} isAdmin={management.isSelfAdmin && !isDisbandingOrDisbanded(group, management)}nameOf={(id) => members.find((member) => member.memberIdHex === id)?.displayName ?? null} />
      <LeaveSection scopeId={scope.scopeId} snapshot={snapshot} busy={busy} prompter={model.prompter} refresh={model.refresh} showSteppedDown={model.showSteppedDown} />

      <SectionHeading>{t("groupDetails.advanced")}</SectionHeading>
      <CopyRow label={t("groupDetails.group-id")} value={group.groupIdHex} display={shortId(group.groupIdHex)} />

      {model.actionError !== null && dialog?.type !== "edit" && dialog?.type !== "add" && (
        <p className="group-details-error" role="alert" data-testid="group-details-error">
          <Icon name="info" size={20} />
          <span>{model.actionError}</span>
        </p>
      )}

      {dialog?.type === "edit" && (
        <EditGroupSheet
          group={group}
          currentImageSrc={imageSrc}
          busy={busy}
          error={model.actionError}
          onSave={model.saveInfo}
          onClose={() => setDialog(null)}
        />
      )}
      {dialog?.type === "add" && (
        <AddMembersSheet
          scopeId={scope.scopeId}
          selfIdHex={scope.accountIdHex}
          excluded={excludedInviteAccountIds(scope.accountIdHex, members)}
          error={model.actionError}
          onInvite={model.invite}
          onClose={() => setDialog(null)}
        />
      )}
      {dialog?.type === "timer" && (
        <TimerSheet
          currentSeconds={group.disappearingMessageSecs}
          onSubmit={model.updateRetention}
          onClose={() => setDialog(null)}
        />
      )}
      {dialog?.type === "remove" && (
        <ConfirmDialog
          title={t("groupDetails.remove-title")}
          message={t("groupDetails.remove-message")}
          action={{ label: t("groupDetails.remove-confirm"), destructive: true }}
          onConfirm={() => void model.remove(dialog.member)}
          onClose={() => setDialog(null)}
          data-testid="remove-confirm"
        />
      )}
      {dialog?.type === "selfDemote" && (
        <ConfirmDialog
          title={t("groupDetails.step-down-title")}
          message={t("groupDetails.step-down-message")}
          action={{ label: t("groupDetails.step-down-confirm"), destructive: true }}
          onConfirm={() => void model.selfDemote()}
          onClose={() => setDialog(null)}
          data-testid="step-down-confirm"
        />
      )}
      <AdvisoryPrompt prompter={model.prompter} />
    </div>
  );
}

const shortId = (hex: string) => (hex.length > 16 ? `${hex.slice(0, 8)}…${hex.slice(-6)}` : hex);

function Members({
  scopeId,
  snapshot,
  busy,
  onAdd,
  onAction,
}: {
  scopeId: string;
  snapshot: GroupConversationSnapshot;
  busy: boolean;
  /** Null for who may not add anybody. */
  onAdd: (() => void) | null;
  onAction: (member: GroupMemberDetails, action: MemberAction) => void;
}) {
  const t = useT();
  const heading = useId();
  const [query, setQuery] = useState("");
  const [expanded, setExpanded] = useState(false);
  const nicknames = useNicknames();
  const { members } = snapshot.details;
  const management = snapshot.managementState;
  void nicknames;
  // Those the group's details name nothing for are looked up as the conversation looks up who wrote.
  const known = useKnownNames(
    members.filter((member) => !member.isSelf && ownName(member) === null).map((member) => member.memberIdHex),
  );
  const nameOf = (member: GroupMemberDetails) => memberName(member, known);
  const distinctionOf = useDistinctions(scopeId);
  // By name only (5.3.19); two of one name get a second line, as in the people picker (5.2.6). Yourself is "You".
  const others = members.filter((member) => !member.isSelf);
  const lines = secondLines(others, nameOf, (member) => distinctionOf(member.memberIdHex), (count) =>
    t("people.in-chats", { count }),
  );
  const secondLineOf = (member: GroupMemberDetails) => lines[others.indexOf(member)] ?? null;
  const ordered = orderedMembers(members, nameOf);
  const filtered = filteredMembers(ordered, query, nameOf);
  const searching = query.trim() !== "";
  const visible = visibleMembers(filtered, { searching, expanded });
  const actionsOf = (member: GroupMemberDetails) =>
    memberActions(actionStateOf(management, member.memberIdHex), management).filter(
      // Stepping down is in its own row, not on the own one.
      (action) => action !== "selfDemote",
    );
  const reserve = visible.some((member) => actionsOf(member).length > 0);

  return (
    <section aria-labelledby={heading} data-testid="group-members">
      <SectionHeading id={heading}>{t("groupDetails.members", { count: members.length })}</SectionHeading>
      {members.length > previewCount && (
        <div className="group-details-search">
          <SearchField
            prompt={t("groupDetails.search-members")}
            query={query}
            onChange={setQuery}
            data-testid="member-search"
          />
        </div>
      )}
      {filtered.length === 0 ? (
        <p className="group-details-note" data-testid="members-no-match">
          {t("groupDetails.no-match")}
        </p>
      ) : (
        <ul className="group-details-members">
          {visible.map((member) => (
            <li key={member.memberIdHex}>
              <MemberRow
                member={member}
                name={nameOf(member)}
                second={secondLineOf(member)}
                actions={actionsOf(member)}
                busy={busy}
                reserve={reserve}
                onAction={(action) => onAction(member, action)}
              />
            </li>
          ))}
        </ul>
      )}
      {!searching && !expanded && filtered.length > previewCount && (
        <ListRow
          label={t("groupDetails.see-all", { count: filtered.length })}
          iconTone="accent"
          icon="chevron-down"
          onClick={() => setExpanded(true)}
          data-testid="members-see-all"
        />
      )}
      {onAdd && (
        <ListRow
          icon="user-plus"
          iconTone="accent"
          label={t("groupDetails.add-members")}
          disabled={busy}
          onClick={onAdd}
          data-testid="group-details-add-members"
        />
      )}
      {!management.canInvite && <p className="group-details-note">{t("groupDetails.admins-only")}</p>}
    </section>
  );
}

function MemberRow({
  member,
  name,
  second,
  actions,
  busy,
  reserve,
  onAction,
}: {
  member: GroupMemberDetails;
  name: string;
  /** What tells them from another member of the same name. */
  second: string | null;
  actions: MemberAction[];
  busy: boolean;
  /** Others have a menu: the row keeps its place, so that every Admin is in one column. */
  reserve: boolean;
  onAction: (action: MemberAction) => void;
}) {
  const t = useT();
  const { navigation } = useApp();
  const label = member.isSelf ? t("groupDetails.you") : name;
  const items: MenuItem<MemberAction>[] = actions.map((action) => ({
    id: action,
    ...{
      promote: { label: t("groupDetails.make-admin"), icon: "shield-check" as const },
      demote: { label: t("groupDetails.remove-admin"), icon: "shield" as const },
      selfDemote: { label: t("groupDetails.step-down"), icon: "shield" as const },
      remove: { label: t("groupDetails.remove"), icon: "close" as const, danger: true },
    }[action],
  }));
  const testId = `member-${member.memberIdHex}`;
  return (
    <div className="group-details-member">
      <ListRow
        label={label}
        subtitle={second ? <span className="group-details-second" data-testid="person-second-line">{second}</span> : undefined}
        avatar={<PersonAvatar accountIdHex={member.memberIdHex} name={name} />}
        value={member.isAdmin ? <span className="group-details-admin">{t("groupDetails.admin")}</span> : undefined}
        onClick={member.isSelf ? undefined : () => navigation.presentProfile(member.npub)}
        data-testid={testId}
      />
      {items.length === 0 && reserve && <span className="group-details-member-menu" aria-hidden="true" />}
      {items.length > 0 && (
        <span className="group-details-member-menu">
          {busy ? (
            <IconButton icon="more" label={t("groupDetails.member-actions", { name })} disabled />
          ) : (
            <Menu
              label={t("groupDetails.member-actions", { name })}
              items={items}
              onSelect={onAction}
              data-testid={`${testId}-actions`}
            />
          )}
        </span>
      )}
    </div>
  );
}
