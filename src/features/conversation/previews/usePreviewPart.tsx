// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-mac/whitenoise-mac/Views/MessageMediaViews.swift (standardBubbleContent and the
// conditions of its cards: not deleted, previews on, some text) and whitenoise-ios/whitenoise-ios/Conversation/
// MessageBubble.swift (resolvedLinkPreviewURL: only in a bubble of text)
// The cards part of a conversation's bubbles.
import { type ReactNode, useCallback } from "react";
import type { TimelineMessageRecord } from "../../../backend/backend";
import { ChatThingPart, linkToThing, useWallBackend } from "../../wall/WallSection";
import { PreviewCards } from "./PreviewCards";
import { useLinkPreviewSettings } from "./settings";
import { previewLinks, previewReference } from "./targets";

/** Whether a message can have cards at all: text, and nothing deleted or sent as a file. */
export function mayPreview(row: TimelineMessageRecord): boolean {
  return !row.deleted && row.plaintext.trim() !== "" && row.media.length === 0;
}

export function usePreviewPart(scopeId: string | null, blocked: ReadonlySet<string>): (row: TimelineMessageRecord) => ReactNode {
  const { enabled } = useLinkPreviewSettings();
  const wall = useWallBackend();
  return useCallback(
    (row: TimelineMessageRecord) => {
      if (!enabled || scopeId === null || !mayPreview(row)) return null;
      const links = previewLinks(row.contentTokens);
      const reference = previewReference(row.contentTokens);
      if (links.length === 0 && reference === null) return null;
      // Not in the app yet, as `wall` is null there (docs/wall-plan.md).
      const thing = wall && linkToThing(links);
      const cards = <PreviewCards scopeId={scopeId} links={thing ? [] : links} reference={reference} enabled={enabled} blocked={blocked} />;
      if (!wall || !thing) return cards;
      return (
        <>
          <ChatThingPart scopeId={scopeId} link={thing} wall={wall} />
          {reference !== null && cards}
        </>
      );
    },
    [enabled, scopeId, blocked, wall],
  );
}
