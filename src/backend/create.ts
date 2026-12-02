// SPDX-License-Identifier: AGPL-3.0-only
import { isTauri } from "@tauri-apps/api/core";
import type { Backend } from "./backend";
import { fakeBackendFromUrl } from "./fake/fromUrl";
import { createTauriBackend } from "./tauri";

/**
 * The Rust back end inside the app; the fake one in a plain browser, where it is `window.fake` for whoever tries a state
 * out (a person, a browser test).
 */
export function createBackend(): Backend {
  if (isTauri()) return createTauriBackend();
  const fake = fakeBackendFromUrl(window.location.search);
  Object.assign(window, { fake });
  return fake;
}
