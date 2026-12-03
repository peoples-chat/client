// SPDX-License-Identifier: AGPL-3.0-only
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Sheet } from "../ui";
import { useBackStep } from "./useHistoryDepth";

afterEach(cleanup);

const depth = () => (history.state as { depth?: number } | null)?.depth ?? 0;
/** The system's back, as the window reports it: one entry lower than now. */
const back = () =>
  act(() => {
    window.dispatchEvent(new PopStateEvent("popstate", { state: { depth: depth() - 1 } }));
  });
const settled = () => act(() => new Promise((resolve) => setTimeout(resolve, 0)));

function Step({ onBack, enabled }: { onBack: () => void; enabled?: boolean }) {
  useBackStep(onBack, enabled);
  return <p>step</p>;
}

describe("the system's back", () => {
  it("closes an open sheet, and an entry is written for it", async () => {
    const before = depth();
    const onClose = vi.fn();
    render(<Sheet title="Sheet" onClose={onClose} />);
    await settled();
    expect(depth()).toBe(before + 1);
    await back();
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("does nothing to a sheet that cannot be dismissed while it works", async () => {
    const onClose = vi.fn();
    render(<Sheet title="Busy" dismissible={false} onClose={onClose} />);
    await settled();
    await back();
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByRole("dialog")).toBeTruthy();
  });

  it("steps back in a sheet of several steps instead of closing it", async () => {
    const onClose = vi.fn();
    const onBack = vi.fn();
    render(<Sheet title="Second step" onBack={onBack} onClose={onClose} />);
    await settled();
    await back();
    expect(onBack).toHaveBeenCalledTimes(1);
    expect(onClose).not.toHaveBeenCalled();
  });

  it("goes to the step inside a sheet first, also when both open at once", async () => {
    const onClose = vi.fn();
    const onStep = vi.fn();
    render(
      <Sheet title="Add a profile" onClose={onClose}>
        <Step onBack={onStep} />
      </Sheet>,
    );
    await settled();
    await back();
    expect(onStep).toHaveBeenCalledTimes(1);
    expect(onClose).not.toHaveBeenCalled();
  });

  it("leaves a busy step where it is", async () => {
    const onStep = vi.fn();
    render(<Step onBack={onStep} enabled={false} />);
    await settled();
    await back();
    expect(onStep).not.toHaveBeenCalled();
  });
});
