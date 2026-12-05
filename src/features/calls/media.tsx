// SPDX-License-Identifier: AGPL-3.0-only
// What the media engine tells the call screens. The engine comes with #996 (docs/calls.md); until then the app has none,
// and the browser build's fake back end plays one (`fake.calling`, src/backend/fake/areas/calls.ts).
import { createContext, type ReactNode, useContext } from "react";

/** The connection of a call that is connecting is up, or could not be made. */
export interface CallMediaEvent {
  callId: string;
  status: "connected" | "failed";
}

export interface CallMedia {
  /** Hears the engine until the returned function is called. */
  listenMedia(handler: (event: CallMediaEvent) => void): () => void;
}

/** No engine: no call connects. */
export const noMedia: CallMedia = { listenMedia: () => () => {} };

/**
 * The engine a back end brings: the browser build's fake plays one (`calling`, src/backend/fake/areas/calls.ts); the app
 * has none until #996.
 */
export function callMediaOf(backend: object): CallMedia {
  const calling = (backend as { calling?: Partial<CallMedia> }).calling;
  return typeof calling?.listenMedia === "function" ? { listenMedia: calling.listenMedia.bind(calling) } : noMedia;
}

const CallMediaContext = createContext<CallMedia>(noMedia);

export function CallMediaProvider({ media, children }: { media: CallMedia; children: ReactNode }) {
  return <CallMediaContext value={media}>{children}</CallMediaContext>;
}

export const useCallMedia = (): CallMedia => useContext(CallMediaContext);
