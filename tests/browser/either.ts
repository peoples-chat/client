// SPDX-License-Identifier: AGPL-3.0-only
// The `test` of a file that runs against either back end (docs/core-split/README.md, P3.5): the fake one, as every
// file here does (`npm run test:browser`), and the dev host, which is the real core (`npm run test:host`, for the files
// tests/host/both.ts lists). The file says what it wants as it always did, with the address of the page it loads.
//
// Against the dev host, loading the app is loading it in a world: `/` is a world of the scenario `default`, `/?new` one
// of `new`, and the other parameters are the world's options, in the fake's own words. A page of a test's own
// (`/tests/browser/…`) is loaded as it is: it makes its own fake.
import { test as base } from "@playwright/test";
import { interceptParameters } from "../../src/backend/testing/intercept";
import { test as inAWorld, type World } from "../host/fixtures.ts";
import { PORT_VARIABLE } from "../host/setup.ts";

/** Whether this run is against the dev host: its setup started one (tests/host/setup.ts). */
export const onHost = Boolean(process.env[PORT_VARIABLE]);

/** The scenario and the options an address of the app asks for, and what of it the page keeps for itself. */
export function worldOf(search: URLSearchParams) {
  const scenario = search.has("new") ? "new" : "default";
  const options: Record<string, string> = {};
  const kept = new URLSearchParams();
  for (const [name, value] of search) {
    if (interceptParameters.includes(name)) kept.append(name, value);
    else if (name !== "new") options[name] = value;
  }
  return { scenario, options, kept };
}

const hosted = inAWorld.extend({
  page: async ({ page, makeWorld }, use) => {
    const load = page.goto.bind(page);
    // A test that loads the app again with the same address is in the same world, as it is in the same fake's state
    // only until then: what the fake forgot at a load, a world keeps.
    const worlds = new Map<string, World>();
    page.goto = async (address, how) => {
      const asked = new URL(address, "http://the-app.invalid");
      if (asked.pathname !== "/") return load(address, how);
      const { scenario, options, kept } = worldOf(asked.searchParams);
      const key = JSON.stringify([scenario, options]);
      const world = worlds.get(key) ?? (await makeWorld(options, scenario));
      worlds.set(key, world);
      const search = new URLSearchParams(world.search);
      for (const [name, value] of kept) search.append(name, value);
      return load(`/?${search}${asked.hash}`, how);
    };
    await use(page);
  },
});

/** Playwright's `test`, whose page loads the app in a world when the run is against the dev host. */
export const test = (onHost ? hosted : base) as typeof base;
export { expect } from "@playwright/test";
