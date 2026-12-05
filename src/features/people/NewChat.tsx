// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Chats/NewChatFlowView.swift, drawn as m-new-chat and d-new-chat
// New chat: who to talk to, which of the chats with them, and what to do when there can be none.
import { type ComponentType, useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { useApp } from "../../app/context";
import { useLanguage, useT, userFacingError } from "../../i18n";
import { useLayout } from "../../shell/layout";
import {
  Avatar,
  Button,
  classes,
  ErrorState,
  Icon,
  IconButton,
  type IconName,
  ListRow,
  LoadingState,
  SearchField,
  Sheet,
  toasts,
} from "../../ui";
import { chatListTime } from "../chats/relativeTime";
import { groupName } from "../chats/text";
import { type ChatScope, useChatScope } from "../chats/useChats";
import { cantGetMessages } from "../groups/memberResolution";
import { pastedQuery, personLines } from "./identity";
import "./people.css";
import { PeopleList, StartingMark } from "./PeopleList";
import { PersonAvatar } from "./PersonAvatar";
import { type Chooser, type ConversationChoice, type DirectChat, type StartPrompt, useDirectChat } from "./useDirectChat";
import { usePeople } from "./usePeople";
import { useMenuCommand, useNewChatSheet } from "../desktop/menu";

/** What the rows above the people lead to. A row without its feature is not shown. */
export interface NewChatActions {
  newGroup?: () => void;
  scan?: () => void;
  showCode?: () => void;
  /** On a phone: the system's share sheet. */
  shareLink?: () => void;
  /** On a computer: the clipboard (d-new-chat's "Copy my invite link"). */
  copyLink?: () => void;
}

const noActions: NewChatActions = {};

export interface NewChatSheetProps {
  actions?: NewChatActions;
  onClose: () => void;
}

/** The button beside the list's title, and what it opens. `Flow` is the sheet with what it leads to. */
export function NewChatButton({
  actions = noActions,
  Flow = NewChatSheet,
}: {
  actions?: NewChatActions;
  Flow?: ComponentType<NewChatSheetProps>;
}) {
  const t = useT();
  const [open, setOpen] = useState(false);
  useMenuCommand("newChat", () => setOpen(true));
  useNewChatSheet(open);
  return (
    <>
      <IconButton
        icon="pencil"
        label={t("people.new-chat")}
        popup="dialog"
        data-testid="new-chat"
        onClick={() => setOpen(true)}
      />
      {open && <Flow actions={actions} onClose={() => setOpen(false)} />}
    </>
  );
}

export function NewChatSheet({ actions = noActions, onClose }: NewChatSheetProps) {
  const t = useT();
  const { state, reload } = useChatScope();
  const [busy, setBusy] = useState(false);
  return (
    // Not left while a chat is being made: the user would not be brought to it.
    <Sheet title={t("people.new-chat")} dismissible={!busy} onClose={onClose} data-testid="new-chat-sheet">
      <div className="new-chat">
        {state.status === "loading" && <LoadingState />}
        {state.status === "failed" && <ErrorState title={userFacingError(state.error)} onRetry={reload} />}
        {state.status === "ready" && state.data && (
          <NewChat key={state.data.scopeId} scope={state.data} actions={actions} onBusy={setBusy} onClose={onClose} />
        )}
        {state.status === "ready" && !state.data && <ErrorState title={t("errors.unknown-account")} />}
      </div>
    </Sheet>
  );
}

function NewChat({
  scope: { scopeId, accountIdHex },
  actions,
  onBusy,
  onClose,
}: {
  scope: ChatScope;
  actions: NewChatActions;
  onBusy: (busy: boolean) => void;
  onClose: () => void;
}) {
  const t = useT();
  const { presentChat } = useApp();
  const phone = useLayout().columns === 1;
  const [query, setQuery] = useState("");
  const excluded = useMemo(() => [accountIdHex], [accountIdHex]);
  const people = usePeople(scopeId, query, excluded);
  const chat = useDirectChat(
    scopeId,
    useCallback(
      (groupIdHex: string) => {
        onClose();
        presentChat({ groupIdHex });
      },
      [onClose, presentChat],
    ),
  );
  const busy = chat.busyWith !== null;
  useEffect(() => {
    onBusy(busy);
    return () => onBusy(false);
  }, [busy, onBusy]);

  return (
    <>
      <div className="new-chat-search">
        <SearchField
          prompt={t("people.search-prompt")}
          query={query}
          onChange={setQuery}
          onPaste={canPaste() ? () => void paste(setQuery) : undefined}
          focusesOnAppear={!phone}
          data-testid="people-search"
        />
      </div>
      {/* The rows stay focusable while a chat is started, so that the focus is not lost; they do nothing then. */}
      <div className={classes("new-chat-list", busy && "new-chat-busy")} aria-busy={busy} data-testid="new-chat-list">
        {chat.prompt && <PromptCard prompt={chat.prompt} chat={chat} />}
        <QuickActions actions={actions} disabled={busy} />
        <PeopleList
          people={people}
          query={query}
          scopeId={scopeId}
          emptyHint={t(actions.shareLink || actions.copyLink ? "people.find-people" : "people.empty-hint-paste")}
          trailing={(person) => chat.busyWith === person.accountIdHex && <StartingMark />}
          onSelect={chat.choose}
        />
      </div>
      {chat.chooser && <ConversationChooser chooser={chat.chooser} chat={chat} />}
    </>
  );
}

export const canPaste = () => typeof navigator.clipboard?.readText === "function";

export async function paste(onText: (text: string) => void) {
  try {
    const text = pastedQuery(await navigator.clipboard.readText());
    if (text !== null) onText(text);
  } catch {
    // The system or the user refused: nothing is pasted.
  }
}

function QuickActions({ actions, disabled }: { actions: NewChatActions; disabled: boolean }) {
  const t = useT();
  const phone = useLayout().columns === 1;
  const rows: { id: string; icon: IconName; label: string; run?: () => void }[] = [
    { id: "new-group", icon: "users", label: t("people.new-group"), run: actions.newGroup },
    // A phone has a camera to scan with; a computer shows its code to one.
    phone
      ? { id: "scan", icon: "qr-code", label: t("people.scan-qr-code"), run: actions.scan }
      : { id: "show-code", icon: "qr-code", label: t("people.show-qr-code"), run: actions.showCode },
    phone
      ? { id: "share-link", icon: "link", label: t("people.share-link"), run: actions.shareLink }
      : { id: "copy-link", icon: "link", label: t("people.copy-link"), run: actions.copyLink },
  ];
  return rows.map(
    ({ id, icon, label, run }) =>
      run && (
        <ListRow
          key={id}
          icon={icon}
          iconTone="accent"
          label={label}
          chevron
          disabled={disabled}
          data-testid={`new-chat-${id}`}
          onClick={run}
        />
      ),
  );
}

/** What became of a start that failed, above everything else. It takes the focus, so that it is read out. */
export function PromptCard({ prompt, chat }: { prompt: StartPrompt; chat: DirectChat }) {
  const t = useT();
  const id = useId();
  const card = useRef<HTMLElement>(null);
  useEffect(() => {
    card.current?.focus();
    card.current?.scrollIntoView?.({ block: "nearest" });
  }, []);
  const invites = prompt.kind === "invite";
  const { name } = prompt.person;
  const detail = prompt.kind === "error" ? prompt.message : cantGetMessages(name);
  return (
    <section
      ref={card}
      className={classes("start-prompt", !invites && "start-prompt-error")}
      tabIndex={-1}
      aria-labelledby={`${id}-title`}
      aria-describedby={`${id}-detail`}
      data-testid={`start-prompt-${prompt.kind}`}
    >
      <div className="start-prompt-header">
        <Icon name={invites ? "user-plus" : "info"} size={22} />
        <h3 id={`${id}-title`}>{t(invites ? "people.invite" : "people.start-failed")}</h3>
        <IconButton
          icon="close"
          size={20}
          label={t("people.dismiss")}
          data-testid="dismiss-prompt"
          onClick={chat.dismissPrompt}
        />
      </div>
      <p id={`${id}-detail`}>{detail}</p>
      <div className="start-prompt-actions">
        {invites && (
          <Button size="compact" icon="share" data-testid="share-invite" onClick={() => void shareInvite(t("people.invite-message"))}>
            {t("people.invite-action")}
          </Button>
        )}
        <Button size="compact" emphasis="secondary" data-testid="retry-start" onClick={chat.retry}>
          {t("ui.retry")}
        </Button>
      </div>
    </section>
  );

  /** With the system's share sheet, or the clipboard where there is none. */
  async function shareInvite(text: string) {
    try {
      if (typeof navigator.share === "function") {
        await navigator.share({ text });
        return;
      }
    } catch (error) {
      if (error instanceof DOMException && error.name === "AbortError") return;
    }
    try {
      await navigator.clipboard.writeText(text);
      toasts.success({ title: t("people.invite-copied") });
    } catch {
      toasts.error({ title: t("people.invite-share-failed") });
    }
  }
}

/** Every chat of two with the person, also archived ones: which to go on with, or a new one. */
export function ConversationChooser({ chooser: { person, choices }, chat }: { chooser: Chooser; chat: DirectChat }) {
  const t = useT();
  const { title } = personLines(person.name, person.npub);
  return (
    <Sheet
      title={t("people.conversations-with", { name: title })}
      onClose={chat.cancelChooser}
      data-testid="conversation-chooser"
    >
      <p className="chooser-hint">{t("people.choose-conversation")}</p>
      <ul className="people-rows chooser-rows">
        {choices.map((choice) => (
          <li key={choice.groupIdHex}>
            <ChoiceRow choice={choice} person={person} title={title} onOpen={() => chat.openChoice(choice)} />
          </li>
        ))}
      </ul>
      <ListRow
        icon="pencil"
        iconTone="accent"
        label={t("people.start-new")}
        data-testid="start-new"
        onClick={chat.startNew}
      />
    </Sheet>
  );
}

function ChoiceRow({
  choice,
  person,
  title,
  onOpen,
}: {
  choice: ConversationChoice;
  person: { accountIdHex: string };
  title: string;
  onOpen: () => void;
}) {
  const t = useT();
  const { locale } = useLanguage();
  const name = groupName(choice.name);
  const details = [
    ...(choice.isArchived ? [t("people.archived")] : []),
    ...(choice.lastActivityAt > 0 ? [chatListTime(choice.lastActivityAt, new Date(), locale, t)] : []),
  ];
  return (
    <ListRow
      label={name ?? t("people.conversation")}
      subtitle={details.join(" • ")}
      avatar={
        name === null ? (
          <PersonAvatar accountIdHex={person.accountIdHex} name={title} />
        ) : (
          <Avatar name={name} icon="users" />
        )
      }
      chevron
      data-testid={`choice-${choice.groupIdHex}`}
      onClick={onOpen}
    />
  );
}
