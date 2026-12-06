// SPDX-License-Identifier: AGPL-3.0-only
// The attach sheet's strip of recent photos (#1062, m-attach), which White Noise has not: the newest 20 photos and videos, the
// library asked for once, only what was granted with limited access, none on a computer, and a press that adds one to the tray.
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, test, vi } from "vitest";
import { unwrap } from "../../backend/call";
import { BackendProvider } from "../../backend/context";
import { createFakeBackend, fakePeople, fakePhone } from "../../backend/fake";
import { fakeLibrary, fakeShare } from "../../backend/fake/areas/share";
import { seedChats } from "../../backend/fake/chats";
import { toasts } from "../../ui";
import { AttachButton } from "../conversation/attach/AttachButton";
import { createAttachments } from "../conversation/attach/model";
import { createOutgoing } from "../conversation/attach/outgoing";
import { createComposer } from "../conversation/composer/model";
import { pickRecent, recentMedia } from "./recentMedia";

const self = fakePeople[0]?.accountIdHex ?? "";
const groupIdHex = seedChats(self).find(({ row }) => row.title === "Weekend trip")?.row.groupIdHex ?? "";

afterEach(() => {
  cleanup();
  toasts.dismiss();
});

function phoneWith(answer: "full" | "limited" | "denied" = "full") {
  const own = fakePhone({ share: fakeShare({ library: fakeLibrary({ answer }) }) });
  return { backend: createFakeBackend({}, { phone: own }), library: own.share.library };
}

describe("the recent photos", () => {
  test("are the newest 20 photos and videos, newest first, and the library is asked for only the first time", async () => {
    const { backend, library } = phoneWith();
    expect(library.media).toHaveLength(24);
    const first = await recentMedia(backend);
    expect(first).toHaveLength(20);
    expect(first.map(({ thumbnail }) => thumbnail)).toEqual(library.media.slice(0, 20).map(({ thumbnail }) => thumbnail));
    expect(first.filter(({ video }) => video).map(({ durationMs }) => durationMs)).toEqual([10_200, 25_700, 41_200, 56_700]);
    await recentMedia(backend);
    expect(library.asked).toBe(1);
  });

  test("with limited access are only those the user chose", async () => {
    const { backend, library } = phoneWith("limited");
    const chosen = library.media.filter((item) => item.chosen);
    const items = await recentMedia(backend);
    expect(items.map(({ thumbnail }) => thumbnail)).toEqual(chosen.map(({ thumbnail }) => thumbnail));
    expect(items.length).toBeLessThan(library.media.length);
  });

  test("are none when access was refused, and none on a computer", async () => {
    expect(await recentMedia(phoneWith("denied").backend)).toEqual([]);
    const computer = createFakeBackend();
    expect(await recentMedia(computer)).toEqual([]);
    expect(await unwrap(computer.commands.recentMedia())).toEqual({ type: "unsupported" });
  });

  test("one is copied by its token into the draft as the picker's are; a token of an older listing is not", async () => {
    const { backend } = phoneWith();
    const { scopeId } = await unwrap(backend.commands.activateAccountScope(self));
    const composer = createComposer({ backend, scopeId, groupIdHex });
    const attach = createAttachments({ backend, scopeId, groupIdHex, composer, outgoing: createOutgoing(backend, scopeId, self) });
    const older = await recentMedia(backend);
    const items = await recentMedia(backend);

    const error = vi.spyOn(toasts, "error");
    expect(await pickRecent(backend, older[0]?.token ?? "")).toBeNull();
    expect(error).toHaveBeenCalledWith({ title: "Couldn't read this file. Select it again." });

    const picked = (await pickRecent(backend, items[2]?.token ?? "")) ?? [];
    expect(picked.map(({ name, type, picked }) => [name, type, picked])).toEqual([["IMG_2398.mov", "video/quicktime", true]]);
    await attach.add(picked, "picked");
    await waitFor(() =>
      expect(backend.calls("stageDraftAttachment").map(([, , request]) => request.source)).toEqual([
        { type: "picked", handle: picked[0]?.handle },
      ]),
    );
  });
});

describe("the strip in the drawer of +", () => {
  function drawer(load: () => Promise<Awaited<ReturnType<typeof recentMedia>>>) {
    const onPick = vi.fn();
    render(
      <BackendProvider backend={createFakeBackend()}>
        <AttachButton
          options={["photosAndVideos", "camera", "files", "poll"]}
          mediaEnabled
          onFiles={() => {}}
          onOption={() => {}}
          recent={{ load, onPick }}
        />
      </BackendProvider>,
    );
    return onPick;
  }

  test("is read when the drawer opens, not before, and a press closes the drawer and adds that one", async () => {
    const { backend } = phoneWith();
    const load = vi.fn(() => recentMedia(backend));
    const onPick = drawer(load);
    expect(load).not.toHaveBeenCalled();
    act(() => fireEvent.click(screen.getByTestId("attach-button")));
    const strip = await screen.findByTestId("attach-recent");
    expect(strip.querySelectorAll("img")).toHaveLength(20);
    expect(strip.getAttribute("aria-label")).toBe("Recent photos");
    expect(screen.getByTestId("attach-recent-0").getAttribute("aria-label")).toBe("Recent photo");
    expect(screen.getByTestId("attach-recent-2").getAttribute("aria-label")).toBe("Recent video, 0:10");
    expect(screen.getByTestId("attach-recent-2").textContent).toBe("0:10");
    const token = (await load.mock.results[0]?.value)[2].token;
    act(() => fireEvent.click(screen.getByTestId("attach-recent-2")));
    expect(onPick).toHaveBeenCalledWith(token);
    expect(screen.queryByTestId("attach-sheet")).toBeNull();
    expect(load).toHaveBeenCalledTimes(1);
  });

  test("is not there when the library gives none, and the options stay", async () => {
    const load = vi.fn(async () => []);
    drawer(load);
    act(() => fireEvent.click(screen.getByTestId("attach-button")));
    await waitFor(() => expect(load).toHaveBeenCalled());
    expect(screen.queryByTestId("attach-recent")).toBeNull();
    expect(screen.getAllByTestId(/^attach-option-/)).toHaveLength(4);
  });
});
