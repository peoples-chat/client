// SPDX-License-Identifier: AGPL-3.0-only
// The rules of media, without a screen.
import { describe, expect, it } from "vitest";
import { fakeGif } from "../../backend/fake/attachments";
import { admitRemoteGif, attachedGifPlays, createPlaybackBudget, readGif } from "./admission";
import { documentFormat, parseDocument } from "./documents";
import { fakeReference } from "./fixtures";
import { createHistory, joined } from "./gallery";
import { isPlayable, isRemoteGifText, remoteGif } from "./giphy";
import {
  byteLabel,
  canonicalMediaType,
  displaySize,
  durationLabel,
  fileDetail,
  gridOf,
  isGalleryItem,
  kindOf,
  type MediaItem,
  pageDemand,
  showsDuration,
  slotOf,
} from "./rules";
import { decodeThumbhash } from "./thumbhash";
import { clamped, dragOutcome, fit, fitted, zoomedTo } from "./zoom";
import { createFakeBackend } from "../../backend/fake";
import { unwrap } from "../../backend/call";
import { seedChats } from "../../backend/fake/chats";
import { self, withMedia } from "./fixtures";

const owner = { messageIdHex: "a".repeat(64), sourceMessageIdHex: "a".repeat(64), sender: "b".repeat(64), timelineAt: 100, receivedAt: 90 };
const itemOf = (fileName: string, mediaType: string, index = 0, messageIdHex = owner.messageIdHex): MediaItem => {
  const slot = slotOf({ ...owner, messageIdHex, sourceMessageIdHex: messageIdHex }, { type: "accepted", attachmentIndex: index, reference: fakeReference(fileName, mediaType) });
  if (slot.type !== "item") throw new Error("rejected");
  return slot.item;
};

describe("what an attachment is", () => {
  it("is told by its media type, and documents also by their name", () => {
    expect(canonicalMediaType(" Image/JPG; q=1")).toBe("image/jpeg");
    expect(kindOf("image/png", "a.png")).toBe("image");
    expect(kindOf("image/svg+xml", "a.svg")).toBe("unsupported");
    expect(kindOf("video/quicktime", "a.mov")).toBe("video");
    expect(kindOf("audio/mpeg", "a.mp3")).toBe("audio");
    expect(kindOf("application/pdf", "x")).toBe("document");
    expect(kindOf("application/octet-stream", "notes.TXT")).toBe("document");
    expect(kindOf("application/octet-stream", "tool.exe")).toBe("unsupported");
  });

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
  it("are read from their blocks", () => {
    expect(readGif(fakeGif(), true)).toEqual({ width: 64, height: 36, frames: 4, framePixels: 4 * 64 * 36 });
    expect(readGif(new TextEncoder().encode("GIF89a"), false)).toBeNull();
    expect(readGif(new Uint8Array([1, 2, 3]), false)).toBeNull();
  });

  it("play when attached only with more than one frame and within the limits", () => {
    expect(attachedGifPlays(fakeGif())).toBe(true);
    expect(attachedGifPlays(fakeGif(16, 16, 1))).toBe(false);
    // An end that is cut off.
    expect(attachedGifPlays(fakeGif().subarray(0, 900))).toBe(false);
  });

  it("from GIPHY must be whole, and nothing may follow them", () => {
    const gif = fakeGif();
    expect(admitRemoteGif(gif)).toMatchObject({ frames: 4 });
    expect(admitRemoteGif(new Uint8Array([...gif, 0]))).toBeNull();
    expect(attachedGifPlays(new Uint8Array([...gif, 0]))).toBe(true);
  });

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

describe("documents", () => {
  const bytes = (text: string) => new TextEncoder().encode(text);

  it("are read when they are text or a contact", () => {
    expect(documentFormat({ reference: fakeReference("a.txt", "text/plain") })).toBe("text");
    expect(documentFormat({ reference: fakeReference("a.vcf", "text/x-vcard") })).toBe("contact");
    expect(documentFormat({ reference: fakeReference("a.vcf", "application/octet-stream") })).toBe("contact");
    expect(documentFormat({ reference: fakeReference("a.pdf", "application/pdf") })).toBeNull();
  });

  it("are made safe and bounded", () => {
    expect(parseDocument(bytes("Hello‮ world"), "text")).toEqual({ format: "text", text: "Hello world" });
    expect(parseDocument(new Uint8Array([0xff, 0xfe]), "text")).toBeNull();
    expect(parseDocument(bytes("x".repeat(64 * 1024 + 1)), "text")).toBeNull();
    expect(parseDocument(bytes(""), "text")).toBeNull();
  });

  it("have one person in a contact", () => {
    const card = "BEGIN:VCARD\r\nN:Stone;Ella;;;\r\nitem1.EMAIL;TYPE=INTERNET:ella@\r\n example.com\r\nTEL:+45 1\r\nEND:VCARD";
    expect(parseDocument(bytes(card), "contact")).toEqual({
      format: "contact",
      contact: { name: "Ella Stone", emails: ["ella@example.com"], phones: ["+45 1"] },
    });
    expect(parseDocument(bytes(`${card}\n${card}`), "contact")).toBeNull();
    expect(parseDocument(bytes("BEGIN:VCARD\nEND:VCARD"), "contact")).toBeNull();
  });
});

describe("the gallery", () => {
  const ids = (items: MediaItem[]) => items.map((item) => item.reference.fileName);
  const message = (index: number) => index.toString(16).padStart(64, "0");
  // Oldest first: two in each of the messages 1 to 4.
  const all = [1, 2, 3, 4].flatMap((index) => [0, 1].map((slot) => itemOf(`${index}.${slot}`, "image/jpeg", slot, message(index))));
  const newestFirst = [...all].reverse();
  const windowOf = (...indexes: number[]) => all.filter(({ messageIdHex }) => indexes.map(message).includes(messageIdHex));
  const inWindow = (...indexes: number[]) => new Set(indexes.map(message));
  const idOf = (name: string) => all.find((item) => item.reference.fileName === name)?.id ?? "";

  it("adds the history before and after the window where it reached it", () => {
    expect(ids(joined(windowOf(2, 3), newestFirst, inWindow(2, 3), idOf("2.0")))).toEqual(["1.0", "1.1", "2.0", "2.1", "3.0", "3.1", "4.0", "4.1"]);
    // Not read so far yet: nothing is put beside it.
    expect(ids(joined(windowOf(2, 3), newestFirst.slice(0, 2), inWindow(2, 3), idOf("2.0")))).toEqual(["2.0", "2.1", "3.0", "3.1"]);
  });

  it("keeps a picture of the history when the window moved away, up to the window", () => {
    const recent = newestFirst.slice(0, 4);
    expect(ids(joined(windowOf(1), recent, inWindow(1), idOf("4.1")))).toEqual(["3.0", "3.1", "4.0", "4.1"]);
    // A message of the window between them is not skipped over.
    expect(ids(joined(windowOf(1), recent, inWindow(1, 3), idOf("4.1")))).toEqual(["4.0", "4.1"]);
  });

  it("puts what is not sent yet last", () => {
    const pending = { ...itemOf("new", "image/jpeg", 0, message(9)), target: null };
    expect(ids(joined([...windowOf(4), pending], newestFirst, inWindow(4, 9), idOf("4.0")))).toEqual([...ids(all), "new"]);
  });

  it("reads the history a page at a time, and starts again when something was taken away", async () => {
    const backend = createFakeBackend();
    const { scopeId } = await unwrap(backend.commands.activateAccountScope(self));
    const groupIdHex = seedChats(self).find(({ row }) => row.title === "Book club")?.row.groupIdHex ?? "";
    const first = backend.receiveEvent(groupIdHex, withMedia(self, "", fakeReference("a.jpg", "image/jpeg"), fakeReference("b.gif", "image/gif")));
    backend.receiveEvent(groupIdHex, withMedia(self, "", fakeReference("c.mp4", "video/mp4")));
    const history = createHistory(backend, scopeId, groupIdHex);
    await history.load();
    expect(history.state()).toMatchObject({ checked: 3, hasMore: false, failed: false });
    expect(ids([...history.state().items])).toEqual(["c.mp4", "a.jpg"]);

    backend.receiveEvent(groupIdHex, withMedia(self, "", fakeReference("d.jpg", "image/jpeg")));
    await history.validate();
    expect(history.state().hasAdditions).toBe(true);
    await history.refresh();
    expect(ids([...history.state().items])).toEqual(["d.jpg", "c.mp4", "a.jpg"]);

    backend.removeMessage(groupIdHex, first);
    await history.validate();
    expect(history.state().items).toEqual([]);
    expect(history.state().hasMore).toBe(true);

    backend.fail("attachmentHistoryPage", { code: "AccountWorkerBusy" });
    await history.load();
    expect(history.state().failed).toBe(true);
    await history.load();
    expect(ids([...history.state().items])).toEqual(["d.jpg", "c.mp4"]);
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
