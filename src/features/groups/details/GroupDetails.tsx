// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Group/GroupDetailsView.swift (groupIdentitySection,
// actionsRowSection with its Mute and Search actions and openConversationSearch, showMediaLibrary, settingsSection with
// its Notifications row, membersSection with Add People first and the AddMembersSheet it presents, the toolbar's Edit,
// technicalDetailsSection's disclosure, destructiveActionRows, swipeActions, confirmations), drawn as m-group-details,
// the details column of d-group and the revised boards 5.2.25 (5.2.z), 5.3.19 (5.3.y) and 5.3.20 (5.3.t: a tap on a member
// opens MemberSheet, in place of a "…" menu per row)
// A group's details beside or over its conversation.
import { useCallback, useEffect, useId, useState } from "react";
import { useApp } from "../../../app/context";
import type { GroupConversationSnapshot, GroupMemberDetails } from "../../../backend/backend";
import { useBackend } from "../../../backend/context";
import { useBackendEvent } from "../../../backend/hooks";
import { avatarSrc } from "../../../backend/people";
import { useT, userFacingError } from "../../../i18n";
import { DetailsHeader } from "../../../shell/headers";
import { useLayout } from "../../../shell/layout";
import {
  Avatar,
  ConfirmDialog,
  CopyRow,
  ErrorState,
  Icon,
  IconButton,
  ListRow,
  LoadingState,
  SearchField,
  SectionHeading,
} from "../../../ui";
import { offersCalls, RoundCallButtons, useCallsOffered, writableRow } from "../../calls/entry";
import { MutePicker } from "../../chats/ChatMenu";
import { RoundButton } from "../../chats/details/RoundButton";
import { isNoteToSelf } from "../../chats/noteToSelf";
import { titleOf } from "../../chats/preview";
import { useChatActions } from "../../chats/useChatActions";
import { type ChatScope, useChatRow, useChatScope } from "../../chats/useChats";
import { ChatNotificationsRow } from "../../notifications/ChatNotifications";
import { secondLines } from "../../people/identity";
import { PersonAvatar } from "../../people/PersonAvatar";
import { useDistinctions } from "../../people/useDistinctions";
import { useNicknames } from "../../profile/nicknames";
import { ReportsRow } from "../../safety/GroupReports";
import { requestConversationSearch } from "../../search/handOff";
import { SharedMediaLibrary } from "../../search/SharedMediaLibrary";
import { EndGroupRow, LeaveSection, useGroupLifecycle } from "../lifecycle/LeaveSection";
import { normalizedName } from "../new/rules";
import { AddMembersSheet } from "./AddMembersSheet";
import { AdvisoryPrompt } from "./AdvisoryPrompt";
import "./details.css";
import { EditGroupSheet } from "./EditGroupSheet";
import { MemberSheet } from "./MemberSheet";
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
import { TimerSheet } from "./TimerSheet";
import { type GroupDetailsModel, useGroupDetails } from "./useGroupDetails";
import { useKnownNames } from "./useKnownNames";

export function GroupDetails({ id }: { id: string }) {
  const t = useT();
  const { state, reload } = useChatScope();
  const { presentChat } = useApp();
  // "Media, links and files", pushed over the details in their column (GroupDetailsView's showMediaLibrary).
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
        <DetailsHeader title={t("chatDetails.media")} onBack={() => setLibrary(false)} />
        <SharedMediaLibrary
          scopeId={scope.scopeId}
          accountIdHex={scope.accountIdHex}
          groupIdHex={id}
          group
          onGoToMessage={goToMessage}
        />
      </>
    );
  }
  if (scope) return <Details scope={scope} groupIdHex={id} onOpenLibrary={() => setLibrary(true)} />;
  return (
    <>
      <Header />
      {state.status === "failed" ? <ErrorState title={userFacingError(state.error)} onRetry={reload} /> : <LoadingState />}
    </>
  );
}

/**
 * m-group-details has no title over the page; d-group's column is titled "Group details". An admin edits the name,
 * picture and description from the pencil (5.3.19; White Noise's toolbar Edit).
 */
function Header({ onEdit, busy = false }: { onEdit?: () => void; busy?: boolean }) {
  const t = useT();
  return (
    <DetailsHeader
      title={t("groupDetails.title")}
      titleOnlyBeside
      actions={
        onEdit && (
          <IconButton
            icon="pencil"
            label={t("groupDetails.edit-title")}
            disabled={busy}
            data-testid="group-details-edit"
            onClick={onEdit}
          />
        )
      }
    />
  );
}

type Dialog =
  | { type: "edit" }
  | { type: "add" }
  | { type: "timer" }
  | { type: "mute" }
  | { type: "remove"; member: GroupMemberDetails }
  | { type: "selfDemote" };

function Details({ scope, groupIdHex, onOpenLibrary }: { scope: ChatScope; groupIdHex: string; onOpenLibrary: () => void }) {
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
  if (state.status === "ready") {
    return <Loaded scope={scope} snapshot={state.data} model={model} onOpenLibrary={onOpenLibrary} />;
  }
  return (
    <>
      <Header />
      {state.status === "failed" ? (
        <ErrorState title={userFacingError(state.error)} onRetry={model.reload} />
      ) : (
        <LoadingState />
      )}
    </>
  );
}

function Loaded({
  scope,
  snapshot,
  model,
  onOpenLibrary,
}: {
  scope: ChatScope;
  snapshot: GroupConversationSnapshot;
  model: GroupDetailsModel;
  onOpenLibrary: () => void;
}) {
  const t = useT();
  const backend = useBackend();
  const { navigation } = useApp();
  const { detailsBeside } = useLayout();
  const { group, members } = snapshot.details;
  const { groupIdHex } = group;
  const management = snapshot.managementState;
  const chat = useChatRow(scope.scopeId, groupIdHex);
  const callsAvailable = useCallsOffered();
  const actions = useChatActions(scope.scopeId);
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [advanced, setAdvanced] = useState(false);
  const isAdmin = canEditGroup(group, management);
  const { busy } = model;
  const lifecycle = useGroupLifecycle({
    scopeId: scope.scopeId,
    snapshot,
    busy,
    prompter: model.prompter,
    refresh: model.refresh,
    showSteppedDown: model.showSteppedDown,
  });
  // The account alone, by that name (#395): no calls, no Add members, no Leave.
  const noteToSelf = isNoteToSelf(
    group.name,
    members.map(({ memberIdHex }) => memberIdHex),
    scope.accountIdHex,
  );
  // As the list and the conversation call it; the group's own name until the row is there.
  const title = noteToSelf
    ? t("chats.note-to-self")
    : chat
      ? titleOf(chat, t)
      : normalizedName(group.name) || t("chats.unnamed-group");
  const imageSrc = avatarSrc(backend, scope.scopeId, chat?.avatarAsset ?? null);
  const description = group.description.trim();
  const edit = () => setDialog({ type: "edit" });

  const muted = chat?.row.muted ?? false;
  const canToggleMute = chat ? (muted ? chat.actions.canUnmute : chat.actions.canMute) : false;
  const search = () => {
    // In the pane's place the conversation comes back first (openConversationSearch: dismiss, then activate).
    if (!detailsBeside) navigation.setDetails(false);
    requestConversationSearch(groupIdHex);
  };

  // One "Group admin" section (5.3.19): Reports, Stop being an admin and End group, for whom they are offered.
  const reviewsReports = management.isSelfAdmin && !isDisbandingOrDisbanded(group, management);
  // Nobody else could be the note to self's admin: no row that can never be used.
  const stepsDown = !noteToSelf && showsSelfDemote(group, management);
  const adminHeading = useId();

  return (
    <>
      <Header onEdit={isAdmin ? edit : undefined} busy={busy} />
      <div className="group-details" aria-busy={busy} data-testid="group-details">
        <section className="group-details-identity" aria-labelledby="group-details-name">
          {noteToSelf ? (
            <Avatar name={title} icon="bookmark" tone="green" size={detailsBeside ? 92 : 132} />
          ) : isAdmin && imageSrc === null ? (
            <button
              type="button"
              className="group-details-avatar"
              aria-label={t("groupDetails.set-image")}
              disabled={busy}
              data-testid="group-details-set-image"
              onClick={edit}
            >
              <Avatar name={title} publicKey={groupIdHex} group size={detailsBeside ? 92 : 132} src={imageSrc} />
            </button>
          ) : (
            <Avatar name={title} publicKey={groupIdHex} group size={detailsBeside ? 92 : 132} src={imageSrc} label={imageSrc ? t("groupDetails.photo") : undefined} />
          )}
          <h3 id="group-details-name" className="group-details-name title-cut" data-testid="group-details-name">
            {title}
          </h3>
          <p className="group-details-count" data-testid="group-details-count">
            {t("groupDetails.members", { count: members.length })}
          </p>
          {description !== "" && (
            <p className="group-details-description" data-testid="group-details-description">
              {description}
            </p>
          )}
        </section>

        <div className="profile-buttons">
          {/* m-group-details: Voice and Video before Mute and Search (#1013). */}
          {offersCalls({
            chat,
            noteToSelf,
            ownAccountIdHex: scope.accountIdHex,
            available: callsAvailable,
            blocked: false,
            canWrite: chat !== undefined && writableRow(chat),
          }) && <RoundCallButtons groupIdHex={groupIdHex} />}
          <RoundButton
            icon={muted ? "bell-off" : "bell"}
            label={t(muted ? "chatDetails.unmute" : "chatDetails.mute")}
            busy={actions.busy.has(groupIdHex)}
            disabled={!canToggleMute}
            data-testid="group-details-mute"
            onClick={() => (muted && chat ? void actions.perform("unmute", chat.row) : setDialog({ type: "mute" }))}
          />
          <RoundButton icon="search" label={t("chatDetails.search")} data-testid="group-details-search" onClick={search} />
        </div>

        <ListRow
          icon="timer"
          label={t("groupDetails.timer")}
          value={timerLabel(group.disappearingMessageSecs)}
          chevron={isAdmin}
          disabled={busy}
          onClick={isAdmin ? () => setDialog({ type: "timer" }) : undefined}
          data-testid="group-details-timer"
        />
        <ListRow icon="picture" label={t("chatDetails.media")} chevron onClick={onOpenLibrary} data-testid="group-details-media" />
        <ChatNotificationsRow scopeId={scope.scopeId} groupIdHex={groupIdHex} revision={chat?.row.muted} />

        <Members
          scopeId={scope.scopeId}
          snapshot={snapshot}
          busy={busy}
          all={detailsBeside}
          onAdd={!noteToSelf && canInviteMembers(group, management) ? () => setDialog({ type: "add" }) : null}
          onAction={(member, action) => {
            if (action === "remove") setDialog({ type: "remove", member });
            else if (action === "selfDemote") setDialog({ type: "selfDemote" });
            else void model.setAdmin(member, action === "promote");
          }}
        />

        {(reviewsReports || stepsDown || lifecycle.showsEndGroup) && (
          <section aria-labelledby={adminHeading} data-testid="group-admin">
            <SectionHeading id={adminHeading}>{t("groupDetails.group-admin")}</SectionHeading>
            <ReportsRow
              scopeId={scope.scopeId}
              groupIdHex={groupIdHex}
              isAdmin={reviewsReports}
              nameOf={(id) => members.find((member) => member.memberIdHex === id)?.displayName ?? null}
            />
            {stepsDown && (
              <ListRow
                icon="shield"
                danger
                label={t("groupDetails.stop-admin")}
                disabled={busy || !canSelfDemote(management)}
                onClick={() => setDialog({ type: "selfDemote" })}
                data-testid="group-details-step-down"
              />
            )}
            <EndGroupRow lifecycle={lifecycle} />
          </section>
        )}

        {/* The Group ID behind Advanced (5.3.19; technicalDetailsSection's disclosure). */}
        <ListRow
          label={t("groupDetails.advanced")}
          expanded={advanced}
          trailing={
            <span className="ui-row-chevron">
              <Icon name={advanced ? "chevron-down" : "chevron-right"} size={18} />
            </span>
          }
          onClick={() => setAdvanced((open) => !open)}
          data-testid="group-details-advanced"
        />
        {advanced && <CopyRow label={t("groupDetails.group-id")} value={groupIdHex} display={shortId(groupIdHex)} />}

        <LeaveSection lifecycle={lifecycle} offersLeave={!noteToSelf} />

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
        {dialog?.type === "mute" && chat && (
          <MutePicker
            title={title}
            onChoose={(duration) => void actions.mute(groupIdHex, duration)}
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
    </>
  );
}

const shortId = (hex: string) => (hex.length > 16 ? `${hex.slice(0, 8)}…${hex.slice(-6)}` : hex);

function Members({
  scopeId,
  snapshot,
  busy,
  all,
  onAdd,
  onAction,
}: {
  scopeId: string;
  snapshot: GroupConversationSnapshot;
  busy: boolean;
  /** Every member at once, as the desktop column lists them (d-group); a phone shows six until See all. */
  all: boolean;
  /** Null for who may not add anybody. */
  onAdd: (() => void) | null;
  onAction: (member: GroupMemberDetails, action: MemberAction) => void;
}) {
  const t = useT();
  const heading = useId();
  const [query, setQuery] = useState("");
  const [shown, setExpanded] = useState(false);
  const expanded = shown || all;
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
  // Whom the member sheet is open for; it follows them in the group's newest state, and closes once they are gone.
  const [opened, setOpened] = useState<string | null>(null);
  const openMember = members.find((member) => member.memberIdHex === opened && !member.isSelf) ?? null;

  return (
    <section aria-labelledby={heading} data-testid="group-members">
      <SectionHeading id={heading}>{t("newGroup.members")}</SectionHeading>
      {/* First in the list (m-group-details, 5.3.19; White Noise's Add People). */}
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
                onOpen={() => setOpened(member.memberIdHex)}
              />
            </li>
          ))}
        </ul>
      )}
      {openMember && (
        <MemberSheet
          scopeId={scopeId}
          member={openMember}
          name={nameOf(openMember)}
          actions={actionsOf(openMember)}
          busy={busy}
          onAction={(action) => onAction(openMember, action)}
          onClose={() => setOpened(null)}
        />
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
      {!management.canInvite && <p className="group-details-note">{t("groupDetails.admins-only")}</p>}
    </section>
  );
}

/** A tap on somebody else opens the member sheet (5.3.20); your own row does nothing. */
function MemberRow({
  member,
  name,
  second,
  onOpen,
}: {
  member: GroupMemberDetails;
  name: string;
  /** What tells them from another member of the same name. */
  second: string | null;
  onOpen: () => void;
}) {
  const t = useT();
  const label = member.isSelf ? t("groupDetails.you") : name;
  return (
    <ListRow
      label={label}
      subtitle={second ? <span className="group-details-second" data-testid="person-second-line">{second}</span> : undefined}
      avatar={<PersonAvatar accountIdHex={member.memberIdHex} name={name} />}
      value={member.isAdmin ? <span className="group-details-admin">{t("groupDetails.admin")}</span> : undefined}
      onClick={member.isSelf ? undefined : onOpen}
      data-testid={`member-${member.memberIdHex}`}
    />
  );
}
