// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-iosTests/ComposerAttachmentOptionTests.swift and whitenoise-mac's
// AttachmentRejection (the sentences). The picker's size gate and budget (MediaFileUploadTests.swift) are the core's:
// core/crates/domain/src/media/write/admission_tests.rs.
import { describe, expect, test } from "vitest";
import { setLanguage } from "../../../i18n";
import { formattedLimit } from "./limit";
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

  test("the phone's drawer is what is used most, asking everyone among it, and More where there is more", () => {
    // 5.2.30: what exists today, with Poll, in one row and no More.
    const today = availableOptions({ ...none, camera: true, photoLibrary: true, poll: true });
    expect(drawer(today)).toEqual({ row: ["photosAndVideos", "camera", "files", "poll"], more: [] });
    expect(drawer(["files"])).toEqual({ row: ["files"], more: [] });
    // m-attach and m-attach-more: Photos and videos, Camera, File, Poll, More; behind it Location, Contact and the rest.
    expect(drawer(availableOptions(all))).toEqual({
      row: ["photosAndVideos", "camera", "files", "poll"],
      more: ["location", "contact", "gifs", "customEmoji"],
    });
    // Without a camera the row is shorter, and More holds the same.
    const noCamera = availableOptions({ ...none, photoLibrary: true, poll: true, location: true, contact: true });
    expect(drawer(noCamera)).toEqual({ row: ["photosAndVideos", "files", "poll"], more: ["location", "contact"] });
    expect(drawerSlots).toBe(4);
  });

  test("+ says media is unavailable where it is, and does nothing while a voice note is staged", () => {
    expect(attachButtonBehaviour({ mediaEnabled: true, hasVoiceDraft: false })).toBe("showOptions");
    expect(attachButtonBehaviour({ mediaEnabled: false, hasVoiceDraft: false })).toBe("showUnavailable");
    expect(attachButtonBehaviour({ mediaEnabled: true, hasVoiceDraft: true })).toBe("disabled");
  });
});

describe("the refusals", () => {
  test("have White Noise's sentences", () => {
    expect(rejectionText({ reason: { type: "tooLarge", limitBytes: 50 * MiB } })).toBe(
      "That attachment is too large to send. The limit is 50 MB.",
    );
    expect(rejectionText({ reason: { type: "videoTooLarge", limitBytes: 100 * MiB } })).toBe(
      "This video is too large to send. A video can be up to 100 MB.",
    );
    expect(rejectionText({ reason: { type: "limitReached", maxCount: 10 } })).toBe("You can send up to 10 attachments at once");
    expect(rejectionText({ reason: { type: "exceedsBatchLimit" } })).toBe("These attachments are too large to send together.");
    expect(rejectionText({ reason: { type: "unreadable" } })).toBe("That attachment could not be opened.");
    expect(rejectionText({ reason: { type: "refused", refusal: { reason: "unsupportedAttachment" } } })).toBe("That file type is not supported.");
  });

  test("say a video is too large in Danish too", () => {
    setLanguage("da");
    try {
      expect(rejectionText({ reason: { type: "videoTooLarge", limitBytes: 100 * MiB } })).toBe(
        "Videoen er for stor til at sende. En video må højst fylde 100 MB.",
      );
    } finally {
      setLanguage("en");
    }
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
