// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Conversation/EmojiPicker.swift (ComposerEmojiPanel) and
// StickerViews.swift (StickerPickerSheet). The design puts both in one tray under the composer, with a tab each.
// Emoji go into the text where the caret is; a sticker is sent at once.
import { useState } from "react";
import type { Sticker } from "../../backend/backend";
import { useT } from "../../i18n";
import { useLayout } from "../../shell/layout";
import { classes } from "../../ui";
import { EmojiPicker } from "./EmojiPicker";
import { StickerPicker } from "./StickerPacks";

export type TrayTab = "emoji" | "stickers";

export function ComposerTray({
  scopeId,
  initialTab = "emoji",
  canSendStickers,
  onEmoji,
  onDeleteBackward,
  onSticker,
  onBrowsePacks,
}: {
  scopeId: string;
  /** The tab it opens on: the stickers when the menu of attachments asked for them. */
  initialTab?: TrayTab;
  /** False while nothing can be sent: the stickers tab is not offered. */
  canSendStickers: boolean;
  onEmoji: (emoji: string) => void;
  onDeleteBackward: () => void;
  onSticker: (sticker: Sticker) => void;
  onBrowsePacks: () => void;
}) {
  const t = useT();
  const { columns } = useLayout();
  const [tab, setTab] = useState<TrayTab>(initialTab);
  const shown = canSendStickers ? tab : "emoji";
  const tabs: { id: TrayTab; label: string }[] = [
    { id: "emoji", label: t("emoji.emoji") },
    ...(canSendStickers ? [{ id: "stickers" as const, label: t("emoji.stickers") }] : []),
  ];
  return (
    <section className="composer-tray" aria-label={t("emoji.tray")} data-testid="composer-tray">
      {/* The design's pressed buttons (m-stickers), not a tablist: each is one Tab stop and Space or Return switches. */}
      <div className="tray-tabs" role="group" aria-label={t("emoji.tray")}>
        {tabs.map(({ id, label }) => (
          <button
            key={id}
            type="button"
            aria-pressed={shown === id}
            className={classes("tray-tab", shown === id && "tray-tab-on")}
            data-testid={`tray-tab-${id}`}
            onClick={() => setTab(id)}
          >
            {label}
          </button>
        ))}
      </div>
      <div className="tray-body" role="group" aria-label={shown === "emoji" ? t("emoji.emoji") : t("emoji.stickers")} data-testid="tray-body">
        {shown === "emoji" ? (
          <EmojiPicker showsSearch={columns > 1} onPick={onEmoji} onDeleteBackward={onDeleteBackward} />
        ) : (
          <StickerPicker scopeId={scopeId} onSend={onSticker} onBrowse={onBrowsePacks} />
        )}
      </div>
    </section>
  );
}
