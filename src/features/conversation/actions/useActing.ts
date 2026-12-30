// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Conversation/ConversationView.swift (the message actions, the selection,
// handlePickedReaction, handleReactionTap, forwardTarget, forwardSelectionTarget)
// What the user is doing with the messages of an open conversation, for the screen.
import { type ReactNode, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { TimelineMessageRecord } from "../../../backend/backend";
import { useBackend } from "../../../backend/context";
import { t } from "../../../i18n";
import type { IconName } from "../../../ui";
import type { Composing } from "../composer/useComposer";
import { isLocalRow } from "../composer/optimistic";
import { canForwardSelection } from "../forward/rules";
import { copyText as copyToClipboard, type MessageActions } from "../messages/actions";
import { mentionNames } from "../messages/rules";
import type { TimelineRow } from "../timeline/Timeline";
import type { OpenConversation } from "../timeline/useConversationWindow";
import { type ActionModel, createActionModel, withActions } from "./model";
import { pressOf } from "./reactions";
import { type ActionId, canEdit, combinedText, copyText, isBubble, isUnsent, type Viewer } from "./rules";
import { type EditComposer, useEditing } from "./useEditing";

/** An action of another feature, such as reporting. */
export interface ExtraAction {
  id: string;
  label: string;
  icon: IconName;
  danger?: boolean;
  /** After the edit history, or before deleting. */
  place: "middle" | "end";
  onSelect: () => void;
}

export interface ActingOptions {
  composing: Composing;
  scopeId: string;
  accountIdHex: string;
  groupIdHex: string;
  /** False in a chat of two. */
  group: boolean;
  extraActions?: (row: TimelineMessageRecord) => ExtraAction[];
  /** The emoji picker. Without it there are the quick reactions only. */
  emojiPicker?: (picker: { onPick: (emoji: string) => void; onClose: () => void }) => ReactNode;
}

export type ActionSheet =
  | { type: "failed"; messageIdHex: string }
  | { type: "history"; messageIdHex: string; editCount: number }
  | { type: "reactions"; messageIdHex: string; emoji: string | null }
  | { type: "info"; row: TimelineRow }
  /** `row`: the message as the media viewer looked it up, for one that is not among the loaded messages. */
  | { type: "delete"; messageIdHex: string; row?: TimelineMessageRecord }
  | { type: "deleteSelected" }
  | { type: "forward"; rows: TimelineMessageRecord[] }
  | { type: "emoji"; messageIdHex: string };

/** Where the menu opens. */
export interface MenuTarget {
  messageIdHex: string;
  bubble: DOMRect;
  bodyHeight: number | null;
}

export interface Acting {
  options: ActingOptions;
  model: ActionModel;
  viewer: Viewer;
  /** For the timeline, in place of the composer's: with what was done to the messages. */
  open: OpenConversation;
  /** For `useMessageActions`. */
  bubble: Pick<MessageActions, "showFailed" | "showEdits" | "showReactions" | "toggleReaction">;
  menu: MenuTarget | null;
  openMenu: (target: MenuTarget) => void;
  closeMenu: () => void;
  act: (action: ActionId, row: TimelineRow) => void;
  react: (messageIdHex: string, emoji: string) => void;
  sheet: ActionSheet | null;
  showSheet: (sheet: ActionSheet | null) => void;
  /** The chosen messages. Null while none are being chosen. */
  selected: ReadonlySet<string> | null;
  selectedRows: TimelineMessageRecord[];
  toggleSelected: (messageIdHex: string) => void;
  endSelection: () => void;
  canDeleteSelected: boolean;
  canCopySelected: boolean;
  /** At most 30, and one of them can be forwarded. */
  canForwardSelected: boolean;
  deletingSelected: boolean;
  deleteSelected: () => void;
  copySelected: () => void;
  /** Opens the forward of the chosen messages, and ends choosing them. */
  forwardSelected: () => void;
  edit: EditComposer | null;
  /** For the composer: the arrow up in an empty one. */
  editLast: () => void;
  /**
   * For the media viewer's Delete: what the menu's Delete does for a message, loaded or looked up by its id, or `null` where
   * the menu would have no Delete for it, or none can be opened now.
   */
  deleteFlow: (row: TimelineMessageRecord) => (() => void) | null;
  /** For the media viewer's Forward: the forward sheet for the whole message. */
  forwardMessage: (row: TimelineMessageRecord) => void;
  /** What was deleted for the user since the chat opened: what the viewer read before still has it. */
  hidden: ReadonlySet<string>;
}

export function useActing(options: ActingOptions): Acting {
  const { composing, scopeId, accountIdHex, groupIdHex, group } = options;
  const backend = useBackend();
  const { open: conversation } = composing;
  const viewer: Viewer = {
    ownAccountIdHex: accountIdHex,
    group,
    isAdmin: conversation.state.window?.header.capabilities.isSelfAdmin ?? false,
    canSend: composing.availability?.canSend ?? false,
  };
  const latest = useRef({ conversation, viewer });
  useLayoutEffect(() => {
    latest.current = { conversation, viewer };
  });
  const model = useMemo(
    () =>
      createActionModel({
        backend,
        scopeId,
        groupIdHex,
        ownAccountIdHex: accountIdHex,
        window: () => latest.current.conversation.state.window,
        viewer: () => latest.current.viewer,
      }),
    [backend, scopeId, groupIdHex, accountIdHex],
  );
  const state = useSyncExternalStore(model.subscribe, model.state);
  const messages = conversation.state.window?.messages;
  useEffect(() => {
    if (messages) model.observe(messages);
  }, [model, messages]);

  const open = useMemo((): OpenConversation => {
    const { window } = conversation.state;
    if (!window) return conversation;
    return { ...conversation, state: { ...conversation.state, window: withActions(window, state, accountIdHex) } };
  }, [conversation, state, accountIdHex]);
  const shown = open.state.window?.messages ?? [];

  const [menu, setMenu] = useState<MenuTarget | null>(null);
  const [sheet, showSheet] = useState<ActionSheet | null>(null);
  const [chosen, setChosen] = useState<ReadonlySet<string> | null>(null);
  const [deletingSelected, setDeletingSelected] = useState(false);
  const editing = useEditing(composing, model);

  // Another conversation starts with none of this.
  useEffect(
    () => () => {
      setMenu(null);
      showSheet(null);
      setChosen(null);
      setDeletingSelected(false);
      editing.cancel();
    },
    [model],
  );

  // Those that are gone are chosen no more.
  const selectedRows = chosen
    ? shown.flatMap(({ timeline }) => (chosen.has(timeline.messageIdHex) ? [timeline] : []))
    : [];
  const selected = chosen && new Set(selectedRows.map(({ messageIdHex }) => messageIdHex));

  const nameOf = mentionNames(open.state.window?.identities ?? new Map());
  const textOf = (row: TimelineMessageRecord) => copyText(row, nameOf, t);

  const react = async (messageIdHex: string, emoji: string) => {
    if ((await model.toggleReaction(messageIdHex, emoji)) === "details") {
      showSheet({ type: "reactions", messageIdHex, emoji });
    }
  };

  const act = (action: ActionId, row: TimelineRow) => {
    const { timeline } = row.message;
    const { messageIdHex } = timeline;
    setMenu(null);
    switch (action) {
      case "retry":
        void composing.retry(messageIdHex);
        break;
      case "reply":
        editing.cancel();
        composing.model.setReply(messageIdHex);
        break;
      case "forward":
        showSheet({ type: "forward", rows: [timeline] });
        break;
      case "edit":
        editing.begin(timeline);
        break;
      case "copy":
        void copyToClipboard(textOf(timeline));
        break;
      case "select":
        editing.cancel();
        composing.model.setReply(null);
        setChosen(new Set([messageIdHex]));
        break;
      case "info":
        showSheet({ type: "info", row });
        break;
      case "delete":
        showSheet({ type: isUnsent(timeline) ? "failed" : "delete", messageIdHex });
        break;
    }
  };

  const canDeleteSelected =
    selectedRows.length > 0 && selectedRows.every((row) => model.capability(row).forEveryone);
  const canCopySelected = combinedText(selectedRows.map(textOf)) !== "";
  const canForwardSelected = canForwardSelection(selectedRows);

  const deleteSelected = async () => {
    if (deletingSelected || !canDeleteSelected) return;
    setDeletingSelected(true);
    for (const { messageIdHex } of selectedRows) await model.deleteForEveryone(messageIdHex);
    if (latest.current.conversation.conversation !== conversation.conversation) return;
    setDeletingSelected(false);
    setChosen(null);
  };

  const canToggle = viewer.canSend && chosen === null;
  const bubble: Acting["bubble"] = {
    showFailed: (messageIdHex) => showSheet({ type: "failed", messageIdHex }),
    showEdits: (messageIdHex) =>
      showSheet({
        type: "history",
        messageIdHex,
        editCount: shown.find(({ timeline }) => timeline.messageIdHex === messageIdHex)?.timeline.edit?.editCount ?? 0,
      }),
    showReactions: (messageIdHex, emoji) => showSheet({ type: "reactions", messageIdHex, emoji: emoji ?? null }),
    toggleReaction: canToggle
      ? (messageIdHex, emoji) => {
          const reactions = model.reactionsOf(messageIdHex);
          if (!reactions) return;
          if (pressOf(emoji, reactions) === "toggle") void react(messageIdHex, emoji);
          else showSheet({ type: "reactions", messageIdHex, emoji });
        }
      : undefined,
  };

  return {
    options,
    model,
    viewer,
    hidden: state.hidden,
    open,
    bubble,
    menu,
    openMenu: (target) => {
      if (chosen === null) setMenu(target);
    },
    closeMenu: () => setMenu(null),
    act,
    react: (messageIdHex, emoji) => void react(messageIdHex, emoji),
    sheet,
    showSheet,
    selected,
    selectedRows,
    toggleSelected: (messageIdHex) => {
      if (deletingSelected || isLocalRow(messageIdHex)) return;
      setChosen((before) => {
        if (before === null) return before;
        const next = new Set(before);
        if (!next.delete(messageIdHex)) next.add(messageIdHex);
        return next;
      });
    },
    endSelection: () => {
      if (!deletingSelected) setChosen(null);
    },
    canDeleteSelected,
    canCopySelected,
    canForwardSelected,
    deletingSelected,
    deleteSelected: () => void deleteSelected(),
    copySelected: () => {
      void copyToClipboard(combinedText(selectedRows.map(textOf)));
      setChosen(null);
    },
    forwardSelected: () => {
      if (deletingSelected || !canForwardSelected) return;
      showSheet({ type: "forward", rows: selectedRows });
      setChosen(null);
    },
    edit: editing.composer,
    editLast: () => {
      // Without the end of the conversation the last one here is not the latest.
      if (open.state.window?.hasMoreAfter) return;
      const last = [...shown].reverse().find(({ timeline }) => isBubble(timeline, t) && canEdit(timeline, viewer));
      if (last) editing.begin(last.timeline);
    },
    deleteFlow: (found) => {
      if (chosen !== null) return null;
      const { messageIdHex } = found;
      // The loaded row is newer than one that was looked up.
      const row = shown.find(({ timeline }) => timeline.messageIdHex === messageIdHex)?.timeline ?? found;
      // Where the menu offers Delete (availableActions).
      const { forMe, forEveryone } = model.capability(row);
      if (!forMe && !forEveryone) return null;
      return () => {
        setMenu(null);
        showSheet(isUnsent(row) ? { type: "failed", messageIdHex } : { type: "delete", messageIdHex, row });
      };
    },
    forwardMessage: (row) => {
      setMenu(null);
      showSheet({ type: "forward", rows: [row] });
    },
  };
}
