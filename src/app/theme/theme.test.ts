// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it, vi } from "vitest";
import { applyTheme, createThemeStore, reportAppearance, resolveTheme, type ThemeStorage, themeStorageKey } from "./theme";

function memory(start?: string) {
  const values = new Map(start === undefined ? [] : [[themeStorageKey, start]]);
  const storage: ThemeStorage = {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => void values.set(key, value),
  };
  return { values, storage };
}

describe("the system's parts of the app", () => {
  function systemQuery(dark: boolean) {
    return Object.assign(new EventTarget(), { matches: dark }) as EventTarget & { matches: boolean } & MediaQueryList;
  }

  it("take the choice now, on each choice and when the system's theme changes, and Android hears whether it is dark", () => {
    const store = createThemeStore(memory().storage, () => {});
    const query = systemQuery(false);
    const tell = vi.fn();
    const stop = reportAppearance(tell, store, query);
    expect(tell).toHaveBeenLastCalledWith({ theme: "system", dark: false });
    store.setTheme("dark");
    expect(tell).toHaveBeenLastCalledWith({ theme: "dark", dark: true });
    // A system change does not matter to an explicit choice, so nothing is sent again.
    query.matches = true;
    query.dispatchEvent(new Event("change"));
    expect(tell).toHaveBeenCalledTimes(2);
    store.setTheme("system");
    expect(tell).toHaveBeenLastCalledWith({ theme: "system", dark: true });
    query.matches = false;
    query.dispatchEvent(new Event("change"));
    expect(tell).toHaveBeenLastCalledWith({ theme: "system", dark: false });
    store.setTheme("light");
    expect(tell).toHaveBeenLastCalledWith({ theme: "light", dark: false });
    stop();
    store.setTheme("dark");
    expect(tell).toHaveBeenCalledTimes(5);
  });
});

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
