// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Conversation/ConversationView.swift (the screen: the header, the
// search bar and GroupRecoveryView above the timeline, composerArea below it, the sheets, initialTargetMessageIdHex),
// ConversationViewModel.swift (canAddMediaAttachments, canCreatePolls) and MessageActionsMenu.swift (where the actions of
// polls and of safety stand among the others)
// An open conversation, with everything that can be done in it. Each part is its feature's own; this is where they meet.
import { memo, type ReactNode, type RefObject, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useApp, useNavigation } from "../../app/context";
import { useConversationAvatars } from "../../backend/avatars";
import { useRuntimeStarting } from "../../app/connectivity";
import type { PresentedChatRow, TimelineMessageRecord } from "../../backend/backend";
import { useT } from "../../i18n";
import { PaneHeader } from "../../shell/headers";
import { useLayout } from "../../shell/layout";
import { CallBanner } from "../calls/CallBanner";
import { HeaderCallButtons, offersCalls, useCallsOffered } from "../calls/entry";
import { ChatHeading } from "../chats/ChatHeading";
import { isDirect } from "../chats/preview";
import { useIsNoteToSelf } from "../chats/useNoteToSelf";
import type { ChatScope } from "../chats/useChats";
import { importBoundary, ImportedHistoryDivider } from "../devices/ImportedHistory";
import { useEmoji } from "../emoji/useEmoji";
import { GroupDetailsButton } from "../groups/details/GroupDetailsButton";
import { useGroupStatus } from "../groups/lifecycle/GroupStatusCard";
import { useJoinedConversation } from "../invites/JoinedConversation";
import { useInvitationParts } from "../groups/requests/Invitation";
import { useMedia } from "../media/useMedia";
import { useLocation } from "../location/useLocation";
import { usePolls } from "../polls/usePolls";
import { AttachWaits, RadioHeaderButton, RadioLights, RadioNotice, RadioPanel } from "../radio/chat";
import { ReachLine, useChatRadio } from "../radio/marks";
import { RadioPrivacySheet } from "../radio/RadioPrivacy";
import { withoutBlockedAuthors } from "../safety/blockedAuthors";
import { BlockedConversationNotice } from "../safety/BlockedConversationNotice";
import { useBlockList } from "../safety/blockList";
import { useSafety } from "../safety/useSafety";
import { ConversationSearchBar, ConversationSearchButton } from "../search/ConversationSearchBar";
import type { ConversationSearchExclusions } from "../search/engine";
import { useConversationSearch } from "../search/useConversationSearch";
import { useVoice } from "../voice/useVoice";
import { ActionFooter, ActionLayer } from "./actions/ActionLayer";
import { ActionRow } from "./actions/ActionRow";
import { hiddenMessages } from "./actions/hiddenMessages";
import { type ExtraAction, useActing } from "./actions/useActing";
import { supportsMedia } from "./attach/options";
import { useAttachments } from "./attach/useAttachments";
import { Composer, type ComposerHandle } from "./composer/Composer";
import { useContactShare } from "./contact/useContactShare";
import { useComposer } from "./composer/useComposer";
import "./conversation.css";
import { headerSecondary, memberSubtitle } from "./header";
import { useMessageActions } from "./messages/actions";
import { NoteToSelfLine } from "./NoteToSelfLine";
import { TimerLine } from "./TimerLine";
import { Message } from "./messages/Message";
import { loadedIn, newestOwnMessage } from "./messages/rules";
import { groupTones } from "./messages/senderTones";
import { usePreviewPart } from "./previews/usePreviewPart";
import { ThreadComposer, ThreadView } from "./threads/ThreadView";
import { useThreads } from "./threads/useThreads";
import { Timeline, type TimelineHandle, type TimelineRow } from "./timeline/Timeline";
import { usePruned } from "./timeline/prunes";
import { sameData } from "./timeline/shown";
import { type OpenConversation, useConversationWindow } from "./timeline/useConversationWindow";


interface ConversationProps {
  scope: ChatScope;
  /** The chat's row in the list. Give the conversation the chat's id as its key: another chat is another conversation. */
  chat: PresentedChatRow;
  /** The title, which gets the focus when what had it goes away. */
  heading: RefObject<HTMLHeadingElement | null>;
}

/**
 * The list's line under the chat's name (`preview`) is not shown here. It changes with each saved draft, which is while the
 * user types: the conversation and its timeline are not drawn again for it.
 */
const sameConversation = (before: ConversationProps, after: ConversationProps) =>
  before.scope === after.scope &&
  before.heading === after.heading &&
  (before.chat === after.chat || sameData({ ...before.chat, preview: null }, { ...after.chat, preview: null }));

export const Conversation = memo(ConversationScreen, sameConversation);

function ConversationScreen({ scope, chat, heading }: ConversationProps) {
  const t = useT();
  const { scopeId, accountIdHex } = scope;
  const { groupIdHex } = chat.row;
  const group = !isDirect(chat);
  // Only the account is in it: no calls, and a line that says so (#395).
  const noteToSelf = useIsNoteToSelf(chat);
  const { navigation } = useApp();
  const { messageTarget } = useNavigation();
  const { columns } = useLayout();
  // How the chat goes without the internet (#1032).
  const radio = useChatRadio(chat, true);
  const byRadio = radio.reach?.reach === "radio";
  const [radioPrivacy, setRadioPrivacy] = useState(false);
  const timeline = useRef<TimelineHandle>(null);
  const area = useRef<HTMLDivElement>(null);
  const showLatest = () => timeline.current?.showLatest();
  const showMessage = (messageIdHex: string) => timeline.current?.showMessage(messageIdHex);

  // The message a search result or a notification opens the chat at (initialTargetMessageIdHex): the window opens there.
  const [opening] = useState(() => (messageTarget?.groupIdHex === groupIdHex ? messageTarget.messageIdHex : null));
  const openedAt = useRef(opening);
  useEffect(() => {
    if (messageTarget?.groupIdHex !== groupIdHex) return;
    // One asked for while the chat is open is brought on screen.
    if (openedAt.current === messageTarget.messageIdHex) openedAt.current = null;
    else timeline.current?.showMessage(messageTarget.messageIdHex);
    navigation.clearMessageTarget();
  }, [messageTarget, groupIdHex, navigation]);

  const open = useConversationWindow({ scopeId, groupIdHex, messageIdHex: opening });
  useConversationAvatars(scopeId, open.state.window?.header, open.state.window?.identities);
  const composing = useComposer({ open, scopeId, accountIdHex, groupIdHex });
  // Somebody joined it by an invite link (UI spec P0, card 5).
  const joined = useJoinedConversation({ accountIdHex, chat, composing, onSent: showLatest });
  const status = useGroupStatus(scope, chat, open.state.window?.header.epoch ?? null);
  const invitation = useInvitationParts({ scope, chat, open, onAccepted: () => heading.current?.focus() });
  const blockList = useBlockList(scopeId);
  const safety = useSafety({ scopeId, accountIdHex, groupIdHex, group });
  const composer = useRef<ComposerHandle>(null);
  const openingFocus = useRef(true);
  const claimOpenFocus = useCallback(() => {
    const opening = openingFocus.current;
    openingFocus.current = false;
    return opening;
  }, []);
  const emoji = useEmoji({ scopeId, accountIdHex, groupIdHex, composing, composer });
  const acting = useActing({
    composing,
    scopeId,
    accountIdHex,
    groupIdHex,
    group,
    emojiPicker: emoji.emojiPicker,
    // Two features have actions of their own: View Votes after the edit history, Report and Block before Delete. It is
    // asked for when a menu opens, when the polls below are there.
    extraActions: (row: TimelineMessageRecord): ExtraAction[] => [
      ...threads.extraActions(row),
      ...polls.extraActions(row),
      ...safety.extraActions(row),
    ],
  });
  const editing = acting.edit !== null;
  const polls = usePolls({ composing, scopeId, accountIdHex, groupIdHex, editing, blocked: safety.blocked, onSent: showLatest });
  const location = useLocation({ composing, editing, onSent: showLatest });
  const contacts = useContactShare({ composing, scopeId, accountIdHex, editing, onSent: showLatest });

  // Until the group is read nothing is known against media: what another app shared is not thrown away for that.
  const mediaEnabled = status.group === null || supportsMedia(status.group.encryptedMedia);
  const attachments = useAttachments({
    composing,
    scopeId,
    groupIdHex,
    mediaEnabled,
    // The + has the entries of the features that are there; the composer has one place before its text. Stickers are the
    // smiley's alone (#1006).
    handlers: {
      ...(polls.canCreate && { poll: polls.openComposer }),
      ...(location.canShare && { location: location.open }),
      ...(contacts.canShare && { contact: contacts.open }),
    },
  });
  const voice = useVoice({ composing, attachments, scopeId, groupIdHex, mediaEnabled, editing, onSent: showLatest });

  // What is shown: with what was done to the messages, and without those of the people the account blocked.
  const blockedKey = [...safety.blocked].sort().join();
  const visible = useMemo((): OpenConversation => {
    const { window } = acting.open.state;
    const blocked = new Set(blockedKey === "" ? [] : blockedKey.split(","));
    const without = window && withoutBlockedAuthors(window, blocked);
    return without === window ? acting.open : { ...acting.open, state: { ...acting.open.state, window: without } };
  }, [acting.open, blockedKey]);
  const threads = useThreads({ composing, open: visible, scopeId, groupIdHex, accountIdHex, timeline });
  const media = useMedia({
    open: visible,
    scopeId,
    accountIdHex,
    groupIdHex,
    blocked: safety.blocked,
    showMessage,
    // An invitation is read, and nothing is done in it.
    deleteFlow: invitation.pending ? undefined : acting.deleteFlow,
    forward: invitation.pending ? undefined : acting.forwardMessage,
  });
  const preview = usePreviewPart(scopeId, safety.blocked);
  // An invitation is read, and nothing is done in it.
  const actions = useMessageActions(invitation.pending ? undefined : acting.bubble);

  const shown = visible.state.window?.messages;
  const exclusions = useMemo(
    (): ConversationSearchExclusions => ({
      blockedSenders: new Set(blockedKey === "" ? [] : blockedKey.split(",")),
      hiddenMessageIds: hiddenMessages(accountIdHex, groupIdHex),
    }),
    // What is hidden changes with the messages that are shown.
    [blockedKey, accountIdHex, groupIdHex, shown],
  );
  const { search, state: searching } = useConversationSearch({
    scopeId,
    groupIdHex,
    navigate: showMessage,
    latestMessageId: shown?.at(-1)?.timeline.messageIdHex ?? null,
    exclusions,
  });
  const container = useCallback(() => area.current, []);

  // Messages that expired or were pruned leave at once: the window opens again, and a search reads the history again.
  usePruned({ scopeId, accountIdHex, groupIdHex }, () => {
    open.conversation.reopen();
    search.historyDidChange();
  });

  // "Messages above came from …": over the first message that came by itself after those another device brought.
  const boundary = useMemo(() => {
    const found = importBoundary((shown ?? []).map(({ timeline: row }) => row));
    const first = found && shown?.[found.index];
    return found && first ? { messageIdHex: first.timeline.messageIdHex, source: found.source } : null;
  }, [shown]);

  const loaded = loadedIn(shown);
  const newest = useMemo(
    () => newestOwnMessage(shown ?? [], accountIdHex, visible.state.window?.hasMoreAfter ?? false),
    [shown, accountIdHex, visible.state.window?.hasMoreAfter],
  );
  // Every member's name a colour of its own, the same on each of their devices (U26).
  const memberKey = status.members.map(({ memberIdHex }) => memberIdHex).join();
  const senderTones = useMemo(() => groupTones(memberKey === "" ? [] : memberKey.split(",")), [memberKey]);
  const message = (row: TimelineRow) => (
    <Message
      {...row}
      senderTones={senderTones}
      choosing={acting.selected !== null}
      newest={row.message.timeline.messageIdHex === newest}
      ownAccountIdHex={accountIdHex}
      group={group}
      offline={radio.offline}
      actions={actions}
      parts={{
        // A custom emoji the text draws is not shown again as a picture, and a text that is a GIF is the GIF.
        // A media message on its way shows what this device has of it, and how its upload goes (#1080).
        // Photos lie on the page as polaroids.
        photos: (one, card) => attachments.photos(one, card) ?? (emoji.attachments(one) ? null : media.photos(one, card)),
        attachments: (one) => attachments.part(one) ?? emoji.attachments(one) ?? media.attachments(one),
        sticker: emoji.sticker,
        poll: polls.part,
        // A text that is a place (White Noise's maps link) or a person (`nostr:npub…`, White Noise's contact share) is
        // its card.
        text: (one) => location.text(one) ?? contacts.part(one) ?? media.text(one) ?? emoji.text(one),
        // A text that is a GIF or a location has no card: a location's link is not fetched.
        preview: (one) => (location.isLocation(one) || media.text(one) ? null : preview(one)),
      }}
      loaded={loaded}
    />
  );

  /** The pattern of the page says where one is, as the colours do. */
  const ground = byRadio ? "radio" : group && !noteToSelf ? "group" : "direct";
  const warmingUp = useRuntimeStarting();
  const callsAvailable = useCallsOffered();
  const header = open.state.window?.header;
  // The timer, in the header of a group and of a chat of two alike, and as the line above the first message (m-chat).
  const retentionSeconds = status.group?.disappearingMessageSecs ?? 0;
  const secondary = headerSecondary({
    warmingUp,
    subtitle: invitation.subtitle ?? memberSubtitle(header?.memberCount ?? null, !group, t),
    retentionSeconds,
    encrypted: !group && !noteToSelf && !byRadio,
  });

  // In the composer's place, the first that applies (composerArea).
  const { peerId } = chat.presentation;
  // Voice and video before Search and Details, in a chat of two that can be written in (m-chat, d-chats; #997); a group's
  // "Start a group call" (m-group-chat; #1013).
  const calls = offersCalls({
    chat,
    noteToSelf,
    ownAccountIdHex: accountIdHex,
    available: callsAvailable,
    blocked: !group && !!peerId && blockList.list.isBlocked(peerId),
    canWrite: !invitation.pending && !status.inPlaceOfComposer,
  });
  let footer: ReactNode;
  let withComposer = false;
  if (invitation.pending) footer = invitation.answer;
  else if (!group && peerId && blockList.list.isBlocked(peerId)) {
    footer = <BlockedConversationNotice peerId={peerId} list={blockList.list} state={blockList.state} />;
  } else if (status.inPlaceOfComposer) footer = status.inPlaceOfComposer;
  else if (threads.current !== null) footer = <ThreadComposer threads={threads} />;
  else {
    withComposer = true;
    footer = (
      <div className="composer-area">
        {joined.replies}
        <Composer
          ref={composer}
          claimOpenFocus={claimOpenFocus}
          composing={composing}
          onSent={showLatest}
          onEditLast={acting.editLast}
          radio={byRadio}
          // On radio there are no attachments (m-chat-radio).
          leading={byRadio ? <AttachWaits /> : attachments.button}
          attachments={attachments.composer}
          // The emoji and stickers: in the field on a phone, after it on a desktop, then the mic of a desktop. A phone's camera
          // and mic are where Send comes (m-chat: attach, field, camera, mic).
          smiley={emoji.button}
          trailing={voice.trailing}
          idle={
            <>
              {attachments.camera}
              {voice.idle}
            </>
          }
          takeover={voice.takeover}
        />
        {emoji.tray}
      </div>
    );
  }

  // On a computer the chat opens with the cursor in its text (U16, whitenoise-mac's composer focus). Only when it opens with
  // the composer: one that comes later, after an invitation was accepted or a thread closed, leaves the focus where it is.
  useEffect(() => {
    if (!withComposer) openingFocus.current = false;
  }, [withComposer]);

  // An open thread takes the timeline's place (whitenoise-linux/app/threads.odin).
  const thread = threads.current === null ? null : (
    <ThreadView
      threads={{ ...threads, current: threads.current }}
      ownAccountIdHex={accountIdHex}
      open={visible}
      renderMessage={(row) => (
        <ActionRow acting={acting} row={row}>
          {message(row)}
        </ActionRow>
      )}
      renderRoot={message}
      ground={ground}
    />
  );

  return (
    <>
      <PaneHeader
        tone={byRadio ? "radio" : group && !noteToSelf ? "group" : "direct"}
        actions={
          <>
            {calls && <HeaderCallButtons groupIdHex={groupIdHex} group={group} />}
            <ConversationSearchButton search={search} />
            {byRadio && <RadioHeaderButton onOpen={() => setRadioPrivacy(true)} />}
            {/* m-chat: on a phone the calls take the details button's place; the title opens the details. */}
            {/* A group keeps its details button beside "Start a group call" (#1013): its title does not open them. */}
            {!(calls && columns === 1 && !group) && <GroupDetailsButton chat={chat} />}
          </>
        }
      >
        <ChatHeading
          chat={chat}
          heading={heading}
          secondary={secondary}
          radio={<ReachLine radio={radio} direct={!group} wide={columns > 1} />}
        />
      </PaneHeader>
      {byRadio && <RadioLights />}
      <ConversationSearchBar search={search} state={searching} container={container} />
      {status.banners}
      {/* m-group-chat, d-group: a call that goes on here without this account (#1013). */}
      {group && calls && <CallBanner scopeId={scopeId} groupIdHex={groupIdHex} />}
      <div ref={area} className="conversation attach-drop-target" data-testid="conversation" {...attachments.dropTarget}>
        {!invitation.pending && <RadioPanel key={groupIdHex} chat={chat} radio={radio} />}
        {invitation.prompt ?? thread ?? (
          <Timeline
            ref={timeline}
            open={threads.main}
            ground={ground}
            renderMessage={(row) => (
              <>
                {boundary?.messageIdHex === row.message.timeline.messageIdHex && (
                  <ImportedHistoryDivider source={boundary.source} />
                )}
                {invitation.pending ? (
                  message(row)
                ) : (
                  <ActionRow acting={acting} row={row}>
                    {message(row)}
                  </ActionRow>
                )}
                {threads.chip(row)}
              </>
            )}
            onVisible={invitation.pending ? undefined : composing.onVisible}
            start={
              <>
                {invitation.intro}
                {joined.lines}
                {noteToSelf && <NoteToSelfLine />}
                <TimerLine seconds={retentionSeconds} />
              </>
            }
            // In place of "No messages yet": the chat was just joined, and the quick replies are below.
            empty={
              joined.lines && !invitation.pending ? (
                <>
                  {joined.lines}
                  <TimerLine seconds={retentionSeconds} />
                </>
              ) : undefined
            }
          />
        )}
        {radio.offline && !invitation.pending && (
          <RadioNotice chat={chat} radio={radio} onOpen={() => setRadioPrivacy(true)} />
        )}
        <ActionFooter acting={acting}>{footer}</ActionFooter>
        {attachments.dropOverlay}
      </div>
      {radioPrivacy && <RadioPrivacySheet onClose={() => setRadioPrivacy(false)} />}
      <ActionLayer acting={acting} renderMessage={message} />
      {media.layer}
      {emoji.layer}
      {polls.layer}
      {location.layer}
      {contacts.layer}
      {safety.layer}
    </>
  );
}
