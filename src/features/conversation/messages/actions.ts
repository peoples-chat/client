// SPDX-License-Identifier: AGPL-3.0-only
// What pressing things in a message leads to.
import { useMemo } from "react";
import { useApp } from "../../../app/context";
import { openExternal } from "../../../backend/external";
import { t } from "../../../i18n";
import { toasts } from "../../../ui";

export interface MessageActions {
  openProfile(npub: string): void;
  openChat(groupIdHex: string): void;
  /** Only after the user was told where the link leads. */
  openExternal(url: string): void;
  /** Sending again or discarding a message that failed. Without it, it only says that it failed. */
  showFailed?(messageIdHex: string): void;
  /** Without it, "Edited" is no button. */
  showEdits?(messageIdHex: string): void;
  /** Without it, the reactions are no button. */
  showReactions?(messageIdHex: string, emoji?: string): void;
  /** Without it, a press on a reaction shows who reacted. */
  toggleReaction?(messageIdHex: string, emoji: string): void;
}

/** Outside the app, or the user is told that it could not be. */
export async function openInBrowser(url: string): Promise<void> {
  if (!(await openExternal(url))) toasts.error({ title: t("messages.link-failed") });
}

/** The app's own ways to a person and a chat. */
export function useMessageActions(
  more: Pick<MessageActions, "showFailed" | "showEdits" | "showReactions" | "toggleReaction"> = {},
): MessageActions {
  const { navigation, presentChat } = useApp();
  const { showFailed, showEdits, showReactions, toggleReaction } = more;
  return useMemo(
    () => ({
      openProfile: navigation.presentProfile,
      openChat: (groupIdHex) => presentChat({ groupIdHex }),
      openExternal: (url) => void openInBrowser(url),
      showFailed,
      showEdits,
      showReactions,
      toggleReaction,
    }),
    [navigation, presentChat, showFailed, showEdits, showReactions, toggleReaction],
  );
}

export async function copyText(text: string) {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    // The web view can refuse; then nothing was copied and nothing is confirmed.
    return;
  }
  toasts.success({ title: t("ui.copied") });
}
