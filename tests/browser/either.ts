// SPDX-License-Identifier: AGPL-3.0-only
// The `test` of a file that runs against either back end (docs/core-split/README.md, P3.5): the fake one, as every
// file here does (`npm run test:browser`), and the dev host, which is the real core (`npm run test:host`, for the files
// tests/host/both.ts lists). The file says what it wants as it always did, with the address of the page it loads.
//
// Against the dev host, loading the app is loading it in a world: `/` is a world of the scenario `default`, `/?new` one
// of `new`, and the other parameters are the world's options, in the fake's own words. A page of a test's own
// (`/tests/browser/…`) is loaded as it is: it makes its own fake.
import { test as base, type Page } from "@playwright/test";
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
    // The core reads the system's clock, and a world's messages are from the minutes before the test. A page whose
    // clock a test fixed at a day of its own would be months from what the core tells it: a mute for an hour would be
    // over before it began. So against the dev host a fixed time is this moment, stopped
    // (docs/core-split/browser-tests.md, "Time").
    const fix = page.clock.setFixedTime.bind(page.clock);
    page.clock.setFixedTime = () => fix(new Date());
    await use(page);
  },
});

/** Playwright's `test`, whose page loads the app in a world when the run is against the dev host. */
export const test = (onHost ? hosted : base) as typeof base;
export { expect } from "@playwright/test";

/**
 * The one error a page logs in a world and not over the fake: a new profile's picture cannot be uploaded there, since
 * MDK takes a profile's picture over HTTPS only and a world's media server is on this machine
 * (docs/core-split/dev-host.md). The sign-up goes on without the picture, as it does on a device whose upload failed.
 */
const aWorldsOwn = /^Sign-up failed stage=uploadingPhoto /;

/** The errors the page throws and logs from now on, for a test that allows none. */
export function watch(page: Page): string[] {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (message.type() !== "error") return;
    if (onHost && aWorldsOwn.test(message.text())) return;
    errors.push(message.text());
  });
  return errors;
}
