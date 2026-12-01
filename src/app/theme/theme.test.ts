// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it, vi } from "vitest";
import { applyTheme, createThemeStore, resolveTheme, type ThemeStorage, themeStorageKey } from "./theme";

function memory(start?: string) {
  const values = new Map(start === undefined ? [] : [[themeStorageKey, start]]);
  const storage: ThemeStorage = {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => void values.set(key, value),
  };
  return { values, storage };
}

describe("theme", () => {
  it("is the system's until the user chooses, and when the stored choice is unknown", () => {
    expect([null, "sepia", "", "light", "dark"].map(resolveTheme)).toEqual(["system", "system", "system", "light", "dark"]);
  });

  it("starts with the stored choice", () => {
    expect(createThemeStore(memory("dark").storage, () => {}).theme()).toBe("dark");
  });

  it("stores and applies a choice, and tells who listens", () => {
    const { values, storage } = memory();
    const apply = vi.fn();
    const listener = vi.fn();
    const store = createThemeStore(storage, apply);
    const stop = store.subscribe(listener);
    store.setTheme("dark");
    expect([store.theme(), values.get(themeStorageKey)]).toEqual(["dark", "dark"]);
    expect(apply).toHaveBeenCalledExactlyOnceWith("dark");
    expect(listener).toHaveBeenCalledOnce();
    store.setTheme("dark");
    expect(apply).toHaveBeenCalledOnce();
    stop();
    store.resetToDefaults();
    expect(store.theme()).toBe("system");
    expect(listener).toHaveBeenCalledOnce();
  });

  it("works without storage", () => {
    const refuse = () => {
      throw new Error("no storage");
    };
    const apply = vi.fn();
    const store = createThemeStore({ getItem: refuse, setItem: refuse }, apply);
    expect(store.theme()).toBe("system");
    store.setTheme("light");
    expect(apply).toHaveBeenCalledWith("light");
  });

  it("marks the document with a choice, and leaves it to the system without one", () => {
    const root = document.createElement("html");
    applyTheme("dark", root);
    expect(root.getAttribute("data-theme")).toBe("dark");
    applyTheme("system", root);
    expect(root.hasAttribute("data-theme")).toBe(false);
  });
});
