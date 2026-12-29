// SPDX-License-Identifier: AGPL-3.0-only
// A world of the dev host for each test: its own core, the other people of its scenario and their relay
// (docs/core-split/dev-host.md).
import { randomUUID } from "node:crypto";
import { test as base } from "@playwright/test";
import { PORT_VARIABLE } from "./setup.ts";

/** Somebody else in the world: an app of their own, without a page. */
export interface OtherPerson {
  name: string;
  npub: string;
}

export interface World {
  /** What the page's address needs to be this world's page: `page.goto("/" + world.search)`. */
  search: string;
  people: OtherPerson[];
}

/** Makes a world of the scenario `new`. Its options are the parameters of its page's address: `{ phone: "android" }`. */
export type MakeWorld = (options?: Record<string, string>) => Promise<World>;

export const test = base.extend<{ hostPort: string; makeWorld: MakeWorld; world: World }>({
  /** The port of the run's dev host (tests/host/setup.ts). */
  hostPort: async ({}, use) => {
    const port = process.env[PORT_VARIABLE];
    if (!port) throw new Error("The run's setup started no dev host");
    await use(port);
  },
  makeWorld: async ({ hostPort }, use) => {
    const made: string[] = [];
    await use(async (options = {}) => {
      const id = randomUUID();
      const address = `http://127.0.0.1:${hostPort}/worlds/${id}`;
      const answer = await fetch(address, { method: "PUT", body: JSON.stringify({ scenario: "new", options }) });
      if (!answer.ok) throw new Error(`The dev host made no world: ${await answer.text()}`);
      made.push(address);
      const { people } = (await answer.json()) as { people: OtherPerson[] };
      // The page asks for its world with what its address says, so the address says the same as the test.
      return { search: `?${new URLSearchParams({ ...options, host: hostPort, world: id })}`, people };
    });
    for (const address of made) await fetch(address, { method: "DELETE" });
  },
  /** A world on a Mac, as the dev host makes one that is asked nothing. */
  world: async ({ makeWorld }, use) => use(await makeWorld()),
});
export { expect } from "@playwright/test";
