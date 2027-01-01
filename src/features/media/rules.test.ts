// SPDX-License-Identifier: AGPL-3.0-only
// The rules of media, without a screen.
import { describe, expect, it, vi } from "vitest";
import { createPlaybackBudget } from "./admission";
import { fakeReference } from "./fixtures";
import { createHistory } from "./gallery";
import { isPlayable, isRemoteGifText, remoteGif } from "./giphy";
import {
  byteLabel,
  displaySize,
  durationLabel,
  fileDetail,
  gridOf,
  isGalleryItem,
  type MediaItem,
  pageDemand,
  showsDuration,
  slotOf,
} from "./rules";
import { decodeThumbhash } from "./thumbhash";
import { clamped, dragOutcome, fit, fitted, zoomedTo } from "./zoom";
import { createFakeBackend } from "../../backend/fake";
import type { MediaGalleryRead } from "../../backend/backend";
import { unwrap } from "../../backend/call";
import { seedChats } from "../../backend/fake/chats";
import { self, withMedia } from "./fixtures";

const owner = { messageIdHex: "a".repeat(64), sourceMessageIdHex: "a".repeat(64), sender: "b".repeat(64), timelineAt: 100, receivedAt: 90 };
const itemOf = (fileName: string, mediaType: string, index = 0, messageIdHex = owner.messageIdHex): MediaItem => {
  const slot = slotOf({ ...owner, messageIdHex, sourceMessageIdHex: messageIdHex }, { type: "accepted", attachmentIndex: index, reference: fakeReference(fileName, mediaType) });
  if (slot.type !== "item") throw new Error("rejected");
  return slot.item;
};

// What an attachment is, its ending and whether it is read here, the core tells: core/crates/media/src/kinds.rs,
// core/crates/domain/src/conversation/media.rs and media/read/document.rs.
describe("what an attachment is", () => {
  it("has a place only when its message was delivered, and an id that changes with its content", () => {
    const item = itemOf("a.jpg", "image/jpeg", 2);
    expect(item.target).toEqual({ messageIdHex: owner.messageIdHex, sourceMessageIdHex: owner.messageIdHex, attachmentIndex: 2 });
    expect(item.at).toBe(90);
    const pending = slotOf({ ...owner, sourceMessageIdHex: null }, { type: "accepted", attachmentIndex: 0, reference: fakeReference("a.jpg", "image/jpeg") });
    expect(pending.type === "item" && pending.item.target).toBeNull();
    expect(itemOf("a.jpg", "image/jpeg").id).not.toBe(itemOf("a.jpg", "image/jpeg").id);
  });

  it("says why it was rejected", () => {
    const unsupported = slotOf(owner, { type: "rejected", attachmentIndex: 1, rejection: { kind: "unsupportedFormat", detail: "" } });
    const broken = slotOf(owner, { type: "rejected", attachmentIndex: 2, rejection: { kind: "malformedField", detail: "" } });
    expect(unsupported).toMatchObject({ type: "rejected", unsupportedFormat: true });
    expect(broken).toMatchObject({ type: "rejected", unsupportedFormat: false });
  });

  it("puts pictures and films in the gallery, not GIFs", () => {
    expect(isGalleryItem(itemOf("a.jpg", "image/jpeg"))).toBe(true);
    expect(isGalleryItem(itemOf("a.mp4", "video/mp4"))).toBe(true);
    expect(isGalleryItem(itemOf("a.gif", "image/gif"))).toBe(false);
    expect(isGalleryItem(itemOf("a.pdf", "application/pdf"))).toBe(false);
  });

  it("names a file's type and size", () => {
    expect(fileDetail(itemOf("Plan.PDF", "application/pdf"), 48_000, "en-US")).toBe("PDF • 48 kB");
    expect(fileDetail(itemOf("noname", "text/plain"), null, "en-US")).toBe("TXT");
    expect(byteLabel(900, "en-US")).toBe("900 bytes");
    expect(byteLabel(2_345_000, "en-US")).toBe("2.3 MB");
  });

  it("says how long a film is", () => {
    expect(durationLabel(65.4)).toBe("1:05");
    expect(durationLabel(3605)).toBe("1:00:05");
    expect(durationLabel(Number.NaN)).toBeNull();
    expect(durationLabel(null)).toBeNull();
  });
});

describe("how large it is drawn", () => {
  it("keeps a picture's shape within bounds, and is square when it is not known", () => {
    expect(displaySize(236, "1600x900")).toEqual({ width: 236, height: 133 });
    expect(displaySize(236, "900x1600")).toEqual({ width: 192, height: 236 });
    expect(displaySize(236, null)).toEqual({ width: 236, height: 236 });
    expect(displaySize(236, "0x10")).toEqual({ width: 236, height: 236 });
    // A strip is cut, and a tiny one is not blown up past the short side.
    expect(displaySize(236, "4000x100")).toEqual({ width: 236, height: 83 });
    expect(displaySize(280, "100x100")).toEqual({ width: 192, height: 192 });
  });

  it("puts an album in a grid of five at most, and says how many more there are", () => {
    expect(gridOf(1, 256).frames).toEqual([{ x: 0, y: 0, width: 256, height: 256 }]);
    expect(gridOf(2, 256).height).toBe(127);
    expect(gridOf(3, 256).frames.map(({ width }) => width)).toEqual([170, 84, 84]);
    expect(gridOf(4, 256).frames).toHaveLength(4);
    const many = gridOf(8, 128);
    expect(many.frames).toHaveLength(5);
    expect(many.hidden).toBe(3);
    expect(many.height).toBe(106.5);
    expect(showsDuration(5, 2)).toBe(false);
    expect(showsDuration(4, 3)).toBe(true);
  });
});

describe("GIFs", () => {
  // Which may play is the core's to say: core/crates/media/src/gif.rs.
  it("play six at a time; the others wait their turn", () => {
    const budget = createPlaybackBudget(2);
    const played: number[] = [];
    const releases = [0, 1, 2, 3].map((index) => budget.acquire(() => played.push(index)));
    expect(played).toEqual([0, 1]);
    releases[3]?.();
    releases[0]?.();
    expect(played).toEqual([0, 1, 2]);
    releases[1]?.();
    releases[1]?.();
    expect(played).toEqual([0, 1, 2]);
  });
});

describe("GIPHY's messages", () => {
  const url = "https://media2.giphy.com/media/abc/giphy.gif";

  it("are an address and a credit, exactly", () => {
    expect(remoteGif(`${url}\nvia GIPHY`)).toEqual({ url, attribution: null });
    expect(remoteGif(`${url}\nvia GIPHY · Ana`)).toEqual({ url, attribution: "Ana" });
    expect(remoteGif(`${url}\nfrom me`)).toBeNull();
    expect(remoteGif(`${url}\nvia GIPHY\nmore`)).toBeNull();
    expect(remoteGif(`https://media.giphy.com:443/media/a.gif\nvia GIPHY`)).toBeNull();
    expect(remoteGif(`https://evil.example/giphy.gif\nvia GIPHY`)).toBeNull();
    expect(remoteGif(`http://media.giphy.com/a.gif\nvia GIPHY`)).toBeNull();
    expect(remoteGif(`https://user@media.giphy.com/a.gif\nvia GIPHY`)).toBeNull();
    expect(remoteGif(`https://media.giphy.com/a.png\nvia GIPHY`)).toBeNull();
    expect(remoteGif(`${url}\nvia GIPHY · A‮B`)).toBeNull();
  });

  it("never show their address as text, also without a credit", () => {
    expect(isRemoteGifText(`${url}\n`)).toBe(true);
    expect(isRemoteGifText(" https://i.giphy.com/x")).toBe(true);
    expect(isRemoteGifText("https://giphy.com/gifs/x")).toBe(false);
  });

  it("of films need GIPHY's service, which needs a key", () => {
    expect(isPlayable({ url, attribution: null })).toBe(true);
    expect(isPlayable({ url: "https://media.giphy.com/media/abc/giphy.mp4", attribution: null })).toBe(false);
  });
});

describe("a blurred picture", () => {
  it("is decoded from a few bytes, and nothing else is", () => {
    const image = decodeThumbhash("1QcSHQRnh493V4dIh4eXh1h4kJUI");
    // Upright: 32 high, and as wide as its shape.
    expect(image).toMatchObject({ width: 23, height: 32 });
    expect(image?.rgba).toHaveLength(23 * 32 * 4);
    expect(new Set(image?.rgba.filter((_, index) => index % 4 === 3))).toEqual(new Set([255]));
    expect(decodeThumbhash("")).toBeNull();
    expect(decodeThumbhash("abc")).toBeNull();
    expect(decodeThumbhash("A".repeat(65))).toBeNull();
    expect(decodeThumbhash("not base64!")).toBeNull();
  });
});

describe("the gallery", () => {
  const ids = (items: MediaItem[]) => items.map((item) => item.reference.fileName);

  it("is the core's pictures and films, oldest first, read again when something changed", async () => {
    const backend = createFakeBackend();
    const { scopeId } = await unwrap(backend.commands.activateAccountScope(self));
    const groupIdHex = seedChats(self).find(({ row }) => row.title === "Book club")?.row.groupIdHex ?? "";
    const first = backend.receiveEvent(groupIdHex, withMedia(self, "", fakeReference("a.jpg", "image/jpeg"), fakeReference("b.gif", "image/gif")));
    backend.receiveEvent(groupIdHex, withMedia(self, "", fakeReference("c.mp4", "video/mp4")));
    const history = createHistory(backend, scopeId, groupIdHex);
    expect(history.state().items).toBeNull();
    await history.load(first);
    expect(history.state()).toMatchObject({ checked: 3, older: null, failed: false });
    expect(ids([...(history.state().items ?? [])])).toEqual(["a.jpg", "c.mp4"]);
    expect(backend.calls("mediaGallery").at(-1)?.slice(2)).toEqual([first, null]);

    backend.receiveEvent(groupIdHex, withMedia(self, "", fakeReference("d.jpg", "image/jpeg")));
    await history.validate(first);
    expect(ids([...(history.state().items ?? [])])).toEqual(["a.jpg", "c.mp4", "d.jpg"]);

    backend.removeMessage(groupIdHex, first);
    await history.validate(null);
    expect(ids([...(history.state().items ?? [])])).toEqual(["c.mp4", "d.jpg"]);

    backend.fail("mediaGallery", { code: "AccountWorkerBusy" });
    await history.load(null);
    expect(history.state().failed).toBe(true);
    await history.load(null);
    expect(history.state()).toMatchObject({ failed: false, checked: 2 });
  });

  it("puts the older page before what it has, and reads all again when that changed meanwhile", async () => {
    const backend = createFakeBackend();
    const { scopeId } = await unwrap(backend.commands.activateAccountScope(self));
    const groupIdHex = seedChats(self).find(({ row }) => row.title === "Book club")?.row.groupIdHex ?? "";
    backend.receiveEvent(groupIdHex, withMedia(self, "", fakeReference("old.jpg", "image/jpeg")));
    backend.receiveEvent(groupIdHex, withMedia(self, "", fakeReference("new.jpg", "image/jpeg")));
    const read = backend.commands.mediaGallery;
    const answers: MediaGalleryRead[] = [];
    vi.spyOn(backend.commands, "mediaGallery").mockImplementation(async (...args) => {
      const next = answers.shift();
      return next ? { status: "ok", data: next } : read(...args);
    });
    const all = await unwrap(read(scopeId, groupIdHex, null, null));
    if (all.type !== "gallery") throw new Error(all.type);
    const [old, recent] = all.entries;
    answers.push({ type: "gallery", entries: recent ? [recent] : [], older: "7", version: all.version, checked: 1 });
    answers.push({ type: "gallery", entries: old ? [old] : [], older: null, version: all.version, checked: 1 });
    const history = createHistory(backend, scopeId, groupIdHex);
    await history.load(null);
    expect(history.state()).toMatchObject({ older: "7" });
    await history.loadOlder(null);
    expect(ids([...(history.state().items ?? [])])).toEqual(["old.jpg", "new.jpg"]);
    expect(history.state()).toMatchObject({ older: null, checked: 2 });

    answers.push({ type: "gallery", entries: recent ? [recent] : [], older: "7", version: all.version, checked: 1 }, { type: "stale" });
    await history.load(null);
    await history.loadOlder(null);
    expect(ids([...(history.state().items ?? [])])).toEqual(["old.jpg", "new.jpg"]);
  });

  it("asks for what was pressed, and only looks at what one pages to", () => {
    expect(pageDemand("a", "a", false)).toBe("explicit");
    expect(pageDemand("a", "a", true)).toBe("automatic");
    expect(pageDemand("b", "a", false)).toBe("automatic");
  });
});

describe("zoom", () => {
  const viewport = { width: 400, height: 800 };
  const picture = fit({ width: 1600, height: 900 }, viewport);

  it("fits the picture, and keeps the point under the fingers", () => {
    expect(picture).toEqual({ width: 400, height: 225 });
    const zoomed = zoomedTo(fitted, 2, { x: 100, y: 0 }, picture, viewport);
    expect(zoomed).toEqual({ scale: 2, x: -100, y: 0 });
    expect(zoomedTo(zoomed, 9, { x: 0, y: 0 }, picture, viewport).scale).toBe(5);
    expect(zoomedTo(zoomed, 0.5, { x: 0, y: 0 }, picture, viewport)).toEqual(fitted);
  });

  it("moves no edge of a larger picture inside the viewer", () => {
    expect(clamped({ scale: 2, x: 999, y: 999 }, picture, viewport)).toEqual({ scale: 2, x: 200, y: 0 });
  });

  it("closes on a drag down and pages on one to the side", () => {
    expect(dragOutcome({ x: 10, y: 130 })).toBe("dismiss");
    expect(dragOutcome({ x: 10, y: 60 })).toBeNull();
    expect(dragOutcome({ x: -80, y: 10 })).toBe("next");
    expect(dragOutcome({ x: 80, y: 10 })).toBe("previous");
    expect(dragOutcome({ x: 30, y: 5 })).toBeNull();
  });
});
