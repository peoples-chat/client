// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Conversation/TimelineStore.swift (the text of an optimistic
// row)
// The body of a text the core has not read yet: what was just sent or edited, and what the fake says.
import type { BodyRun, MessageBody } from "../../../backend/backend";
import { textRun } from "./sanitize";

/** A run of text with no look. */
export const plainRun = (text: string): BodyRun => ({
  text,
  bold: false,
  italic: false,
  strike: false,
  mono: false,
  shaded: false,
  imageLink: false,
  link: null,
  part: { type: "text" },
});

/**
 * A text as a bubble shows it before the core has read it: one paragraph, made safe, with at most one blank line at a
 * time. Nothing in it is a link.
 */
export function plainMessageBody(text: string): MessageBody {
  const safe = textRun(text)
    .replace(/\n{3,}/g, "\n\n")
    .replace(/^\n+/, "");
  const blocks: MessageBody["blocks"] = /\S/.test(safe) ? [{ type: "paragraph", runs: [plainRun(safe)] }] : [];
  return { blocks, truncated: false, parsed: blocks.length > 0, links: [], previewLinks: [], previewReference: null };
}
