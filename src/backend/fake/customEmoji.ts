// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Conversation/CustomEmoji.swift (CustomEmojiShortcode,
// CustomEmojiTag, CustomEmojiText.matches and tokens, CustomEmojiResolver.candidates)
// What core/crates/domain/src/conversation/custom_emoji.rs says of a message's custom emoji (NIP-30). The page read the
// tags itself before the core said it (docs/core-split, P4.9).
import type { MediaAttachmentOutcome, MessageTag, TextRun } from "../backend";

const shortcodeLimit = 64;
/** As long as an address of a picture may be. */
const urlLimit = 2048;

const shortcodeCharacter = /^[0-9A-Za-z_-]$/;
const isShortcode = (raw: string) => raw.length >= 1 && raw.length <= shortcodeLimit && /^[0-9A-Za-z_-]+$/.test(raw);

interface CustomEmojiTag {
  shortcode: string;
  url: string;
}

/** `["emoji", shortcode, url]` and perhaps a set's address. Anything else is not one. */
function emojiTag({ values }: MessageTag): CustomEmojiTag | null {
  if (values.length < 3 || values.length > 4 || values[0] !== "emoji") return null;
  const [, shortcode = "", url = ""] = values;
  if (!isShortcode(shortcode) || url === "" || url.length > urlLimit || url.trim() !== url) return null;
  return { shortcode, url };
}

/** The tags that are good, in order. The first for a shortcode counts, even when it names no attachment. */
function emojiTags(tags: readonly MessageTag[]): CustomEmojiTag[] {
  const seen = new Set<string>();
  return tags.flatMap((tag) => {
    const parsed = emojiTag(tag);
    if (!parsed || seen.has(parsed.shortcode)) return [];
    seen.add(parsed.shortcode);
    return [parsed];
  });
}

/** Shortcode to the place among the message's attachments of the picture its tag names. Others stay text. */
export function resolveEmoji(tags: readonly MessageTag[], media: readonly MediaAttachmentOutcome[]): Map<string, number> {
  const result = new Map<string, number>();
  if (media.length === 0) return result;
  for (const { shortcode, url } of emojiTags(tags)) {
    const index = media.findIndex(
      (outcome) =>
        outcome.type !== "rejected" &&
        outcome.reference.mediaType.toLowerCase().startsWith("image/") &&
        outcome.reference.locators.some(({ value }) => value === url),
    );
    if (index !== -1) result.set(shortcode, index);
  }
  return result;
}

/**
 * The text cut at each `:shortcode:` that has a picture, from left to right; null when it has none. One that has no picture
 * does not use up its last colon, so `:a:b:` still finds `:b:`.
 */
export function textRuns(text: string, pictures: ReadonlyMap<string, number>): TextRun[] | null {
  if (pictures.size === 0 || !text.includes(":")) return null;
  const characters = [...text];
  const runs: TextRun[] = [];
  let cursor = 0;
  let index = 0;
  while (index < characters.length) {
    if (characters[index] !== ":") {
      index += 1;
      continue;
    }
    let end = index + 1;
    while (end < characters.length && end - index - 1 <= shortcodeLimit && shortcodeCharacter.test(characters[end] ?? "")) end += 1;
    const name = characters.slice(index + 1, end).join("");
    const attachment = pictures.get(name);
    if (end < characters.length && characters[end] === ":" && attachment !== undefined) {
      if (index > cursor) runs.push({ type: "text", text: characters.slice(cursor, index).join("") });
      runs.push({ type: "emoji", shortcode: name, attachment });
      cursor = end + 1;
      index = end + 1;
    } else {
      index += 1;
    }
  }
  if (runs.length === 0) return null;
  if (cursor < characters.length) runs.push({ type: "text", text: characters.slice(cursor).join("") });
  return runs;
}
