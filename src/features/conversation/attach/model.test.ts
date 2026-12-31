// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: the cases of whitenoise-ios/whitenoise-iosTests/MediaFileUploadTests.swift and
// ComposerMediaDraftPresentationTests.swift, and of whitenoise-mac's PendingMediaDraftStrip (staged, refused, uploading, failed)
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { CommandError } from "../../../backend/backend";
import { unwrap } from "../../../backend/call";
import { createFakeBackend, type FakeBackend, fakeFileDialog, fakePeople } from "../../../backend/fake";
import { FAKE_TRANSFER_STEP_MS } from "../../../backend/fake/areas/media_write";
import { seedChats } from "../../../backend/fake/chats";
import { toasts } from "../../../ui";
import { setSendQuality } from "../../media/quality";
import { asPickedFile, type PickedFile } from "../../share/pickMedia";
import { fakeShare } from "../../../backend/fake/areas/share";
import { saveDelay } from "../../../backend/fake/composer";
import { createComposer } from "../composer/model";
import { maxMessageLength } from "../composer/sizeLimit";
import { createAttachments } from "./model";
import { createOutgoing } from "./outgoing";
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

async function open(
  title = "Weekend trip",
  before?: (backend: FakeBackend) => void,
  setup: Parameters<typeof createFakeBackend>[1] = {},
) {
  const backend = createFakeBackend({}, setup);
  const { scopeId } = await unwrap(backend.commands.activateAccountScope(self));
  const groupIdHex = groupOf(title);
  before?.(backend);
  const outgoing = createOutgoing(backend, scopeId, self);
  const composer = createComposer({ backend, scopeId, groupIdHex });
  composer.follow();
  const attach = createAttachments({ backend, scopeId, composer });
  await pass();
  const draft = async () => (await unwrap(backend.commands.selectedMessageDraft(scopeId, groupIdHex))).draft;
  return { backend, scopeId, groupIdHex, composer, attach, outgoing, draft };
}

const photo = () => new File(["pretend this is a photo"], "Holiday.png", { type: "image/png" });
const pdf = (name = "Plan.pdf") => new File(["%PDF-1.4"], name, { type: "application/pdf" });
const sound = (name: string, type = "audio/mpeg") => new File(["ID3 pretend this is sound"], name, { type });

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
    await pass();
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

  test("a dropped video too large to send is refused at once, as a video, and nothing is staged (#1083)", async () => {
    const { attach, composer, backend } = await open();
    const film = new File(["moov"], "Long.mov", { type: "video/quicktime" });
    Object.defineProperty(film, "size", { value: 120 * 1024 * 1024 });
    const adding = attach.add([film], "dropped");
    expect(attach.state().staging).toEqual([]);
    await settle();
    await adding;
    expect(backend.calls("stageDraftAttachment")).toEqual([]);
    expect(composer.state().attachments).toEqual([]);
    // What a web view carries is less than what a video may be: that is the limit it is told.
    expect(attach.state().rejections.map((item) => rejectionText(item))).toEqual([
      "This video is too large to send. A video can be up to 50 MB.",
    ]);
  });

  // whitenoise-ios/whitenoise-ios/Conversation/ConversationView.swift (appendMediaDraft, addFileAttachments): one path for every
  // source. New sound takes the place of the earlier sound and of the text.
  test("a sound file takes the place of earlier sound and of the text, and keeps the rest", async () => {
    const { attach, composer, draft } = await open();
    composer.setText("Listen to this");
    const first = attach.add([photo(), sound("First.mp3")], "picked");
    await settle();
    await first;
    expect(composer.state().text).toBe("");
    expect(composer.state().attachments.map(({ fileName }) => fileName)).toEqual(["Holiday.png.jpg", "First.mp3"]);
    composer.setText("And this");
    const second = attach.add([sound("Second.m4a", "audio/mp4")], "dropped");
    await settle();
    await second;
    expect(composer.state().text).toBe("");
    expect(composer.state().attachments.map(({ fileName }) => fileName)).toEqual(["Holiday.png.jpg", "Second.m4a"]);
    expect((await draft())?.content).toBe("");
    expect((await draft())?.mediaAttachments.map(({ fileName }) => fileName)).toEqual(["Holiday.png.jpg", "Second.m4a"]);
    expect(composer.state().conflicted).toBe(false);
  });

  test("other files keep the sound and the text", async () => {
    const { attach, composer } = await open();
    const first = attach.add([sound("First.mp3")], "picked");
    await settle();
    await first;
    composer.setText("A caption");
    const more = attach.add([pdf()], "picked");
    await settle();
    await more;
    expect(composer.state().text).toBe("A caption");
    expect(composer.state().attachments.map(({ fileName }) => fileName)).toEqual(["First.mp3", "Plan.pdf"]);
  });

  test("a sound file beside nine others and earlier sound still fits: the earlier sound goes", async () => {
    const { attach, composer } = await open();
    const ten = attach.add([...Array.from({ length: 9 }, (_, index) => pdf(`${index}.pdf`)), sound("First.mp3")], "picked");
    await settle(80);
    await ten;
    expect(composer.state().attachments).toHaveLength(10);
    const replacing = attach.add([sound("Second.mp3")], "picked");
    await settle();
    await replacing;
    expect(attach.state().rejections).toEqual([]);
    expect(composer.state().attachments).toHaveLength(10);
    expect(composer.state().attachments.at(-1)?.fileName).toBe("Second.mp3");
    expect(composer.state().attachments.some(({ fileName }) => fileName === "First.mp3")).toBe(false);
  });

  // whitenoise-ios/whitenoise-ios/Conversation/MessageMediaAttachment.swift: `MediaQualityStore.quality()` when a file is prepared.
  test("goes at the Sent Media Quality chosen on this device", async () => {
    const { attach, backend } = await open();
    const quality = () => (backend.calls("stageDraftAttachment").at(-1)?.[2] as { quality: string }).quality;
    const standard = attach.add([photo()], "picked");
    await settle();
    await standard;
    expect(quality()).toBe("standard");
    setSendQuality("high");
    try {
      const high = attach.add([pdf()], "picked");
      await settle();
      await high;
      expect(quality()).toBe("high");
    } finally {
      setSendQuality("standard");
    }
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

// #1078: the Mac's Photos picker tells what was chosen as it closes, and gives the copies later (a video takes a while).
describe("what the Mac's picker is still copying", () => {
  // The app on a Mac, whose picker gives a photo and a video (IMG_0001.jpg, IMG_0002.mov) by handles.
  const onMac = (title?: string) =>
    open(title, undefined, { fileDialog: fakeFileDialog(), computer: "macos", macPhotos: fakeShare() });
  const photoAndVideo = async (backend: FakeBackend): Promise<PickedFile[]> => {
    const answer = await unwrap(backend.commands.pickMedia(10));
    return answer.type === "picked" ? answer.files.map(asPickedFile) : [];
  };

  test("shows a tile for each at once, which its file takes the place of", async () => {
    const { attach, composer, backend } = await onMac();
    const ids = await attach.reserve(["image", "video"]);
    await pass();
    expect(attach.state().staging.map(({ kind, copying, name }) => [kind, copying, name])).toEqual([
      ["image", true, null],
      ["video", true, null],
    ]);
    expect(attach.canSend()).toBe(false);
    const adding = attach.add(await photoAndVideo(backend), "picked", ids);
    await pass();
    expect(attach.state().staging.map(({ name, copying }) => [name, copying])).toEqual([
      ["IMG_0001.jpg", false],
      ["IMG_0002.mov", false],
    ]);
    await settle();
    await adding;
    expect(attach.state().staging).toEqual([]);
    expect(composer.state().attachments.map(({ fileName }) => fileName)).toEqual(["IMG_0001.jpg", "IMG_0002.mov"]);
  });

  test("one pick is one tile each: the same answer a second time is not added", async () => {
    const { attach, composer, backend } = await onMac();
    const ids = await attach.reserve(["video"]);
    await pass();
    const [, video] = await photoAndVideo(backend);
    // A second copy of the same video, as a second delivery would make it.
    const picker = backend.photosPicker;
    if (!video || !picker) throw new Error("a video");
    picker.picks = [{ handle: "picked-3", fileName: video.name, mediaType: video.type, byteCount: video.size }];
    const [again] = await photoAndVideo(backend);
    if (!again) throw new Error("again");
    const first = attach.add([video], "picked", ids);
    const second = attach.add([again], "picked", ids);
    await settle();
    await Promise.all([first, second]);
    expect(composer.state().attachments.map(({ fileName }) => fileName)).toEqual(["IMG_0002.mov"]);
    expect(backend.calls("stageDraftAttachment")).toHaveLength(1);
    expect(backend.calls("releasePickedMedia")).toEqual([["picked-3"], ["picked-2"]]);
  });

  test("a tile taken out while its file is copied goes at once, and its file is deleted when it comes", async () => {
    const { attach, composer, backend } = await onMac();
    const ids = await attach.reserve(["image", "video"]);
    await pass();
    await attach.remove(ids[1] ?? "");
    await pass();
    expect(attach.state().staging.map(({ kind }) => kind)).toEqual(["image"]);
    const adding = attach.add(await photoAndVideo(backend), "picked", ids);
    await settle();
    await adding;
    expect(composer.state().attachments.map(({ fileName }) => fileName)).toEqual(["IMG_0001.jpg"]);
    expect(backend.calls("releasePickedMedia")).toContainEqual(["picked-2"]);
  });

  test("nothing came, or fewer than were chosen: the tiles go", async () => {
    const { attach, composer, backend } = await onMac();
    attach.unreserve(await attach.reserve(["video"]));
    await pass();
    expect(attach.state().staging).toEqual([]);
    const ids = await attach.reserve(["image", "video"]);
    await pass();
    const [image] = await photoAndVideo(backend);
    const adding = attach.add(image ? [image] : [], "picked", ids);
    await settle();
    await adding;
    expect(attach.state().staging).toEqual([]);
    expect(composer.state().attachments).toHaveLength(1);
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

  /** The chat's messages as MDK has them now. */
  async function timeline({ backend, scopeId, groupIdHex }: Awaited<ReturnType<typeof open>>) {
    return (await unwrap(backend.commands.timelineMessages(scopeId, { groupIdHex, limit: 50 }))).messages;
  }

  test("empties the composer at once and the message is in its chat as sending, until it is sent (#1080)", async () => {
    const opened = await withFiles();
    const { attach, composer, draft, backend, groupIdHex, outgoing } = opened;
    const sent = vi.fn();
    expect(attach.canSend()).toBe(true);
    expect(attach.send(true, sent)).toBe(true);
    // At once, before the back end answered.
    expect(sent).toHaveBeenCalledOnce();
    expect(composer.state().text).toBe("");
    expect(composer.state().attachments).toEqual([]);
    await pass();
    // The core has it, and the draft let go of it.
    const [shown] = outgoing.list(groupIdHex);
    expect(shown).toMatchObject({ text: "The plans", state: { type: "sending" }, handingOver: false });
    expect(shown?.attachments.map(({ fileName }) => fileName)).toEqual(["Holiday.png.jpg", "Plan.pdf"]);
    expect(composer.state()).toMatchObject({ text: "", attachments: [] });
    expect(await draft()).toBeNull();
    expect(backend.calls("sendDraftMedia")[0]?.[2]).toHaveLength(2);
    await settle();
    expect(outgoing.list(groupIdHex)[0]?.state).toEqual({ type: "sent" });
    const row = (await timeline(opened)).find(({ clientToken }) => clientToken === shown?.clientToken);
    expect(row?.plaintext).toBe("The plans");
    expect(row?.media).toHaveLength(2);
  });

  test("the composer takes new text and files while the message is sent", async () => {
    const { attach, composer, backend, groupIdHex, outgoing } = await withFiles((fake) => fake.holdOutgoing(true));
    attach.send(true);
    await pass();
    composer.setText("Next one");
    const adding = attach.add([pdf("Second.pdf")], "picked");
    await settle(4);
    await adding;
    expect(composer.state().attachments.map(({ fileName }) => fileName)).toEqual(["Second.pdf"]);
    expect(outgoing.list(groupIdHex)[0]?.state).toEqual({ type: "sending" });
    backend.holdOutgoing(false);
    await settle();
    expect(outgoing.list(groupIdHex)[0]?.state).toEqual({ type: "sent" });
    await pass(saveDelay);
    expect(composer.state().text).toBe("Next one");
    expect(composer.state().attachments).toHaveLength(1);
  });

  test("a failed upload keeps the message as failed and tells it; Retry sends it from the kept copies", async () => {
    const failure: CommandError = { code: "AccountWorkerBusy" };
    const opened = await withFiles((fake) => fake.failNextOutgoing(failure));
    const { attach, composer, groupIdHex, outgoing, backend } = opened;
    const failed = vi.fn();
    outgoing.onFailed(failed);
    attach.send(true);
    await settle();
    const [item] = outgoing.list(groupIdHex);
    expect(item?.state).toEqual({ type: "failed", error: failure });
    expect(failed).toHaveBeenCalledWith(expect.objectContaining({ id: item?.id, groupIdHex }));
    // The composer stays free.
    expect(composer.state().text).toBe("");
    expect(composer.state().attachments).toEqual([]);
    await outgoing.retry(item?.id ?? "");
    const [retried] = backend.calls("retryOutgoingMedia");
    expect(retried?.[1]).toBe(item?.id);
    expect(retried?.[2]).not.toBe(item?.clientToken);
    await settle();
    expect(outgoing.list(groupIdHex)[0]?.state).toEqual({ type: "sent" });
    const row = (await timeline(opened)).find(({ clientToken }) => clientToken === retried?.[2]);
    expect(row?.media).toHaveLength(2);
  });

  test("Delete removes a failed message, which nobody has", async () => {
    const { attach, groupIdHex, outgoing } = await withFiles((fake) => fake.failNextOutgoing({ code: "AccountWorkerBusy" }));
    attach.send(true);
    await settle();
    const [item] = outgoing.list(groupIdHex);
    await outgoing.discard(item?.id ?? "");
    expect(outgoing.list(groupIdHex)).toEqual([]);
  });

  test("a text sent meanwhile waits for it in the core and keeps its place", async () => {
    const opened = await withFiles((fake) => fake.holdOutgoing(true));
    const { attach, composer, backend, groupIdHex, outgoing } = opened;
    attach.send(true);
    await pass();
    composer.setText("After the photos");
    expect(composer.send(true)).toBe(true);
    await settle(4);
    // Both are on their way, in the order they were sent; neither reached MDK.
    expect(outgoing.list(groupIdHex).map(({ text, state }) => [text, state.type])).toEqual([
      ["The plans", "sending"],
      ["After the photos", "sending"],
    ]);
    expect((await timeline(opened)).map(({ plaintext }) => plaintext)).not.toContain("After the photos");
    backend.holdOutgoing(false);
    await settle();
    const rows = (await timeline(opened)).map(({ plaintext }) => plaintext);
    expect(rows.slice(-2)).toEqual(["The plans", "After the photos"]);
  });

  test("what the back end does not take is in the composer again", async () => {
    const { attach, composer, backend, groupIdHex, outgoing } = await withFiles();
    backend.fail("sendDraftMedia", { code: "MessageDraftRevisionConflict" });
    const error = vi.spyOn(toasts, "error");
    attach.send(true);
    await settle();
    expect(outgoing.list(groupIdHex)).toEqual([]);
    expect(composer.state().text).toBe("The plans");
    expect(composer.state().attachments).toHaveLength(2);
    expect(error).toHaveBeenCalledWith(expect.objectContaining({ title: "Send failed" }));
    error.mockRestore();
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

  test("does not send a text that is too long", async () => {
    const { attach, composer, backend } = await withFiles();
    composer.setText("x".repeat(maxMessageLength + 1));
    await pass();
    expect(attach.send(true)).toBe(false);
    expect(toasts.active()?.title).toBe("Message too long");
    expect(backend.calls("sendDraftMedia")).toHaveLength(0);
  });

  test("does nothing where nothing can be sent", async () => {
    const { attach } = await withFiles();
    expect(attach.send(false)).toBe(false);
  });
});
