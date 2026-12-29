// SPDX-License-Identifier: AGPL-3.0-only
// The real back end: the Rust side, through Tauri.
import { Channel, convertFileSrc } from "@tauri-apps/api/core";
import type { Backend, EventName, EventPayload, SubscriptionMessage } from "./backend";
import { commands, events } from "./bindings";

export function createTauriBackend(): Backend {
  return {
    commands,
    listen<Name extends EventName>(name: Name, handler: (payload: EventPayload<Name>) => void) {
      return events[name].listen((event) => handler(event.payload as EventPayload<Name>));
    },
    channel<T>(handler: (message: SubscriptionMessage<T>) => void) {
      return new Channel<SubscriptionMessage<T>>(handler).toJSON();
    },
    avatarUrl: (path) => convertFileSrc(path, "avatar"),
    stickerUrl: (scopeId, pictureId) => convertFileSrc(`${scopeId}/${pictureId}`, "sticker"),
    attachmentUrl: (scopeId, groupIdHex, { messageIdHex, sourceMessageIdHex, attachmentIndex }, reference, mediaType) =>
      convertFileSrc(
        [scopeId, groupIdHex, messageIdHex, sourceMessageIdHex, attachmentIndex, reference, mediaType].join("/"),
        "attachment",
      ),
    remoteGif,
  };
}

/**
 * The web view loads nothing from the network: the back end fetches the GIF from GIPHY (core/crates/domain/src/media/giphy.rs). What
 * may not be shown at all answers no bytes, which admission refuses; a failure of the network rejects, and may be retried.
 * The back end's fetch cannot be stopped; an abort only stops waiting for it.
 */
export async function remoteGif(url: string, signal: AbortSignal): Promise<Uint8Array<ArrayBuffer>> {
  const aborted = new Promise<never>((_, reject) => {
    const stop = () => reject(new DOMException("Aborted", "AbortError"));
    if (signal.aborted) stop();
    else signal.addEventListener("abort", stop, { once: true });
  });
  const answer = await Promise.race([commands.remoteGif(url), aborted]);
  if (answer.status !== "ok" || answer.data.type === "failed") throw new Error("The GIF could not be loaded");
  if (answer.data.type === "unavailable") return new Uint8Array(new ArrayBuffer(0));
  const text = atob(answer.data.data);
  const bytes = new Uint8Array(new ArrayBuffer(text.length));
  for (let at = 0; at < text.length; at += 1) bytes[at] = text.charCodeAt(at);
  return bytes;
}
