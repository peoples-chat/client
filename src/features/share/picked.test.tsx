// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: the cases of whitenoise-ios/whitenoise-iosTests/MediaFileUploadTests.swift that concern files
// from the photo library (staged from the file, up to the file limit; the copy does not outlive its staging)
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { unwrap } from "../../backend/call";
import { BackendProvider } from "../../backend/context";
import { createFakeBackend, fakePeople, fakePhone } from "../../backend/fake";
import { FAKE_TRANSFER_STEP_MS } from "../../backend/fake/areas/media_write";
import { fakeShare } from "../../backend/fake/areas/share";
import { seedChats } from "../../backend/fake/chats";
import { toasts } from "../../ui";
import { createComposer } from "../conversation/composer/model";
import { AttachButton } from "../conversation/attach/AttachButton";
import { createAttachments } from "../conversation/attach/model";
import { createOutgoing } from "../conversation/attach/outgoing";
import { rejectionText } from "../conversation/attach/rejection";
import { asPicked } from "./incoming";
import { pickMedia } from "./pickMedia";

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

async function open() {
  const own = fakePhone({ share: fakeShare() });
  const backend = createFakeBackend({}, { phone: own });
  const { scopeId } = await unwrap(backend.commands.activateAccountScope(self));
  const composer = createComposer({ backend, scopeId, groupIdHex });
  const attach = createAttachments({ backend, scopeId, groupIdHex, composer, outgoing: createOutgoing(backend, scopeId, self) });
  await pass();
  return { backend, share: own.share, composer, attach };
}

describe("files from the photo picker", () => {
  test("go into the draft by their handle, also a video larger than the web view carries, and their copies are deleted", async () => {
    const { backend, share, composer, attach } = await open();
    const picked = (await pickMedia(backend, await attach.room())) ?? [];
    expect(share.limits).toEqual([10]);
    const adding = attach.add(picked, "picked");
    await pass();
    expect(attach.state().rejections).toEqual([]);
    expect(attach.state().staging.map(({ name, kind }) => [name, kind])).toEqual([
      ["IMG_0001.jpg", "image"],
      ["IMG_0002.mov", "video"],
    ]);
    await settle();
    await adding;
    const sources = backend.calls("stageDraftAttachment").map(([, , request]) => [request.source, request.fileName, request.mediaType]);
    expect(sources).toEqual([
      [{ type: "picked", handle: "picked-1" }, "IMG_0001.jpg", "image/jpeg"],
      [{ type: "picked", handle: "picked-2" }, "IMG_0002.mov", "video/quicktime"],
    ]);
    expect(composer.state().attachments).toHaveLength(2);
    expect(share.released).toEqual(["picked-1", "picked-2"]);
  });

  test("a video too large to send is refused as it is picked or shared, said so, and its copy deleted (#1083)", async () => {
    const { backend, share, composer, attach } = await open();
    share.picks = [{ handle: "picked-1", fileName: "IMG_0003.MOV", mediaType: "video/quicktime", byteCount: 120_000_000 }];
    const picked = (await pickMedia(backend, 1)) ?? [];
    // The same from another app's share sheet, whose file may come without a type.
    const shared = asPicked({ text: null, files: [{ handle: "shared-1", fileName: "Holiday.mp4", mediaType: "", byteCount: 120_000_000 }], failed: 0 });
    const adding = attach.add([...picked, ...shared.files], "picked");
    await pass();
    expect(attach.state().staging).toEqual([]);
    expect(attach.state().rejections.map((rejection) => [rejection.name, rejectionText(rejection)])).toEqual([
      ["IMG_0003.MOV", "This video is too large to send. A video can be up to 100 MB."],
      ["Holiday.mp4", "This video is too large to send. A video can be up to 100 MB."],
    ]);
    await settle();
    await adding;
    expect(backend.calls("stageDraftAttachment")).toEqual([]);
    expect(composer.state().attachments).toEqual([]);
    expect(backend.calls("releasePickedMedia")).toEqual([["picked-1"], ["shared-1"]]);
  });

  test("a handle the back end did not give, or released, adds nothing (#934)", async () => {
    const { backend, composer, attach } = await open();
    const [first] = (await pickMedia(backend, 1)) ?? [];
    if (!first) throw new Error("picked");
    const forged = { ...first, handle: "/data/data/chat.peoples/shared_prefs/keys.xml" };
    const adding = attach.add([forged], "picked");
    await settle();
    await adding;
    expect(composer.state().attachments).toEqual([]);
    expect(attach.state().rejections.map(({ name }) => name)).toEqual(["IMG_0001.jpg"]);

    await backend.commands.releasePickedMedia(first.handle);
    const again = attach.add([first], "picked");
    await settle();
    await again;
    expect(composer.state().attachments).toEqual([]);
  });

  test("the picker is opened for the room that is left, and what does not fit is refused and its copy deleted", async () => {
    const { backend, share, composer, attach } = await open();
    const nine = attach.add(
      Array.from({ length: 9 }, (_, index) => new File(["%PDF"], `${index}.pdf`, { type: "application/pdf" })),
      "picked",
    );
    await settle(80);
    await nine;
    expect(composer.state().attachments).toHaveLength(9);
    expect(await attach.room()).toBe(1);

    // More than the room, as a picker that ignored its limit would give.
    const picked = (await pickMedia(backend, 10)) ?? [];
    const adding = attach.add(picked, "picked");
    await settle();
    await adding;
    expect(composer.state().attachments).toHaveLength(10);
    expect(attach.state().rejections.map(({ name }) => name)).toEqual(["IMG_0002.mov"]);
    expect(share.released.sort()).toEqual(["picked-1", "picked-2"]);
    expect(await attach.room()).toBe(1);
  });
});

describe("the + of the composer", () => {
  test("opens the phone's picker for Photos and Videos where there is one, and the web view's file field elsewhere", () => {
    const onPickPhotos = vi.fn();
    const onFiles = vi.fn();
    const options = ["camera", "photosAndVideos", "files"] as const;
    const { rerender } = render(
      <BackendProvider backend={createFakeBackend()}>
        <AttachButton options={options} mediaEnabled onFiles={onFiles} onOption={() => {}} onPickPhotos={onPickPhotos} />
      </BackendProvider>,
    );
    const input = screen.getByTestId("attach-input-photosAndVideos") as HTMLInputElement;
    const clicked = vi.spyOn(input, "click");
    act(() => fireEvent.click(screen.getByTestId("attach-button")));
    act(() => fireEvent.click(screen.getByText("Photos and videos")));
    expect(onPickPhotos).toHaveBeenCalledTimes(1);
    expect(clicked).not.toHaveBeenCalled();

    rerender(
      <BackendProvider backend={createFakeBackend()}>
        <AttachButton options={options} mediaEnabled onFiles={onFiles} onOption={() => {}} />
      </BackendProvider>,
    );
    act(() => fireEvent.click(screen.getByTestId("attach-button")));
    act(() => fireEvent.click(screen.getByText("Photos and videos")));
    expect(clicked).toHaveBeenCalledTimes(1);
    expect(onPickPhotos).toHaveBeenCalledTimes(1);
  });
});
