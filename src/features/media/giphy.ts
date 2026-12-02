// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-mac/whitenoise-mac/Core/Giphy/RemoteGiphyMedia.swift, RemoteGIFLoadingPreference.swift and
// whitenoise-ios/whitenoise-ios/Conversation/GiphyRemoteMedia.swift (RemoteGIFLoadingStore)
// A GIF at GIPHY, which is sent as text: its address, and a line of credit. It is loaded only when the reader asks for it, since
// GIPHY learns of it.
import { deviceStorage } from "../../app/session";
import { graphemePrefix } from "../conversation/messages/sanitize";
import { singleLine } from "../chats/text";

const maxText = 2304;
const maxUrl = 2048;
const maxAttribution = 80;
const credit = "via GIPHY";
const attributed = "via GIPHY · ";

export interface RemoteGif {
  url: string;
  /** Who made it. */
  attribution: string | null;
}

function mediaUrl(raw: string): URL | null {
  if (raw.length > maxUrl || /\s/.test(raw)) return null;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  const plain = url.protocol === "https:" && url.username === "" && url.password === "" && !/^https:\/\/[^/?#]*:/i.test(raw);
  return plain && /^(media\d*|i)\.giphy\.com$/.test(url.hostname) ? url : null;
}

/** The GIF a message is, when its text is exactly one. */
export function remoteGif(text: string): RemoteGif | null {
  if (graphemePrefix(text, maxText).cut) return null;
  const [address = "", line, ...more] = text.split("\n");
  const url = mediaUrl(address);
  if (!url || line === undefined || more.length > 0 || !/\.(mp4|gif|webp)$/i.test(url.pathname)) return null;
  if (line === credit) return { url: url.href, attribution: null };
  if (!line.startsWith(attributed)) return null;
  const attribution = line.slice(attributed.length);
  // What would have to be changed to be safe is not shown as a credit.
  return singleLine(attribution, maxAttribution) === attribution ? { url: url.href, attribution } : null;
}

/** Looser: also text that lost its credit. Nobody typed the address, so it is not shown in place of a message. */
export function isRemoteGifText(text: string): boolean {
  const trimmed = text.trim();
  if (graphemePrefix(trimmed, maxText).cut) return false;
  return mediaUrl((trimmed.split("\n")[0] ?? "").trim()) !== null;
}

/** Films and WebP of old messages need GIPHY's search service to find the GIF, which needs a key. */
export const isPlayable = ({ url }: RemoteGif) => /\.gif$/i.test(new URL(url).pathname);

export const automaticKey = "media.automaticallyLoadRemoteGIFs";

type Storage = Pick<ReturnType<typeof deviceStorage>, "getItem">;

/** Off at first. */
export const loadsAutomatically = (storage: Storage = deviceStorage()) => storage.getItem(automaticKey) === "true";

/** The GIFs that were asked for since the app was started. Never stored: a press is for one GIF, now. */
export const requestedGifs = new Set<string>();
