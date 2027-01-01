// SPDX-License-Identifier: AGPL-3.0-only
// Not translated: the web view's storage, for what the page keeps there.

export type SessionStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

/** The device's storage; a window that refuses it keeps nothing there, and works on. */
export function deviceStorage(): SessionStorage {
  const attempt = <Value,>(use: () => Value, fallback: Value) => {
    try {
      return use();
    } catch {
      return fallback;
    }
  };
  return {
    getItem: (key) => attempt(() => localStorage.getItem(key), null),
    setItem: (key, value) => attempt(() => localStorage.setItem(key, value), undefined),
    removeItem: (key) => attempt(() => localStorage.removeItem(key), undefined),
  };
}
