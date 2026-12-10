// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Conversation/MessageBubble.swift (MessageMediaTile: loadImageIfNeeded
// and when it loads, MessageMediaFullscreenImagePage.loadImageIfNeeded)
// One attachment for one place on the screen: what is kept here, what is downloaded by itself, and what a press asks for.
import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import {
  acquireAttachment,
  type AttachmentDemand,
  type AttachmentPlace,
  AttachmentReadError,
  type AttachmentSource,
  failureOffersRetry,
} from "../../backend/attachments";
import { useBackend } from "../../backend/context";
import { useBackendEvent } from "../../backend/hooks";

export interface AttachmentLoad {
  source: AttachmentSource | null;
  /** The one that is being waited for. */
  loading: AttachmentDemand | null;
  /** What the user asked for failed: a press tries again. */
  failed: boolean;
  /** It is here, and too large or not what it says. */
  unreadable: boolean;
  /** This device has no key for it: it was sent before the device joined, and no key came with the history. */
  noKey: boolean;
  /** It was not downloaded by itself. */
  waitsForTap: boolean;
  load: (demand: AttachmentDemand) => Promise<AttachmentSource | null>;
  /** The web view could not show what is at the address. */
  broke: () => void;
}

interface State {
  key: string;
  source: AttachmentSource | null;
  loading: AttachmentDemand | null;
  failed: boolean;
  unreadable: boolean;
  noKey: boolean;
  waitsForTap: boolean;
}

const none = (key: string): State => ({
  key,
  source: null,
  loading: null,
  failed: false,
  unreadable: false,
  noKey: false,
  waitsForTap: false,
});

/** What a load that did not bring the attachment shows. */
function afterFailure(error: unknown, demand: AttachmentDemand): Partial<State> {
  const code = error instanceof AttachmentReadError ? error.code : null;
  if (code === "noKey") return { noKey: true, failed: false, unreadable: false, waitsForTap: false };
  const tooLarge = code === "previewLimitExceeded" || code === "tooLarge";
  // A download that failed for the network offers a retry, also one that started by itself (#466).
  const failed = !tooLarge && (code === "failed" || failureOffersRetry(demand));
  return { noKey: false, unreadable: tooLarge, failed, waitsForTap: !tooLarge && !failed };
}

export interface AttachmentOptions {
  scopeId: string;
  groupIdHex: string;
  target: AttachmentPlace["target"] | null;
  mediaType: string;
  /** Changes when something else is in its place. */
  id: string;
  /** Whether it is on the screen. What is not is neither asked for nor waited for. */
  visible: boolean;
  byteLimit?: number | null;
}

export function useAttachment(options: AttachmentOptions): AttachmentLoad {
  const { scopeId, groupIdHex, target, id, visible } = options;
  const backend = useBackend();
  const [stored, setStored] = useState(none(id));
  // Something else's state is not this one's, not even for one frame.
  const state = stored.key === id ? stored : none(id);
  const update = useCallback(
    (change: Partial<State>) => setStored((before) => ({ ...(before.key === id ? before : none(id)), ...change })),
    [id],
  );

  const latest = useRef({ options, state });
  // In the commit, not after it: a press in the frame after a picture broke sees what is on the screen.
  useLayoutEffect(() => {
    latest.current = { options, state };
  });
  const request = useRef<AbortController | null>(null);
  const lastDemand = useRef<AttachmentDemand>("automatic");
  const stop = useCallback(() => {
    request.current?.abort();
    request.current = null;
  }, []);

  const load = useCallback(
    async (demand: AttachmentDemand): Promise<AttachmentSource | null> => {
      const { options: asked, state: now } = latest.current;
      if (!asked.target) return null;
      if (now.source && demand !== "retry") {
        lastDemand.current = demand;
        return now.source;
      }
      stop();
      const controller = new AbortController();
      request.current = controller;
      lastDemand.current = demand;
      update({ loading: demand, failed: false, unreadable: false, noKey: false, waitsForTap: false });
      try {
        const place = { scopeId: asked.scopeId, groupIdHex: asked.groupIdHex, target: asked.target };
        const source = await acquireAttachment(backend, place, asked.mediaType, demand, {
          previewByteLimit: asked.byteLimit ?? null,
          signal: controller.signal,
        });
        if (request.current !== controller) return null;
        update({ source, loading: null });
        return source;
      } catch (error) {
        if (request.current !== controller) return null;
        update({ loading: null, ...afterFailure(error, demand) });
        return null;
      } finally {
        if (request.current === controller) request.current = null;
      }
    },
    [backend, stop, update],
  );

  // What may be downloaded by itself can change, and a message that is sent gets its place.
  const [permission, setPermission] = useState(0);
  useBackendEvent("attachmentPermissionChanged", () => setPermission((count) => count + 1));
  const place = target && `${scopeId} ${groupIdHex} ${target.messageIdHex} ${target.sourceMessageIdHex} ${target.attachmentIndex}`;
  useEffect(() => {
    if (!visible || place === null) return;
    const { source, failed, unreadable, noKey } = latest.current.state;
    if (!source && !failed && !unreadable && !noKey && request.current === null) void load("automatic");
    return () => {
      // A press goes on although the row scrolled away; what loads by itself does not.
      if (lastDemand.current !== "automatic" || request.current === null) return;
      stop();
      update({ loading: null });
    };
  }, [visible, place, id, permission, load, stop, update]);
  useEffect(() => stop, [id, stop]);

  const broke = useCallback(() => {
    const failed = failureOffersRetry(lastDemand.current);
    update({ source: null, failed, waitsForTap: !failed });
  }, [update]);

  return { ...state, load, broke };
}

/** Whether an element is on the screen. */
export function useVisible(): [visible: boolean, ref: (element: Element | null) => void] {
  const [visible, setVisible] = useState(typeof IntersectionObserver === "undefined");
  const observer = useRef<IntersectionObserver | null>(null);
  const ref = useCallback((element: Element | null) => {
    observer.current?.disconnect();
    if (!element || typeof IntersectionObserver === "undefined") return;
    observer.current = new IntersectionObserver((entries) => setVisible(entries.at(-1)?.isIntersecting ?? false));
    observer.current.observe(element);
  }, []);
  return [visible, ref];
}

function subscribeShown(listener: () => void) {
  document.addEventListener("visibilitychange", listener);
  return () => document.removeEventListener("visibilitychange", listener);
}

/** Whether the app is in front. */
export const useAppShown = () => useSyncExternalStore(subscribeShown, () => document.visibilityState !== "hidden");

const motionQuery = "(prefers-reduced-motion: reduce)";

function subscribeMotion(listener: () => void) {
  const query = typeof matchMedia === "function" ? matchMedia(motionQuery) : null;
  query?.addEventListener("change", listener);
  return () => query?.removeEventListener("change", listener);
}

export const useReducedMotion = () =>
  useSyncExternalStore(subscribeMotion, () => typeof matchMedia === "function" && matchMedia(motionQuery).matches);
