// SPDX-License-Identifier: AGPL-3.0-only
// Translated from whitenoise-ios/whitenoise-iosTests/LinkPreviewTests.swift (previewURL, card host),
// whitenoise-mac/whitenoise-macTests/LinkPreviewTests.swift and NostrEventPreviewCardTests.swift
// Which link and event a message previews, the switch, and the cards in a conversation, with the fake back end. How the
// cards look is in tests/browser/previews.spec.ts.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { MarkdownInline } from "../../../backend/backend";
import { unwrap } from "../../../backend/call";
import { BackendProvider } from "../../../backend/context";
import { createFakeBackend, type FakeBackend } from "../../../backend/fake";
import type { FakeEvent } from "../../../backend/fake/conversations";
import { seedChats } from "../../../backend/fake/chats";
import { ana, ben, link, mention, para, self, text, tokens } from "../messages/fixtures";
import { Message } from "../messages/Message";
import { Timeline } from "../timeline/Timeline";
import { useConversationWindow } from "../timeline/useConversationWindow";
import { autolink, events, nostrUri, pages, plainMessages, previewMessages } from "./fixtures";
import { LinkPreviewSetting } from "./LinkPreviewSetting";
import { eventReference, eventViewerUrl, maxCandidates, previewLinks, previewReference } from "./targets";
import { mayPreview, usePreviewPart } from "./usePreviewPart";

const groupIdHex = seedChats(self.accountIdHex).find(({ row }) => row.title === "Neighbours")?.row.groupIdHex ?? "";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("what a message previews", () => {
  it("is its web links in reading order, never in code or a picture", () => {
    const document = tokens(
      { type: "codeBlock", kind: "fenced", info: "", content: "https://code.example.com" },
      para(
        text("see "),
        { type: "code", content: "https://inline.example.com" },
        { type: "image", dest: "https://img.example.com/a.png", title: null, alt: [text("a")], classification: "web" },
        { type: "autolink", url: "someone@example.com", kind: "email", classification: "contact" },
        link("mailto:someone@example.com", "mail"),
        link("http://plain.example.com", "plain"),
      ),
      { type: "blockQuote", blocks: [para(autolink("https://quoted.example.com"))], blankLinesBefore: [0] },
      {
        type: "table",
        alignments: ["none"],
        header: [{ inlines: [{ type: "autolink", url: "www.table.example.com", kind: "www", classification: "web" }] }],
        rows: [],
      },
    );
    // Which of them may be fetched is the back end's to say: only HTTPS, at a public host.
    expect(previewLinks(document)).toEqual([
      "http://plain.example.com/",
      "https://quoted.example.com/",
      "https://www.table.example.com/",
    ]);
    expect(previewLinks(null)).toEqual([]);
  });

  it("reads at most 64 links", () => {
    const many = Array.from({ length: 70 }, (_, at) => autolink(`https://site${at}.example.com`));
    expect(previewLinks(tokens(para(...many)))).toHaveLength(maxCandidates);
  });

  it("is the first note, nevent or naddr, not a profile", () => {
    const npub = { type: "nostrUri", entity: { hrp: "npub", bech32: ana.npub } } as MarkdownInline;
    expect(previewReference(tokens(para(mention(ana), npub, nostrUri(events.article), nostrUri(events.note))))).toBe(
      events.article,
    );
    expect(previewReference(tokens(para(link(`nostr:${events.note}`, "this"))))).toBe(events.note);
    expect(previewReference(tokens({ type: "codeBlock", kind: "fenced", info: "", content: `nostr:${events.note}` }))).toBeNull();
  });

  it("takes a reference only in bech32's letters, and opens it on njump.me", () => {
    expect(eventReference(` NOSTR:${events.note.toUpperCase()} `)).toBe(events.note);
    expect(eventReference("note1@evil.example")).toBeNull();
    expect(eventReference("note1abio")).toBeNull();
    expect(eventReference(ana.npub)).toBeNull();
    expect(eventViewerUrl(`nostr:${events.other}`)).toBe(`https://njump.me/${events.other}`);
  });

  it("is nothing in a deleted message or one with files", () => {
    const row = { deleted: false, plaintext: "x", media: [] } as unknown as Parameters<typeof mayPreview>[0];
    expect(mayPreview(row)).toBe(true);
    expect(mayPreview({ ...row, deleted: true })).toBe(false);
    expect(mayPreview({ ...row, plaintext: "  " })).toBe(false);
    expect(mayPreview({ ...row, media: [{}] } as unknown as typeof row)).toBe(false);
  });
});

async function show(events: FakeEvent[], { on = true, blocked = new Set<string>() } = {}) {
  const backend = createFakeBackend();
  if (on) await backend.commands.setLinkPreviewsEnabled(true);
  const { scopeId } = await unwrap(backend.commands.activateAccountScope(self.accountIdHex));
  const ids = events.map((event) => backend.receiveEvent(groupIdHex, event));
  const actions = { openProfile: vi.fn(), openChat: vi.fn(), openExternal: vi.fn() };
  function Screen() {
    const open = useConversationWindow({ scopeId, groupIdHex });
    const preview = usePreviewPart(scopeId, blocked);
    return (
      <Timeline
        open={open}
        renderMessage={(row) => (
          <Message {...row} ownAccountIdHex={self.accountIdHex} group actions={actions} parts={{ preview }} />
        )}
      />
    );
  }
  const view = render(
    <BackendProvider backend={backend}>
      <Screen />
    </BackendProvider>,
  );
  await screen.findAllByTestId("timeline-row");
  const rowOf = (index: number) => {
    const row = view.container.querySelector<HTMLElement>(`[data-message-id="${ids[index]}"]`);
    if (!row) throw new Error("no such row");
    return row;
  };
  return { backend, rowOf, actions, ...view };
}

const linking = (url: string, who = ana): FakeEvent => ({
  timeline: { sender: who.accountIdHex, direction: "received", plaintext: url, contentTokens: tokens(para(autolink(url))) },
});

describe("the cards", () => {
  it("are not drawn, and nothing is asked, while previews are off", async () => {
    const { backend } = await show(previewMessages(), { on: false });
    await screen.findAllByTestId("message-body");
    expect(screen.queryByTestId("link-preview")).toBeNull();
    expect(screen.queryByTestId("nostr-card")).toBeNull();
    expect(backend.calls("linkPreview")).toEqual([]);
    expect(backend.calls("resolveNostrEventPreview")).toEqual([]);
  });

  it("show a page's host, title, summary and picture above the text", async () => {
    const { rowOf } = await show(previewMessages());
    const card = await within(rowOf(0)).findByTestId("link-preview");
    expect(within(card).getByTestId("link-preview-host").textContent).toBe("news.example.com");
    expect(within(card).getByTestId("link-preview-title").textContent).toBe("The quiet web: why small chats are coming back");
    expect(within(card).getByTestId("link-preview-summary").textContent).toMatch(/^Group chats/);
    // The picture comes through the back end, never from the page's host.
    const image = within(card).getByTestId("preview-image").querySelector("img");
    expect(image?.getAttribute("src")).toMatch(/^data:image\/svg/);
    expect(image?.getAttribute("alt")).toBe("");
    // Above the text.
    const bubble = within(rowOf(0)).getByTestId("bubble");
    const order = [...bubble.querySelectorAll("[data-testid=link-preview], [data-testid=message-body]")];
    expect(order.map((element) => element.getAttribute("data-testid"))).toEqual(["link-preview", "message-body"]);
  });

  it("ask before the page opens, as a link in the text does, also from the keyboard", async () => {
    const { rowOf, actions } = await show(previewMessages());
    const card = await within(rowOf(0)).findByTestId("link-preview");
    const anchor = card.closest("a");
    expect(anchor?.getAttribute("role")).toBe("link");
    expect(anchor?.textContent).toContain("The quiet web");
    fireEvent.keyDown(anchor as HTMLElement, { key: "Enter" });
    const sheet = await screen.findByTestId("link-sheet");
    expect(within(sheet).getByTestId("link-url").textContent).toBe(pages.article);
    fireEvent.click(within(sheet).getByTestId("open-link"));
    expect(actions.openExternal).toHaveBeenCalledWith(pages.article);
  });

  it("are left out for a page without a picture's place when it names none", async () => {
    const { rowOf } = await show(previewMessages());
    const card = await within(rowOf(1)).findByTestId("link-preview");
    expect(within(card).queryByTestId("preview-image")).toBeNull();
    expect(within(card).getByTestId("link-preview-host").textContent).toBe("example.com");
  });

  it("lose a picture that does not load, and keep their text", async () => {
    const { rowOf } = await show(plainMessages());
    const card = await within(rowOf(3)).findByTestId("link-preview");
    const slot = within(card).getByTestId("preview-image");
    expect(slot.getAttribute("data-state")).toBe("loading");
    fireEvent.error(slot.querySelector("img") as HTMLImageElement);
    expect(within(card).queryByTestId("preview-image")).toBeNull();
    expect(within(card).getByTestId("link-preview-title")).toBeTruthy();
  });

  it("draw nothing while a page loads, when it fails or has nothing, and ask again after a failure", async () => {
    const backend = createFakeBackend();
    await backend.commands.setLinkPreviewsEnabled(true);
    const held = backend.hold("linkPreview");
    const { scopeId } = await unwrap(backend.commands.activateAccountScope(self.accountIdHex));
    for (const event of [...plainMessages().slice(0, 3), linking(pages.plain)]) backend.receiveEvent(groupIdHex, event);
    function Screen({ shown }: { shown: boolean }) {
      const open = useConversationWindow({ scopeId, groupIdHex });
      const preview = usePreviewPart(scopeId, new Set());
      return shown ? (
        <Timeline
          open={open}
          renderMessage={(row) => (
            <Message
              {...row}
              ownAccountIdHex={self.accountIdHex}
              group
              actions={{ openProfile: vi.fn(), openChat: vi.fn(), openExternal: vi.fn() }}
              parts={{ preview }}
            />
          )}
        />
      ) : null;
    }
    const view = render(
      <BackendProvider backend={backend}>
        <Screen shown />
      </BackendProvider>,
    );
    await screen.findAllByTestId("message-body");
    await waitFor(() => expect(backend.calls("linkPreview").length).toBeGreaterThan(0));
    expect(screen.queryByTestId("link-preview")).toBeNull();
    await act(async () => held.release());
    expect(await screen.findAllByTestId("link-preview")).toHaveLength(1);
    expect(screen.getByTestId("link-preview-title").textContent).toBe("A simple loaf for beginners");
    const failing = () => backend.calls("linkPreview").filter(([links]) => links.includes(pages.failing)).length;
    const empty = () => backend.calls("linkPreview").filter(([links]) => links.includes(pages.empty)).length;
    expect([failing(), empty()]).toEqual([1, 1]);
    // The message comes on screen again: the failure is asked again, the empty page is not.
    view.rerender(
      <BackendProvider backend={backend}>
        <Screen shown={false} />
      </BackendProvider>,
    );
    view.rerender(
      <BackendProvider backend={backend}>
        <Screen shown />
      </BackendProvider>,
    );
    await waitFor(() => expect(failing()).toBe(2));
    expect(empty()).toBe(1);
  });

  it("show a note with its author and date, and open it on njump.me", async () => {
    const { rowOf, actions } = await show(previewMessages());
    const card = await within(rowOf(2)).findByTestId("nostr-card");
    expect(card.getAttribute("data-kind")).toBe("note");
    expect(card.textContent).toContain("Just shipped encrypted group chats over Nostr.");
    const author = within(card).getByTestId("nostr-card-author");
    await waitFor(() => expect(author.querySelector(".preview-author-name")?.textContent).toBeTruthy());
    expect(author.textContent).toMatch(/2026/);
    expect(card.textContent).toContain("njump.me");
    fireEvent.click(card.closest("a") as HTMLElement);
    fireEvent.click(within(await screen.findByTestId("link-sheet")).getByTestId("open-link"));
    expect(actions.openExternal).toHaveBeenCalledWith(`https://njump.me/${events.note}`);
  });

  it("show an article as a title card, and any other kind as a Nostr event", async () => {
    const { rowOf } = await show(previewMessages());
    const article = await within(rowOf(3)).findByTestId("nostr-card");
    expect(article.getAttribute("data-kind")).toBe("article");
    expect(article.textContent).toContain("How Marmot brings MLS to Nostr");
    expect(within(article).getByTestId("preview-image")).toBeTruthy();
    const other = await within(rowOf(4)).findByTestId("nostr-card");
    expect(other.getAttribute("data-kind")).toBe("other");
    expect(other.textContent).toContain("Nostr event");
  });

  it("draw no card for an event that is missing", async () => {
    const { rowOf, backend } = await show(plainMessages());
    await waitFor(() => expect(backend.calls("resolveNostrEventPreview")).toHaveLength(1));
    expect(within(rowOf(2)).queryByTestId("nostr-card")).toBeNull();
  });

  it("never draw the post of somebody blocked", async () => {
    const author = (await import("../../../backend/fake")).fakePeople[2]?.accountIdHex ?? "";
    const { rowOf, backend } = await show(previewMessages(), { blocked: new Set([author]) });
    await waitFor(() => expect(backend.calls("resolveNostrEventPreview").length).toBeGreaterThan(0));
    await within(rowOf(0)).findByTestId("link-preview");
    expect(screen.queryByTestId("nostr-card")).toBeNull();
  });

  it("are both drawn when a message has a link and an event", async () => {
    const both: FakeEvent = {
      timeline: {
        sender: ben.accountIdHex,
        direction: "received",
        plaintext: "both",
        contentTokens: tokens(para(autolink(pages.article), text(" "), nostrUri(events.note))),
      },
    };
    const { rowOf } = await show([both]);
    expect(await within(rowOf(0)).findByTestId("link-preview")).toBeTruthy();
    expect(await within(rowOf(0)).findByTestId("nostr-card")).toBeTruthy();
  });
});

describe("the switch", () => {
  function renderSwitch(backend: FakeBackend) {
    return render(
      <BackendProvider backend={backend}>
        <LinkPreviewSetting />
      </BackendProvider>,
    );
  }

  it("is off at first, says what it gives away, and keeps the choice", async () => {
    const backend = createFakeBackend();
    renderSwitch(backend);
    const toggle = await screen.findByTestId("link-previews");
    await waitFor(() => expect(toggle.getAttribute("aria-checked")).toBe("false"));
    expect(screen.getByText(/Loading a preview tells your IP address to the linked website/)).toBeTruthy();
    expect(screen.getByText("Show Link Previews")).toBeTruthy();
    fireEvent.click(toggle);
    await waitFor(() => expect(toggle.getAttribute("aria-checked")).toBe("true"));
    expect(await backend.commands.linkPreviewSettings()).toEqual({ enabled: true });
  });

  it("says when the choice could not be kept", async () => {
    const backend = createFakeBackend();
    vi.spyOn(backend.commands, "setLinkPreviewsEnabled").mockResolvedValue({
      status: "error",
      error: { code: "unwritable" },
    });
    renderSwitch(backend);
    const toggle = await screen.findByTestId("link-previews");
    await waitFor(() => expect(toggle.hasAttribute("disabled")).toBe(false));
    fireEvent.click(toggle);
    expect((await screen.findByTestId("link-previews-error")).textContent).toBe("Couldn't save this setting. Please try again.");
    expect(toggle.getAttribute("aria-checked")).toBe("false");
  });
});
