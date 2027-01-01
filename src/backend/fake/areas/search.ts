// SPDX-License-Identifier: AGPL-3.0-only
// The rules are those of core/crates/domain/src/conversation/search/ and api/search.rs, after whitenoise-mac/whitenoise-mac/
// Core/WorkspaceState+GlobalMessageSearch.swift: the words of a query, every word in order, chat messages that stand, the
// newest 50 of the chats of the list and the archived ones, the senders' names and the snippets. The links of a chat are
// those of search/links.rs, after whitenoise-ios/whitenoise-ios/Group/SharedMediaLibraryPresentation.swift. The gallery is
// media/read/gallery.rs's, after whitenoise-ios/whitenoise-ios/Conversation/TranscriptAttachmentHistory.swift.
import type {
  AttachmentEntry,
  ConversationSearch,
  MediaGalleryRead,
  MessageSearch,
  MessageSearchResult,
  PresentedChatRow,
  SharedLink,
  SharedLinks,
  Snippet,
  TimelineMessageRecord,
} from "../../backend";
import { textRun } from "../../../features/conversation/messages/sanitize";
import { type FakeArea, type FakeContext, ok } from "../context";
import { parsedId, refused, scopedCommands } from "../scoped";
import { withheldOf } from "../withheld";

/** A search of all messages keeps this many of the newest matches. */
const RESULT_LIMIT = 50;
const CHAT_MESSAGE_KIND = 9;
/** Messages the scan of links reads at most. */
const SCAN_MESSAGE_LIMIT = 2000;
const MAX_LINK_LENGTH = 2048;
const LINK_DISPLAY_LENGTH = 120;
/** The places of the attachment history the gallery reads at once. */
const GALLERY_PLACES = 100;

/** As `gallery::in_gallery`: a picture or film of a delivered message, not a GIF. */
const inGallery = ({ attachment, messageIdHex, sourceMessageIdHex }: AttachmentEntry) =>
  attachment.type === "accepted" &&
  (attachment.reference.kind === "image" || attachment.reference.kind === "video") &&
  !attachment.reference.isGif &&
  messageIdHex !== "" &&
  sourceMessageIdHex !== "";

/** As `gallery::chronological`: oldest first, each message's attachments in their order. */
function chronological(newestFirst: AttachmentEntry[]): AttachmentEntry[] {
  const albums = new Map<string, AttachmentEntry[]>();
  for (const entry of newestFirst) albums.set(entry.messageIdHex, [...(albums.get(entry.messageIdHex) ?? []), entry]);
  const index = ({ attachment }: AttachmentEntry) => attachment.attachmentIndex;
  return [...albums.values()].reverse().flatMap((album) => album.sort((a, b) => index(a) - index(b)));
}

/** As `fold`: composed and in lower case. */
const fold = (text: string) => text.normalize("NFC").toLowerCase();

/** As `text::words`: letters, marks and digits make a word. */
const wordsOf = (query: string) => fold(query).split(/[^\p{L}\p{M}\p{N}]+/u).filter((word) => word !== "");

/** Every word, in the order of the query. */
function matches(folded: string, words: readonly string[]): boolean {
  let from = 0;
  for (const word of words) {
    const at = folded.indexOf(word, from);
    if (at < 0) return false;
    from = at + word.length;
  }
  return words.length > 0;
}

const found = (record: TimelineMessageRecord, words: readonly string[]) =>
  record.kind === CHAT_MESSAGE_KIND &&
  !record.deleted &&
  record.invalidationStatus === null &&
  record.messageIdHex !== "" &&
  record.plaintext.trim() !== "" &&
  matches(fold(record.plaintext), words);

const newestFirst = (a: TimelineMessageRecord, b: TimelineMessageRecord) =>
  b.timelineAt - a.timelineAt || (a.messageIdHex < b.messageIdHex ? 1 : a.messageIdHex > b.messageIdHex ? -1 : 0);

/** As `text::snippet`: without case, accents or width, one character at a time, with where each came from. */
function folded(points: readonly string[]): { text: string; origins: number[] } {
  let text = "";
  const origins: number[] = [];
  points.forEach((point, index) => {
    const plain = point.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase();
    text += plain;
    for (let unit = 0; unit < plain.length; unit += 1) origins.push(index);
  });
  return { text, origins };
}

function snippet(text: string, words: readonly string[]): Snippet {
  const points = Array.from(text.replace(/[؜‎‏‪-‮⁦-⁩]/g, "").replace(/[\r\n\t]+/g, " "));
  const haystack = folded(points);
  const needle = folded(Array.from(words[0] ?? "")).text;
  const at = needle ? haystack.text.indexOf(needle) : -1;
  const part = (from: number, to: number) => points.slice(from, to).join("");
  if (at < 0) return { leading: part(0, 160) + (points.length > 160 ? "…" : ""), match: "", trailing: "" };
  const start = haystack.origins[at] ?? 0;
  const end = (haystack.origins[at + needle.length - 1] ?? start) + 1;
  const [leadStart, tailEnd, matchEnd] = [Math.max(0, start - 32), Math.min(points.length, end + 160), Math.min(end, start + 96)];
  return {
    leading: (leadStart > 0 ? "…" : "") + part(leadStart, start),
    match: part(start, matchEnd),
    trailing: (matchEnd < end ? "…" : "") + part(end, tailEnd) + (tailEnd < points.length ? "…" : ""),
  };
}

const trailingTrim = new Set([...").,;:!?]}\"'>"]);

/** As `links::normalized_link`: a word cleaned into an http(s) link with a host, or null. */
function normalizedLink(raw: string): string | null {
  if (raw.length > MAX_LINK_LENGTH) return null;
  let value = raw.replace(/^[([{<"']+/, "");
  const scheme = /https?:\/\//i.exec(value);
  if (scheme && scheme.index > 0) value = value.slice(scheme.index);
  while (value.length > 0 && trailingTrim.has(value.at(-1) ?? "")) value = value.slice(0, -1);
  if (!/^https?:\/\//i.test(value)) return null;
  try {
    return new URL(value).hostname === "" ? null : value;
  } catch {
    return null;
  }
}

/** As `links::display`: one line, at most 120 characters. */
function display(url: string): string {
  const points = Array.from(textRun(url).split(/\s+/u).filter(Boolean).join(" "));
  return points.length > LINK_DISPLAY_LENGTH ? `${points.slice(0, LINK_DISPLAY_LENGTH - 1).join("")}…` : points.join("");
}

/** As `links::links_of`: the links of one chat message that stands, each once. */
function linksOf(record: TimelineMessageRecord): SharedLink[] {
  if (record.kind !== CHAT_MESSAGE_KIND || record.deleted) return [];
  const links = new Map<string, SharedLink>();
  for (const url of record.plaintext.split(/\s+/u).map(normalizedLink)) {
    const id = url === null ? null : `${record.messageIdHex}#${url.toLowerCase()}`;
    if (url === null || id === null || links.has(id)) continue;
    const host = new URL(url).hostname.toLowerCase();
    const { messageIdHex, timelineAt } = record;
    links.set(id, { id, messageIdHex, url, display: display(url), timelineAt, internationalizedHost: host.includes("xn--") });
  }
  return [...links.values()];
}

export const search = ((context: FakeContext) => {
  const { conversations, kept, safety } = context;
  const { inScope, inChat } = scopedCommands(context);
  /** What the account sees of a chat: what it does not is never found (conversation/withheld.rs). */
  const records = (accountIdHex: string, group: string) => {
    const withheld = withheldOf(kept.hidden, safety, accountIdHex);
    return (conversations.of(accountIdHex, group)?.messages ?? [])
      .map(({ timeline }) => timeline)
      .filter((row) => !withheld.hides(group, row.messageIdHex, row.sender));
  };

  return {
    async searchMessages(scopeId: string, query: string) {
      const words = wordsOf(query);
      if (words.length === 0) return ok<MessageSearch>({ words, results: [] });
      const commands = context.commands();
      const groups = new Set<string>();
      for (const view of ["chats", "archived"] as const) {
        const ids = await commands.chatListIds(scopeId, { view, filter: [] });
        if (ids.status === "error") return ids;
        for (const id of ids.data) groups.add(id);
      }
      const searched = inScope(scopeId, false, (accountIdHex) => {
        const hits = [...groups].flatMap((group) => records(accountIdHex, group)).filter((record) => found(record, words));
        return ok({ accountIdHex, hits: hits.sort(newestFirst).slice(0, RESULT_LIMIT) });
      });
      if (searched.status === "error") return searched;
      const { accountIdHex, hits } = searched.data;
      // What the account calls another, else the name known here; one that cannot be read is none.
      const identities = await commands.cachedIdentities([...new Set(hits.map(({ sender }) => sender))]);
      const known = new Map(identities.status === "ok" ? identities.data.map((one) => [one.requestedId, one.resolvedName]) : []);
      const nickname = (sender: string) => (sender === accountIdHex ? undefined : kept.names.get(accountIdHex)?.get(sender));
      const chats = new Map<string, PresentedChatRow | null>();
      for (const { groupIdHex } of hits) {
        if (chats.has(groupIdHex)) continue;
        const row = await commands.presentedChatListRow(scopeId, groupIdHex);
        chats.set(groupIdHex, row.status === "ok" ? row.data : null);
      }
      const results = hits.map(
        ({ groupIdHex, messageIdHex, sender, timelineAt, plaintext }): MessageSearchResult => ({
          groupIdHex,
          messageIdHex,
          sender,
          senderName: nickname(sender) ?? known.get(sender) ?? null,
          timelineAt,
          snippet: snippet(plaintext, words),
          chat: chats.get(groupIdHex) ?? null,
        }),
      );
      return ok<MessageSearch>({ words, results });
    },

    async conversationSearchMatches(scopeId: string, groupIdHex: string, query: string) {
      return inChat<ConversationSearch>(scopeId, groupIdHex, false, (accountIdHex, group) => {
        const words = wordsOf(query);
        const matching = words.length === 0 ? [] : records(accountIdHex, group).filter((record) => found(record, words));
        return ok({ words, matches: matching.map(({ messageIdHex, sender }) => ({ messageIdHex, sender })) });
      });
    },

    async mediaGallery(scopeId: string, groupIdHex: string, around: string | null, older: string | null) {
      const message = around === null ? null : parsedId(around);
      if (typeof message === "object" && message !== null) return refused(message);
      // The fake reads them all at once: there is never an older page to go on from.
      if (older !== null) return ok<MediaGalleryRead>({ type: "stale" });
      const read: AttachmentEntry[] = [];
      let [cursor, version]: [string | null, string] = [null, ""];
      do {
        const page = await context.commands().attachmentHistoryPage(scopeId, groupIdHex, GALLERY_PLACES, cursor);
        if (page.status === "error") return page;
        if (page.data.type !== "page") return ok<MediaGalleryRead>({ type: "stale" });
        version ||= page.data.version;
        read.push(...page.data.entries);
        cursor = page.data.nextCursor;
      } while (cursor !== null);
      const entries = chronological(read.filter(inGallery));
      return ok<MediaGalleryRead>({ type: "gallery", entries, older: null, version, checked: read.length });
    },

    async sharedLinks(scopeId: string, groupIdHex: string) {
      return inChat<SharedLinks>(scopeId, groupIdHex, false, (accountIdHex, group) => {
        const newest = records(accountIdHex, group).sort(newestFirst);
        const truncatedAt = newest.length > SCAN_MESSAGE_LIMIT ? SCAN_MESSAGE_LIMIT : null;
        return ok({ links: newest.slice(0, SCAN_MESSAGE_LIMIT).flatMap(linksOf), truncatedAt });
      });
    },
  };
}) satisfies FakeArea;
