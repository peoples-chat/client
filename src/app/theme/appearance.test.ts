// SPDX-License-Identifier: AGPL-3.0-only
// After White Noise: whitenoise-android/app/src/test/java/dev/ipf/whitenoise/android/state/AppFontScaleTest.kt and
// BubbleColorPreferencesTest.kt (#1053).
import { describe, expect, it, vi } from "vitest";
import {
  applyChatColour,
  applyTextSize,
  chatColourKey,
  createChatColourStore,
  createTextSizeStore,
  resolveChatColour,
  resolveTextSize,
  textScale,
  textSizeKey,
} from "./appearance";

const memory = (stored: Record<string, string> = {}) => ({
  getItem: (key: string) => stored[key] ?? null,
  setItem: (key: string, value: string) => {
    stored[key] = value;
  },
  stored,
});

describe("the chat colour", () => {
  it("is Moss unless one of the five is stored", () => {
    expect([null, "", "red", "Petrol", "petrol", "honey"].map(resolveChatColour)).toEqual([
      "moss", "moss", "moss", "moss", "petrol", "honey",
    ]);
  });

  it("is stored, applied and told, and Erase puts Moss back", () => {
    const storage = memory({ [chatColourKey]: "plum" });
    const apply = vi.fn();
    const store = createChatColourStore(storage, apply);
    const heard = vi.fn();
    store.subscribe(heard);
    expect(store.get()).toBe("plum");
    store.applyCurrent();
    expect(apply).toHaveBeenLastCalledWith("plum");
    store.set("graphite");
    expect(storage.stored[chatColourKey]).toBe("graphite");
    expect(apply).toHaveBeenLastCalledWith("graphite");
    expect(heard).toHaveBeenCalledTimes(1);
    store.reset();
    expect(store.get()).toBe("moss");
  });

  it("is an attribute on the root, and none for Moss", () => {
    const root = document.createElement("html");
    applyChatColour("honey", root);
    expect(root.getAttribute("data-chat-colour")).toBe("honey");
    applyChatColour("moss", root);
    expect(root.hasAttribute("data-chat-colour")).toBe(false);
  });

  it("holds without storage", () => {
    const store = createChatColourStore(
      {
        getItem: () => {
          throw new Error("refused");
        },
        setItem: () => {
          throw new Error("full");
        },
      },
      () => {},
    );
    expect(store.get()).toBe("moss");
    store.set("petrol");
    expect(store.get()).toBe("petrol");
  });
});

describe("the text size", () => {
  it("has five steps, the middle one the design's size, and White Noise's factors around it", () => {
    expect(Object.values(textScale)).toEqual([0.85, 0.92, 1, 1.15, 1.3]);
    expect([null, "0", "6", "x", "1", "5"].map(resolveTextSize)).toEqual([3, 3, 3, 3, 1, 5]);
  });

  it("is stored and applied as a factor of the system's size, none at the middle step", () => {
    const storage = memory();
    const root = document.createElement("html");
    const store = createTextSizeStore(storage, (size) => applyTextSize(size, root));
    expect(store.get()).toBe(3);
    store.set(5);
    expect(storage.stored[textSizeKey]).toBe("5");
    expect(root.style.getPropertyValue("--text-scale")).toBe("1.3");
    store.set(1);
    expect(root.style.getPropertyValue("--text-scale")).toBe("0.85");
    store.reset();
    expect(store.get()).toBe(3);
    expect(root.style.getPropertyValue("--text-scale")).toBe("");
  });
});
