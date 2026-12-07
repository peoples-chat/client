// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-mac/whitenoise-mac/Views/MessengerShellView.swift (the `.fileImporter` of +: several
// files, filtered, added as dropped files are) and Core/WorkspaceState+Media.swift (addMediaAttachments: staged from the file,
// up to the file limit)
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { unwrap } from "../../../backend/call";
import { BackendProvider } from "../../../backend/context";
import { createFakeBackend, fakeFileDialog, fakePeople } from "../../../backend/fake";
import { FAKE_TRANSFER_STEP_MS, type FakeFileDialog } from "../../../backend/fake/areas/media_write";
import { seedChats } from "../../../backend/fake/chats";
import { toasts } from "../../../ui";
import { createComposer } from "../composer/model";
import { AttachButton } from "./AttachButton";
import { chooseFiles } from "./chooseFiles";
import { createAttachments } from "./model";
import { createOutgoing } from "./outgoing";

const self = fakePeople[0]?.accountIdHex ?? "";
const groupIdHex = seedChats(self).find(({ row }) => row.title === "Weekend trip")?.row.groupIdHex ?? "";
const pass = (milliseconds = 0) => vi.advanceTimersByTimeAsync(milliseconds);
async function settle(steps = 40) {
  for (let step = 0; step < steps; step += 1) await pass(FAKE_TRANSFER_STEP_MS);
}

beforeEach(() => void vi.useFakeTimers({ now: new Date("2026-03-02T09:30:00Z") }));
afterEach(() => {
  toasts.dismiss();
  vi.useRealTimers();
});

async function open(changes: Partial<FakeFileDialog> = {}) {
  const dialog = fakeFileDialog(changes);
  const backend = createFakeBackend({}, { fileDialog: dialog });
  const { scopeId } = await unwrap(backend.commands.activateAccountScope(self));
  const composer = createComposer({ backend, scopeId, groupIdHex });
  const attach = createAttachments({ backend, scopeId, groupIdHex, composer, outgoing: createOutgoing(backend, scopeId, self) });
  await pass();
  return { backend, dialog, composer, attach, scopeId };
}

describe("files from the computer's open panel", () => {
  test("go into the draft by their handle, never a path, also a video larger than the web view carries", async () => {
    const { backend, dialog, composer, attach } = await open();
    const photos = (await chooseFiles(backend, "photosAndVideos")) ?? [];
    const files = (await chooseFiles(backend, "files")) ?? [];
    expect(dialog.opened).toEqual([
      { kind: "photosAndVideos", filterName: "Photos and videos" },
      { kind: "files", filterName: "Files" },
    ]);
    const adding = attach.add([...photos, ...files], "picked");
    await pass();
    expect(attach.state().rejections).toEqual([]);
    expect(attach.state().staging.map(({ name, kind }) => [name, kind])).toEqual([
      ["Harbour.jpg", "image"],
      ["Ferry.mov", "video"],
      ["Plan.pdf", "document"],
    ]);
    await settle();
    await adding;
    const sources = backend.calls("stageDraftAttachment").map(([, , request]) => [request.source, request.fileName, request.mediaType]);
    expect(sources).toEqual([
      [{ type: "chosen", handle: "chosen-1" }, "Harbour.jpg", "image/jpeg"],
      [{ type: "chosen", handle: "chosen-2" }, "Ferry.mov", "video/quicktime"],
      [{ type: "chosen", handle: "chosen-3" }, "Plan.pdf", "application/pdf"],
    ]);
    expect(composer.state().attachments.map(({ fileName }) => fileName)).toEqual(["Harbour.jpg", "Ferry.mov", "Plan.pdf"]);
    // Staging took the handles: there is nothing left to give back.
    expect(dialog.released).toEqual([]);
  });

  test("they are sent with the text, as dropped files are", async () => {
    const { backend, composer, attach } = await open();
    const adding = attach.add((await chooseFiles(backend, "files")) ?? [], "picked");
    await settle();
    await adding;
    composer.setText("The plan");
    expect(attach.send(true)).toBe(true);
    await settle(80);
    expect(backend.calls("sendDraftMedia")).toHaveLength(1);
    expect(composer.state().attachments).toEqual([]);
  });

  test("what does not fit is refused and its handle given back; the file stays the user's", async () => {
    const { backend, dialog, composer, attach } = await open({
      gives: {
        photosAndVideos: [{ fileName: "Huge.mov", mediaType: "video/quicktime", byteCount: 600 * 1024 * 1024 }],
        files: [],
      },
    });
    const adding = attach.add((await chooseFiles(backend, "photosAndVideos")) ?? [], "picked");
    await settle();
    await adding;
    expect(composer.state().attachments).toEqual([]);
    expect(attach.state().rejections.map(({ name }) => name)).toEqual(["Huge.mov"]);
    expect(attach.state().rejections.map(({ reason }) => reason)).toEqual([{ type: "videoTooLarge", limitBytes: 100 * 1024 * 1024 }]);
    expect(backend.calls("stageDraftAttachment")).toEqual([]);
    expect(dialog.released).toEqual(["chosen-1"]);
  });

  test("a cancel adds nothing and says nothing; a panel that fails says so; unreadable files are told", async () => {
    const cancelled = await open({ gives: { photosAndVideos: [], files: [] } });
    expect(await chooseFiles(cancelled.backend, "files")).toEqual([]);
    expect(toasts.active()).toBeNull();

    const failed = await open({ answer: "failed" });
    expect(await chooseFiles(failed.backend, "files")).toBeNull();
    expect(toasts.active()?.title).toBe("Couldn’t open the file picker");
    toasts.dismiss();

    const unreadable = await open({ unreadable: 1 });
    expect(await chooseFiles(unreadable.backend, "files")).toHaveLength(1);
    expect(toasts.active()?.title).toBe("Couldn't read this file. Select it again.");
  });

  test("a plain browser has no panel", async () => {
    const backend = createFakeBackend();
    expect(await unwrap(backend.commands.chooseAttachmentFiles("files", "Files"))).toEqual({ type: "unsupported" });
    expect((await backend.commands.shareCapability()).chooseFiles).toBe(false);
    expect((await createFakeBackend({}, { fileDialog: fakeFileDialog() }).commands.shareCapability()).chooseFiles).toBe(true);
  });

  test("a handle is taken once, and one never given is refused", async () => {
    const { backend, scopeId } = await open();
    const [plan] = (await chooseFiles(backend, "files")) ?? [];
    const request = (handle: string) => ({
      attachmentId: crypto.randomUUID(),
      source: { type: "chosen" as const, handle },
      fileName: "Plan.pdf",
      mediaType: "application/pdf",
      quality: "standard" as const,
      voice: false,
      durationSeconds: null,
      waveformSamples: [],
    });
    const stage = async (handle: string) => {
      const revision = (await unwrap(backend.commands.selectedMessageDraft(scopeId, groupIdHex))).revision;
      const answer = backend.commands.stageDraftAttachment(scopeId, revision, request(handle), crypto.randomUUID());
      await settle(5);
      return unwrap(answer);
    };
    expect((await stage(plan?.handle ?? "")).type).toBe("staged");
    expect(await stage(plan?.handle ?? "")).toEqual({ type: "refused", refusal: { reason: "sourceUnavailable" } });
    expect(await stage("/Users/you/Documents/Plan.pdf")).toEqual({ type: "refused", refusal: { reason: "sourceUnavailable" } });
  });
});

describe("the + of the composer", () => {
  test("opens the computer's panel for Photos and Videos and for Files where there is one, and the web view's field elsewhere", () => {
    const onChooseFiles = vi.fn();
    const onFiles = vi.fn();
    const options = ["photosAndVideos", "files"] as const;
    const { rerender } = render(
      <BackendProvider backend={createFakeBackend()}>
        <AttachButton options={options} mediaEnabled onFiles={onFiles} onOption={() => {}} onChooseFiles={onChooseFiles} />
      </BackendProvider>,
    );
    const inputs = ["photosAndVideos", "files"].map((picker) => screen.getByTestId(`attach-input-${picker}`) as HTMLInputElement);
    const clicked = inputs.map((input) => vi.spyOn(input, "click"));
    for (const name of ["Photos and videos", "File"]) {
      act(() => fireEvent.click(screen.getByTestId("attach-button")));
      act(() => fireEvent.click(screen.getByText(name)));
    }
    expect(onChooseFiles.mock.calls).toEqual([["photosAndVideos"], ["files"]]);
    for (const spy of clicked) expect(spy).not.toHaveBeenCalled();

    rerender(
      <BackendProvider backend={createFakeBackend()}>
        <AttachButton options={options} mediaEnabled onFiles={onFiles} onOption={() => {}} />
      </BackendProvider>,
    );
    act(() => fireEvent.click(screen.getByTestId("attach-button")));
    act(() => fireEvent.click(screen.getByText("File")));
    expect(clicked[1]).toHaveBeenCalledTimes(1);
    expect(onChooseFiles).toHaveBeenCalledTimes(2);
  });
});
