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
    // The web view loads nothing from the network, and Rust has no command for it yet (docs/media.md).
    remoteGif: () => Promise.reject(new Error("GIFs cannot be loaded yet")),
  };
}
