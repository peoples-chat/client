// SPDX-License-Identifier: AGPL-3.0-only
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { StrictMode, useLayoutEffect, useRef } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { PhotoPick } from "../../backend/backend";
import { BackendProvider } from "../../backend/context";
import { createFakeBackend, type FakeBackend, fakeFileDialog, fakePhone } from "../../backend/fake";
import { fakeShare } from "../../backend/fake/areas/share";
import { t } from "../../i18n";
import { toasts } from "../../ui";
import { type CropSource, PhotoError, type PhotoTools } from "./photo";
import { ProfilePhotoField } from "./ProfilePhotoField";

const released = vi.fn();
const source: CropSource = { url: "blob:a", width: 8, height: 8, image: {} as CanvasImageSource, release: released };
let opened: (source: CropSource) => void = () => {};
const tools: PhotoTools = {
  open: () =>
    new Promise((resolve) => {
      opened = resolve;
    }),
  crop: vi.fn(),
};
const file = () => new File(["x"], "a.png", { type: "image/png" });

/** Chooses a photo before the effects of the field have run. */
function Hasty() {
  const box = useRef<HTMLDivElement>(null);
  const chosen = useRef(false);
  useLayoutEffect(() => {
    const input = box.current?.querySelector("input");
    if (chosen.current || !input) return;
    chosen.current = true;
    fireEvent.change(input, { target: { files: [file()] } });
  }, []);
  return (
    <div ref={box}>
      <ProfilePhotoField name="Emil" photo={null} disabled={false} tools={tools} onChange={() => {}} />
    </div>
  );
}

afterEach(() => {
  cleanup();
  released.mockClear();
});

it("keeps a photo that was chosen before its effects ran, also in strict mode", async () => {
  render(
    <StrictMode>
      <Hasty />
    </StrictMode>,
  );
  await act(async () => opened(source));
  expect(await screen.findByTestId("crop-done")).toBeTruthy();
});

it("lets go of a photo that is ready when the field is gone", async () => {
  const { unmount } = render(<ProfilePhotoField name="Emil" photo={null} disabled={false} tools={tools} onChange={() => {}} />);
  fireEvent.change(screen.getByTestId("photo-file"), { target: { files: [file()] } });
  unmount();
  opened(source);
  await vi.waitFor(() => expect(released).toHaveBeenCalledTimes(1));
});

describe("the Mac's photo menu (#1095)", () => {
  const picture = { type: "picked", fileName: "IMG_7.heic", mediaType: "image/jpeg", data: btoa("picture") } as const;

  function field(backend: FakeBackend, options: { photo?: boolean; confirms?: boolean; own?: PhotoTools } = {}) {
    const given = options.own ?? { open: vi.fn(async () => source), crop: vi.fn() };
    render(
      <BackendProvider backend={backend}>
        <ProfilePhotoField
          name="Emil"
          photo={options.photo ? { data: "AAAA", mediaType: "image/jpeg", dim: "1x1" } : null}
          confirmsPublicUpload={options.confirms}
          disabled={false}
          tools={given}
          onChange={() => {}}
        />
      </BackendProvider>,
    );
    return given;
  }
  const mac = (photo: PhotoPick | null = picture) => {
    const macPhotos = fakeShare({ photo });
    return { backend: createFakeBackend({}, { fileDialog: fakeFileDialog(), computer: "macos", macPhotos }), macPhotos };
  };
  const menu = () => waitFor(() => expect(screen.getByTestId("photo").getAttribute("aria-haspopup")).toBe("menu"));
  async function rows() {
    await menu();
    fireEvent.click(screen.getByTestId("photo"));
    return (await screen.findAllByRole("menuitem")).map((row) => row.textContent);
  }
  async function choose(row: string) {
    await menu();
    fireEvent.click(screen.getByTestId("photo"));
    fireEvent.click(await screen.findByRole("menuitem", { name: row }));
  }
  afterEach(() => toasts.dismiss());

  it("offers Choose from Photos and Choose from Files, and Remove for a photo", async () => {
    field(mac().backend);
    expect(await rows()).toEqual(["Choose from Photos", "Choose from Files"]);
    cleanup();
    field(mac().backend, { photo: true });
    expect(await rows()).toEqual(["Choose from Photos", "Choose from Files", "Remove photo"]);
  });

  it("takes one picture from the Photos picker through the same crop and checks as a file", async () => {
    const { backend, macPhotos } = mac();
    const given = field(backend);
    await choose("Choose from Photos");
    expect(await screen.findByTestId("crop-done")).toBeTruthy();
    expect(macPhotos.photoPicks).toBe(1);
    // Never the attachments' picker, which offers videos too.
    expect(macPhotos.limits).toEqual([]);
    const file = vi.mocked(given.open).mock.calls[0]?.[0] as File;
    expect([file.name, file.type, await file.text()]).toEqual(["IMG_7.heic", "image/jpeg", "picture"]);
  });

  it("refuses a picture the file checks refuse, as a file's, and Choose another opens Photos again", async () => {
    const { backend, macPhotos } = mac();
    field(backend, { own: { open: vi.fn(() => Promise.reject(new PhotoError("unsupported"))), crop: vi.fn() } });
    await choose("Choose from Photos");
    expect((await screen.findByTestId("photo-failure")).textContent).toContain(t("onboarding.photo-unsupported"));
    fireEvent.click(screen.getByTestId("confirm"));
    await waitFor(() => expect(macPhotos.photoPicks).toBe(2));
  });

  it("says a picture too large to read is too large, before it reaches the page", async () => {
    field(mac({ type: "tooLarge" }).backend);
    await choose("Choose from Photos");
    expect((await screen.findByTestId("photo-failure")).textContent).toContain(t("onboarding.photo-too-large"));
  });

  it("does nothing when the picker is closed without one, and says when it failed", async () => {
    const closed = mac({ type: "cancelled" });
    const given = field(closed.backend);
    await choose("Choose from Photos");
    await waitFor(() => expect(closed.macPhotos.photoPicks).toBe(1));
    await menu();
    expect(given.open).not.toHaveBeenCalled();
    expect(toasts.active()).toBeNull();
    expect(screen.queryByTestId("photo-failure")).toBeNull();
    cleanup();
    field(mac({ type: "failed" }).backend);
    await choose("Choose from Photos");
    await waitFor(() => expect(toasts.active()?.title).toBe(t("share.picker-failed")));
  });

  it("opens the file field for Choose from Files", async () => {
    field(mac().backend);
    const clicked = vi.spyOn(HTMLInputElement.prototype, "click").mockImplementation(() => {});
    await choose("Choose from Files");
    expect(clicked.mock.contexts).toEqual([screen.getByTestId("photo-file")]);
    clicked.mockRestore();
  });

  it("asks first where the photo is public, then opens Photos", async () => {
    const { backend, macPhotos } = mac();
    field(backend, { confirms: true });
    await choose("Choose from Photos");
    expect(macPhotos.photoPicks).toBe(0);
    fireEvent.click(await screen.findByTestId("confirm"));
    expect(await screen.findByTestId("crop-done")).toBeTruthy();
    expect(macPhotos.photoPicks).toBe(1);
  });

  it("leaves the other systems as they were: one button for the file field", async () => {
    const others = [
      createFakeBackend({}, { fileDialog: fakeFileDialog(), computer: "windows" }),
      createFakeBackend({}, { fileDialog: fakeFileDialog(), computer: "linux" }),
      createFakeBackend({}, { phone: fakePhone() }),
      createFakeBackend(),
    ];
    for (const backend of others) {
      field(backend);
      // The capability has been asked by then.
      await act(async () => {
        await backend.commands.shareCapability();
      });
      const button = screen.getByTestId("photo");
      expect(button.getAttribute("aria-haspopup")).toBe("dialog");
      expect(button.getAttribute("aria-label")).toBe(t("onboarding.choose-photo"));
      expect((await backend.commands.pickPhoto()).type).toBe("unsupported");
      cleanup();
    }
  });
});
