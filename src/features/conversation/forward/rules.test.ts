// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-mac/whitenoise-macTests/ForwardingTests.swift (attachmentOnlyAndCaptionedMessagesCanBeForwarded),
// whitenoise-ios/whitenoise-iosTests/MessageMutationPresentationTests.swift (the destinations) and the rules of
// MessageSelectionPolicy and ForwardMessagePresentation (what is checked)
import { describe, expect, it } from "vitest";
import type { TimelineMessageRecord } from "../../../backend/backend";
import { fakePeople } from "../../../backend/fake";
import { asViewed, type UnviewedRow } from "../../../backend/fake/content";
import { t } from "../../../i18n";
import { fakeReference } from "../../media/fixtures";
import {
  canForward,
  canForwardSelection,
  forwardable,
  type ForwardPlan,
  forwardSource,
  matching,
  maxDestinationCount,
  maxForwardCount,
  toggled,
  unavailableMessage,
} from "./rules";

const hex = (byte: string) => byte.repeat(32);
const [self, ana] = fakePeople.map(({ accountIdHex }) => accountIdHex) as [string, string];

function record(change: Partial<TimelineMessageRecord> = {}): TimelineMessageRecord {
  const row: UnviewedRow = {
    clientToken: null,
    hasReports: false,
    poll: null,
    messageIdHex: hex("11"),
    sourceMessageIdHex: hex("11"),
    sourceEpoch: null,
    retentionSeconds: null,
    retentionExpiresAt: null,
    direction: "received",
    groupIdHex: "ab".repeat(16),
    sender: ana,
    plaintext: "hello",
    body: { blocks: [], truncated: false, parsed: false, links: [], previewLinks: [], previewReference: null },
    kind: 9,
    tags: [],
    sticker: null,
    timelineAt: 1,
    receivedAt: 1,
    replyToMessageIdHex: null,
    replyPreview: null,
    thread: null,
    media: [],
    groupSystem: null,
    edit: null,
    deleted: false,
    deletionSource: "unknown",
    deletedByMessageIdHex: null,
    invalidationStatus: null,
    recipientConfirmed: false,
    importedFrom: null,
    historyImportProvenance: null,
    ...change,
  };
  return asViewed(row, self);
}

const photo = fakeReference("photo.jpg", "image/jpeg");
const withPhoto = (plaintext: string) => record({ plaintext, media: [{ type: "accepted", attachmentIndex: 0, reference: photo }] });

describe("a message", () => {
  it("forwards as text, as a captioned attachment and as an attachment alone", () => {
    expect(canForward(record())).toBe(true);
    expect(canForward(withPhoto("Look"))).toBe(true);
    expect(canForward(withPhoto(""))).toBe(true);
    expect(canForward(record({ direction: "sent", sender: self, replyToMessageIdHex: hex("22") }))).toBe(true);
  });

  it("does not when it has nothing, was deleted, is no chat message or is not known to MDK yet", () => {
    expect(canForward(record({ plaintext: " \n" }))).toBe(false);
    expect(canForward(record({ deleted: true }))).toBe(false);
    expect(canForward(record({ kind: 1068 }))).toBe(false);
    expect(canForward(record({ kind: 7 }))).toBe(false);
    expect(canForward(record({ kind: 1210 }))).toBe(false);
    expect(canForward(record({ messageIdHex: "outgoing:1" }))).toBe(false);
  });

  it("does not forward the pictures of custom emoji in its text, which alone make nothing to forward: the core leaves them out", () => {
    const emoji = fakeReference("wave.png", "image/png");
    const url = emoji.locators[0]?.value ?? "";
    const row = record({
      plaintext: " ",
      tags: [{ values: ["emoji", "wave", url] }],
      media: [{ type: "accepted", attachmentIndex: 0, reference: emoji }],
    });
    expect(canForward(row)).toBe(false);
    const both = record({
      plaintext: " ",
      tags: row.tags,
      media: [...row.media, { type: "accepted", attachmentIndex: 1, reference: photo }],
    });
    expect(canForward(both)).toBe(true);
    expect(forwardSource(both)).toMatchObject({ emojiPictures: [0], media: [{ fileName: "wave.png" }, { fileName: "photo.jpg" }] });
  });

  it("is given to the core as the window shows it, a rejected attachment as null", () => {
    const rejected = { type: "rejected" as const, attachmentIndex: 1, rejection: { kind: "unsupportedFormat" as const, detail: "" } };
    const row = record({ plaintext: " Look ", media: [{ type: "accepted", attachmentIndex: 0, reference: photo }, rejected] });
    expect(forwardSource(row)).toEqual({
      messageIdHex: hex("11"),
      sourceMessageIdHex: hex("11"),
      text: " Look ",
      media: [{ attachmentIndex: 0, fileName: "photo.jpg", mediaType: "image/jpeg", dim: photo.dim, thumbhash: photo.thumbhash }, null],
      emojiPictures: [],
    });
  });
});

describe("a selection", () => {
  it("forwards when one of at most 30 can be forwarded", () => {
    expect(canForwardSelection([])).toBe(false);
    expect(canForwardSelection([record({ plaintext: "" }), record()])).toBe(true);
    expect(canForwardSelection([record({ plaintext: "" })])).toBe(false);
    expect(canForwardSelection(Array.from({ length: maxForwardCount }, () => record()))).toBe(true);
    expect(canForwardSelection(Array.from({ length: maxForwardCount + 1 }, () => record()))).toBe(false);
  });

  it("sends what can be forwarded of it, in its order", () => {
    const rows = [record({ plaintext: "a" }), record({ plaintext: "" }), withPhoto(""), record({ plaintext: "b" })];
    expect(forwardable(rows).map(({ plaintext }) => plaintext)).toEqual(["a", "", "b"]);
  });
});

describe("choosing the chats a forward goes to", () => {
  it("are found by their name, ignoring case and blanks", () => {
    const names = ["Book club", "Ana", "Weekend trip"];
    expect(matching(names, "", (name) => name)).toEqual(names);
    expect(matching(names, "  CLUB ", (name) => name)).toEqual(["Book club"]);
    expect(matching(names, "an", (name) => name)).toEqual(["Ana"]);
    expect(matching(names, "zz", (name) => name)).toEqual([]);
  });

  it("are five at most", () => {
    let chosen: string[] = [];
    for (const id of ["a", "b", "c", "d", "e", "f"]) chosen = toggled(chosen, id);
    expect(chosen).toEqual(["a", "b", "c", "d", "e"]);
    expect(chosen).toHaveLength(maxDestinationCount);
    expect(toggled(chosen, "c")).toEqual(["a", "b", "d", "e"]);
  });
});

describe("files that are not available", () => {
  const plan = (sendable: boolean, unavailable: string[]): ForwardPlan => ({ forwardId: "1", unavailable, sendable });

  it("are named before anything is sent, and the rest may go", () => {
    const some = plan(true, ["missing.pdf", "gone.png"]);
    expect(unavailableMessage(some, t)).toBe("These files aren’t available and will be left out:\nmissing.pdf\ngone.png");
  });

  it("leave nothing to forward when they were all there was", () => {
    const nothing = plan(false, ["gone.pdf"]);
    expect(unavailableMessage(nothing, t)).toBe("These files aren’t available, so there is nothing to forward:\ngone.pdf");
  });
});
