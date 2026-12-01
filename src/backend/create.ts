// SPDX-License-Identifier: AGPL-3.0-only
import { isTauri } from "@tauri-apps/api/core";
import type { Backend } from "./backend";
import { fakeBackendFromUrl } from "./fake/fromUrl";
import { createTauriBackend } from "./tauri";

/** The Rust back end inside the app; the fake one in a plain browser. */
export function createBackend(): Backend {
  return isTauri() ? createTauriBackend() : fakeBackendFromUrl(window.location.search);
}
