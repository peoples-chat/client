// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Conversation/ConversationView.swift (the delete sheet of a message)
// and whitenoise-android/app/src/main/java/dev/ipf/whitenoise/android/ui/conversation/media/MediaViewerMessageActions.kt
// (Forward from the viewer: the whole message, in the forward sheet)
// Delete and Forward for the viewer opened from the media library, where no conversation is open: what they open stays
// after the viewer is closed.
import { type ReactNode, useState } from "react";
import type { TimelineMessageRecord } from "../../backend/backend";
import { unwrap } from "../../backend/call";
import type { ConversationState } from "../../backend/conversation";
import { useBackend } from "../../backend/context";
import { presentError, useT } from "../../i18n";
import { toasts } from "../../ui";
import { DeleteSheet } from "../conversation/actions/DeleteSheet";
import { type DeleteCapability, deleteCapability, isUnsent } from "../conversation/actions/rules";
import { availabilityOf } from "../conversation/composer/availability";
import { isScopeClosed } from "../conversation/composer/model";
import { ForwardSheet } from "../conversation/forward/ForwardSheet";

export interface LibraryPlace {
  scopeId: string;
  accountIdHex: string;
  groupIdHex: string;
  /** False in a chat of two. */
  group: boolean;
}

type Open =
  | { type: "delete"; row: TimelineMessageRecord; capability: DeleteCapability }
  | { type: "forward"; row: TimelineMessageRecord };

export interface LibraryActions {
  /**
   * What was deleted for the user here, since the library opened: the library leaves it out. The core leaves out what was
   * hidden before (conversation/withheld.rs).
   */
  hidden: ReadonlySet<string>;
  /** For the viewer, with the conversation's window it reads. */
  deleteFlow: (window: ConversationState | null) => (row: TimelineMessageRecord) => (() => void) | null;
  forward: (row: TimelineMessageRecord) => void;
  /** The delete sheet or the forward sheet. */
  layer: ReactNode;
}

export function useLibraryActions({ scopeId, accountIdHex, groupIdHex, group }: LibraryPlace): LibraryActions {
  const t = useT();
  const backend = useBackend();
  const [hidden, setHidden] = useState<ReadonlySet<string>>(() => new Set());
  const [open, setOpen] = useState<Open | null>(null);
  const close = () => setOpen(null);

  // As the conversation's menu decides it (deleteCapability), from the chat's state; a message that never went out is not
  // offered here, as only the composer can discard it.
  const deleteFlow = (window: ConversationState | null) => (row: TimelineMessageRecord) => {
    const viewer = {
      ownAccountIdHex: accountIdHex,
      group,
      isAdmin: window?.header.capabilities.isSelfAdmin ?? false,
      canSend: availabilityOf(window)?.canSend ?? false,
    };
    const capability = deleteCapability(row, viewer, hidden.has(row.messageIdHex));
    if (isUnsent(row) || !(capability.forMe || capability.forEveryone)) return null;
    return () => setOpen({ type: "delete", row, capability });
  };

  const failed = (error: unknown) => {
    if (!isScopeClosed(error)) toasts.error(presentError(t("messageActions.delete-failed"), error));
  };
  const forMe = async (id: string) => {
    setHidden((before) => new Set(before).add(id));
    try {
      await unwrap(backend.commands.hideMessage(scopeId, groupIdHex, id));
    } catch (error) {
      setHidden((before) => new Set([...before].filter((other) => other !== id)));
      failed(error);
    }
  };
  const forEveryone = async (id: string) => {
    try {
      await unwrap(backend.commands.deleteMessage(scopeId, groupIdHex, id));
    } catch (error) {
      failed(error);
    }
  };

  let layer: ReactNode = null;
  if (open?.type === "delete") {
    const id = open.row.messageIdHex;
    layer = (
      <DeleteSheet
        capability={open.capability}
        onForEveryone={() => void forEveryone(id)}
        onForMe={() => void forMe(id)}
        onClose={close}
      />
    );
  } else if (open?.type === "forward") {
    layer = <ForwardSheet scopeId={scopeId} groupIdHex={groupIdHex} rows={[open.row]} onClose={close} />;
  }

  return { hidden, deleteFlow, forward: (row) => setOpen({ type: "forward", row }), layer };
}
