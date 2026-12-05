// SPDX-License-Identifier: AGPL-3.0-only
// The libraries, the pickers, stickers in bubbles and custom emoji, with the fake back end. How it looks is in
// tests/browser/emoji.spec.ts.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { StickerPack } from "../../backend/backend";
import { unwrap } from "../../backend/call";
import { BackendProvider } from "../../backend/context";
import { createFakeBackend, type FakeBackend } from "../../backend/fake";
import { seedChats } from "../../backend/fake/chats";
import { setLanguage } from "../../i18n";
import { translations } from "../../i18n/language";
import { Icon, toasts } from "../../ui";
import { quickKey } from "../conversation/actions/quickReactions";
import { Message } from "../conversation/messages/Message";
import { Timeline } from "../conversation/timeline/Timeline";
import { useConversationWindow } from "../conversation/timeline/useConversationWindow";
import { self } from "../media/fixtures";
import * as catalog from "./catalog";
import { ComposerTray } from "./ComposerTray";
import { EmojiPicker, EmojiPickerSheet } from "./EmojiPicker";
import { EmojiSetsBrowser } from "./EmojiSets";
import { customEmojiEvent, refOf, stickerEvents } from "./fixtures";
import { libraryOf } from "./library";
import { StickerMessage } from "./Pictures";
import { recentsKey } from "./rules";
import { StickerPicker } from "./StickerPacks";
import { useEmoji } from "./useEmoji";

vi.mock("./catalog", async (original) => {
  const real = await original<typeof import("./catalog")>();
  return { ...real, loadCatalog: vi.fn(real.loadCatalog) };
});

const groupIdHex = seedChats(self).find(({ row }) => row.title === "Book club")?.row.groupIdHex ?? "";
const actions = { openProfile: vi.fn(), openChat: vi.fn(), openExternal: vi.fn() };

afterEach(() => {
  cleanup();
  toasts.dismiss();
  localStorage.clear();
  setLanguage("system");
  delete translations.de;
  vi.useRealTimers();
});

async function scope(backend: FakeBackend = createFakeBackend()) {
  const { scopeId } = await unwrap(backend.commands.activateAccountScope(self));
  const packs = await unwrap(backend.commands.stickerPacks(scopeId, false, null, null));
  return { backend, scopeId, packs: packs as StickerPack[] };
}

const within_ = (backend: FakeBackend, children: React.ReactNode) => render(<BackendProvider backend={backend}>{children}</BackendProvider>);

describe("the library", () => {
  it("keeps a sticker that failed failed until a retry, and asks once for one asked twice", async () => {
    const { backend, scopeId, packs } = await scope();
    const library = libraryOf(backend, scopeId);
    const [cats] = packs;
    if (!cats) throw new Error("no pack");
    const ref = refOf(cats);
    backend.fail("fetchStickerAsset", { code: "StickerNetwork", details: "" });
    expect(await library.loadSticker(ref)).toBeNull();
    expect(await library.loadSticker(ref)).toBeNull();
    expect(backend.calls("fetchStickerAsset")).toHaveLength(1);
    const [first, second] = await Promise.all([library.loadSticker(ref, true), library.loadSticker(ref, true)]);
    expect(first?.url).toMatch(/^data:/);
    expect(second?.url).toBe(first?.url);
    expect(backend.calls("fetchStickerAsset")).toHaveLength(2);
    expect(first?.sticker?.emoji).toBe("😺");
  });

  it("starts empty for another scope, and reads the relays once unless asked again", async () => {
    const { backend, scopeId } = await scope();
    const library = libraryOf(backend, scopeId);
    await library.loadPacks();
    expect(library.snapshot().packs.map(({ title }) => title)).toEqual(["Everyday cats"]);
    await Promise.all([library.syncPacks(), library.syncPacks()]);
    await library.syncPacks();
    expect(backend.calls("syncStickerPacks")).toHaveLength(1);
    await library.syncPacks(true);
    expect(backend.calls("syncStickerPacks")).toHaveLength(2);
    expect(libraryOf(backend, "another").snapshot().packsLoaded).toBe(false);
    expect(libraryOf(backend, scopeId)).not.toBe(library);
  });

  it("says how far an install is, and a cancelled one changes nothing", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { backend, scopeId } = await scope();
    const library = libraryOf(backend, scopeId);
    const [blobs] = await unwrap(backend.commands.emojiSets(scopeId, false, null, null));
    if (!blobs) throw new Error("no set");
    backend.holdInstalls(true);
    const installing = library.installSet(blobs);
    expect(library.snapshot().progress[blobs.coordinate]).toEqual({ completedEmoji: 0, totalEmoji: 2, transferredBytes: 0 });
    await expect(library.installSet(blobs)).rejects.toThrow();
    library.cancelInstall(blobs.coordinate);
    await expect(installing).rejects.toMatchObject({ answered: { code: "EmojiSetInstallCancelled" } });
    expect(library.snapshot().progress).toEqual({});
    backend.holdInstalls(false);
    await library.loadSets();
    expect(library.snapshot().sets).toEqual([]);
    const result = await library.installSet(blobs);
    expect(result.installedCount).toBe(2);
    expect(library.snapshot().sets.map(({ coordinate }) => coordinate)).toEqual([blobs.coordinate]);
    expect(library.snapshot().installedEmoji.map(({ shortcode }) => shortcode)).toEqual(["wave", "blob_cat"]);
  });
});

describe("the emoji picker", () => {
  it("says when the catalog cannot be loaded", async () => {
    vi.mocked(catalog.loadCatalog).mockRejectedValueOnce(new Error("gone"));
    const { backend } = await scope();
    within_(backend, <EmojiPicker showsSearch onPick={vi.fn()} />);
    expect(await screen.findByText("Emoji unavailable")).toBeTruthy();
    expect(screen.getByText("The emoji catalog could not be loaded.")).toBeTruthy();
  });

  it("shows loading first, then recently used, and remembers a pick", async () => {
    const { backend } = await scope();
    const onPick = vi.fn();
    within_(backend, <EmojiPicker showsSearch onPick={onPick} />);
    expect(screen.getByRole("status")).toBeTruthy();
    // The usual reactions are recently used before anything was picked, and in their group too.
    expect(await screen.findAllByRole("button", { name: "red heart" })).toHaveLength(2);
    fireEvent.click(await screen.findByRole("button", { name: "grinning face" }));
    expect(onPick).toHaveBeenCalledWith("😀");
    expect(JSON.parse(localStorage.getItem(recentsKey) ?? "[]")[0]).toBe("😀");
    expect(screen.getAllByRole("button", { name: "grinning face" })).toHaveLength(2);
  });

  it("picks a reaction, and saves the six quick reactions", async () => {
    const { backend, scopeId } = await scope();
    const onPick = vi.fn();
    const onClose = vi.fn();
    within_(backend, <EmojiPickerSheet scopeId={scopeId} onPick={onPick} onClose={onClose} />);
    fireEvent.click((await screen.findAllByRole("button", { name: "fire" }))[0] as HTMLElement);
    expect(onPick).toHaveBeenCalledWith("🔥");
    expect(onClose).toHaveBeenCalled();
    cleanup();

    within_(backend, <EmojiPickerSheet scopeId={scopeId} onPick={onPick} onClose={onClose} />);
    fireEvent.click(screen.getByTestId("customize-reactions"));
    fireEvent.click(screen.getByRole("button", { name: "Change quick reaction 2" }));
    fireEvent.click((await screen.findAllByRole("button", { name: "red heart" }))[0] as HTMLElement);
    // The heart was first: the two change places.
    expect(screen.getAllByTestId("quick-slot").map((slot) => slot.textContent)).toEqual(["👍", "❤️", "😂", "😮", "😢", "🙏"]);
    fireEvent.click(screen.getByTestId("quick-done"));
    expect(JSON.parse(localStorage.getItem(quickKey) ?? "[]")).toEqual(["👍", "❤️", "😂", "😮", "😢", "🙏"]);
  });
});

describe("the tray", () => {
  it("offers stickers only where something can be sent, and sends one", async () => {
    const { backend, scopeId } = await scope();
    const onSticker = vi.fn();
    const props = { scopeId, onEmoji: vi.fn(), onDeleteBackward: vi.fn(), onSticker, onBrowsePacks: vi.fn() };
    const { rerender } = within_(backend, <ComposerTray {...props} canSendStickers={false} />);
    expect(screen.queryByTestId("tray-tab-stickers")).toBeNull();
    rerender(
      <BackendProvider backend={backend}>
        <ComposerTray {...props} canSendStickers />
      </BackendProvider>,
    );
    fireEvent.click(screen.getByTestId("tray-tab-stickers"));
    const cells = await screen.findAllByTestId("sticker-cell");
    expect(cells).toHaveLength(4);
    fireEvent.click(cells[1] as HTMLElement);
    expect(onSticker).toHaveBeenCalledWith(expect.objectContaining({ shortcode: "cats_2" }));
  });

  it("switches with pressed buttons, not a tablist, and deletes with a backspace glyph", async () => {
    const { backend, scopeId } = await scope();
    const onDeleteBackward = vi.fn();
    const props = { scopeId, onEmoji: vi.fn(), onDeleteBackward, onSticker: vi.fn(), onBrowsePacks: vi.fn() };
    within_(backend, <ComposerTray {...props} canSendStickers />);
    const tray = screen.getByTestId("composer-tray");
    expect(tray.querySelector("[role=tab], [role=tablist], [role=tabpanel]")).toBeNull();
    const emoji = screen.getByTestId("tray-tab-emoji");
    const stickers = screen.getByTestId("tray-tab-stickers");
    expect([emoji.getAttribute("aria-pressed"), stickers.getAttribute("aria-pressed")]).toEqual(["true", "false"]);
    expect(screen.getByTestId("tray-body").getAttribute("aria-label")).toBe("Emoji");
    // The delete key draws the backspace glyph, not the close cross.
    const remove = await screen.findByTestId("emoji-delete");
    const drawn = remove.querySelector("svg")?.innerHTML;
    expect(drawn).toBe(render(<Icon name="backspace" />).container.querySelector("svg")?.innerHTML);
    fireEvent.click(remove);
    expect(onDeleteBackward).toHaveBeenCalledOnce();
    fireEvent.click(stickers);
    expect([emoji.getAttribute("aria-pressed"), stickers.getAttribute("aria-pressed")]).toEqual(["false", "true"]);
    expect(screen.getByTestId("tray-body").getAttribute("aria-label")).toBe("Stickers");
  });

  it("waits for the first sync before it says there are no stickers", async () => {
    const { backend, scopeId, packs } = await scope();
    await unwrap(backend.commands.uninstallStickerPack(scopeId, packs[0]?.coordinate ?? ""));
    const onBrowse = vi.fn();
    within_(backend, <StickerPicker scopeId={scopeId} onSend={vi.fn()} onBrowse={onBrowse} />);
    expect(screen.getByTestId("sticker-picker-loading")).toBeTruthy();
    expect(await screen.findByText("No Stickers")).toBeTruthy();
    fireEvent.click(screen.getByTestId("browse-packs"));
    expect(onBrowse).toHaveBeenCalled();
  });

  it("sends a sticker as a reply to what is answered, and says when it could not", async () => {
    const { backend, scopeId, packs } = await scope();
    const [target] = (await unwrap(backend.commands.timelineMessages(scopeId, { groupIdHex }))).messages;
    const composing = {
      state: { replyTo: target?.messageIdHex ?? null, text: "" },
      availability: { canSend: true, inactive: null, blocked: null },
      model: { setText: vi.fn(), setReply: vi.fn() },
    } as unknown as Parameters<typeof useEmoji>[0]["composing"];
    function Screen() {
      const emoji = useEmoji({ scopeId, accountIdHex: self, groupIdHex, composing, composer: { current: null } });
      return (
        <>
          {emoji.button}
          {emoji.tray}
        </>
      );
    }
    within_(backend, <Screen />);
    fireEvent.click(screen.getByTestId("emoji-button"));
    fireEvent.click(screen.getByTestId("tray-tab-stickers"));
    fireEvent.click((await screen.findAllByTestId("sticker-cell"))[0] as HTMLElement);
    await waitFor(() => expect(backend.calls("sendSticker")).toHaveLength(1));
    const [, , ref, tags] = backend.calls("sendSticker")[0] ?? [];
    expect(ref).toEqual(refOf(packs[0] as StickerPack));
    expect(tags).toEqual([
      ["e", target?.messageIdHex],
      ["q", target?.messageIdHex],
    ]);
    await waitFor(() => expect(composing.model.setReply).toHaveBeenCalledWith(null));
    expect(screen.queryByTestId("composer-tray")).toBeNull();

    backend.fail("sendSticker", { code: "StickerNotFound" });
    fireEvent.click(screen.getByTestId("emoji-button"));
    fireEvent.click(screen.getByTestId("tray-tab-stickers"));
    fireEvent.click((await screen.findAllByTestId("sticker-cell"))[0] as HTMLElement);
    await waitFor(() => expect(toasts.active()?.title).toBe("Couldn't send the sticker."));
  });
});

describe("a sticker in a message", () => {
  it("of a pack that is not installed waits for a tap; a failure offers a retry", async () => {
    const { backend, scopeId, packs } = await scope();
    const garden = packs[1] as StickerPack;
    within_(backend, <StickerMessage scopeId={scopeId} sticker={refOf(garden)} mine={false} />);
    const load = await screen.findByTestId("sticker-load");
    expect(load.getAttribute("aria-label")).toBe("Sticker, Tap to load sticker");
    expect(backend.calls("fetchStickerAsset")).toHaveLength(0);
    backend.fail("fetchStickerAsset", { code: "StickerNetwork", details: "" });
    fireEvent.click(load);
    fireEvent.click(await screen.findByTestId("sticker-retry"));
    expect((await screen.findByTestId("sticker-picture")).getAttribute("alt")).toBe("🌱 Sticker");
  });

  it("of an installed pack waits too while images are set to never; the user's own never does", async () => {
    const { backend, scopeId, packs } = await scope();
    const cats = packs[0] as StickerPack;
    await unwrap(backend.commands.setMediaConnectivity(true));
    await unwrap(backend.commands.setMediaAutoDownload(scopeId, "image", "never"));
    within_(backend, <StickerMessage scopeId={scopeId} sticker={refOf(cats, 1)} mine={false} />);
    const load = await screen.findByTestId("sticker-load");
    expect(load.getAttribute("aria-label")).toBe("Sticker, Tap to load sticker");
    expect(backend.calls("fetchStickerAsset")).toHaveLength(0);
    within_(backend, <StickerMessage scopeId={scopeId} sticker={refOf(cats, 2)} mine />);
    expect(await screen.findByTestId("sticker-picture")).toBeTruthy();
    cleanup();

    // The same with images allowed: it comes by itself.
    const other = await scope();
    await unwrap(other.backend.commands.setMediaConnectivity(true));
    within_(other.backend, <StickerMessage scopeId={other.scopeId} sticker={refOf(cats, 1)} mine={false} />);
    expect((await screen.findByTestId("sticker-picture")).getAttribute("alt")).toBe("😹 Sticker");
  });

  it("of an installed pack waits without a connection, and comes by itself once images may come again", async () => {
    const { backend, scopeId, packs } = await scope();
    const cats = packs[0] as StickerPack;
    within_(backend, <StickerMessage scopeId={scopeId} sticker={refOf(cats, 1)} mine={false} />);
    expect(await screen.findByTestId("sticker-load")).toBeTruthy();
    await act(async () => {
      await unwrap(backend.commands.setMediaAutoDownload(scopeId, "image", "never"));
      await unwrap(backend.commands.setMediaConnectivity(true));
    });
    expect(screen.getByTestId("sticker-load")).toBeTruthy();
    expect(backend.calls("fetchStickerAsset")).toHaveLength(0);
    // attachmentPermissionChanged: what is on the screen is asked again (MediaAutoDownloadStore.shouldAutoDownload(.image)).
    await act(async () => {
      await unwrap(backend.commands.setMediaAutoDownload(scopeId, "image", "wifiOnly"));
    });
    expect((await screen.findByTestId("sticker-picture")).getAttribute("alt")).toBe("😹 Sticker");
    expect(backend.calls("mediaAutoDownloadsNow").every(([, kind]) => kind === "image")).toBe(true);
  });

  it("and custom emoji are drawn in the timeline", async () => {
    const { backend, scopeId, packs } = await scope();
    await backend.commands.setMediaConnectivity(true);
    for (const event of stickerEvents(packs)) backend.receiveEvent(groupIdHex, event);
    function Screen() {
      const open = useConversationWindow({ scopeId, groupIdHex });
      const emoji = useEmoji({
        scopeId,
        accountIdHex: self,
        groupIdHex,
        composing: { state: { replyTo: null, text: "" }, availability: null, model: { setText: vi.fn(), setReply: vi.fn() } } as never,
        composer: { current: null },
      });
      return (
        <Timeline
          open={open}
          renderMessage={(row) => (
            <Message
              {...row}
              ownAccountIdHex={self}
              group
              actions={actions}
              parts={{ sticker: emoji.sticker, text: emoji.text, attachments: (one) => emoji.attachments(one) ?? <i data-testid="grid" /> }}
            />
          )}
        />
      );
    }
    within_(backend, <Screen />);
    await waitFor(() => expect(screen.getAllByTestId("sticker-message")).toHaveLength(3));
    const text = await screen.findByTestId("custom-emoji-text");
    expect(text.textContent).toContain(":ghost:");
    await waitFor(() => expect(within(text).getAllByTestId("custom-emoji")).toHaveLength(2));
    expect(screen.queryByTestId("grid")).toBeNull();
    expect(customEmojiEvent().timeline.tags).toHaveLength(3);
  });
});

describe("emoji sets", () => {
  it("opened, are installed with what could not be used said, and removed", async () => {
    const { backend, scopeId } = await scope();
    within_(backend, <EmojiSetsBrowser scopeId={scopeId} onClose={vi.fn()} />);
    const rows = await screen.findAllByTestId("emoji-set-row");
    // Text only until a set is opened.
    expect(backend.calls("fetchEmojiSetAsset")).toHaveLength(0);
    fireEvent.click(rows[0] as HTMLElement);
    expect(await screen.findByText("Pictures come from emoji.example.")).toBeTruthy();
    await waitFor(() => expect(backend.calls("fetchEmojiSetAsset")).toHaveLength(2));
    fireEvent.click(screen.getByTestId("set-install"));
    expect(await screen.findByText("1 emoji couldn’t be installed.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "OK" }));
    fireEvent.click(await screen.findByTestId("set-remove"));
    expect(screen.getByText("Its emoji leave your picker. Messages you already sent keep them.")).toBeTruthy();
    fireEvent.click(screen.getByTestId("confirm"));
    expect(await screen.findByTestId("set-install")).toBeTruthy();
    expect(backend.calls("uninstallEmojiSet")).toHaveLength(1);
  });

  it("show the version there is now when the one shown changed", async () => {
    const { backend, scopeId } = await scope();
    within_(backend, <EmojiSetsBrowser scopeId={scopeId} onClose={vi.fn()} />);
    fireEvent.click((await screen.findAllByTestId("emoji-set-row"))[0] as HTMLElement);
    backend.fail("installEmojiSet", { code: "EmojiSetChanged", currentEventIdHex: "ab".repeat(32) });
    fireEvent.click(await screen.findByTestId("set-install"));
    expect(await screen.findByRole("alertdialog")).toBeTruthy();
    await act(async () => undefined);
    expect(backend.calls("emojiSet").length).toBeGreaterThan(0);
  });
});

describe("text", () => {
  it("goes through the translation layer", async () => {
    translations.de = { "emoji.no-stickers": "Keine Sticker", "emoji.stickers": "Sticker" };
    setLanguage("de");
    const { backend, scopeId, packs } = await scope();
    await unwrap(backend.commands.uninstallStickerPack(scopeId, packs[0]?.coordinate ?? ""));
    within_(backend, <StickerPicker scopeId={scopeId} onSend={vi.fn()} onBrowse={vi.fn()} />);
    expect(await screen.findByText("Keine Sticker")).toBeTruthy();
  });
});
