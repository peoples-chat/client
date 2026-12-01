// SPDX-License-Identifier: AGPL-3.0-only
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { StrictMode, useLayoutEffect, useRef } from "react";
import { afterEach, expect, it, vi } from "vitest";
import type { CropSource, PhotoTools } from "./photo";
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
