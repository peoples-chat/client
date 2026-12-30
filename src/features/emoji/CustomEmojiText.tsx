// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Conversation/CustomEmojiViews.swift (inline custom emoji in a
// message's text) over CustomEmoji.swift
// A received text with custom emoji: each `:shortcode:` whose picture the message carries is drawn as that picture. Until
// the picture is here, and when it cannot be, the shortcode stays text. The core cuts the text (`textRuns`).
import type { TimelineMessageRecord } from "../../backend/backend";
import { slotOf } from "../media/rules";
import { useAttachment, useVisible } from "../media/useAttachment";

/** The places of the attachments the text draws as custom emoji. */
export function inlineEmojiIndices(row: TimelineMessageRecord): Set<number> {
  return new Set((row.textRuns ?? []).flatMap((run) => (run.type === "emoji" ? [run.attachment] : [])));
}

/** Null when the text has none: then it is drawn as any other. */
export function customEmojiText(row: TimelineMessageRecord, scopeId: string, groupIdHex: string) {
  if (!row.textRuns) return null;
  return (
    <p className="custom-emoji-text" data-testid="custom-emoji-text">
      {row.textRuns.map((run, index) =>
        run.type === "text" ? (
          run.text
        ) : (
          <InlineEmoji
            key={`${index}-${run.shortcode}`}
            row={row}
            index={run.attachment}
            shortcode={run.shortcode}
            scopeId={scopeId}
            groupIdHex={groupIdHex}
          />
        ),
      )}
    </p>
  );
}

function InlineEmoji({
  row,
  index,
  shortcode,
  scopeId,
  groupIdHex,
}: {
  row: TimelineMessageRecord;
  index: number;
  shortcode: string;
  scopeId: string;
  groupIdHex: string;
}) {
  const outcome = row.media[index];
  const slot = outcome ? slotOf(row, outcome) : null;
  const item = slot?.type === "item" ? slot.item : null;
  const [visible, ref] = useVisible();
  const { source, broke } = useAttachment({
    scopeId,
    groupIdHex,
    target: item?.target ?? null,
    mediaType: item?.reference.mediaType ?? "image/png",
    id: item?.id ?? `${row.messageIdHex}:${shortcode}`,
    visible,
  });
  const text = `:${shortcode}:`;
  if (!source) {
    return (
      <span ref={ref} data-testid="custom-emoji-pending">
        {text}
      </span>
    );
  }
  return <img ref={ref} className="custom-emoji" src={source.url} alt={text} title={text} onError={broke} data-testid="custom-emoji" />;
}
