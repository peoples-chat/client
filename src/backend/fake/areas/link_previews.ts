// SPDX-License-Identifier: AGPL-3.0-only
// Link previews and Nostr event cards, as core/crates/domain/src/api/link_previews.rs answers: off until turned on, the first
// link that may be fetched, and pages and events from the tables below instead of the network.
import type {
  LinkPreview,
  LinkPreviewLoad,
  LinkPreviewSettings,
  NostrEventCard,
  NostrEventPreview,
} from "../../backend";
import { type FakeArea, type FakeContext, ok } from "../context";
import { fakePeople, webLink } from "../fixtures";
import { refused, scopedCommands } from "../scoped";

/** Where the fake's preview pictures are: the `avatar` scheme draws a landscape for them. */
export const fakePreviewPictureHost = "pictures.example";

/** Pages by address. A host with `fail` in it fails; any other address has nothing to show. */
export const fakeLinkPages: Record<string, Omit<LinkPreview, "link">> = {
  "https://news.example.com/2026/03/the-quiet-web": {
    host: "news.example.com",
    title: "The quiet web: why small chats are coming back",
    summary: "Group chats that nobody reads along with are having a moment. We asked why people are moving their talks there.",
    imageUrl: `https://${fakePreviewPictureHost}/quiet-web.jpg`,
  },
  "https://example.com/recipes/bread": {
    host: "example.com",
    title: "A simple loaf for beginners",
    summary: null,
    imageUrl: null,
  },
  "https://example.com/slow-picture": {
    host: "example.com",
    title: "A page whose picture is still on its way",
    summary: null,
    imageUrl: `https://${fakePreviewPictureHost}/slow.jpg`,
  },
  "https://www.example.org/broken-picture": {
    host: "example.org",
    title: "A page whose picture does not load",
    summary: "The card keeps its text when the picture fails.",
    imageUrl: `https://${fakePreviewPictureHost}/fail.jpg`,
  },
};

/** Somebody this device knows: the card names them. */
const author = fakePeople[2]?.accountIdHex ?? "";

/** Events by reference. Any other `note`, `nevent` or `naddr` is missing. */
export const fakeNostrEvents: Record<string, NostrEventCard> = {
  note1fakepqst0qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqsx0fgx: {
    authorIdHex: author,
    createdAt: 1_772_400_000,
    body: {
      type: "note",
      text: "Just shipped encrypted group chats over Nostr. Feedback welcome!\n\nnpub1abcde...wxyz",
    },
  },
  naddr1fakeartcle0qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqq7m4ay: {
    authorIdHex: author,
    createdAt: 1_772_000_000,
    body: {
      type: "article",
      title: "How Marmot brings MLS to Nostr",
      summary: "A walk through key packages, welcomes and commits, and what they mean for your groups.",
      imageUrl: `https://${fakePreviewPictureHost}/article.jpg`,
    },
  },
  nevent1fakeqther0qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqv9h3k: {
    authorIdHex: author,
    createdAt: 1_771_000_000,
    body: { type: "other" },
  },
};

/** What `image_url` in Rust lets through, as far as a fake needs: HTTPS at the usual port of a named host. */
function fetchable(raw: string): string | null {
  const text = raw.trim();
  if (text.length > 2048 || !URL.canParse(text)) return null;
  const url = new URL(text);
  const named = url.hostname !== "localhost" && !/^[\d.]+$|^\[/.test(url.hostname);
  return url.protocol === "https:" && url.username === "" && url.password === "" && url.port === "" && named
    ? url.href
    : null;
}

function reference(raw: string): string {
  const text = raw.trim();
  return text.toLowerCase().startsWith("nostr:") ? text.slice(6) : text;
}

function preview(raw: string, fetching: boolean): NostrEventPreview {
  const known = fakeNostrEvents[reference(raw).toLowerCase()];
  const supported = /^(note|nevent|naddr)1[02-9ac-hj-np-z]+$/i.test(reference(raw)) || /^[0-9a-f]{64}$/i.test(raw);
  if (!supported) return { reference: raw, state: "unsupported", card: null };
  return known && fetching ? { reference: raw, state: "present", card: known } : { reference: raw, state: "missing", card: null };
}

/** These commands' own errors are no `CommandError`. */
const answer = <Data>(data: Data) => ({ status: "ok" as const, data });

export const link_previews = ((context: FakeContext) => {
  const { inScope } = scopedCommands(context);
  let settings: LinkPreviewSettings = { enabled: false };
  /** What was fetched: the cache. */
  const fetched = new Set<string>();
  return {
    linkPreviewSettings: async () => settings,
    async setLinkPreviewsEnabled(enabled: boolean) {
      settings = { enabled };
      return answer(settings);
    },
    async linkPreview(links: string[]) {
      if (!settings.enabled) return answer<LinkPreviewLoad>({ type: "off" });
      const url = links.slice(0, 64).map(fetchable).find((found) => found !== null);
      if (!url) return answer<LinkPreviewLoad>({ type: "nothing" });
      if (new URL(url).hostname.includes("fail")) return answer<LinkPreviewLoad>({ type: "failed" });
      const page = fakeLinkPages[url];
      return answer<LinkPreviewLoad>(page ? { type: "loaded", preview: { link: webLink(url), ...page } } : { type: "nothing" });
    },
    async cachedNostrEventPreviews(scopeId: string, references: string[]) {
      return inScope<NostrEventPreview[]>(scopeId, false, () => {
        if (references.length > 16) return refused({ code: "InvalidPublicEventReferences", maxReferences: 16 });
        return ok(references.map((raw) => preview(raw, fetched.has(reference(raw).toLowerCase()))));
      });
    },
    async resolveNostrEventPreview(scopeId: string, raw: string) {
      return inScope<NostrEventPreview>(scopeId, true, () => {
        if (settings.enabled) fetched.add(reference(raw).toLowerCase());
        return ok(preview(raw, fetched.has(reference(raw).toLowerCase())));
      });
    },
  };
}) satisfies FakeArea;
