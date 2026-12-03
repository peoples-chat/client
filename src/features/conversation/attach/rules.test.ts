// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-iosTests/ComposerAttachmentOptionTests.swift, MediaFileUploadTests.swift
// (the picker's size gate and budget) and whitenoise-mac's AttachmentRejection (the sentences)
import { describe, expect, test } from "vitest";
import { FAKE_UPLOAD_LIMITS as limits } from "../../../backend/fake/areas/media_write";
import { admit, formattedLimit, sourceCap } from "./admission";
import { nameOf } from "./model";
import {
  attachButtonBehaviour,
  type AttachmentCapabilities,
  attachmentOptionOrder,
  availableOptions,
  drawer,
  drawerSlots,
} from "./options";
import { rejectionName, rejectionText } from "./rejection";

const MiB = 1024 * 1024;
const none: AttachmentCapabilities = {
  camera: false,
  photoLibrary: false,
  gifs: false,
  customEmoji: false,
  location: false,
  contact: false,
  poll: false,
};
const all = Object.fromEntries(Object.keys(none).map((key) => [key, true])) as unknown as AttachmentCapabilities;

describe("the options of +", () => {
  test("keep the redrawn board's order: m-attach's row, then m-attach-more's; no stickers, which are the smiley's", () => {
    expect(attachmentOptionOrder).toEqual([
      "photosAndVideos",
      "camera",
      "files",
      "poll",
      "location",
      "contact",
      "gifs",
      "customEmoji",
    ]);
    expect(attachmentOptionOrder).not.toContain("stickers");
  });

  test("always have files, and the rest only where they can be used", () => {
    expect(availableOptions(none)).toEqual(["files"]);
    expect(availableOptions({ ...none, camera: true, photoLibrary: true })).toEqual(["photosAndVideos", "camera", "files"]);
    expect(availableOptions({ ...none, poll: true })).toEqual(["files", "poll"]);
    expect(availableOptions(all)).toEqual([...attachmentOptionOrder]);
  });

  test("the phone's drawer is one row of four: all of them when they fit, else the main three and More", () => {
    // 5.2.30: what exists today, with Poll, in one row and no More.
    const today = availableOptions({ ...none, camera: true, photoLibrary: true, poll: true });
    expect(drawer(today)).toEqual({ row: ["photosAndVideos", "camera", "files", "poll"], more: [] });
    expect(drawer(["files"])).toEqual({ row: ["files"], more: [] });
    // m-attach and m-attach-more: Photos and videos, Camera, File, More; behind it Poll, Location, Contact and the rest.
    expect(drawer(availableOptions(all))).toEqual({
      row: ["photosAndVideos", "camera", "files"],
      more: ["poll", "location", "contact", "gifs", "customEmoji"],
    });
    // Without a camera the row is shorter, and More holds the same.
    const noCamera = availableOptions({ ...none, photoLibrary: true, poll: true, location: true, contact: true });
    expect(drawer(noCamera)).toEqual({ row: ["photosAndVideos", "files"], more: ["poll", "location", "contact"] });
    expect(drawerSlots).toBe(4);
  });

  test("+ says media is unavailable where it is, and does nothing while a voice note is staged", () => {
    expect(attachButtonBehaviour({ mediaEnabled: true, hasVoiceDraft: false })).toBe("showOptions");
    expect(attachButtonBehaviour({ mediaEnabled: false, hasVoiceDraft: false })).toBe("showUnavailable");
    expect(attachButtonBehaviour({ mediaEnabled: true, hasVoiceDraft: true })).toBe("disabled");
  });
});

describe("what is refused before it is read", () => {
  const options = { limits, existing: [] as number[], adding: [] as number[], inlineOnly: false };

  test("at most ten in a message, with what the draft has", () => {
    const files = Array.from({ length: 4 }, (_, index) => ({ name: `${index}.pdf`, type: "application/pdf", size: 100 }));
    const admission = admit(files, { ...options, existing: Array(7).fill(100) });
    expect(admission.admitted).toEqual([0, 1, 2]);
    expect(admission.rejected).toEqual([{ index: 3, reason: { type: "limitReached", maxCount: 10 } }]);
  });

  test("an empty file cannot be opened", () => {
    expect(admit([{ name: "a.pdf", type: "application/pdf", size: 0 }], options).rejected[0]?.reason).toEqual({ type: "unreadable" });
  });

  test("a picture above 50 MiB and anything else above 512 MiB is too large", () => {
    const picture = { name: "a.jpg", type: "image/jpeg", size: 50 * MiB + 1 };
    const film = { name: "a.mp4", type: "video/mp4", size: 512 * MiB };
    const fits = { name: "b.mp4", type: "video/mp4", size: 100 * MiB };
    const admission = admit([picture, film, fits], options);
    expect(admission.admitted).toEqual([2]);
    expect(admission.rejected.map(({ reason }) => reason)).toEqual([
      { type: "tooLarge", limitBytes: 50 * MiB },
      { type: "tooLarge", limitBytes: 512 * MiB - 16 },
    ]);
  });

  test("bytes from the web view are at most 50 MiB", () => {
    expect(sourceCap({ name: "a.mp4", type: "video/mp4", size: 1 }, limits, true)).toBe(50 * MiB);
    expect(sourceCap({ name: "a.mp4", type: "video/mp4", size: 1 }, limits, false)).toBe(512 * MiB - 16);
  });

  test("together they stay below MDK's bound; a picture counts as what it can become", () => {
    const big = { name: "a.mp4", type: "video/mp4", size: 500 * MiB };
    const admission = admit([big, big, { name: "c.jpg", type: "image/jpeg", size: 40 * MiB }], options);
    expect(admission.admitted).toEqual([0, 2]);
    expect(admission.rejected).toEqual([{ index: 1, reason: { type: "exceedsBatchLimit" } }]);
  });
});

describe("the refusals", () => {
  test("have White Noise's sentences", () => {
    expect(rejectionText({ reason: { type: "tooLarge", limitBytes: 50 * MiB } })).toBe(
      "That attachment is too large to send. The limit is 50 MB.",
    );
    expect(rejectionText({ reason: { type: "limitReached", maxCount: 10 } })).toBe("You can send up to 10 attachments at once");
    expect(rejectionText({ reason: { type: "exceedsBatchLimit" } })).toBe("These attachments are too large to send together.");
    expect(rejectionText({ reason: { type: "unreadable" } })).toBe("That attachment could not be opened.");
    expect(rejectionText({ reason: { type: "other", text: "That file type is not supported." } })).toBe("That file type is not supported.");
  });

  test("name a pasted picture so, and a file by its name", () => {
    expect(rejectionName({ name: null })).toBe("Pasted image");
    expect(rejectionName({ name: "plan.pdf" })).toBe("plan.pdf");
    expect(nameOf({ name: "image.png", type: "image/png" }, "pasted")).toBeNull();
    expect(nameOf({ name: "image.png", type: "image/png" }, "picked")).toBe("image.png");
    expect(nameOf({ name: "plan.pdf", type: "application/pdf" }, "pasted")).toBe("plan.pdf");
  });

  test("give limits in binary units", () => {
    expect(formattedLimit(50 * MiB, "en")).toBe("50 MB");
    expect(formattedLimit(512 * MiB - 16, "en")).toBe("512 MB");
  });
});
