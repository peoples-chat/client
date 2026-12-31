// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Conversation/ConversationViewModel.swift (editMessage,
// deleteMessageForMe, deleteMessageForEveryone, performReaction)
// What is done to the messages of an open conversation. The core shows an edit, a deletion for everyone and a reaction in
// the window from when they are asked for until MDK's rows have them, and takes them back when MDK refuses them
// (conversation/mutations/pending.rs); a message deleted for the user leaves the window when the core has hidden it.
import type { Backend, TimelineMessageRecord } from "../../../backend/backend";
import { hasCode, unwrap } from "../../../backend/call";
import type { ConversationState } from "../../../backend/conversation";
import { presentError, t } from "../../../i18n";
import { toasts } from "../../../ui";
import { isScopeClosed, newToken } from "../composer/model";
import { addRecentReaction } from "./quickReactions";
import { canRemoveAlone, ownEmojis } from "./reactions";
import { canEdit, deleteCapability, editedText, pendingEditToken, type Viewer } from "./rules";

export interface ActionState {
  /** Deleted for the user since the chat opened: what the media viewer read before still has them. */
  hidden: ReadonlySet<string>;
}

export interface ActionPlace {
  backend: Backend;
  scopeId: string;
  groupIdHex: string;
  /** The core's window as it is now. */
  window: () => ConversationState | null;
  viewer: () => Viewer;
}

export function createActionModel({ backend, scopeId, groupIdHex, window, viewer }: ActionPlace) {
  const { commands } = backend;
  let state: ActionState = { hidden: new Set() };
  const listeners = new Set<() => void>();

  function set(change: Partial<ActionState>) {
    state = { ...state, ...change };
    for (const listener of [...listeners]) listener();
  }

  /** The core's row: what a screen still shows may be older, or not true. */
  const messageOf = (id: string) => window()?.messages.find(({ timeline }) => timeline.messageIdHex === id);
  const rowOf = (id: string) => messageOf(id)?.timeline;
  const lookedUp = (id: string, found: TimelineMessageRecord | undefined) => (found?.messageIdHex === id ? found : undefined);

  const capability = (row: TimelineMessageRecord) => deleteCapability(row, viewer(), state.hidden.has(row.messageIdHex));
  const reactionsOf = (id: string) => messageOf(id)?.references.reactions;

  /** Whatever failed, it is not said to a user who left the account. */
  function failed(title: string, error: unknown) {
    if (!isScopeClosed(error)) toasts.error(presentError(title, error));
  }

  /**
   * Adds a reaction, or takes all own ones of the message back. Answers whether it was done: not when one on its way
   * overlaps it, which the core decides.
   */
  async function perform(id: string, add: string | null): Promise<boolean> {
    if (!viewer().canSend || !reactionsOf(id) || messageOf(id)?.timeline.deleted) return false;
    try {
      const sent = await unwrap(
        add === null
          ? commands.unreactFromMessage(scopeId, groupIdHex, id)
          : commands.reactToMessage(scopeId, groupIdHex, id, add),
      );
      return sent !== null;
    } catch (error) {
      // This device knew none to take back: the core shows those MDK says there are.
      if (add === null && hasCode(error, "ReactionNotFound")) return true;
      failed(t("messageActions.reaction-failed"), error);
      return false;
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

    capability,
    reactionsOf,

    /**
     * Here only: nothing is published. The core leaves it out of the window, the search and the gallery from then on.
     * `found`: the row, looked up, of a message that is not loaded.
     */
    async deleteForMe(id: string, found?: TimelineMessageRecord): Promise<boolean> {
      const row = rowOf(id) ?? lookedUp(id, found);
      if (!row || !capability(row).forMe) return false;
      set({ hidden: new Set(state.hidden).add(id) });
      try {
        await unwrap(commands.hideMessage(scopeId, groupIdHex, id));
        return true;
      } catch (error) {
        set({ hidden: new Set([...state.hidden].filter((other) => other !== id)) });
        failed(t("messageActions.delete-failed"), error);
        return false;
      }
    },

    async deleteForEveryone(id: string, found?: TimelineMessageRecord): Promise<boolean> {
      const row = rowOf(id) ?? lookedUp(id, found);
      if (!row || !capability(row).forEveryone) return false;
      try {
        await unwrap(commands.deleteMessage(scopeId, groupIdHex, id));
        return true;
      } catch (error) {
        failed(t("messageActions.delete-failed"), error);
        return false;
      }
    },

    /** Answers whether the message has this text now. */
    async edit(id: string, text: string): Promise<boolean> {
      const row = rowOf(id);
      const outgoing = editedText(text);
      if (!row || outgoing === null || row.deleted || !canEdit(row, viewer())) return false;
      if (outgoing === row.plaintext) return true;
      const token = pendingEditToken(row);
      try {
        if (token === null) await unwrap(commands.editMessage(scopeId, groupIdHex, id, outgoing));
        else await unwrap(commands.editLocalMessageWithClientToken(scopeId, groupIdHex, token, outgoing, [], newToken()));
        return true;
      } catch (error) {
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
      return (await perform(id, mine ? null : emoji)) ? "done" : "refused";
    },
    removeOwnReactions: (id: string) => perform(id, null),
  };
}

export type ActionModel = ReturnType<typeof createActionModel>;
