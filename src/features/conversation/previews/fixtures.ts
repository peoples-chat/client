// SPDX-License-Identifier: AGPL-3.0-only
// Messages with links and Nostr references, as the core writes them, for tests and the browser build. The pages and
// events they name are in the fake (src/backend/fake/areas/link_previews.ts).
import type { FakeEvent } from "../../../backend/fake/conversations";
import { ana, autolink, ben, link, nostrUri, type Piece, para, self, text, tokens } from "../messages/fixtures";

export const pages = {
  article: "https://news.example.com/2026/03/the-quiet-web",
  plain: "https://example.com/recipes/bread",
  brokenPicture: "https://www.example.org/broken-picture",
  failing: "https://fail.example.net/page",
  empty: "https://nothing.example.net/",
};

export const events = {
  note: "note1fakepqst0qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqsx0fgx",
  article: "naddr1fakeartcle0qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqq7m4ay",
  other: "nevent1fakeqther0qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqv9h3k",
  missing: "note1msssng0qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqq",
};

const from = (who: { accountIdHex: string }, plaintext: string, ...runs: Piece[]): FakeEvent => ({
  timeline: {
    sender: who.accountIdHex,
    direction: who.accountIdHex === self.accountIdHex ? "sent" : "received",
    plaintext,
    body: tokens(para(...runs)),
  },
});

/** A conversation with every card: a page with a picture, one without, a note, an article and another kind. */
export const previewMessages = (): FakeEvent[] => [
  from(ana, `Have you seen this? ${pages.article}`, text("Have you seen this? "), autolink(pages.article)),
  from(self, `Try this one: ${pages.plain}`, text("Try this one: "), link(pages.plain, "the bread recipe")),
  from(ben, `nostr:${events.note}`, text("Look: "), nostrUri(events.note)),
  from(ana, `A good read nostr:${events.article}`, text("A good read "), nostrUri(events.article)),
  from(self, `nostr:${events.other}`, nostrUri(events.other)),
];

/** What has no card: a page that fails, one with nothing to show, an event that is missing, a link in code. */
export const plainMessages = (): FakeEvent[] => [
  from(ana, `Down for me: ${pages.failing}`, text("Down for me: "), autolink(pages.failing)),
  from(ben, `Nothing there: ${pages.empty}`, text("Nothing there: "), autolink(pages.empty)),
  from(self, `Gone: nostr:${events.missing}`, text("Gone: "), nostrUri(events.missing)),
  from(ana, `${pages.brokenPicture}`, autolink(pages.brokenPicture)),
];
