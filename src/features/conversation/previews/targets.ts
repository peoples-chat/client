// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Conversation/LinkPreviewMetadata.swift (previewURL),
// whitenoise-mac/whitenoise-mac/Core/LinkPreview/LinkPreviewMetadata.swift (previewURL, texts),
// Core/LinkPreview/NostrEventPreview.swift (previewReference) and Core/MarkdownLinkPolicy.swift (eventReference,
// eventViewerURL)
// What a message may preview: its web links in reading order, of which the back end takes the first it may fetch, and the
// first `note`, `nevent` or `naddr` it names. Read from the parsed Markdown, so nothing in code is ever previewed, and
// neither is a picture's address.
import type { MarkdownBlock, MarkdownDocument, MarkdownInline } from "../../../backend/backend";
import { allowedLink } from "../messages/links";

/** As many as the back end reads. */
export const maxCandidates = 64;
const eventPrefixes = ["note1", "nevent1", "naddr1"];
/** Bech32's data letters: no `1`, `b`, `i` or `o`. */
const bech32Data = /^[02-9ac-hj-np-z]+$/;
/** The public viewer an event opens in: the app has no view of its own for a public note. */
const viewerBase = "https://njump.me/";

type Found = { link: string } | { reference: string };

function* inlines(list: readonly MarkdownInline[]): Generator<Found> {
  for (const inline of list) {
    switch (inline.type) {
      case "emph":
      case "strong":
      case "strikethrough":
        yield* inlines(inline.children);
        break;
      case "link": {
        const link = allowedLink(inline.dest, inline.classification);
        if (link !== null) yield link.toLowerCase().startsWith("nostr:") ? { reference: link } : { link };
        break;
      }
      case "autolink": {
        const { url, kind } = inline;
        if (kind === "email") break;
        const link = allowedLink(kind === "www" ? `https://${url}` : url, inline.classification);
        if (link !== null) yield { link };
        break;
      }
      case "nostrMention":
      case "nostrUri":
        yield { reference: inline.entity.bech32 };
        break;
      default:
        break;
    }
  }
}

function* blocks(list: readonly MarkdownBlock[]): Generator<Found> {
  for (const block of list) {
    switch (block.type) {
      case "paragraph":
      case "heading":
        yield* inlines(block.inlines);
        break;
      case "blockQuote":
        yield* blocks(block.blocks);
        break;
      case "listBlock":
        for (const item of block.items) yield* blocks(item.blocks);
        break;
      case "table":
        for (const cell of [...block.header, ...block.rows.flat()]) yield* inlines(cell.inlines);
        break;
      case "details":
        yield* inlines(block.summary);
        yield* blocks(block.body);
        break;
      default:
        break;
    }
  }
}

/** The web links of a message, in the order it shows them; at most 64. */
export function previewLinks(document: MarkdownDocument | null | undefined): string[] {
  const links: string[] = [];
  for (const found of blocks(document?.blocks ?? [])) {
    if ("link" in found && /^https?:/i.test(found.link)) links.push(found.link);
    if (links.length === maxCandidates) break;
  }
  return links;
}

/** The bare, lower-case `note`, `nevent` or `naddr` in a reference (with or without `nostr:`), or `null`. */
export function eventReference(raw: string): string | null {
  let text = raw.trim().toLowerCase();
  if (text.startsWith("nostr:")) text = text.slice("nostr:".length);
  const prefix = eventPrefixes.find((one) => text.startsWith(one));
  return prefix && bech32Data.test(text.slice(prefix.length)) ? text : null;
}

/** The first public event a message names. */
export function previewReference(document: MarkdownDocument | null | undefined): string | null {
  for (const found of blocks(document?.blocks ?? [])) {
    const reference = "reference" in found ? eventReference(found.reference) : null;
    if (reference) return reference;
  }
  return null;
}

/** Where an event opens: its page on njump.me. */
export function eventViewerUrl(reference: string): string | null {
  const bare = eventReference(reference);
  return bare && `${viewerBase}${bare}`;
}
