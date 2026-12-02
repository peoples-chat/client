// SPDX-License-Identifier: AGPL-3.0-only
// After whitenoise-mac/whitenoise-macTests (ConversationSearchBar, SidebarGlobalSearchView tests) and
// whitenoise-ios/whitenoise-iosTests (SharedMediaLibraryView tests): the screens with the fake back end
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { StrictMode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { App } from "../../app/App";
import { useApp, useNavigation } from "../../app/context";
import { appScreens } from "../../app/screens";
import type { Commands, MediaAttachmentReference } from "../../backend/backend";
import { unwrap } from "../../backend/call";
import { BackendProvider } from "../../backend/context";
import { createFakeBackend, type FakeBackend, fakePeople } from "../../backend/fake";
import { seedChats } from "../../backend/fake/chats";
import { toasts } from "../../ui";
import { imageByteLimit } from "../media/rules";
import { ConversationSearchBar, ConversationSearchButton } from "./ConversationSearchBar";
import { takeHandOff } from "./handOff";
import { SharedMediaLibrary } from "./SharedMediaLibrary";
import { useConversationSearch } from "./useConversationSearch";

const self = fakePeople[0]?.accountIdHex ?? "";
const groupOf = (title: string) => seedChats(self).find(({ row }) => row.title === title)?.row.groupIdHex ?? "";

afterEach(() => {
  cleanup();
  toasts.dismiss();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

async function scoped(overrides: Partial<Commands> = {}) {
  const backend = createFakeBackend(overrides);
  const { scopeId } = await unwrap(backend.commands.activateAccountScope(self));
  return { backend, scopeId };
}

// ---------------------------------------------------------------------------------------------------------------------

describe("searching in a conversation", () => {
  async function show(title = "Book club", backendGiven?: FakeBackend) {
    const { backend, scopeId } = backendGiven
      ? { backend: backendGiven, scopeId: (await unwrap(backendGiven.commands.activateAccountScope(self))).scopeId }
      : await scoped();
    const shown: string[] = [];
    function Conversation() {
      const searching = useConversationSearch({ scopeId, groupIdHex: groupOf(title), navigate: (id) => shown.push(id) });
      return (
        <>
          <ConversationSearchButton search={searching.search} />
          <ConversationSearchBar search={searching.search} state={searching.state} />
        </>
      );
    }
    render(
      <BackendProvider backend={backend}>
        <Conversation />
      </BackendProvider>,
    );
    return { backend, shown };
  }

  const field = () => screen.getByTestId("conversation-search-field");
  const status = () => screen.getByTestId("conversation-search-status").textContent;
  const type = (text: string) => fireEvent.change(field(), { target: { value: text } });

  it("opens from its button with the field focused, named for screen readers", async () => {
    await show();
    expect(screen.queryByTestId("conversation-search")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Search messages" }));
    expect(await screen.findByRole("search", { name: "Search messages" })).toBeTruthy();
    expect(document.activeElement).toBe(field());
    expect(screen.getByRole("button", { name: "Previous match" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Next match" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Close" })).toBeTruthy();
  });

  it("says where the reader is, and steps with the buttons, the arrows and Return", async () => {
    const { shown } = await show();
    fireEvent.click(screen.getByTestId("open-conversation-search"));
    type("morning");
    await waitFor(() => expect(status()).toBe("1 of 2"));
    expect(shown.length).toBe(1);
    expect(screen.getByTestId("conversation-search-next")).toHaveProperty("disabled", true);

    fireEvent.click(screen.getByTestId("conversation-search-previous"));
    expect(status()).toBe("2 of 2");
    expect(screen.getByTestId("conversation-search-previous")).toHaveProperty("disabled", true);
    fireEvent.keyDown(field(), { key: "ArrowDown" });
    expect(status()).toBe("1 of 2");
    fireEvent.keyDown(field(), { key: "ArrowUp" });
    expect(status()).toBe("2 of 2");
    fireEvent.keyDown(field(), { key: "Enter" });
    expect(status()).toBe("1 of 2");
    expect(shown.length).toBe(5);
  });

  it("says No matches, and Searching… while the history is read", async () => {
    const backend = createFakeBackend();
    const gate = backend.hold("timelineMessages");
    await show("Book club", backend);
    fireEvent.click(screen.getByTestId("open-conversation-search"));
    type("zebra");
    expect(status()).toBe("Searching…");
    gate.release();
    await waitFor(() => expect(status()).toBe("No matches"));
  });

  it("says Search failed when the history cannot be read", async () => {
    const backend = createFakeBackend();
    backend.fail("timelineMessages", { code: "AccountWorkerBusy" });
    await show("Book club", backend);
    fireEvent.click(screen.getByTestId("open-conversation-search"));
    type("morning");
    await waitFor(() => expect(status()).toBe("Search failed"));
  });

  it("empties the field with the first Escape and closes with the next", async () => {
    await show();
    fireEvent.click(screen.getByTestId("open-conversation-search"));
    type("morning");
    fireEvent.keyDown(field(), { key: "Escape" });
    expect((field() as HTMLInputElement).value).toBe("");
    fireEvent.keyDown(field(), { key: "Escape" });
    expect(screen.queryByTestId("conversation-search")).toBeNull();
  });

  it("opens with ⌘F and steps with ⌘G and ⇧⌘G", async () => {
    await show();
    fireEvent.keyDown(document, { key: "f", metaKey: true });
    expect(await screen.findByTestId("conversation-search")).toBeTruthy();
    type("morning");
    await waitFor(() => expect(status()).toBe("1 of 2"));
    fireEvent.keyDown(document, { key: "G", metaKey: true, shiftKey: true });
    expect(status()).toBe("2 of 2");
    fireEvent.keyDown(document, { key: "g", ctrlKey: true });
    expect(status()).toBe("1 of 2");
  });
});

// ---------------------------------------------------------------------------------------------------------------------

describe("searching all messages", () => {
  function showApp(backend: FakeBackend) {
    let state: ReturnType<typeof useNavigation> | null = null;
    function Spy() {
      state = useNavigation();
      useApp();
      return null;
    }
    const chats = {
      ...appScreens.sections.chats,
      EmptyPane: () => (
        <>
          <Spy />
          {appScreens.sections.chats.EmptyPane && <appScreens.sections.chats.EmptyPane />}
        </>
      ),
      Pane: ({ id }: { id: string }) => (
        <>
          <Spy />
          <p data-testid="opened">{id}</p>
        </>
      ),
    };
    render(
      <StrictMode>
        <BackendProvider backend={backend}>
          <App
            screens={{ sections: { ...appScreens.sections, chats } }}
            accounts={{
              load: async () => [{ accountRef: self, accountIdHex: self, displayName: "Emil Dahl", signedOut: false }],
            }}
          />
        </BackendProvider>
      </StrictMode>,
    );
    return () => state;
  }

  const dialog = () => within(screen.getByTestId("global-search"));
  const type = async (text: string) =>
    fireEvent.change(await screen.findByTestId("global-search-field"), { target: { value: text } });

  it("opens from the button above the list as a dialog with a focused field, and says what it finds", async () => {
    showApp(createFakeBackend());
    fireEvent.click(await screen.findByRole("button", { name: "Search all messages" }));
    expect(await screen.findByRole("dialog", { name: "Search all messages" })).toBeTruthy();
    await waitFor(() => expect(document.activeElement).toBe(dialog().getByTestId("global-search-field")));
    expect(dialog().getByTestId("global-search-idle").textContent).toContain("Find a message");
    expect(dialog().getByTestId("global-search-idle").textContent).toContain(
      "Results include the newest 50 matches from your visible chats.",
    );
  });

  it("shows the chats and the messages that match, with the sender and the matched words", async () => {
    showApp(createFakeBackend());
    fireEvent.click(await screen.findByTestId("open-global-search"));
    await type("everything");
    expect(await dialog().findByTestId("global-search-searching")).toBeTruthy();
    const results = await dialog().findByTestId("global-search-results", {}, { timeout: 3000 });
    expect(within(results).getByRole("heading", { name: /^Messages$/ })).toBeTruthy();
    const rows = within(results).getAllByRole("button");
    expect(rows.length).toBe(1);
    expect(rows[0]?.textContent).toContain("Old flat");
    expect(rows[0]?.querySelector("strong")?.textContent).toBe("everything");
    expect(screen.getByRole("dialog").textContent).toContain("1 match");

    await type("Book");
    expect(await dialog().findByTestId("global-search-chats", {}, { timeout: 3000 })).toBeTruthy();
    expect(dialog().getByTestId(`global-search-chat-${groupOf("Book club")}`).textContent).toContain("Book club");
  });

  it("says when nothing is found, and that only the newest 50 are shown", async () => {
    const backend = createFakeBackend();
    showApp(backend);
    fireEvent.click(await screen.findByTestId("open-global-search"));
    await type("zebra");
    const empty = await dialog().findByTestId("global-search-empty", {}, { timeout: 3000 });
    expect(empty.textContent).toContain("No messages found");
    expect(empty.textContent).toContain("Try different words or check another account.");

    await type("e");
    expect(await dialog().findByTestId("global-search-truncated", {}, { timeout: 3000 })).toBeTruthy();
    expect(screen.getByRole("dialog").textContent).toContain("50 matches");
  });

  it("says Search failed with the reason, and Try Again searches at once", async () => {
    const backend = createFakeBackend();
    showApp(backend);
    fireEvent.click(await screen.findByTestId("open-global-search"));
    backend.fail("timelineMessages", { code: "AccountWorkerBusy" }, 1);
    await type("everything");
    const failed = await dialog().findByTestId("global-search-failed", {}, { timeout: 3000 });
    expect(failed.textContent).toContain("Search failed");
    fireEvent.click(dialog().getByRole("button", { name: "Try Again" }));
    expect(await dialog().findByTestId("global-search-results", {}, { timeout: 3000 })).toBeTruthy();
  });

  it("chooses with ↓ and ↑ and opens the chosen one with Return, with the query for the chat's search", async () => {
    const navigation = showApp(createFakeBackend());
    fireEvent.click(await screen.findByTestId("open-global-search"));
    await type("morning");
    await dialog().findByTestId("global-search-results", {}, { timeout: 3000 });
    const input = dialog().getByTestId("global-search-field");
    fireEvent.keyDown(input, { key: "ArrowUp" });
    expect(dialog().queryByRole("button", { current: true })).toBeNull();
    fireEvent.keyDown(input, { key: "ArrowDown" });
    fireEvent.keyDown(input, { key: "ArrowDown" });
    fireEvent.keyDown(input, { key: "ArrowUp" });
    const chosen = dialog().getByRole("button", { current: true });
    const messageId = chosen.dataset.testid?.replace("global-search-result-", "") ?? "";
    const [first] = dialog().getAllByTestId(/^global-search-result-/);
    expect(chosen).toBe(first);
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => expect(screen.queryByTestId("global-search")).toBeNull());
    const opened = await screen.findByTestId("opened");
    expect(navigation()?.messageTarget).toEqual({ groupIdHex: opened.textContent, messageIdHex: messageId });
    expect(takeHandOff(opened.textContent ?? "")).toEqual({
      groupIdHex: opened.textContent,
      messageIdHex: messageId,
      query: "morning",
    });
  });

  it("closes with Escape once the field is empty", async () => {
    showApp(createFakeBackend());
    fireEvent.click(await screen.findByTestId("open-global-search"));
    await type("x");
    const input = dialog().getByTestId("global-search-field");
    fireEvent.keyDown(input, { key: "Escape" });
    expect(screen.getByTestId("global-search")).toBeTruthy();
    fireEvent.keyDown(document.activeElement ?? input, { key: "Escape" });
    await waitFor(() => expect(screen.queryByTestId("global-search")).toBeNull());
  });
});

// ---------------------------------------------------------------------------------------------------------------------

const reference = (mediaType: string, fileName: string): MediaAttachmentReference => ({
  locators: [{ kind: "blossom-v1", value: `https://media.example/${fileName}` }],
  ciphertextSha256: "11".repeat(32),
  plaintextSha256: "22".repeat(32),
  nonceHex: "33".repeat(12),
  fileName,
  mediaType,
  version: "v1",
  sourceEpoch: "1",
  sourceEpochIdentity: null,
  dim: null,
  thumbhash: null,
});

describe("the shared media library", () => {
  async function showLibrary(prepare: (backend: FakeBackend, group: string, scopeId: string) => unknown = () => {}) {
    const { backend, scopeId } = await scoped();
    const group = groupOf("Book club");
    await prepare(backend, group, scopeId);
    const went: string[] = [];
    render(
      <BackendProvider backend={backend}>
        <SharedMediaLibrary scopeId={scopeId} groupIdHex={group} onGoToMessage={(id) => went.push(id)} />
      </BackendProvider>,
    );
    return { backend, scopeId, group, went };
  }

  const attach = (backend: FakeBackend, group: string, mediaType: string, fileName: string) =>
    backend.receiveEvent(group, {
      timeline: { media: [{ type: "accepted", attachmentIndex: 0, reference: reference(mediaType, fileName) }] },
    });
  const segment = (name: string) => fireEvent.click(screen.getByRole("button", { name }));

  it("has the four kinds as one control, and no header of its own", async () => {
    await showLibrary();
    // The header is the details' (DetailsHeader), where the library is opened.
    expect(screen.queryByRole("heading", { name: "Shared Media" })).toBeNull();
    const kinds = screen.getByRole("group", { name: "Shared media type" });
    expect(within(kinds).getAllByRole("button").map((button) => button.textContent)).toEqual(["Media", "Voice", "Files", "Links"]);
    expect(within(kinds).getByRole("button", { name: "Media" }).getAttribute("aria-pressed")).toBe("true");
  });

  it("opens a picture that is there in the viewer, over the pictures and films of the library", async () => {
    const ids: Record<string, string> = {};
    await showLibrary(async (backend, group, scopeId) => {
      await unwrap(backend.commands.setMediaConnectivity(true));
      await unwrap(backend.commands.setMediaAutoDownload(scopeId, "image", "wifiAndCellular"));
      ids.picture = attach(backend, group, "image/png", "photo.png");
      ids.video = attach(backend, group, "video/mp4", "walk.mp4");
    });
    const tile = await screen.findByTestId(`shared-media-tile-${ids.picture}:0`);
    await waitFor(() => expect(tile.querySelector("img")).toBeTruthy());
    expect(tile.tagName).toBe("BUTTON");
    fireEvent.click(tile);
    const viewer = await screen.findByTestId("viewer");
    // Two to page through in the library's order, newest first: the film, then the picture.
    expect(within(viewer).getByTestId("viewer-page").textContent).toBe("2 of 2");
    fireEvent.click(within(viewer).getByTestId("viewer-close"));
    await waitFor(() => expect(screen.queryByTestId("viewer")).toBeNull());
  });

  it("opens a film in the viewer with a tap", async () => {
    const ids: Record<string, string> = {};
    await showLibrary((backend, group) => {
      ids.video = attach(backend, group, "video/mp4", "walk.mp4");
    });
    const tile = await screen.findByRole("button", { name: "walk.mp4" });
    expect(tile.dataset.testid).toBe(`shared-media-tile-${ids.video}:0`);
    fireEvent.click(tile);
    expect(await screen.findByTestId("viewer")).toBeTruthy();
  });

  it("says each kind is empty", async () => {
    await showLibrary();
    expect((await screen.findByTestId("shared-media-empty")).textContent).toBe("No photos or videos");
    segment("Voice");
    expect(screen.getByTestId("shared-media-empty").textContent).toBe("No voice messages");
    segment("Files");
    expect(screen.getByTestId("shared-media-empty").textContent).toBe("No files");
    segment("Links");
    await waitFor(() => expect(screen.getByTestId("shared-media-links").textContent).toContain("example.com"));
  });

  it("shows the pictures by month, voice messages and files that lead to their message", async () => {
    const ids: Record<string, string> = {};
    const { went } = await showLibrary(async (backend, group, scopeId) => {
      await unwrap(backend.commands.setMediaConnectivity(true));
      await unwrap(backend.commands.setMediaAutoDownload(scopeId, "image", "wifiAndCellular"));
      ids.picture = attach(backend, group, "image/png", "photo.png");
      ids.voice = attach(backend, group, "audio/ogg", "note.ogg");
      ids.file = attach(backend, group, "application/pdf", "plan.pdf");
    });
    const tile = await screen.findByTestId(`shared-media-tile-${ids.picture}:0`);
    await waitFor(() => expect(tile.querySelector("img")).toBeTruthy());
    expect(screen.getByRole("heading", { level: 3 }).textContent).toMatch(/\d{4}/);

    segment("Voice");
    fireEvent.click(screen.getByRole("button", { name: "Go to message: Voice message" }));
    segment("Files");
    const file = screen.getByTestId(`shared-media-row-${ids.file}:0`);
    expect(file.textContent).toContain("plan.pdf");
    expect(file.textContent).toContain("application/pdf · ");
    fireEvent.click(file);
    expect(went).toEqual([ids.voice, ids.file]);
  });

  it("waits for a tap on a picture that is not downloaded automatically now, then shows it and opens it", async () => {
    const ids: Record<string, string> = {};
    await showLibrary(async (backend, group, scopeId) => {
      await unwrap(backend.commands.setMediaAutoDownload(scopeId, "image", "never"));
      ids.picture = attach(backend, group, "image/png", "photo.png");
    });
    const tile = await screen.findByRole("button", { name: "Load photo.png" });
    expect(tile.dataset.state).toBe("waiting");
    expect(screen.queryByTestId("viewer")).toBeNull();
    fireEvent.click(tile);
    await waitFor(() => expect(screen.getByTestId(`shared-media-tile-${ids.picture}:0`).querySelector("img")).toBeTruthy());
    // Once it is there the viewer opens on it (GroupSharedMediaThumbnail: load, then onOpen).
    expect(await screen.findByTestId("viewer")).toBeTruthy();
  });

  describe("asks for a picture only while its tile is on the screen", () => {
    /** Tiles are off the screen until `show` says otherwise. */
    function observeTiles() {
      const watched: { element: Element; report: (seen: boolean) => void }[] = [];
      vi.stubGlobal(
        "IntersectionObserver",
        class {
          constructor(private readonly callback: (entries: { isIntersecting: boolean }[]) => void) {}
          observe(element: Element) {
            watched.push({ element, report: (seen) => this.callback([{ isIntersecting: seen }]) });
          }
          disconnect() {}
        },
      );
      return (tile: Element) => act(() => watched.filter(({ element }) => element === tile).forEach(({ report }) => report(true)));
    }
    afterEach(() => vi.unstubAllGlobals());

    it("on the screen it is asked for, and not before (GroupSharedMediaThumbnail's task runs on appear)", async () => {
      const show = observeTiles();
      const ids: Record<string, string> = {};
      const { backend } = await showLibrary(async (backend, group) => {
        await unwrap(backend.commands.setMediaConnectivity(true));
        ids.picture = attach(backend, group, "image/png", "photo.png");
      });
      const tile = await screen.findByTestId(`shared-media-tile-${ids.picture}:0`);
      expect(tile.dataset.state).toBe("idle");
      expect(backend.calls("attachmentLocalAssets")).toHaveLength(0);
      expect(backend.calls("requestAutomaticAttachment")).toHaveLength(0);
      show(tile);
      await waitFor(() => expect(tile.dataset.state).toBe("shown"));
      const picture = tile.querySelector("img");
      expect(picture?.getAttribute("loading")).toBe("lazy");
      expect(picture?.getAttribute("decoding")).toBe("async");
    });

    it("asks again when images may come by themselves again (keyed on attachmentPolicyRevision)", async () => {
      const show = observeTiles();
      const ids: Record<string, string> = {};
      const { backend, scopeId } = await showLibrary(async (backend, group, scopeId) => {
        await unwrap(backend.commands.setMediaConnectivity(true));
        await unwrap(backend.commands.setMediaAutoDownload(scopeId, "image", "never"));
        ids.picture = attach(backend, group, "image/png", "photo.png");
      });
      const tile = await screen.findByTestId(`shared-media-tile-${ids.picture}:0`);
      show(tile);
      await waitFor(() => expect(tile.dataset.state).toBe("waiting"));
      expect(tile.getAttribute("aria-label")).toBe("Load photo.png");
      await act(async () => {
        await unwrap(backend.commands.setMediaAutoDownload(scopeId, "image", "wifiAndCellular"));
      });
      await waitFor(() => expect(tile.dataset.state).toBe("shown"));
      expect(screen.queryByTestId("viewer")).toBeNull();
    });

    it("never takes a picture larger than a bubble's, imageByteLimit", async () => {
      const show = observeTiles();
      const ids: Record<string, string> = {};
      const { backend } = await showLibrary(async (backend, group) => {
        await unwrap(backend.commands.setMediaConnectivity(true));
        ids.picture = attach(backend, group, "image/png", "huge.png");
        const real = backend.commands.attachmentLocalAssets.bind(backend.commands);
        vi.spyOn(backend.commands, "attachmentLocalAssets").mockImplementation(async (...args) => {
          const answer = await real(...args);
          if (answer.status !== "ok") return answer;
          return { ...answer, data: answer.data.map((one) => (one.reference ? { ...one, byteCount: imageByteLimit + 1 } : one)) };
        });
      });
      const tile = await screen.findByTestId(`shared-media-tile-${ids.picture}:0`);
      show(tile);
      await waitFor(() => expect(tile.dataset.state).toBe("tooLarge"));
      expect(tile.querySelector("img")).toBeNull();
      expect(backend.calls("requestAutomaticAttachment").length).toBeGreaterThan(0);
    });
  });

  it("says that shared media could not be loaded, and loads them again", async () => {
    await showLibrary((backend, group) => {
      attach(backend, group, "image/png", "photo.png");
      backend.fail("attachmentHistoryPage", { code: "AccountWorkerBusy" });
    });
    const failed = await screen.findByTestId("shared-media-failed");
    expect(failed.textContent).toContain("Shared media unavailable");
    expect(failed.textContent).toContain("Couldn't load shared media.");
    fireEvent.click(within(failed).getByRole("button", { name: "Retry" }));
    expect(await screen.findByRole("button", { name: "photo.png" })).toBeTruthy();
  });

  it("lists the links, leads to their message, and opens one after asking, warning of a host that may mislead", async () => {
    const opened = vi.spyOn(window, "open").mockReturnValue(null);
    const { went } = await showLibrary((backend, group) => {
      backend.receiveMessage(group, "look at https://xn--80ak6aa92e.com/path");
    });
    segment("Links");
    const warning = await screen.findByTestId("idn-warning");
    expect(warning.getAttribute("aria-label")).toBe("This address uses international characters and may be misleading.");
    const [first] = screen.getAllByRole("button", { name: /^Go to message: / });
    fireEvent.click(first!);
    expect(went.length).toBe(1);
    const [open] = screen.getAllByRole("button", { name: "Open Link" });
    fireEvent.click(open!);
    const asked = await screen.findByRole("alertdialog", { name: "Open this link?" });
    expect(asked.textContent).toContain("https://xn--80ak6aa92e.com/path");
    expect(asked.textContent).toContain("may be misleading");
    fireEvent.click(within(asked).getByTestId("confirm"));
    expect(opened).toHaveBeenCalled();
  });

  it("says that the links could not be read, and reads them again", async () => {
    await showLibrary((backend) => backend.fail("timelineMessages", { code: "AccountWorkerBusy" }));
    segment("Links");
    const failed = await screen.findByTestId("shared-media-failed");
    expect(failed.textContent).toContain("Couldn't load links.");
    fireEvent.click(within(failed).getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(screen.getByTestId("shared-media-links").textContent).toContain("example.com"));
  });
});

