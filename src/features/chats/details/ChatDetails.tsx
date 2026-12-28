// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Group/GroupDetailsView.swift (the direct-message branch:
// contactIdentitySection with its Mute and Search quick actions and openConversationSearch, contactProfileActionsSection,
// contactSharedContentSection, destructiveActionRows, blockablePeer) and whitenoise-mac/whitenoise-mac/Views/ContactDetails/
// ContactDetailsView.swift, drawn as m-contact (1.6.1), the details column of d-details (2.1.2) and the revised boards
// 5.1.v, 5.1.w and 5.2.x
// The details of a chat of two: who the other person is, and what can be done with the chat and with them.
import { useCallback, useEffect, useState } from "react";
import { useApp } from "../../../app/context";
import type { MemberRef, PersonProfile, PresentedChatRow } from "../../../backend/backend";
import { unwrap } from "../../../backend/call";
import { useBackend } from "../../../backend/context";
import { useBackendEvent, useLoad } from "../../../backend/hooks";
import { profilePictureSrc } from "../../../backend/people";
import { useT, userFacingError } from "../../../i18n";
import { DetailsHeader } from "../../../shell/headers";
import { useLayout } from "../../../shell/layout";
import { ErrorState, Icon, ListRow, LoadingState, Menu, Spinner, toasts } from "../../../ui";
import { offersCalls, RoundCallButtons, useCallsOffered, writableRow } from "../../calls/entry";
import { AdvisoryPrompt } from "../../groups/details/AdvisoryPrompt";
import { GroupDetails } from "../../groups/details/GroupDetails";
import { canEditGroup, timerLabel } from "../../groups/details/rules";
import { TimerSheet } from "../../groups/details/TimerSheet";
import { useGroupDetails } from "../../groups/details/useGroupDetails";
import { groupLifecycle } from "../../groups/lifecycle/disband";
import { ChatNotificationsRow } from "../../notifications/ChatNotifications";
import { personLines, profileName, usableName } from "../../people/identity";
import "../../people/people.css";
import { AddToGroupSheet, GroupsInCommonRow } from "../../profile/Groups";
import { Identity } from "../../profile/Identity";
import { nicknameOf, useNicknames } from "../../profile/nicknames";
import "../../profile/profile.css";
import { FollowRow, NicknameRow } from "../../profile/ProfileSheet";
import { ShareContactRow } from "../../profile/ShareContact";
import { useDeclaredAddress, useGroupsWith, useProfile } from "../../profile/useProfile";
import { BlockUserSection } from "../../safety/Block";
import { radioChannelIndex } from "../../radio/channels";
import { ContactRadioRow } from "../../radio/marks";
import { useBlockList, useTeamReporting } from "../../safety/blockList";
import { ReportSheet } from "../../safety/ReportSheet";
import { requestConversationSearch } from "../../search/handOff";
import { SharedMediaLibrary } from "../../search/SharedMediaLibrary";
import { trailingActions } from "../actions";
import { ChatDeparture } from "../ChatDeparture";
import { MutePicker } from "../ChatMenu";
import { isDirect, titleOf } from "../preview";
import { useChatActions } from "../useChatActions";
import { type ChatScope, useChatRow, useChatScope } from "../useChats";
import "./chatDetails.css";
import { RoundButton } from "./RoundButton";
import { SomebodysWallSection } from "../../wall/WallSection";

/**
 * What the shell's details show for an open chat: a group's details, or those of a chat of two. The menu bar's Info, the
 * header's button and the title all open this one place.
 */
export function ChatDetailsSlot({ id }: { id: string }) {
  const t = useT();
  const { state, reload } = useChatScope();
  // A radio channel (#510) has no details: it is not one of MDK's chats, and its header opens nothing.
  if (radioChannelIndex(id) !== null) return <DetailsHeader title={t("nav.details")} />;
  if (state.status === "ready" && state.data) return <ByKind scope={state.data} id={id} />;
  return (
    <>
      <DetailsHeader title={t("nav.details")} />
      {state.status === "failed" ? (
        <ErrorState title={userFacingError(state.error)} onRetry={reload} />
      ) : (
        <LoadingState />
      )}
    </>
  );
}

function ByKind({ scope, id }: { scope: ChatScope; id: string }) {
  const t = useT();
  const chat = useChatRow(scope.scopeId, id);
  if (!chat) {
    return (
      <>
        <DetailsHeader title={t("nav.details")} />
        <LoadingState />
      </>
    );
  }
  const peer = isDirect(chat) ? chat.presentation.peerId : null;
  if (!peer) return <GroupDetails id={id} />;
  return <ChatDetails key={peer} scope={scope} chat={chat} peer={peer} />;
}

function ChatDetails({ scope, chat, peer }: { scope: ChatScope; chat: PresentedChatRow; peer: string }) {
  const t = useT();
  const { commands } = useBackend();
  const { presentChat } = useApp();
  const groupIdHex = chat.row.groupIdHex;
  // The shared media, pushed over the details in their column, as a group's.
  const [library, setLibrary] = useState(false);
  const named = useLoad(useCallback(() => unwrap(commands.normalizeMemberRef(peer)), [commands, peer]));
  const goToMessage = useCallback(
    (messageIdHex: string) => presentChat({ groupIdHex, messageIdHex }),
    [presentChat, groupIdHex],
  );
  if (library) {
    return (
      <>
        <DetailsHeader title={t("chatDetails.media")} onBack={() => setLibrary(false)} />
        <SharedMediaLibrary
          scopeId={scope.scopeId}
          accountIdHex={scope.accountIdHex}
          groupIdHex={groupIdHex}
          group={false}
          onGoToMessage={goToMessage}
        />
      </>
    );
  }
  const { state, reload } = named;
  if (state.status === "ready") {
    return <Person scope={scope} chat={chat} member={state.data} onOpenLibrary={() => setLibrary(true)} />;
  }
  return (
    <>
      <DetailsHeader title={t("chatDetails.title")} titleOnlyBeside />
      {state.status === "failed" ? (
        <ErrorState title={userFacingError(state.error)} onRetry={reload} />
      ) : (
        <LoadingState />
      )}
    </>
  );
}

interface PersonProps {
  scope: ChatScope;
  chat: PresentedChatRow;
  member: MemberRef;
  onOpenLibrary: () => void;
}

function Person(props: PersonProps) {
  const t = useT();
  const { state, reload } = useProfile(props.member.memberRef);
  if (state.status === "ready") return <Loaded {...props} person={state.data} />;
  return (
    <>
      <DetailsHeader title={t("chatDetails.title")} titleOnlyBeside />
      {state.status === "failed" ? (
        <ErrorState title={userFacingError(state.error)} onRetry={reload} />
      ) : (
        <LoadingState />
      )}
    </>
  );
}

type Dialog = "mute" | "timer" | "addToGroup" | "report";

function Loaded({ scope, chat, member, person, onOpenLibrary }: PersonProps & { person: PersonProfile }) {
  const t = useT();
  const backend = useBackend();
  const { navigation, presentChat } = useApp();
  const { detailsBeside } = useLayout();
  const { scopeId, accountIdHex: own } = scope;
  const groupIdHex = chat.row.groupIdHex;
  useNicknames();
  const id = member.accountIdHex;
  const nickname = nicknameOf(id);
  const published = profileName(person.profile) ?? usableName(person.displayName);
  const name = nickname ?? published;
  const { title } = personLines(name, member.npub);
  const { address, verified } = useDeclaredAddress(id, person.profile?.nip05);
  const isSelf = id.toLowerCase() === own.toLowerCase();
  // As White Noise: a blocked person is not added to a group or followed; the rows stay.
  const blocks = useBlockList(scopeId);
  const blocked = !isSelf && blocks.state.loaded && blocks.list.isBlocked(id);
  const team = useTeamReporting();
  const groups = useGroupsWith(scopeId, member.memberRef);
  const actions = useChatActions(scopeId);
  const callsAvailable = useCallsOffered();
  const [dialog, setDialog] = useState<Dialog | null>(null);

  // The chat's own state, for its timer: read again when its row or MDK's group changes, as a group's details do.
  const model = useGroupDetails(scopeId, groupIdHex);
  const { refresh } = model;
  useEffect(() => {
    void refresh();
  }, [chat, refresh]);
  useBackendEvent("groupStateUpdated", (event) => {
    if (event.accountIdHex === scope.accountIdHex && event.groupIdHex === groupIdHex) void refresh();
  });
  const snapshot = model.state.status === "ready" ? model.state.data : null;
  const timerSeconds = snapshot?.details.group.disappearingMessageSecs ?? null;
  // Who may change it is MDK's to say: in a chat of two, as in a group, an admin (GroupDetailsView: isAdmin).
  const changesTimer = snapshot !== null && canEditGroup(snapshot.details.group, snapshot.managementState);

  const muted = chat.row.muted;
  const canToggleMute = muted ? chat.actions.canUnmute : chat.actions.canMute;
  const working = actions.busy.has(groupIdHex);
  const deletes = trailingActions(chat).includes("delete");

  const openChat = (other: string) => presentChat({ groupIdHex: other });
  const search = () => {
    // In the pane's place the conversation comes back first (openConversationSearch: dismiss, then activate).
    if (!detailsBeside) navigation.setDetails(false);
    requestConversationSearch(groupIdHex);
  };
  const copyId = async () => {
    try {
      await navigator.clipboard.writeText(member.npub);
      toasts.success({ title: t("chatDetails.id-copied") });
    } catch {
      toasts.error({ title: t("chatDetails.copy-failed") });
    }
  };
  const row = { groups, scopeId, member, name: title, knownName: name, blocked };

  return (
    <>
      <DetailsHeader
        title={t("chatDetails.title")}
        titleOnlyBeside
        actions={
          <Menu
            label={t("chatDetails.more")}
            items={[
              ...(isSelf || blocked ? [] : [{ id: "addToGroup" as const, label: t("chatDetails.add-to-group"), icon: "plus" as const }]),
              { id: "copyId" as const, label: t("chatDetails.copy-id"), icon: "copy" as const },
            ]}
            onSelect={(choice) => (choice === "copyId" ? void copyId() : setDialog("addToGroup"))}
            data-testid="chat-details-more"
          />
        }
      />
      <div className="chat-details" aria-busy={model.busy || working} data-testid="chat-details">
        <Identity
          name={title}
          publicKey={id}
          npub={null}
          src={profilePictureSrc(backend, scopeId, person.pictureUrl)}
          publishedName={nickname === null ? null : published}
          // Name and address, without the Verified mark (5.1.v): the app checks only the address, so only a checked one
          // is shown, and checking it is not what "Verified" means in a messenger.
          address={verified ? address : null}
          avatarSize={detailsBeside ? 92 : 132}
        />
        <div className="profile-buttons">
          {/* m-contact: Voice and Video before Mute (#997). */}
          {offersCalls({
            chat,
            ownAccountIdHex: own,
            available: callsAvailable,
            blocked,
            canWrite: writableRow(chat),
          }) && <RoundCallButtons groupIdHex={groupIdHex} />}
          <RoundButton
            // m-contact draws a bell for Mute; a muted chat shows it struck through, as the list's mark.
            icon={muted ? "bell-off" : "bell"}
            label={t(muted ? "chatDetails.unmute" : "chatDetails.mute")}
            busy={working}
            disabled={!canToggleMute}
            data-testid="chat-details-mute"
            onClick={() => (muted ? void actions.perform("unmute", chat.row) : setDialog("mute"))}
          />
          <RoundButton
            icon="search"
            label={t("chatDetails.search")}
            data-testid="chat-details-search"
            onClick={search}
          />
        </div>

        {!isSelf && !blocked && <SomebodysWallSection scopeId={scopeId} accountIdHex={id} name={title} />}
        <ListRow
          icon="timer"
          label={t("groupDetails.timer")}
          value={timerSeconds === null ? undefined : timerLabel(timerSeconds)}
          trailing={timerSeconds === null && model.state.status === "loading" ? <Spinner /> : undefined}
          chevron={changesTimer}
          disabled={model.busy}
          onClick={changesTimer ? () => setDialog("timer") : undefined}
          data-testid="chat-details-timer"
        />
        {/* m-contact: after Disappearing messages (#1032). */}
        {!isSelf && <ContactRadioRow accountIdHex={id} />}
        <ListRow
          icon="picture"
          label={t("chatDetails.media")}
          chevron
          onClick={onOpenLibrary}
          data-testid="chat-details-media"
        />
        <ChatNotificationsRow scopeId={scopeId} groupIdHex={groupIdHex} revision={muted} />
        {!isSelf && (
          <>
            <NicknameRow accountIdHex={id} published={published} />
            <GroupsInCommonRow {...row} onOpenChat={openChat} />
            {/* 5.3.29: after Groups in common, before Block. */}
            <ShareContactRow
              npub={member.npub}
              from={{ name: title, publicKey: id, src: profilePictureSrc(backend, scopeId, person.pictureUrl) }}
            />
            <FollowRow scopeId={scopeId} accountIdHex={id} blocked={blocked} />
            <BlockUserSection scopeId={scopeId} accountIdHex={id} />
            {team && (
              <ListRow
                icon="flag"
                danger
                label={t("chatDetails.report")}
                onClick={() => setDialog("report")}
                data-testid="chat-details-report"
              />
            )}
          </>
        )}
        {deletes && (
          <ListRow
            icon="trash"
            danger
            label={t("chats.menu-delete")}
            disabled={working}
            onClick={() => actions.depart({ id: groupIdHex, action: "delete", lifecycle: groupLifecycle(chat.row) })}
            data-testid="chat-details-delete"
          />
        )}

        {model.actionError !== null && (
          <p className="chat-details-error" role="alert" data-testid="chat-details-error">
            <Icon name="info" size={20} />
            <span>{model.actionError}</span>
          </p>
        )}
      </div>

      {dialog === "mute" && (
        <MutePicker
          title={titleOf(chat, t)}
          onChoose={(duration) => void actions.mute(groupIdHex, duration)}
          onClose={() => setDialog(null)}
        />
      )}
      {dialog === "timer" && timerSeconds !== null && (
        <TimerSheet currentSeconds={timerSeconds} onSubmit={model.updateRetention} onClose={() => setDialog(null)} />
      )}
      {dialog === "addToGroup" && !blocked && <AddToGroupSheet {...row} onClose={() => setDialog(null)} />}
      {dialog === "report" && (
        <ReportSheet
          toGroup={false}
          toGroupSend={() => Promise.reject(new Error("a chat of two has no group to tell"))}
          toTeamSend={async (reason, explanation) =>
            (await unwrap(backend.commands.submitModerationReport(scopeId, id, reason, explanation, "report")))
              .acceptDisposition
          }
          onClose={() => setDialog(null)}
        />
      )}
      {actions.departures.map((departure) => (
        <ChatDeparture
          key={departure.id}
          scopeId={scopeId}
          departure={departure}
          onBusy={(on) => actions.departing(departure.id, on)}
          onDone={() => actions.departed(departure.id)}
        />
      ))}
      <AdvisoryPrompt prompter={model.prompter} />
    </>
  );
}
