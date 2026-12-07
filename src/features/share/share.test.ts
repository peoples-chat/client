// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: the cases of whitenoise-ios/whitenoise-iosTests/AttachmentHandoffTests.swift (the copy is always
// released; why it failed) and whitenoise-android's share/OutboundShareTest.kt (what the user is told when nothing takes it)
import { afterEach, describe, expect, test } from "vitest";
import type { AttachmentHandoffOpening, AttachmentLocalTarget, Commands } from "../../backend/backend";
import { createFakeBackend, fakeFileDialog, fakePhone, ok } from "../../backend/fake";
import { fakeShare } from "../../backend/fake/areas/share";
import { toasts } from "../../ui";
import { profileLink } from "../profile/rules";
import { shareProfileLink } from "../profile/share";
import { isPicked, pickMedia, releasePicked } from "./pickMedia";
import { reportShare, saveToPhone, type ShareResult, shareAttachment, shareText } from "./shareOut";
import { shareCapability } from "./useShareCapability";

afterEach(() => toasts.dismiss());

const target: AttachmentLocalTarget = {
  messageIdHex: "a".repeat(64),
  sourceMessageIdHex: "a".repeat(64),
  attachmentIndex: 0,
} as AttachmentLocalTarget;
const handoff = { lease: "lease-1", byteCount: 10, mediaType: "application/pdf", fileName: "Plan.pdf" };
const opened: AttachmentHandoffOpening = { type: "opened", handoff };

/** A phone whose back end lends `opening`'s copy, as `openAttachmentHandoff` would. */
function phone(opening: AttachmentHandoffOpening = opened, overrides: Partial<Commands> = {}) {
  const own = fakePhone({ share: fakeShare() });
  const open = async () => {
    if (opening.type === "opened") backend.lendHandoff(opening.handoff);
    return ok(opening);
  };
  const backend = createFakeBackend({ openAttachmentHandoff: open, ...overrides }, { phone: own });
  return { backend, share: own.share };
}

const place = { scopeId: "1", groupIdHex: "ab".repeat(16), target };

describe("sharing an attachment", () => {
  test("lends its copy to the share sheet, and releases it once the sheet is gone", async () => {
    const { backend, share } = phone();
    const result = await shareAttachment(backend, place);
    expect(result).toEqual({ type: "shared", completed: true });
    // By its lease alone: the back end finds the copy, its name and its type.
    expect(backend.calls("shareOut")).toEqual([[{ text: null, leases: ["lease-1"], title: "Share" }]]);
    expect(share.shared).toEqual([
      { text: null, leases: ["lease-1"], files: [{ mediaType: "application/pdf", fileName: "Plan.pdf" }], title: "Share" },
    ]);
    const [opening] = backend.calls("openAttachmentHandoff");
    expect(opening?.slice(0, 3)).toEqual([place.scopeId, place.groupIdHex, target]);
    expect(backend.calls("releaseAttachmentHandoff")).toEqual([["lease-1"]]);
  });

  test("a lease the back end did not lend shares nothing, and the user is told it could not be read", async () => {
    const { backend, share } = phone();
    expect(await backend.commands.shareOut({ text: null, leases: ["/etc/passwd"], title: "Share" })).toEqual({ type: "notLent" });
    expect(await backend.commands.shareOut({ text: "x", leases: ["lease-1", "forged"], title: "Share" })).toEqual({
      type: "notLent",
    });
    expect(share.shared).toEqual([]);

    // An opening whose lease the back end does not hold (released meanwhile, or never lent).
    const unlent: AttachmentHandoffOpening = { type: "opened", handoff: { ...handoff, lease: "lease-2" } };
    const { backend: late, share: none } = phone(opened, { openAttachmentHandoff: async () => ok(unlent) });
    const result = await shareAttachment(late, place);
    expect(result).toEqual({ type: "failed", failure: "unreadable" });
    reportShare(result);
    expect(toasts.active()?.title).toBe("Attachment couldn’t be read");
    expect(none.shared).toEqual([]);
  });

  test("releases the copy also when the sheet did not open, and when the call was refused", async () => {
    const { backend, share } = phone();
    share.answer = { type: "failed" };
    expect(await shareAttachment(backend, place)).toEqual({ type: "failed", failure: "failed" });
    backend.refuse("shareOut");
    expect(await shareAttachment(backend, place)).toEqual({ type: "failed", failure: "failed" });
    expect(backend.calls("releaseAttachmentHandoff")).toEqual([["lease-1"], ["lease-1"]]);
  });

  test("a copy that is not made is not shared, and the user is told why as White Noise tells it", async () => {
    const cases = [
      { opening: { type: "notHeld" } as const, text: "This attachment is not ready yet." },
      { code: "StorageFull" as const, text: "This device is out of storage. Free up some space and try again." },
      // A copy that could not be protected was released.
      { code: "Io" as const, text: "Please try again." },
      { code: "InvalidMediaReference" as const, text: "Attachment couldn’t be read" },
    ];
    for (const { opening, code, text } of cases) {
      const { backend, share } = phone(opening);
      if (code) backend.fail("openAttachmentHandoff", { code, details: "" } as never);
      const result = await shareAttachment(backend, place);
      expect(result.type).toBe("failed");
      expect(reportShare(result)).toBe(false);
      expect(toasts.active()?.title).toBe(text);
      expect(share.shared).toEqual([]);
      expect(backend.calls("releaseAttachmentHandoff")).toEqual([]);
    }
  });

  test("a cancelled copy is not shared, and nothing is said", async () => {
    const { backend, share } = phone({ type: "cancelled" });
    const result = await shareAttachment(backend, place);
    expect(result).toEqual({ type: "cancelled" });
    expect(reportShare(result)).toBe(false);
    expect(toasts.active()).toBeNull();
    expect(share.shared).toEqual([]);
  });

  test("Android with no other app to take it says so", async () => {
    const { backend, share } = phone();
    share.answer = { type: "noTarget" };
    reportShare(await shareAttachment(backend, place));
    expect(toasts.active()?.title).toBe("No share target available");
    share.answer = { type: "failed" };
    reportShare(await shareAttachment(backend, place));
    expect(toasts.active()?.title).toBe("Couldn’t open sharing");
  });

  test("a sheet that was dismissed is no failure", async () => {
    const { backend, share } = phone();
    share.answer = { type: "shared", completed: false };
    const result = await shareAttachment(backend, place);
    expect(reportShare(result)).toBe(true);
    expect(toasts.active()).toBeNull();
  });
});

describe("saving to the phone (#1063)", () => {
  const photo = { ...handoff, mediaType: "image/jpeg", fileName: "Sunset.jpg" };
  const photoOpened: AttachmentHandoffOpening = { type: "opened", handoff: photo };

  test("a picture goes into the photo library by its lease, not to the sheet, and the copy is released", async () => {
    const { backend, share } = phone(photoOpened);
    expect(await saveToPhone(backend, place)).toEqual({ type: "saved" });
    expect(backend.calls("saveToPhotos")).toEqual([["lease-1"]]);
    expect(share.photos).toEqual([{ mediaType: "image/jpeg", fileName: "Sunset.jpg" }]);
    expect(share.shared).toEqual([]);
    expect(backend.calls("releaseAttachmentHandoff")).toEqual([["lease-1"]]);
  });

  test("refused access goes to the share sheet with the same copy, and is released after it", async () => {
    const { backend, share } = phone(photoOpened);
    share.photosAnswer = { type: "denied" };
    expect(await saveToPhone(backend, place)).toEqual({ type: "shared", completed: true });
    expect(share.photos).toEqual([]);
    expect(share.shared).toEqual([
      { text: null, leases: ["lease-1"], files: [{ mediaType: "image/jpeg", fileName: "Sunset.jpg" }], title: "Share" },
    ]);
    expect(backend.calls("releaseAttachmentHandoff")).toEqual([["lease-1"]]);
  });

  test("what the library does not take goes to the share sheet", async () => {
    const { backend, share } = phone(opened);
    expect(await saveToPhone(backend, place)).toEqual({ type: "shared", completed: true });
    expect(share.photos).toEqual([]);
    expect(share.shared.map(({ files }) => files)).toEqual([[{ mediaType: "application/pdf", fileName: "Plan.pdf" }]]);
  });

  test("a library that did not take it says so, and opens no sheet", async () => {
    const { backend, share } = phone(photoOpened);
    share.photosAnswer = { type: "failed" };
    const result = await saveToPhone(backend, place);
    expect(result).toEqual({ type: "failed", failure: "saveFailed" });
    expect(reportShare(result as ShareResult)).toBe(false);
    expect(toasts.active()?.title).toBe("Couldn't save media.");
    expect(share.shared).toEqual([]);
    expect(backend.calls("releaseAttachmentHandoff")).toEqual([["lease-1"]]);
  });

  test("a copy that is not lent or not made is neither saved nor shared", async () => {
    const unlent: AttachmentHandoffOpening = { type: "opened", handoff: { ...photo, lease: "lease-2" } };
    const { backend, share } = phone(photoOpened, { openAttachmentHandoff: async () => ok(unlent) });
    expect(await saveToPhone(backend, place)).toEqual({ type: "failed", failure: "unreadable" });
    expect(await backend.commands.saveToPhotos("/etc/passwd")).toEqual({ type: "notLent" });
    const notHeld = phone({ type: "notHeld" });
    expect(await saveToPhone(notHeld.backend, place)).toEqual({ type: "failed", failure: "notReady" });
    expect(await saveToPhone(phone({ type: "cancelled" }).backend, place)).toEqual({ type: "cancelled" });
    for (const { photos, shared } of [share, notHeld.share]) expect([photos, shared]).toEqual([[], []]);
  });

  test("a refused call saves nothing and is told as a failure", async () => {
    const { backend, share } = phone(photoOpened);
    backend.refuse("saveToPhotos");
    expect(await saveToPhone(backend, place)).toEqual({ type: "failed", failure: "failed" });
    expect(share.shared).toEqual([]);
    expect(backend.calls("releaseAttachmentHandoff")).toEqual([["lease-1"]]);
  });
});

describe("sharing a text", () => {
  test("goes to the sheet as text", async () => {
    const { backend, share } = phone();
    expect(await shareText(backend, "https://on.peoples.chat/npub1x")).toEqual({ type: "shared", completed: true });
    expect(share.shared).toEqual([{ text: "https://on.peoples.chat/npub1x", leases: [], files: [], title: "Share" }]);
  });

  test("the own profile link goes to the share sheet where there is one, and a failure is told", async () => {
    const { backend, share } = phone();
    const npub = "npub1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqmcvlqk";
    await shareProfileLink(npub, (text) => shareText(backend, text));
    expect(share.shared.map(({ text }) => text)).toEqual([profileLink(npub)]);
    expect(toasts.active()).toBeNull();
    share.answer = { type: "noTarget" };
    await shareProfileLink(npub, (text) => shareText(backend, text));
    expect(toasts.active()?.title).toBe("No share target available");
  });

  test("a computer has no share sheet", async () => {
    const backend = createFakeBackend();
    expect(await shareCapability(backend)).toEqual({ share: false, pickMedia: false, chooseFiles: false, pickPhoto: false });
    expect(await shareText(backend, "x")).toEqual({ type: "failed", failure: "failed" });
  });
});

describe("the photo picker", () => {
  test("gives the files in the order picked, as many as are asked for, at least one", async () => {
    const { backend, share } = phone();
    expect(await shareCapability(backend)).toEqual({ share: true, pickMedia: true, chooseFiles: false, pickPhoto: false });
    const files = (await pickMedia(backend, 10)) ?? [];
    expect(files.map(({ name, type, size }) => [name, type, size])).toEqual([
      ["IMG_0001.jpg", "image/jpeg", 2_400_000],
      ["IMG_0002.mov", "video/quicktime", 80_000_000],
    ]);
    expect(files.every(isPicked)).toBe(true);
    expect(await pickMedia(backend, 0)).toHaveLength(1);
    expect(await pickMedia(backend, 1.7)).toHaveLength(1);
    expect(share.limits).toEqual([10, 1, 1]);
  });

  test("a cancel picks nothing and says nothing", async () => {
    const { backend, share } = phone();
    share.picks = [];
    expect(await pickMedia(backend, 3)).toEqual([]);
    expect(toasts.active()).toBeNull();
  });

  test("says when something picked could not be read, and gives the rest", async () => {
    const { backend, share } = phone();
    share.unreadable = 1;
    expect(await pickMedia(backend, 10)).toHaveLength(2);
    expect(toasts.active()?.title).toBe("Couldn't read this file. Select it again.");
  });

  test("where there is none, nothing is picked and nothing said; a failure is told", async () => {
    expect(await pickMedia(createFakeBackend(), 3)).toBeNull();
    expect(toasts.active()).toBeNull();
    const { backend } = phone();
    backend.refuse("pickMedia");
    expect(await pickMedia(backend, 3)).toBeNull();
    expect(toasts.active()?.title).toBe("Couldn’t open the photo library");
  });

  test("deletes only the copies it gave", async () => {
    const { backend, share } = phone();
    const [first] = (await pickMedia(backend, 1)) ?? [];
    if (!first) throw new Error("picked");
    releasePicked(backend, first);
    releasePicked(backend, { ...first, handle: "/picked/1/IMG_0001.jpg" });
    await Promise.resolve();
    expect(share.released).toEqual(["picked-1"]);
  });
});

describe("the Photos picker on a Mac (#1078)", () => {
  test("the app on a Mac has it besides its open panel; Windows and Linux keep the panel; a browser has neither", async () => {
    const mac = createFakeBackend({}, { fileDialog: fakeFileDialog(), computer: "macos" });
    expect(await shareCapability(mac)).toEqual({ share: false, pickMedia: true, chooseFiles: true, pickPhoto: true });
    for (const computer of ["windows", "linux"] as const) {
      const other = createFakeBackend({}, { fileDialog: fakeFileDialog(), computer });
      expect(await shareCapability(other)).toEqual({ share: false, pickMedia: false, chooseFiles: true, pickPhoto: false });
      expect(await pickMedia(other, 3)).toBeNull();
    }
    expect(await shareCapability(createFakeBackend({}, { computer: "macos" }))).toEqual({
      share: false,
      pickMedia: false,
      chooseFiles: false,
      pickPhoto: false,
    });
  });

  test("gives a photo and a video as the phone's picker does, by handles, and deletes only its copies", async () => {
    const macPhotos = fakeShare({
      picks: [
        { handle: "picked-1", fileName: "IMG_0001.jpeg", mediaType: "image/jpeg", byteCount: 2_400_000 },
        { handle: "picked-2", fileName: "IMG_0002.mov", mediaType: "video/quicktime", byteCount: 180_000_000 },
      ],
    });
    const backend = createFakeBackend({}, { fileDialog: fakeFileDialog(), macPhotos });
    const files = (await pickMedia(backend, 10)) ?? [];
    expect(files.map(({ handle, name, type, size }) => [handle, name, type, size])).toEqual([
      ["picked-1", "IMG_0001.jpeg", "image/jpeg", 2_400_000],
      ["picked-2", "IMG_0002.mov", "video/quicktime", 180_000_000],
    ]);
    expect(files.every(isPicked)).toBe(true);
    expect(macPhotos.limits).toEqual([10]);
    const [first] = files;
    if (!first) throw new Error("picked");
    releasePicked(backend, first);
    releasePicked(backend, { ...first, handle: "/tmp/picked/A/IMG_0001.jpeg" });
    await Promise.resolve();
    expect(macPhotos.released).toEqual(["picked-1"]);
  });

  test("says what was chosen as soon as it closes, before its copies are made; a phone's picker only answers", async () => {
    const macPhotos = fakeShare({ copyMs: 50 });
    const backend = createFakeBackend({}, { fileDialog: fakeFileDialog(), macPhotos });
    const heard: { kinds: string[]; answered: boolean }[] = [];
    let answered = false;
    const picking = pickMedia(backend, 10, (kinds) => heard.push({ kinds, answered }));
    const files = await picking;
    answered = true;
    expect(heard).toEqual([{ kinds: ["image", "video"], answered: false }]);
    expect(files).toHaveLength(2);
    // Nobody listens afterwards: a later pick tells only its own listener.
    await pickMedia(backend, 10);
    expect(heard).toHaveLength(1);

    const { backend: own } = phone();
    const told: unknown[] = [];
    expect(await pickMedia(own, 10, (kinds) => told.push(kinds))).toHaveLength(2);
    expect(told).toEqual([]);
  });
});
