// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Conversation/ConversationViewModel.swift (deleteMessageForMe, deleteMessageForEveryone, performReaction)
// What is done to the messages of an open conversation. The core shows an edit, a deletion for everyone and a reaction in
// the window from when they are asked for until MDK's rows have them, and takes them back when MDK refuses them
// (conversation/mutations/pending.rs); a message deleted for the user leaves the window when the core has hidden it.
import type { Backend, TimelineMessageRecord } from "../../../backend/backend";
import { hasCode, unwrap } from "../../../backend/call";
import type { ConversationState } from "../../../backend/conversation";
import { presentError, t } from "../../../i18n";
import { toasts } from "../../../ui";
import { isScopeClosed } from "../composer/model";
import { addRecentReaction } from "./quickReactions";
import { deleteCapability, type Viewer } from "./rules";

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

    /**
     * Reacts, or takes the reaction back. The core says which (`press`): taking back takes all own reactions, so where
     * others would go too it does nothing and answers "details", where they are listed. An emoji chosen in the picker
     * is added when the account did not react with it.
     */
    async toggleReaction(id: string, emoji: string): Promise<"done" | "refused" | "details"> {
      const shown = reactionsOf(id);
      if (!shown) return "refused";
      const item = shown.items.find((one) => one.emoji === emoji);
      if (item?.viewerReacted && item.press !== "removeAll") return "details";
      const add = !item?.viewerReacted;
      if (add && viewer().canSend) addRecentReaction(emoji);
      return (await perform(id, add ? emoji : null)) ? "done" : "refused";
    },
    removeOwnReactions: (id: string) => perform(id, null),
  };
}

export type ActionModel = ReturnType<typeof createActionModel>;
