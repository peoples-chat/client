// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Conversation/LinkPreviewCard.swift (load once the row is on
// screen; the cached answer first), whitenoise-mac/whitenoise-mac/Views/LinkPreviewCard.swift and
// Features/Conversation/NostrEventPreviewStore.swift (the cached copy, then a refresh each time the card comes on screen;
// the author from what this device knows only; nothing of a blocked author)
// Loading what a message's cards show. Nothing is drawn until there is something to draw: a page without a preview, or one
// that fails to load, leaves the message as plain text.
import { type RefObject, useEffect, useState } from "react";
import type { Commands, LinkPreview, NostrEventCard } from "../../../backend/backend";
import { unwrap } from "../../../backend/call";
import { useBackend } from "../../../backend/context";
import { previewsWereOff } from "./settings";

/** Answers kept for the page: a card already seen draws at once when its message comes back. */
const pages = new WeakMap<Commands, Map<string, LinkPreview | null>>();
const events = new WeakMap<Commands, Map<string, NostrEventCard | null>>();

function kept<Value>(store: WeakMap<Commands, Map<string, Value>>, commands: Commands): Map<string, Value> {
  let map = store.get(commands);
  if (!map) {
    map = new Map();
    store.set(commands, map);
  }
  return map;
}

/** Whether the element is on screen. Without `IntersectionObserver` (tests) it always is. */
export function useOnScreen(ref: RefObject<Element | null>): boolean {
  const [visible, setVisible] = useState(typeof IntersectionObserver === "undefined");
  useEffect(() => {
    const element = ref.current;
    if (!element || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver((entries) => {
      const entry = entries.at(-1);
      if (entry) setVisible(entry.isIntersecting);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [ref]);
  return visible;
}

/** The preview of the first of `links` the back end may fetch, once `visible`. `undefined` while it is not known. */
export function useLinkPreview(links: string[], visible: boolean): LinkPreview | null | undefined {
  const { commands } = useBackend();
  const key = links.join("\n");
  const cache = kept(pages, commands);
  const [answer, setAnswer] = useState<{ key: string; preview: LinkPreview | null } | null>(null);
  const known = cache.get(key);
  useEffect(() => {
    if (!visible || key === "" || cache.has(key)) return;
    let current = true;
    void commands
      .linkPreview(key.split("\n"))
      .then((result) => {
        if (result.status !== "ok") return;
        const load = result.data;
        if (load.type === "off") previewsWereOff(commands);
        // A failure is not kept: the next time the message is on screen it is asked again.
        if (load.type === "loaded" || load.type === "nothing") {
          cache.set(key, load.type === "loaded" ? load.preview : null);
        }
        if (current) setAnswer({ key, preview: load.type === "loaded" ? load.preview : null });
      })
      .catch(() => {});
    return () => {
      current = false;
    };
  }, [commands, cache, key, visible]);
  if (known !== undefined) return known;
  return answer?.key === key ? answer.preview : undefined;
}

export interface NostrAuthor {
  name: string | null;
  pictureUrl: string | null;
}

/**
 * The card of `reference`, once `visible`: what this device keeps first, then a refresh while previews are on. `null`: no
 * card (missing, deleted, or not an event).
 */
export function useNostrEvent(
  scopeId: string,
  reference: string | null,
  visible: boolean,
  enabled: boolean,
): NostrEventCard | null {
  const { commands } = useBackend();
  const cache = kept(events, commands);
  const [card, setCard] = useState<{ reference: string; card: NostrEventCard | null } | null>(null);
  useEffect(() => {
    if (!visible || reference === null) return;
    let current = true;
    const take = (found: NostrEventCard | null) => {
      cache.set(reference, found);
      if (current) setCard({ reference, card: found });
    };
    void (async () => {
      const cached = await commands.cachedNostrEventPreviews(scopeId, [reference]).catch(() => null);
      if (cached?.status === "ok" && cached.data[0]) take(cached.data[0].card);
      // A failed refresh keeps the card: MDK keeps what it had.
      if (!enabled || !current) return;
      const resolved = await commands.resolveNostrEventPreview(scopeId, reference).catch(() => null);
      if (resolved?.status === "ok") take(resolved.data.card);
    })();
    return () => {
      current = false;
    };
  }, [commands, cache, scopeId, reference, visible, enabled]);
  if (reference === null) return null;
  if (card?.reference === reference) return card.card;
  return cache.get(reference) ?? null;
}

/** The author as this device knows them, without asking relays: that would tell them whose post was opened. */
export function useNostrAuthor(accountIdHex: string | null): NostrAuthor | null {
  const { commands } = useBackend();
  const [author, setAuthor] = useState<{ id: string; author: NostrAuthor } | null>(null);
  useEffect(() => {
    if (accountIdHex === null) return;
    let current = true;
    void unwrap(commands.cachedIdentities([accountIdHex]))
      .then(([identity]) => {
        if (current && identity) {
          setAuthor({ id: accountIdHex, author: { name: identity.resolvedName, pictureUrl: identity.pictureUrl } });
        }
      })
      .catch(() => {});
    return () => {
      current = false;
    };
  }, [commands, accountIdHex]);
  return author?.id === accountIdHex ? author.author : null;
}
