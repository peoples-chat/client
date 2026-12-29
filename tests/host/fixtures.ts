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

export const test = base.extend<{ hostPort: string; world: World }>({
  /** The port of the run's dev host (tests/host/setup.ts). */
  hostPort: async ({}, use) => {
    const port = process.env[PORT_VARIABLE];
    if (!port) throw new Error("The run's setup started no dev host");
    await use(port);
  },
  world: async ({ hostPort }, use) => {
    const id = randomUUID();
    const address = `http://127.0.0.1:${hostPort}/worlds/${id}`;
    const made = await fetch(address, { method: "PUT", body: JSON.stringify({ scenario: "new" }) });
    if (!made.ok) throw new Error(`The dev host made no world: ${await made.text()}`);
    const { people } = (await made.json()) as { people: OtherPerson[] };
    await use({ search: `?host=${hostPort}&world=${id}`, people });
    await fetch(address, { method: "DELETE" });
  },
});
export { expect } from "@playwright/test";
