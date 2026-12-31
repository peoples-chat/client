// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Conversation/ConversationViewModel.swift (editMessage,
// deleteMessageForMe, deleteMessageForEveryone, performReaction)
// What is done to the messages of an open conversation. It shows at once, and is taken back when MDK refuses it.
import type { Backend, ConversationMessage, MessageBody, TimelineMessageRecord } from "../../../backend/backend";
import { hasCode, unwrap } from "../../../backend/call";
import type { ConversationState } from "../../../backend/conversation";
import { presentError, t } from "../../../i18n";
import { toasts } from "../../../ui";
import { isScopeClosed, newToken } from "../composer/model";
import { addRecentReaction } from "./quickReactions";
import { canRemoveAlone, isEmptyChange, noChange, ownEmojis, type ReactionChange, unconfirmed, withChange } from "./reactions";
import { canEdit, deleteCapability, editedText, pendingEditToken, type Viewer } from "./rules";

export interface PendingEdit {
  text: string;
  body: MessageBody;
  /** The latest edit MDK's row had then. */
  after: string | null;
}

export interface ActionState {
  /** Deleted for the user only, until the window leaves them out: the core keeps them (conversation/hidden.rs). */
  hidden: ReadonlySet<string>;
  /** Being deleted for everyone. */
  deleting: ReadonlySet<string>;
  edits: ReadonlyMap<string, PendingEdit>;
  reactions: ReadonlyMap<string, ReactionChange>;
}

export interface ActionPlace {
  backend: Backend;
  scopeId: string;
  groupIdHex: string;
  ownAccountIdHex: string;
  /** MDK's window as it is now. */
  window: () => ConversationState | null;
  viewer: () => Viewer;
}

type Pending = { type: "add"; emoji: string } | { type: "removeAll" };

export function createActionModel({ backend, scopeId, groupIdHex, ownAccountIdHex, window, viewer }: ActionPlace) {
  const { commands } = backend;
  let state: ActionState = {
    hidden: new Set(),
    deleting: new Set(),
    edits: new Map(),
    reactions: new Map(),
  };
  const listeners = new Set<() => void>();
  /** Reactions on their way, by message. */
  const onTheirWay = new Map<string, Pending[]>();

  function set(change: Partial<ActionState>) {
    state = { ...state, ...change };
    for (const listener of [...listeners]) listener();
  }

  /** MDK's row: what a screen still shows may be older, or not true. */
  const messageOf = (id: string) => window()?.messages.find(({ timeline }) => timeline.messageIdHex === id);
  const rowOf = (id: string) => messageOf(id)?.timeline;
  const lookedUp = (id: string, found: TimelineMessageRecord | undefined) => (found?.messageIdHex === id ? found : undefined);
  const isGone = (row: TimelineMessageRecord) => state.hidden.has(row.messageIdHex) || state.deleting.has(row.messageIdHex);

  const capability = (row: TimelineMessageRecord) => deleteCapability(row, viewer(), isGone(row));

  const without = <Value>(all: ReadonlySet<Value>, value: Value) => new Set([...all].filter((other) => other !== value));
  const setDeleting = (id: string, deleting: boolean) =>
    set({ deleting: deleting ? new Set(state.deleting).add(id) : without(state.deleting, id) });

  function setEdit(id: string, edit: PendingEdit | null) {
    const edits = new Map(state.edits);
    if (edit) edits.set(id, edit);
    else edits.delete(id);
    set({ edits });
  }

  function setReactions(id: string, change: ReactionChange) {
    const reactions = new Map(state.reactions);
    if (isEmptyChange(change)) reactions.delete(id);
    else reactions.set(id, change);
    set({ reactions });
  }

  const changeOf = (id: string) => state.reactions.get(id) ?? noChange;

  function reactionsOf(id: string) {
    const message = messageOf(id);
    return message && withChange(message.references.reactions, state.reactions.get(id), ownAccountIdHex);
  }

  /** Whatever failed, it is not said to a user who left the account. */
  function failed(title: string, error: unknown) {
    if (!isScopeClosed(error)) toasts.error(presentError(title, error));
  }

  /** This device knew no reaction to take back. MDK says which there are. */
  async function reconcile(id: string) {
    try {
      const read = await unwrap(commands.messageReactions(scopeId, groupIdHex, id));
      const mine = new Set(read.filter(({ sender }) => sender === ownAccountIdHex).map(({ emoji }) => emoji));
      const { added, removed } = changeOf(id);
      setReactions(id, { added, removed: new Set([...removed].filter((emoji) => !mine.has(emoji))) });
    } catch {
      // The window says it when it changes.
    }
  }

  /**
   * Additions may overlap. Taking back takes all own reactions of the message, so nothing overlaps that. Answers whether it
   * was done.
   */
  async function perform(id: string, operation: Pending): Promise<boolean> {
    const running = onTheirWay.get(id) ?? [];
    const shown = reactionsOf(id);
    const overlaps =
      running.some(({ type }) => type === "removeAll") ||
      (operation.type === "removeAll" && running.length > 0) ||
      (operation.type === "add" && running.some((other) => other.type === "add" && other.emoji === operation.emoji));
    if (!viewer().canSend || !shown || overlaps || messageOf(id)?.timeline.deleted) return false;

    const before = changeOf(id);
    const touched = operation.type === "add" ? [operation.emoji] : ownEmojis(shown);
    const changed: ReactionChange =
      operation.type === "add"
        ? { added: new Set(before.added).add(operation.emoji), removed: without(before.removed, operation.emoji) }
        : { added: new Set(), removed: new Set([...before.removed, ...touched]) };
    onTheirWay.set(id, [...running, operation]);
    setReactions(id, changed);
    try {
      await unwrap(
        operation.type === "add"
          ? commands.reactToMessage(scopeId, groupIdHex, id, operation.emoji)
          : commands.unreactFromMessage(scopeId, groupIdHex, id),
      );
      return true;
    } catch (error) {
      if (operation.type === "removeAll" && hasCode(error, "ReactionNotFound")) {
        await reconcile(id);
        return true;
      }
      // Only what this one changed: others may have come since.
      const now = changeOf(id);
      const back = (of: ReadonlySet<string>, as: ReadonlySet<string>) => {
        const restored = new Set(of);
        for (const emoji of touched) {
          if (as.has(emoji)) restored.add(emoji);
          else restored.delete(emoji);
        }
        return restored;
      };
      setReactions(id, { added: back(now.added, before.added), removed: back(now.removed, before.removed) });
      failed(t("messageActions.reaction-failed"), error);
      return false;
    } finally {
      const left = (onTheirWay.get(id) ?? []).filter((other) => other !== operation);
      if (left.length > 0) onTheirWay.set(id, left);
      else onTheirWay.delete(id);
    }
  }

  return {
    state: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },

    /** MDK's rows: what they show by now needs nothing of its own any more. */
    observe(messages: readonly ConversationMessage[]) {
      const change: Partial<ActionState> = {};
      for (const { timeline, references } of messages) {
        const id = timeline.messageIdHex;
        if (timeline.deleted && state.deleting.has(id)) change.deleting = without(change.deleting ?? state.deleting, id);
        const edit = state.edits.get(id);
        const latest = timeline.edit?.latestEditMessageIdHex ?? null;
        if (edit && (latest !== edit.after || timeline.plaintext === edit.text)) {
          const edits = new Map(change.edits ?? state.edits);
          edits.delete(id);
          change.edits = edits;
        }
        const reactions = state.reactions.get(id);
        if (!reactions) continue;
        const left = unconfirmed(reactions, references.reactions);
        if (left.added.size === reactions.added.size && left.removed.size === reactions.removed.size) continue;
        const all = new Map(change.reactions ?? state.reactions);
        if (isEmptyChange(left)) all.delete(id);
        else all.set(id, left);
        change.reactions = all;
      }
      if (Object.keys(change).length > 0) set(change);
    },

    capability,
    reactionsOf,

    /**
     * Here only: nothing is published. It goes at once, and the core leaves it out of the window, the search and the
     * gallery from then on. `found`: the row, looked up, of a message that is not loaded.
     */
    async deleteForMe(id: string, found?: TimelineMessageRecord): Promise<boolean> {
      const row = rowOf(id) ?? lookedUp(id, found);
      if (!row || !capability(row).forMe) return false;
      set({ hidden: new Set(state.hidden).add(id) });
      try {
        await unwrap(commands.hideMessage(scopeId, groupIdHex, id));
        return true;
      } catch (error) {
        set({ hidden: without(state.hidden, id) });
        failed(t("messageActions.delete-failed"), error);
        return false;
      }
    },

    async deleteForEveryone(id: string, found?: TimelineMessageRecord): Promise<boolean> {
      const row = rowOf(id) ?? lookedUp(id, found);
      if (!row || !capability(row).forEveryone) return false;
      setDeleting(id, true);
      try {
        await unwrap(commands.deleteMessage(scopeId, groupIdHex, id));
        return true;
      } catch (error) {
        setDeleting(id, false);
        failed(t("messageActions.delete-failed"), error);
        return false;
      }
    },

    /** Answers whether the message has this text now. `body` shows it until MDK's row does. */
    async edit(id: string, text: string, body: MessageBody): Promise<boolean> {
      const row = rowOf(id);
      const outgoing = editedText(text);
      if (!row || outgoing === null || state.deleting.has(id) || !canEdit(row, viewer())) return false;
      if (outgoing === row.plaintext) return true;
      setEdit(id, { text: outgoing, body, after: row.edit?.latestEditMessageIdHex ?? null });
      const token = pendingEditToken(row);
      try {
        if (token === null) await unwrap(commands.editMessage(scopeId, groupIdHex, id, outgoing));
        else await unwrap(commands.editLocalMessageWithClientToken(scopeId, groupIdHex, token, outgoing, [], newToken()));
        return true;
      } catch (error) {
        setEdit(id, null);
        failed(t("composer.send-failed"), error);
        return false;
      }
    },

    /**
     * Reacts, or takes the reaction back. Taking back would take others too: then it does nothing and answers "details",
     * where they are listed.
     */
    async toggleReaction(id: string, emoji: string): Promise<"done" | "refused" | "details"> {
      const shown = reactionsOf(id);
      if (!shown) return "refused";
      const mine = ownEmojis(shown).includes(emoji);
      if (mine && !canRemoveAlone(emoji, shown)) return "details";
      if (!mine && viewer().canSend) addRecentReaction(emoji);
      return (await perform(id, mine ? { type: "removeAll" } : { type: "add", emoji })) ? "done" : "refused";
    },
    removeOwnReactions: (id: string) => perform(id, { type: "removeAll" }),
  };
}

export type ActionModel = ReturnType<typeof createActionModel>;

/** The window with what was done and is on its way. A message that did not change is the same object. */
export function withActions(window: ConversationState, state: ActionState, own: string): ConversationState {
  const { hidden, deleting, edits, reactions } = state;
  if (hidden.size + deleting.size + edits.size + reactions.size === 0) return window;
  const messages = window.messages.flatMap((message): ConversationMessage[] => {
    const { timeline, references } = message;
    const id = timeline.messageIdHex;
    if (hidden.has(id)) return [];
    const edit = edits.get(id);
    const change = reactions.get(id);
    const isDeleting = deleting.has(id) && !timeline.deleted;
    if (!edit && !change && !isDeleting) return [message];
    return [
      {
        timeline: {
          ...timeline,
          ...(edit && {
            plaintext: edit.text,
            body: edit.body,
            // It says "Edited", and has no history yet.
            edit: timeline.edit ?? { editCount: 0, latestEditMessageIdHex: "", editedAt: 0 },
          }),
          // Who deleted it is for MDK to say.
          ...(isDeleting && { deleted: true, deletionSource: "unknown" as const }),
        },
        references: change ? { ...references, reactions: withChange(references.reactions, change, own) } : references,
        radio: message.radio,
        call: message.call ?? null,
        replies: message.replies,
        threaded: message.threaded,
        outgoing: message.outgoing,
      },
    ];
  });
  return { ...window, messages };
}
