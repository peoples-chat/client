// SPDX-License-Identifier: AGPL-3.0-only
import { isTauri } from "@tauri-apps/api/core";
import type { Backend } from "./backend";
import { fakeBackendFromUrl } from "./fake/fromUrl";
import { createHostBackend, hostAddress } from "./host";
import { createTauriBackend } from "./tauri";
import { interceptFromAddress, intercepted } from "./testing/intercept";

/**
 * The Rust back end inside the app. In a plain browser: the dev host, which is the same Rust in a program of its own,
 * when the page's address or `npm run dev:host` names one (docs/core-split/dev-host.md), where it is `window.host`;
 * otherwise the fake one, where it is `window.fake`, for whoever tries a state out (a person, a browser test).
 */
export function createBackend(): Backend {
  if (isTauri()) return createTauriBackend();
  const found = hostAddress(window.location.search, import.meta.env.VITE_DEV_HOST);
  if (found) {
    // The world this page chose goes in its address: loading the page again is then the same world's page.
    if (found.search !== null) {
      const { pathname, hash } = window.location;
      window.history.replaceState(window.history.state, "", `${pathname}${found.search}${hash}`);
    }
    // For a test, as `window.fake` is: what the page called, and a command held, refused, failed or answered in the page.
    const host = interceptFromAddress(intercepted(createHostBackend(found.host)), window.location.search);
    Object.assign(window, { host });
    return host;
  }
  const fake = fakeBackendFromUrl(window.location.search);
  Object.assign(window, { fake });
  return fake;
}
