// SPDX-License-Identifier: AGPL-3.0-only
// Translated from whitenoise-ios/whitenoise-iosTests/KeyboardFrameChangeTests.swift (a gap only while the keyboard is up)
import { afterEach, describe, expect, it, vi } from "vitest";
import { keyboardInset, watchKeyboard } from "./keyboard";

/** A window whose visual viewport the test moves, as iOS does when the keyboard comes and goes. */
function phone(pageHeight = 844) {
  const visual = Object.assign(new EventTarget(), { height: pageHeight, scale: 1 });
  const root = document.documentElement;
  Object.defineProperty(root, "clientHeight", { configurable: true, value: pageHeight });
  const view = {
    visualViewport: visual,
    document,
    scrollX: 0,
    scrollY: 0,
    scrollTo: vi.fn(() => {
      view.scrollY = 0;
    }),
  };
  const keyboard = (height: number, panned = 0) => {
    visual.height = pageHeight - height;
    view.scrollY = panned;
    visual.dispatchEvent(new Event("resize"));
  };
  return { view: view as unknown as Window & typeof view, visual, root, keyboard };
}

afterEach(() => {
  document.documentElement.removeAttribute("style");
  document.documentElement.removeAttribute("data-keyboard");
});

describe("the on-screen keyboard", () => {
  it("covers what the visual viewport lost, and nothing while the user zooms or for a rounding", () => {
    expect(keyboardInset(844, { height: 844, scale: 1 })).toBe(0);
    expect(keyboardInset(844, { height: 843.6, scale: 1 })).toBe(0);
    expect(keyboardInset(844, { height: 508, scale: 1 })).toBe(336);
    expect(keyboardInset(844, { height: 400, scale: 2 })).toBeNull();
  });

  it("ends the app above the keyboard and takes back the pan to the field, until the keyboard goes", () => {
    const { view, root, keyboard } = phone();
    const stop = watchKeyboard(view);
    expect(root.style.getPropertyValue("--keyboard-inset")).toBe("");
    keyboard(336, 300);
    expect(root.style.getPropertyValue("--keyboard-inset")).toBe("336px");
    expect(root.hasAttribute("data-keyboard")).toBe(true);
    expect(view.scrollTo).toHaveBeenCalledExactlyOnceWith(0, 0);
    keyboard(0);
    expect(root.style.getPropertyValue("--keyboard-inset")).toBe("");
    expect(root.hasAttribute("data-keyboard")).toBe(false);
    expect(view.scrollTo).toHaveBeenCalledOnce();
    keyboard(336);
    stop();
    expect(root.style.getPropertyValue("--keyboard-inset")).toBe("");
    keyboard(200);
    expect(root.style.getPropertyValue("--keyboard-inset")).toBe("");
  });

  it("leaves a page alone that the system made smaller itself, as Android's adjustResize does", () => {
    const { view, root, visual } = phone();
    watchKeyboard(view);
    Object.defineProperty(root, "clientHeight", { configurable: true, value: 508 });
    visual.height = 508;
    visual.dispatchEvent(new Event("resize"));
    expect(root.hasAttribute("data-keyboard")).toBe(false);
  });

  it("does nothing without a visual viewport", () => {
    const stop = watchKeyboard({ visualViewport: null, document } as unknown as Window);
    stop();
    expect(document.documentElement.hasAttribute("data-keyboard")).toBe(false);
  });
});
