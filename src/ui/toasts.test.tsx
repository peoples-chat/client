// SPDX-License-Identifier: AGPL-3.0-only
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Sheet } from ".";
import { ToastHost } from "./ToastHost";
import { createToastStore, shouldDismissSwipe, waitMs } from "./toasts";

beforeEach(() => void vi.useFakeTimers());
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("toast store", () => {
  it.each([["success", 3000], ["warning", 3500], ["error", 4000]] as const)("%s goes after %i ms", (style, time) => {
    const store = createToastStore();
    store[style]({ title: "Saved" });
    vi.advanceTimersByTime(time - 1);
    expect(store.active()?.title).toBe("Saved");
    vi.advanceTimersByTime(1);
    expect(store.active()).toBeNull();
  });

  it("shows the newest, for its own time", () => {
    const store = createToastStore();
    store.success({ title: "One" });
    vi.advanceTimersByTime(2900);
    store.success({ title: "Two" });
    vi.advanceTimersByTime(2900);
    expect(store.active()?.title).toBe("Two");
  });

  it("keeps an opened toast, and times it anew once closed", () => {
    const store = createToastStore();
    store.error({ title: "Failed", diagnostic: "E1" });
    const id = store.active()?.id ?? 0;
    store.setExpanded(true, id);
    vi.advanceTimersByTime(60_000);
    expect(store.active()).not.toBeNull();
    store.setExpanded(false, id + 1);
    vi.advanceTimersByTime(60_000);
    expect(store.active()).not.toBeNull();
    store.setExpanded(false, id);
    vi.advanceTimersByTime(4000);
    expect(store.active()).toBeNull();
  });

  it("goes at once when dismissed", () => {
    const store = createToastStore();
    store.warning({ title: "Careful" });
    store.dismiss();
    expect(store.active()).toBeNull();
  });

  it("takes odd durations", () => {
    expect([Number.NaN, -1, 0, 1.5, Number.POSITIVE_INFINITY, 1e12].map(waitMs)).toEqual([0, 0, 0, 1500, null, null]);
  });

  it("a swipe up dismisses when it went, or is going, far enough", () => {
    expect([[-28, -28], [-27, -27], [-10, -60], [-10, -59], [40, 90]].map(([a, b]) => shouldDismissSwipe(a ?? 0, b ?? 0))).toEqual(
      [true, false, true, false, false],
    );
  });
});

describe("toast view", () => {
  function show() {
    const store = createToastStore();
    render(<ToastHost store={store} />);
    return store;
  }

  it("speaks success politely and the rest at once, in regions that were there before", () => {
    const store = show();
    const region = () => screen.getByTestId("toast").parentElement?.getAttribute("aria-live");
    expect(document.querySelectorAll(".ui-toasts [aria-live]")).toHaveLength(2);
    act(() => store.success({ title: "Saved", message: "All of it." }));
    expect([region(), screen.getByTestId("toast").textContent]).toEqual(["polite", "SavedAll of it."]);
    act(() => store.error({ title: "Failed" }));
    expect(region()).toBe("assertive");
  });

  it("shows the diagnostic only when opened, and stays for it", () => {
    const store = show();
    act(() => store.error({ title: "Failed", diagnostic: "E_RELAY" }));
    expect(screen.queryByText("E_RELAY")).toBeNull();
    const button = screen.getByTestId("toast-expand");
    fireEvent.click(button);
    expect([button.getAttribute("aria-expanded"), screen.getByText("E_RELAY").textContent]).toEqual(["true", "E_RELAY"]);
    act(() => void vi.advanceTimersByTime(60_000));
    expect(screen.getByTestId("toast")).toBeTruthy();
    fireEvent.click(button);
    act(() => void vi.advanceTimersByTime(4000));
    expect(screen.queryByTestId("toast")).toBeNull();
  });

  it("goes with an upward swipe, springs back from a short one, and a swipe is not a press", () => {
    const store = show();
    act(() => store.error({ title: "Failed", diagnostic: "E1" }));
    const swipe = (to: number) => {
      const target = screen.getByTestId("toast-expand");
      fireEvent.pointerDown(target, { clientY: 100 });
      fireEvent.pointerMove(target, { clientY: to });
      fireEvent.pointerMove(target, { clientY: to });
      fireEvent.pointerUp(target, { clientY: to });
      fireEvent.click(target);
    };
    swipe(140);
    expect(screen.getByTestId("toast-expand").getAttribute("aria-expanded")).toBe("false");
    swipe(40);
    expect(store.active()).toBeNull();
  });

  it("stays usable over a sheet, and Escape in it leaves the sheet", () => {
    const onClose = vi.fn();
    const store = show();
    render(<Sheet title="Sheet" onClose={onClose} />);
    act(() => store.error({ title: "Failed", diagnostic: "E1" }));
    expect(screen.getByTestId("toast").closest("[inert]")).toBeNull();
    fireEvent.keyDown(screen.getByTestId("toast-expand"), { key: "Escape" });
    expect(store.active()).toBeNull();
    expect(onClose).not.toHaveBeenCalled();
  });
});
