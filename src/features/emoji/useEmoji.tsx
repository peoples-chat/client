// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Conversation/ConversationView.swift and ComposerBar.swift (where
// the emoji panel, the sticker picker and the reaction picker are opened, and what a pick does), and StickerViews.swift
// (StickerMessageContent)
// Emoji and stickers of an open conversation, for the screen. See docs/emoji.md.
import { type ReactNode, type RefObject, useEffect, useState } from "react";
import type { Sticker, TimelineMessageRecord } from "../../backend/backend";
import { presentError, useT } from "../../i18n";
import { useLayout } from "../../shell/layout";
import { IconButton, toasts } from "../../ui";
import type { ComposerHandle, ComposerSource } from "../conversation/composer/Composer";
import { isMine } from "../conversation/messages/rules";
import { ComposerTray, type TrayTab } from "./ComposerTray";
import { customEmojiText, inlineEmojiIndices } from "./CustomEmojiText";
import { EmojiPickerSheet } from "./EmojiPicker";
import "./emoji.css";
import { libraryOf } from "./library";
import { StickerMessage } from "./Pictures";
import { StickerPacksBrowser } from "./StickerPacks";
import { useBackend } from "../../backend/context";

export interface EmojiOptions {
  scopeId: string;
  accountIdHex: string;
  groupIdHex: string;
  composing: Pick<ComposerSource, "state" | "availability"> & { model: Pick<ComposerSource["model"], "setText" | "setReply" | "state"> };
  /** The composer the tray types into, at its caret. */
  composer: RefObject<ComposerHandle | null>;
}

export interface Emoji {
  /** For the composer's `trailing`: opens and closes the tray. */
  button: ReactNode;
  /** Under the composer while it is open. */
  tray: ReactNode;
  /** For `useActing`'s `emojiPicker`. */
  emojiPicker: (picker: { onPick: (emoji: string) => void; onClose: () => void }) => ReactNode;
  /** For the bubbles' `parts`. */
  sticker: (row: TimelineMessageRecord) => ReactNode;
  /** For the bubbles' `parts`: a text with custom emoji. Null for any other. */
  text: (row: TimelineMessageRecord) => ReactNode;
  /**
   * For the bubbles' `parts`, before the media's: nothing when every attachment is a custom emoji the text draws, so that
   * they are not shown twice. Null otherwise.
   */
  attachments: (row: TimelineMessageRecord) => ReactNode;
  /** The sticker packs. */
  layer: ReactNode;
}

export function useEmoji({ scopeId, accountIdHex, groupIdHex, composing, composer }: EmojiOptions): Emoji {
  const t = useT();
  const backend = useBackend();
  const [open, setOpen] = useState<TrayTab | null>(null);
  const [browsing, setBrowsing] = useState(false);
  const { availability, state, model } = composing;
  const canSend = availability?.canSend === true && !availability.inactive;
  // Another conversation starts with the tray closed.
  useEffect(() => () => setOpen(null), [scopeId, groupIdHex]);

  // On a computer it is a card over the messages: a press beside it, or Escape, puts it away.
  const { columns } = useLayout();
  const floats = open !== null && columns > 1;
  useEffect(() => {
    if (!floats) return;
    const pressed = ({ target }: PointerEvent) => {
      if (target instanceof Element && target.closest("#root") && !target.closest(".composer-area")) setOpen(null);
    };
    const key = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || !(event.target instanceof Element) || !event.target.closest(".composer-area")) return;
      event.preventDefault();
      event.stopPropagation();
      setOpen(null);
      composer.current?.focus();
    };
    document.addEventListener("pointerdown", pressed, true);
    document.addEventListener("keydown", key, true);
    return () => {
      document.removeEventListener("pointerdown", pressed, true);
      document.removeEventListener("keydown", key, true);
    };
  }, [floats, composer]);

  const sendSticker = async (sticker: Sticker) => {
    setOpen(null);
    const { packCoordinate, shortcode, plaintextSha256 } = sticker;
    try {
      await libraryOf(backend, scopeId).sendSticker(groupIdHex, { packCoordinate, shortcode, plaintextSha256 }, state.replyTo);
      if (state.replyTo !== null) model.setReply(null);
    } catch (error) {
      toasts.error(presentError(t("emoji.send-failed"), error));
    }
  };

  return {
    button: availability && !availability.inactive && (
      <IconButton
        icon="smile"
        label={open ? t("emoji.close-tray") : t("emoji.open-tray")}
        expanded={open !== null}
        data-testid="emoji-button"
        onClick={() => setOpen((was) => (was ? null : "emoji"))}
      />
    ),
    tray: open && availability && !availability.inactive && (
      <ComposerTray
        key={open}
        scopeId={scopeId}
        initialTab={open}
        canSendStickers={canSend}
        // The composer knows its caret and its text as they are when the key is pressed: this hook follows neither.
        onEmoji={(emoji) => composer.current?.insertAtCaret(emoji)}
        onDeleteBackward={() => composer.current?.deleteBackward()}
        onSticker={(sticker) => void sendSticker(sticker)}
        onBrowsePacks={() => setBrowsing(true)}
      />
    ),
    emojiPicker: ({ onPick, onClose }) => <EmojiPickerSheet scopeId={scopeId} onPick={onPick} onClose={onClose} />,
    sticker: (row) =>
      row.sticker && <StickerMessage key={row.messageIdHex} scopeId={scopeId} sticker={row.sticker} mine={isMine(row, accountIdHex)} />,
    text: (row) => customEmojiText(row, scopeId, groupIdHex),
    attachments: (row) => (row.media.length > 0 && inlineEmojiIndices(row).size === row.media.length ? <></> : null),
    layer: browsing && <StickerPacksBrowser scopeId={scopeId} onClose={() => setBrowsing(false)} />,
  };
}
