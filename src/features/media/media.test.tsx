// SPDX-License-Identifier: AGPL-3.0-only
// Media in bubbles and the viewer, with the fake back end. How it looks is in tests/browser/media.spec.ts.
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { TimelineMessageRecord } from "../../backend/backend";
import { unwrap } from "../../backend/call";
import { BackendProvider } from "../../backend/context";
import { changeDeviceSettings, forgetDeviceSettings } from "../../backend/deviceSettings";
import { createFakeBackend, type FakeBackend, fakePhone } from "../../backend/fake";
import type { FakePhone } from "../../backend/fake/areas/phone";
import { fakeShare } from "../../backend/fake/areas/share";
import { fakeGif } from "../../backend/fake/attachments";
import { createTauriBackend } from "../../backend/tauri";
import { seedChats } from "../../backend/fake/chats";
import { asPreview } from "../../backend/fake/content";
import type { FakeEvent } from "../../backend/fake/conversations";
import { setLanguage } from "../../i18n";
import { translations } from "../../i18n/language";
import { toasts } from "../../ui";
import { Message } from "../conversation/messages/Message";
import { quoteOf } from "../conversation/messages/rules";
import { Timeline } from "../conversation/timeline/Timeline";
import { useConversationWindow } from "../conversation/timeline/useConversationWindow";
import { ana, fakeReference, self, withMedia } from "./fixtures";
import { requestedGifs } from "./giphy";
import { slotsOf } from "./rules";
import { useMedia } from "./useMedia";
import { Viewer } from "./Viewer";

const groupIdHex = seedChats(self).find(({ row }) => row.title === "Book club")?.row.groupIdHex ?? "";
const actions = { openProfile: vi.fn(), openChat: vi.fn(), openExternal: vi.fn() };

afterEach(() => {
  forgetDeviceSettings();
  cleanup();
  toasts.dismiss();
  localStorage.clear();
  requestedGifs.clear();
  setLanguage("system");
  delete translations.de;
  vi.restoreAllMocks();
});

interface Shown {
  backend: FakeBackend;
  ids: string[];
  showMessage: ReturnType<typeof vi.fn>;
}

interface ShowOptions {
  online?: boolean;
  /** Deleted for the user here: the core leaves it out from then on, what was read before may still have it. */
  hidden?: Set<string>;
  remoteGif?: FakeBackend["remoteGif"];
  phone?: boolean | FakePhone;
  deleteFlow?: (row: TimelineMessageRecord) => (() => void) | null;
  forward?: (row: TimelineMessageRecord) => void;
}

async function show(
  events: FakeEvent[],
  { online = true, hidden = new Set<string>(), remoteGif, phone = false, deleteFlow, forward }: ShowOptions = {},
): Promise<Shown> {
  const backend = createFakeBackend({}, { phone: phone === true ? fakePhone() : phone || null });
  if (remoteGif) backend.remoteGif = remoteGif;
  const { scopeId } = await unwrap(backend.commands.activateAccountScope(self));
  if (online) await backend.commands.setMediaConnectivity(true);
  const ids = events.map((event) => backend.receiveEvent(groupIdHex, event));
  const showMessage = vi.fn();
  function Screen() {
    const open = useConversationWindow({ scopeId, groupIdHex });
    const media = useMedia({ open, scopeId, groupIdHex, hidden, showMessage, deleteFlow, forward });
    return (
      <>
        <Timeline
          open={open}
          renderMessage={(row) => (
            <Message {...row} ownAccountIdHex={self} group actions={actions} parts={{ attachments: media.attachments, text: media.text }} />
          )}
        />
        {media.layer}
      </>
    );
  }
  render(
    <BackendProvider backend={backend}>
      <Screen />
    </BackendProvider>,
  );
  await screen.findAllByTestId("timeline-row");
  return { backend, ids, showMessage };
}

const photo = (name = "a.jpg") => fakeReference(name, "image/jpeg", { dim: "1600x900" });
const tile = (index = 0) => screen.getAllByTestId("media-tile")[index] as HTMLElement;
const stateOf = (index = 0) => tile(index).getAttribute("data-state");
const target = (id: string, attachmentIndex = 0) => ({ messageIdHex: id, sourceMessageIdHex: id, attachmentIndex });

describe("a picture in a bubble", () => {
  it("is downloaded by itself where the app may, and shown", async () => {
    const { backend } = await show([withMedia(ana, "Look", photo())]);
    await waitFor(() => expect(stateOf()).toBe("ready"));
    expect(within(tile()).getByTestId("media-image")).toBeTruthy();
    expect(backend.calls("requestAutomaticAttachment")).toHaveLength(1);
    expect(tile().style.width).toBe("236px");
    expect(tile().style.height).toBe("133px");
  });

  it("waits for a press where it may not, which downloads it without opening it", async () => {
    const { backend } = await show([withMedia(ana, "", photo())], { online: false });
    await waitFor(() => expect(stateOf()).toBe("tap"));
    expect(tile().getAttribute("aria-label")).toBe("Image, Tap to download");
    fireEvent.click(tile());
    await waitFor(() => expect(stateOf()).toBe("ready"));
    expect(backend.calls("requestExplicitAttachment")).toHaveLength(1);
    expect(screen.queryByTestId("viewer")).toBeNull();
  });

  it("is downloaded when the app may again", async () => {
    const { backend } = await show([withMedia(ana, "", photo())], { online: false });
    await waitFor(() => expect(stateOf()).toBe("tap"));
    await act(() => backend.commands.setMediaConnectivity(true));
    await waitFor(() => expect(stateOf()).toBe("ready"));
  });

  it("offers a retry when a press failed, which downloads it again", async () => {
    const { backend, ids } = await show([withMedia(ana, "", photo())], { online: false });
    await waitFor(() => expect(stateOf()).toBe("tap"));
    const [id = ""] = ids;
    backend.setAttachment(groupIdHex, target(id), { state: "failed" });
    fireEvent.click(tile());
    await waitFor(() => expect(stateOf()).toBe("failed"));
    expect(tile().getAttribute("aria-label")).toBe("Image, Try again");
    fireEvent.click(tile());
    expect(await screen.findByTestId("viewer")).toBeTruthy();
    expect(backend.calls("downloadAttachmentAgain")).toHaveLength(1);
  });

  // #466: a download that failed for the network, also one that started by itself, offers a retry.
  it("offers to try again when a download that started by itself failed", async () => {
    const { backend, ids } = await show([withMedia(ana, "", photo())], { online: false });
    await waitFor(() => expect(stateOf()).toBe("tap"));
    const [id = ""] = ids;
    backend.setAttachment(groupIdHex, target(id), { state: "failed", attempt: 2 });
    await act(() => backend.commands.setMediaConnectivity(true));
    await waitFor(() => expect(stateOf()).toBe("failed"));
    expect(within(tile()).getByTestId("media-try-again").textContent).toBe("Try again");
    expect(backend.calls("requestExplicitAttachment")).toHaveLength(0);
    fireEvent.click(tile());
    await waitFor(() => expect(backend.calls("downloadAttachmentAgain")).toHaveLength(1));
    expect(await screen.findByTestId("viewer")).toBeTruthy();
  });

  // #466: sent before this device was linked, and no key came with the history.
  it("says when this device has no key to open it, instead of staying a blur", async () => {
    const { backend, ids } = await show(
      [withMedia(ana, "", fakeReference("a.jpg", "image/jpeg", { thumbhash: "1QcSHQRnh493V4dIh4eXh1h4kJUI" }))],
      { online: false },
    );
    await waitFor(() => expect(stateOf()).toBe("tap"));
    const [id = ""] = ids;
    backend.setAttachment(groupIdHex, target(id), { state: "retryScheduled", attempt: 0, keyUnavailable: true });
    await act(() => backend.commands.setMediaConnectivity(true));
    await waitFor(() => expect(stateOf()).toBe("noKey"));
    expect(within(tile()).getByTestId("media-no-key").textContent).toBe("Can't open this photo on this device");
    expect(tile().getAttribute("aria-label")).toBe("Image, Can't open this photo on this device");
    expect(within(tile()).getByTestId("thumbhash")).toBeTruthy();
    expect(within(tile()).queryByTestId("media-try-again")).toBeNull();

    // A press asks once more; without a key it stays so, and nothing opens.
    fireEvent.click(tile());
    await waitFor(() => expect(backend.calls("downloadAttachmentAgain")).toHaveLength(1));
    await waitFor(() => expect(stateOf()).toBe("noKey"));
    expect(screen.queryByTestId("viewer")).toBeNull();

    // Also when the download has given up, and in Danish.
    backend.setAttachment(groupIdHex, target(id), { state: "failed", attempt: 0, keyUnavailable: true });
    act(() => setLanguage("da"));
    await waitFor(() => expect(within(tile()).getByTestId("media-no-key").textContent).toBe("Billedet kan ikke åbnes på denne enhed"));
  });

  it("of a message that is not delivered yet cannot be pressed", async () => {
    await show([{ timeline: { ...withMedia(self, "", photo()).timeline, sourceMessageIdHex: null } }]);
    expect(tile()).toHaveProperty("disabled", true);
  });

  it("can be rejected, and says why", async () => {
    await show([
      withMedia(ana, "", { type: "rejected", attachmentIndex: 0, rejection: { kind: "unsupportedFormat", detail: "x" } }),
    ]);
    expect(screen.getByTestId("media-rejected").textContent).toBe("Unsupported attachment.");
  });

  it("has its blurred picture until it is there", async () => {
    await show([withMedia(ana, "", fakeReference("a.jpg", "image/jpeg", { thumbhash: "1QcSHQRnh493V4dIh4eXh1h4kJUI" }))], { online: false });
    expect(within(tile()).getByTestId("thumbhash")).toBeTruthy();
  });
});

describe("an album", () => {
  it("shows five, and how many more there are", async () => {
    await show([withMedia(ana, "", ...Array.from({ length: 7 }, (_, index) => photo(`${index}.jpg`)))]);
    expect(screen.getAllByTestId("media-tile")).toHaveLength(5);
    expect(tile(4).textContent).toContain("+2");
    expect(tile(4).getAttribute("aria-label")).toBe("Image, 2 more");
  });

  it("opens the viewer at the picture that was pressed, and pages through all of the chat's", async () => {
    await show([withMedia(ana, "First", photo("one.jpg")), withMedia(ana, "", ...["two.jpg", "three.jpg"].map((name) => photo(name)))]);
    await waitFor(() => expect(stateOf(1)).toBe("ready"));
    fireEvent.click(tile(1));
    const viewer = await screen.findByTestId("viewer");
    await waitFor(() => expect(within(viewer).getByTestId("viewer-page").textContent).toBe("2 of 3"));
    fireEvent.keyDown(viewer.querySelector(".viewer") as Element, { key: "ArrowLeft" });
    await waitFor(() => expect(within(viewer).getByTestId("viewer-page").textContent).toBe("1 of 3"));
    expect(within(viewer).getByTestId("viewer-caption").textContent).toBe("First");
  });
});

describe("the viewer", () => {
  async function opened(events = [withMedia(ana, "Sunset", photo())], options: ShowOptions = {}) {
    const shown = await show(events, options);
    await waitFor(() => expect(stateOf()).toBe("ready"));
    fireEvent.click(tile());
    const viewer = await screen.findByTestId("viewer");
    await waitFor(() => expect(within(viewer).getByTestId("viewer-image")).toBeTruthy());
    return { ...shown, viewer };
  }

  it("says who sent it and when, and closes", async () => {
    const { viewer } = await opened();
    expect(within(viewer).getByTestId("viewer-title").textContent).toBe("Ben");
    expect(within(viewer).getByTestId("viewer-time").textContent).toMatch(/ at /);
    expect(screen.getByRole("dialog", { name: "Media viewer" })).toBe(viewer);
    fireEvent.click(within(viewer).getByTestId("viewer-close"));
    expect(screen.queryByTestId("viewer")).toBeNull();
  });

  it("saves what is still kept here, and says when it is not", async () => {
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    const { viewer, backend, ids } = await opened();
    const save = within(viewer).getByTestId("viewer-save");
    await waitFor(() => expect(save).toHaveProperty("disabled", false));
    fireEvent.click(save);
    await waitFor(() => expect(click).toHaveBeenCalledTimes(1));
    expect((click.mock.contexts[0] as HTMLAnchorElement).download).toBe("a.jpg");

    const [id = ""] = ids;
    backend.setAttachment(groupIdHex, target(id), { state: "removed" });
    fireEvent.click(save);
    expect((await screen.findByTestId("viewer-problem")).textContent).toContain("Media unavailable");
    expect(click).toHaveBeenCalledTimes(1);
  });

  it("in the app, stays busy until the save is done, so a second one cannot start", async () => {
    const saves: unknown[] = [];
    let finish: (answer: unknown) => void = () => {};
    mockIPC((command, args) => {
      if (command !== "save_attachment") return undefined;
      saves.push(args);
      return new Promise((resolve) => (finish = resolve));
    });
    try {
      const { viewer } = await opened();
      const save = within(viewer).getByTestId("viewer-save");
      await waitFor(() => expect(save).toHaveProperty("disabled", false));
      // Only the save goes through Tauri: the viewer was opened over the fake.
      Reflect.set(globalThis, "isTauri", true);
      fireEvent.click(save);
      await waitFor(() => expect(saves).toHaveLength(1));
      expect(save.getAttribute("aria-busy")).toBe("true");
      fireEvent.click(save);
      await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
      expect(saves).toHaveLength(1);

      await act(async () => finish({ type: "saved", fileName: "a.jpg" }));
      await waitFor(() => expect(save.getAttribute("aria-busy")).not.toBe("true"));
      fireEvent.click(save);
      await waitFor(() => expect(saves).toHaveLength(2));
    } finally {
      Reflect.deleteProperty(globalThis, "isTauri");
      clearMocks();
    }
  });

  it("goes to the message, the only entry of More", async () => {
    const { viewer, ids, showMessage } = await opened();
    fireEvent.click(within(viewer).getByTestId("viewer-more"));
    expect(screen.getAllByRole("menuitem").map((entry) => entry.textContent)).toEqual(["Go to message"]);
    fireEvent.click(screen.getByRole("menuitem", { name: "Go to message" }));
    expect(showMessage).toHaveBeenCalledWith(ids[0]);
    expect(screen.queryByTestId("viewer")).toBeNull();
  });

  describe("its bottom bar (5.2.31)", () => {
    const bar = (viewer: HTMLElement) =>
      [...(viewer.querySelector(".viewer-actions")?.querySelectorAll("button[aria-label]") ?? [])].map((button) =>
        button.getAttribute("aria-label"),
      );

    it("on a computer: Save, and Delete where the conversation offers it; no Share", async () => {
      const opener = vi.fn();
      const deleteFlow = vi.fn(() => opener);
      const { viewer, ids } = await opened(undefined, { deleteFlow });
      await waitFor(() => expect(bar(viewer)).toEqual(["Save", "Delete"]));
      expect(within(viewer).queryByTestId("viewer-share")).toBeNull();
      expect(deleteFlow).toHaveBeenCalledWith(expect.objectContaining({ messageIdHex: ids[0] }));

      // The conversation's delete flow, with the viewer closed.
      fireEvent.click(within(viewer).getByTestId("viewer-delete"));
      expect(screen.queryByTestId("viewer")).toBeNull();
      expect(opener).toHaveBeenCalledTimes(1);
    });

    it("forwards the whole message from Forward, first in the bar, and closes (5.2.31, MediaViewer.kt)", async () => {
      const forward = vi.fn();
      const { viewer, ids } = await opened(undefined, { forward, deleteFlow: () => () => {} });
      await waitFor(() => expect(bar(viewer)).toEqual(["Forward", "Save", "Delete"]));
      fireEvent.click(within(viewer).getByTestId("viewer-forward"));
      expect(screen.queryByTestId("viewer")).toBeNull();
      expect(forward).toHaveBeenCalledTimes(1);
      expect(forward).toHaveBeenCalledWith(expect.objectContaining({ messageIdHex: ids[0] }));
    });

    it("has no Delete where the conversation offers none", async () => {
      const { viewer } = await opened(undefined, { deleteFlow: () => null });
      await waitFor(() => expect(bar(viewer)).toEqual(["Save"]));
      expect(within(viewer).queryByTestId("viewer-delete")).toBeNull();
    });

    /** Presses Save to phone, once it may be pressed. */
    async function saveOnPhone(phone: FakePhone) {
      const shown = await opened(undefined, { phone, deleteFlow: () => () => {} });
      await waitFor(() => expect(bar(shown.viewer)).toEqual(["Save to phone", "Delete"]));
      const save = within(shown.viewer).getByTestId("viewer-save");
      await waitFor(() => expect(save).toHaveProperty("disabled", false));
      fireEvent.click(save);
      await waitFor(() => expect(shown.backend.calls("releaseAttachmentHandoff")).toHaveLength(1));
      return shown;
    }

    it("on an iPhone: Save to phone puts it into the photo library, not the share sheet (#1063)", async () => {
      const phone = fakePhone();
      const { viewer, backend } = await saveOnPhone(phone);
      expect(backend.calls("saveToPhotos")).toHaveLength(1);
      expect(phone.share.photos).toEqual([{ fileName: "a.jpg", mediaType: "image/jpeg" }]);
      expect(backend.calls("shareOut")).toEqual([]);
      await waitFor(() => expect(toasts.active()?.title).toBe("Saved to Photos"));
      expect(within(viewer).queryByTestId("viewer-share")).toBeNull();
    });

    it("on Android: into the gallery, as White Noise Android says it (#1063)", async () => {
      const phone = fakePhone({ system: "android" });
      await saveOnPhone(phone);
      expect(phone.share.photos).toHaveLength(1);
      await waitFor(() => expect(toasts.active()?.title).toBe("Saved to gallery"));
    });

    it("when the photo library is refused: through the phone's share sheet, and nothing more is said (#1063)", async () => {
      const phone = fakePhone({ share: fakeShare({ photosAnswer: { type: "denied" } }) });
      const { backend } = await saveOnPhone(phone);
      expect(backend.calls("saveToPhotos")).toHaveLength(1);
      expect(backend.calls("shareOut")).toHaveLength(1);
      expect(backend.calls("shareOut")[0]?.[0]?.leases).toEqual(backend.calls("saveToPhotos")[0]);
      expect(phone.share.photos).toEqual([]);
      expect(toasts.active()).toBeNull();
    });

    it("when the photo library did not take it: says so (#1063)", async () => {
      const phone = fakePhone({ share: fakeShare({ photosAnswer: { type: "failed" } }) });
      const { backend } = await saveOnPhone(phone);
      await waitFor(() => expect(toasts.active()?.title).toBe("Couldn't save media."));
      expect(backend.calls("shareOut")).toEqual([]);
    });
  });

  describe("reads the chat's pictures and films by itself", () => {
    /** The core's pictures and films, with an older page after them, which has none. */
    function withOlder(backend: FakeBackend) {
      const read = backend.commands.mediaGallery;
      return vi.spyOn(backend.commands, "mediaGallery").mockImplementation(async (scopeId, group, around, older) => {
        if (older !== null) return { status: "ok", data: { type: "gallery", entries: [], older: null, version: "1", checked: 0 } };
        const all = await read(scopeId, group, around, null);
        return all.status === "ok" && all.data.type === "gallery" ? { ...all, data: { ...all.data, older: "9" } } : all;
      });
    }
    const three = () => ["one.jpg", "two.jpg", "three.jpg"].map((name) => withMedia(ana, "", photo(name)));

    it("around the one that was opened, and further back while the oldest is shown, without Load more", async () => {
      const shown = await show(three());
      const gallery = withOlder(shown.backend);
      await waitFor(() => expect(stateOf(0)).toBe("ready"));
      fireEvent.click(tile(0));
      const viewer = await screen.findByTestId("viewer");
      await waitFor(() => expect(gallery).toHaveBeenCalledTimes(2));
      expect(gallery.mock.calls.map(([, , around, older]) => [around, older])).toEqual([
        [shown.ids[0], null],
        [null, "9"],
      ]);
      await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
      expect(gallery).toHaveBeenCalledTimes(2);
      expect(within(viewer).getByTestId("viewer-page").textContent).toBe("1 of 3");
      fireEvent.click(within(viewer).getByTestId("viewer-more"));
      expect(screen.getAllByRole("menuitem").map((entry) => entry.textContent)).toEqual(["Go to message"]);
    });

    it("not while a newer one is shown, until the oldest is paged to", async () => {
      const shown = await show(three());
      const gallery = withOlder(shown.backend);
      await waitFor(() => expect(stateOf(1)).toBe("ready"));
      fireEvent.click(tile(1));
      const viewer = await screen.findByTestId("viewer");
      await waitFor(() => expect(gallery).toHaveBeenCalledTimes(1));
      await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
      expect(gallery).toHaveBeenCalledTimes(1);
      fireEvent.keyDown(viewer.querySelector(".viewer") as Element, { key: "ArrowLeft" });
      await waitFor(() => expect(within(viewer).getByTestId("viewer-page").textContent).toBe("1 of 3"));
      await waitFor(() => expect(gallery).toHaveBeenCalledTimes(2));
    });

    it("again when newer ones came, around the one shown, without Refresh", async () => {
      const { backend, viewer, ids } = await opened();
      await waitFor(() => expect(backend.calls("mediaGallery")).toHaveLength(1));
      act(() => {
        backend.receiveEvent(groupIdHex, withMedia(ana, "", photo("new.jpg")));
      });
      await waitFor(() => expect(backend.calls("mediaGallery").length).toBeGreaterThan(1));
      expect(backend.calls("mediaGallery").at(-1)?.slice(2)).toEqual([ids[0], null]);
      await waitFor(() => expect(within(viewer).getByTestId("viewer-page").textContent).toBe("1 of 2"));
    });
  });

  it("closes when what it shows is gone", async () => {
    const { backend, ids } = await opened();
    act(() => backend.removeMessage(groupIdHex, ids[0] ?? ""));
    await waitFor(() => expect(screen.queryByTestId("viewer")).toBeNull());
  });

  it("does not page to what was deleted for the user while it is still read", async () => {
    const hidden = new Set<string>();
    const shown = await show([withMedia(ana, "", photo("mine.jpg")), withMedia(ana, "", photo("theirs.jpg"))], { hidden });
    await waitFor(() => expect(stateOf()).toBe("ready"));
    expect(shown.ids).toHaveLength(2);
    for (const id of shown.ids) hidden.add(id);
    fireEvent.click(tile());
    // Both were deleted for the user: there is nothing to show.
    await waitFor(() => expect(screen.queryByTestId("viewer")).toBeNull());
  });

  it("plays a film that was pressed, and only waits with one that was paged to", async () => {
    const { backend } = await show([withMedia(ana, "", fakeReference("a.mp4", "video/mp4"), photo())]);
    await waitFor(() => expect(stateOf(1)).toBe("ready"));
    fireEvent.click(tile(1));
    const viewer = await screen.findByTestId("viewer");
    const before = backend.calls("requestExplicitAttachment").length;
    fireEvent.keyDown(viewer.querySelector(".viewer") as Element, { key: "ArrowLeft" });
    await waitFor(() => expect(within(viewer).queryByTestId("viewer-video") ?? within(viewer).queryByTestId("viewer-play")).toBeTruthy());
    expect(backend.calls("requestExplicitAttachment")).toHaveLength(before);
  });

  describe("for a message that is not among the loaded ones (the library's, or one paged to)", () => {
    async function outside(remove = false) {
      const backend = createFakeBackend();
      const { scopeId } = await unwrap(backend.commands.activateAccountScope(self));
      await backend.commands.setMediaConnectivity(true);
      // One's own, so that it can be deleted for everyone.
      const id = backend.receiveEvent(groupIdHex, withMedia(remove ? self : ana, "Sunset", photo()));
      const rows = (await unwrap(backend.commands.timelineMessages(scopeId, { groupIdHex, limit: 200 }))).messages;
      const row = rows.find(({ messageIdHex }) => messageIdHex === id);
      const slot = row && slotsOf(row)[0];
      if (slot?.type !== "item") throw new Error("the message has a picture");
      if (remove) await unwrap(backend.commands.deleteMessage(scopeId, groupIdHex, id));
      const opener = vi.fn();
      const deleteFlow = vi.fn(() => opener);
      const forward = vi.fn();
      render(
        <BackendProvider backend={backend}>
          <Viewer
            scopeId={scopeId}
            groupIdHex={groupIdHex}
            opening={slot.item}
            // Nothing is loaded.
            window={null}
            isHidden={() => false}
            gallery={[slot.item]}
            showMessage={() => {}}
            onClose={() => {}}
            deleteFlow={deleteFlow}
            forward={forward}
          />
        </BackendProvider>,
      );
      const viewer = await screen.findByTestId("viewer");
      return { backend, id, viewer, deleteFlow, forward, opener };
    }

    it("looks it up by its id, so Forward and Delete are there", async () => {
      const { backend, id, viewer, deleteFlow, forward } = await outside();
      await waitFor(() => expect(within(viewer).getByTestId("viewer-delete")).toBeTruthy());
      expect(deleteFlow).toHaveBeenCalledWith(expect.objectContaining({ messageIdHex: id, plaintext: "Sunset" }));
      const [, group, asked] = backend.calls("timelineMessage").at(-1) ?? [];
      expect([group, asked]).toEqual([groupIdHex, id]);
      fireEvent.click(within(viewer).getByTestId("viewer-forward"));
      expect(forward).toHaveBeenCalledWith(expect.objectContaining({ messageIdHex: id }));
    });

    it("has no Forward when the message was deleted, and its delete flow is told so", async () => {
      const { viewer, id, deleteFlow } = await outside(true);
      // The conversation's and the library's flows offer no Delete for it (deleteCapability).
      await waitFor(() => expect(deleteFlow).toHaveBeenCalledWith(expect.objectContaining({ messageIdHex: id, deleted: true })));
      expect(within(viewer).queryByTestId("viewer-forward")).toBeNull();
    });
  });
});

describe("files", () => {
  it("show their name, type and size, and a contact's name", async () => {
    await show([withMedia(ana, "", fakeReference("notes.txt", "text/plain"), fakeReference("ella.vcf", "text/vcard"))]);
    const [text, card] = screen.getAllByTestId("media-file") as HTMLElement[];
    await waitFor(() => expect(text?.textContent).toContain("TXT • 48 kB"));
    await waitFor(() => expect(card?.textContent).toContain("Ella Stone"));
    expect(text?.getAttribute("aria-label")).toBe("Open attachment, notes.txt, TXT • 48 kB");
  });

  it("are read in the app when they are text, and saved when not", async () => {
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    await show([withMedia(ana, "", fakeReference("notes.txt", "text/plain"), fakeReference("plan.pdf", "application/pdf"))]);
    const [text, pdf] = screen.getAllByTestId("media-file") as HTMLElement[];
    fireEvent.click(text as HTMLElement);
    expect((await screen.findByTestId("document")).textContent).toContain("Bread");
    fireEvent.click(screen.getByTestId("document-done"));
    fireEvent.click(pdf as HTMLElement);
    await waitFor(() => expect(click).toHaveBeenCalledTimes(1));
    expect((click.mock.contexts[0] as HTMLAnchorElement).download).toBe("plan.pdf");
  });
});

describe("a GIF at GIPHY", () => {
  const text = "https://media.giphy.com/media/abc/giphy.gif\nvia GIPHY · Ana";

  it("is not loaded until it is asked for, and never shows its address", async () => {
    const remoteGif = vi.fn(async () => null);
    await show([withMedia(ana, text)], { remoteGif });
    const gif = screen.getByTestId("remote-gif");
    expect(gif.textContent).toContain("via GIPHY · Ana");
    expect(document.body.textContent).not.toContain("giphy.gif");
    expect(remoteGif).not.toHaveBeenCalled();
  });

  it("loads with a press, says when it cannot, and loads the same one again without one", async () => {
    const { backend } = await show([withMedia(ana, text)]);
    fireEvent.click(screen.getByTestId("load-gif"));
    await waitFor(() => expect(screen.queryByTestId("remote-gif-loading")).toBeNull());
    expect(screen.queryByTestId("load-gif")).toBeNull();
    expect(requestedGifs.has("https://media.giphy.com/media/abc/giphy.gif")).toBe(true);
    expect(backend.calls("attachmentLocalAssets")).toHaveLength(0);
    cleanup();
    await show([withMedia(ana, text)], { remoteGif: () => Promise.reject(new Error("offline")) });
    await waitFor(() => expect(screen.getByTestId("load-gif").textContent).toBe("Retry"));
  });

  describe("in the app", () => {
    const answering = (answer: () => unknown) => {
      const calls: unknown[] = [];
      mockIPC((command, args) => {
        calls.push([command, args]);
        return answer();
      });
      return { calls, remoteGif: createTauriBackend().remoteGif };
    };
    const base64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));
    afterEach(() => clearMocks());

    it("loads through the back end's command, which needs no key of GIPHY's", async () => {
      const { calls, remoteGif } = answering(() => ({ type: "loaded", data: base64(fakeGif()), width: 64, height: 36 }));
      await show([withMedia(ana, text)], { remoteGif });
      fireEvent.click(screen.getByTestId("load-gif"));
      await screen.findByTestId("remote-gif-playing");
      expect(calls).toEqual([["remote_gif", { url: "https://media.giphy.com/media/abc/giphy.gif" }]]);
    });

    it("says it is not supported when the back end says so, and offers Retry when the network failed", async () => {
      await show([withMedia(ana, text)], answering(() => ({ type: "unavailable" })));
      fireEvent.click(screen.getByTestId("load-gif"));
      expect((await screen.findByTestId("remote-gif-unavailable")).textContent).toBe("This GIF isn't supported.");
      cleanup();
      requestedGifs.clear();
      await show([withMedia(ana, text)], answering(() => ({ type: "failed" })));
      fireEvent.click(screen.getByTestId("load-gif"));
      await waitFor(() => expect(screen.getByTestId("load-gif").textContent).toBe("Retry"));
    });

    it("stops waiting when it is no longer wanted", async () => {
      const { remoteGif } = answering(() => new Promise(() => {}));
      const controller = new AbortController();
      const loading = remoteGif("https://media.giphy.com/media/abc/giphy.gif", controller.signal);
      controller.abort();
      await expect(loading).rejects.toThrow("Aborted");
    });
  });

  it("is loaded by itself when it is one's own, or when the user chose that", async () => {
    await show([withMedia(self, text)]);
    expect(screen.queryByTestId("load-gif")).toBeNull();
    cleanup();
    await changeDeviceSettings({ loadsRemoteGifs: true });
    await show([withMedia(ana, text)]);
    expect(screen.queryByTestId("load-gif")).toBeNull();
  });

  it("of an old kind is not supported", async () => {
    await show([withMedia(ana, "https://media.giphy.com/media/abc/giphy.mp4\nvia GIPHY")]);
    expect(screen.getByTestId("remote-gif-unavailable").textContent).toBe("This GIF isn't supported.");
  });

  it("is said as a GIF in a quote", () => {
    const quoted = { ...withMedia(ana, text).timeline };
    const row = {
      replyToMessageIdHex: "a".repeat(64),
      replyPreview: asPreview({
        ...quoted,
        messageIdHex: "a".repeat(64),
        deleted: false,
        deletionSource: "unknown",
        sticker: null,
        kind: 9,
      } as never),
    };
    const t = (key: string) => (key === "media.gif-from-giphy" ? "GIF via GIPHY" : key);
    const quote = quoteOf(row as never, new Map(), { mentionName: () => null } as never, t as never);
    expect(quote?.text).toBe("GIF via GIPHY");
  });
});

describe("text", () => {
  it("goes through the translation layer", async () => {
    translations.de = { "media.download": "Zum Laden tippen", "media.image": "Bild" };
    setLanguage("de");
    await show([withMedia(ana, "", photo())], { online: false });
    await waitFor(() => expect(tile().getAttribute("aria-label")).toBe("Bild, Zum Laden tippen"));
  });
});
