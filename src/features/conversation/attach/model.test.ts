// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: the cases of whitenoise-ios/whitenoise-iosTests/MediaFileUploadTests.swift and
// ComposerMediaDraftPresentationTests.swift, and of whitenoise-mac's PendingMediaDraftStrip (staged, refused, uploading, failed)
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { CommandError } from "../../../backend/backend";
import { unwrap } from "../../../backend/call";
import { createFakeBackend, type FakeBackend, fakePeople } from "../../../backend/fake";
import { FAKE_TRANSFER_STEP_MS } from "../../../backend/fake/areas/media_write";
import { seedChats } from "../../../backend/fake/chats";
import { toasts } from "../../../ui";
import { createComposer, saveDelay } from "../composer/model";
import { maxMessageLength } from "../composer/sizeLimit";
import { createAttachments } from "./model";
import { rejectionText } from "./rejection";

const self = fakePeople[0]?.accountIdHex ?? "";
const groupOf = (title: string) => seedChats(self).find(({ row }) => row.title === title)?.row.groupIdHex ?? "";
const pass = (milliseconds = 0) => vi.advanceTimersByTimeAsync(milliseconds);

beforeEach(() => void vi.useFakeTimers({ now: new Date("2026-03-02T09:30:00Z") }));
afterEach(() => {
  toasts.dismiss();
  vi.useRealTimers();
});

/** Lets the fake's copies and uploads run out. */
async function settle(steps = 40) {
  for (let step = 0; step < steps; step += 1) await pass(FAKE_TRANSFER_STEP_MS);
}

async function open(title = "Weekend trip", before?: (backend: FakeBackend) => void) {
  const backend = createFakeBackend();
  const { scopeId } = await unwrap(backend.commands.activateAccountScope(self));
  const groupIdHex = groupOf(title);
  before?.(backend);
  const composer = createComposer({ backend, scopeId, groupIdHex });
  const attach = createAttachments({ backend, scopeId, groupIdHex, composer });
  await pass();
  const draft = async () => (await unwrap(backend.commands.selectedMessageDraft(scopeId, groupIdHex))).draft;
  return { backend, scopeId, groupIdHex, composer, attach, draft };
}

const photo = () => new File(["pretend this is a photo"], "Holiday.png", { type: "image/png" });
const pdf = (name = "Plan.pdf") => new File(["%PDF-1.4"], name, { type: "application/pdf" });

describe("adding", () => {
  test("puts the files into the draft in the order they came, each shown while it is on its way", async () => {
    const { attach, composer, draft } = await open();
    const adding = attach.add([photo(), pdf()], "picked");
    await pass();
    expect(attach.state().staging.map(({ name, kind }) => [name, kind])).toEqual([
      ["Holiday.png", "image"],
      ["Plan.pdf", "document"],
    ]);
    await settle();
    await adding;
    expect(attach.state().staging).toEqual([]);
    // The fake names a picture as the JPEG it would become.
    expect(composer.state().attachments.map(({ fileName }) => fileName)).toEqual(["Holiday.png.jpg", "Plan.pdf"]);
    expect((await draft())?.mediaAttachments.map(({ fileName }) => fileName)).toEqual(["Holiday.png.jpg", "Plan.pdf"]);
  });

  test("keeps what was typed: it is saved first, and the revision follows", async () => {
    const { attach, composer, draft } = await open();
    composer.setText("Look at this");
    const adding = attach.add([pdf()], "picked");
    await settle();
    await adding;
    expect(composer.state().conflicted).toBe(false);
    expect((await draft())?.content).toBe("Look at this");
    composer.setText("Look at this one");
    await pass(saveDelay);
    expect(composer.state().conflicted).toBe(false);
    expect((await draft())?.content).toBe("Look at this one");
    expect((await draft())?.mediaAttachments).toHaveLength(1);
  });

  test("shows what the back end refused with its sentence, until it is dismissed or files are added again", async () => {
    const { attach, composer } = await open();
    const adding = attach.add([new File(["MZ"], "setup.exe", { type: "application/x-msdownload" })], "dropped");
    await settle();
    await adding;
    expect(composer.state().attachments).toEqual([]);
    const [refused] = attach.state().rejections;
    expect(refused?.name).toBe("setup.exe");
    expect(rejectionText(refused ?? { reason: { type: "unreadable" } })).toBe("That file type is not supported.");
    attach.dismiss(refused?.id ?? "");
    expect(attach.state().rejections).toEqual([]);

    const again = attach.add([new File(["MZ"], "setup.exe", { type: "application/x-msdownload" })], "dropped");
    await settle();
    await again;
    expect(attach.state().rejections).toHaveLength(1);
    const next = attach.add([pdf()], "picked");
    await settle();
    await next;
    expect(attach.state().rejections).toEqual([]);
  });

  test("refuses the eleventh, and an empty file, before reading anything", async () => {
    const { attach, composer, backend } = await open();
    const ten = attach.add(Array.from({ length: 10 }, (_, index) => pdf(`${index}.pdf`)), "picked");
    await settle(80);
    await ten;
    expect(composer.state().attachments).toHaveLength(10);
    const before = backend.calls("stageDraftAttachment").length;
    const more = attach.add([pdf("11.pdf"), new File([], "empty.pdf", { type: "application/pdf" })], "picked");
    await settle();
    await more;
    expect(backend.calls("stageDraftAttachment")).toHaveLength(before);
    expect(attach.state().rejections.map((item) => rejectionText(item))).toEqual([
      "You can send up to 10 attachments at once",
      "You can send up to 10 attachments at once",
    ]);
  });

  test("names a pasted picture as such", async () => {
    const { attach } = await open();
    void attach.add([new File([], "image.png", { type: "image/png" })], "pasted");
    await pass();
    expect(attach.state().rejections.map(({ name, kind }) => [name, kind])).toEqual([[null, "image"]]);
  });
});

describe("removing", () => {
  test("takes an attachment out of the draft and keeps the others and the text", async () => {
    const { attach, composer, draft } = await open();
    composer.setText("Two files");
    const adding = attach.add([pdf("a.pdf"), pdf("b.pdf")], "picked");
    await settle();
    await adding;
    const [first] = composer.state().attachments;
    const removing = attach.remove(first?.id ?? "");
    await settle();
    await removing;
    expect(composer.state().attachments.map(({ fileName }) => fileName)).toEqual(["b.pdf"]);
    expect((await draft())?.mediaAttachments.map(({ fileName }) => fileName)).toEqual(["b.pdf"]);
    expect((await draft())?.content).toBe("Two files");
  });

  test("cancels one that is still on its way in: nothing is added", async () => {
    const { attach, composer, backend } = await open();
    const adding = attach.add([pdf("a.pdf"), pdf("b.pdf")], "picked");
    await pass();
    const second = attach.state().staging[1];
    await attach.remove(second?.id ?? "");
    await settle();
    await adding;
    expect(composer.state().attachments.map(({ fileName }) => fileName)).toEqual(["a.pdf"]);
    expect(backend.calls("stageDraftAttachment")).toHaveLength(1);
  });
});

describe("sending", () => {
  async function withFiles(before?: (backend: FakeBackend) => void) {
    const opened = await open("Weekend trip", before);
    opened.composer.setText("The plans");
    const adding = opened.attach.add([photo(), pdf()], "picked");
    await settle();
    await adding;
    return opened;
  }

  test("uploads them, sends them with the text, and leaves the composer empty", async () => {
    const { attach, composer, draft, backend } = await withFiles();
    const sent = vi.fn();
    expect(attach.canSend()).toBe(true);
    expect(attach.send(true, sent)).toBe(true);
    await pass();
    expect(attach.state().sending).not.toBeNull();
    // Nothing changes meanwhile.
    expect(attach.send(true, sent)).toBe(false);
    await settle();
    expect(sent).toHaveBeenCalledOnce();
    expect(attach.state().sending).toBeNull();
    expect(composer.state().text).toBe("");
    expect(composer.state().attachments).toEqual([]);
    expect(await draft()).toBeNull();
    const [upload] = backend.calls("uploadDraftAttachments");
    expect(upload?.[2]).toHaveLength(2);
    expect(backend.calls("sendMessageDraftWithUploads")).toHaveLength(1);
  });

  test("waits until every file is in the draft", async () => {
    const { attach } = await withFiles();
    void attach.add([pdf("late.pdf")], "picked");
    await pass();
    expect(attach.canSend()).toBe(false);
    expect(attach.send(true)).toBe(false);
    await settle();
    expect(attach.canSend()).toBe(true);
  });

  test("keeps everything when the upload fails, and offers to try again", async () => {
    const failure: CommandError = { code: "AccountWorkerBusy" };
    const { attach, composer, backend } = await withFiles();
    backend.fail("uploadDraftAttachments", failure);
    const error = vi.spyOn(toasts, "error");
    attach.send(true);
    await settle();
    expect(attach.state().uploadFailed).toBe(true);
    expect(composer.state().attachments).toHaveLength(2);
    expect(composer.state().text).toBe("The plans");
    expect(error).toHaveBeenCalledWith(expect.objectContaining({ title: "Send failed" }));
    error.mockRestore();
    attach.send(true);
    await settle();
    expect(attach.state().uploadFailed).toBe(false);
    expect(composer.state().attachments).toEqual([]);
  });

  test("does not send a text that is too long", async () => {
    const { attach, composer, backend } = await withFiles();
    composer.setText("x".repeat(maxMessageLength + 1));
    expect(attach.send(true)).toBe(false);
    expect(toasts.active()?.title).toBe("Message too long");
    expect(backend.calls("uploadDraftAttachments")).toHaveLength(0);
  });

  test("does nothing where nothing can be sent", async () => {
    const { attach } = await withFiles();
    expect(attach.send(false)).toBe(false);
  });
});
