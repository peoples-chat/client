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

/**
 * Somebody else of the world doing something, by a command of their own app (core/crates/devhost/src/host/server/
 * controls.rs). What the page then shows is what a real peer causes.
 */
export interface Acting {
  /**
   * A command of the person's core, by the name the core has it under, in the person's own scope. `chat` names one of
   * the person's chats by the title their list has it under: a group's name, or in a chat of two the other person's.
   * Answers what the command answered; throws what it refused with.
   */
  command(name: string, args?: Record<string, unknown>, chat?: string): Promise<unknown>;
  /** Sends a text to one of the person's chats. */
  say(chat: string, text: string): Promise<void>;
}

export interface World {
  /** What the page's address needs to be this world's page: `page.goto("/" + world.search)`. */
  search: string;
  /** The page's own person. In a new install nobody yet: the ids are null. */
  me: { name: string; npub: string | null };
  people: OtherPerson[];
  /** One of `people`, by name, to do something: `await world.as("Ana").say("Book club", "Hello")`. */
  as(name: string): Acting;
}

/**
 * Makes a world of a scenario: `new`, a new install, unless it says another. Its options are the parameters of its
 * page's address: `{ phone: "android" }`.
 */
export type MakeWorld = (options?: Record<string, string>, scenario?: string) => Promise<World>;

/** More than the worlds any test makes. */
const slotsOfAWorker = 16;

export const test = base.extend<{ hostPort: string; makeWorld: MakeWorld; world: World }>({
  /** The port of the run's dev host (tests/host/setup.ts). */
  hostPort: async ({}, use) => {
    const port = process.env[PORT_VARIABLE];
    if (!port) throw new Error("The run's setup started no dev host");
    await use(port);
  },
  makeWorld: async ({ hostPort }, use, testInfo) => {
    const made: string[] = [];
    await use(async (options = {}, scenario = "new") => {
      const id = randomUUID();
      const address = `http://127.0.0.1:${hostPort}/worlds/${id}`;
      // From a snapshot of the scenario, which the dev host builds once for a slot. A slot has one world at a time,
      // so each worker has slots of its own, one for each world a test of it has at the same time.
      const slot = testInfo.parallelIndex * slotsOfAWorker + made.length;
      const answer = await fetch(address, { method: "PUT", body: JSON.stringify({ scenario, options, slot }) });
      if (!answer.ok) throw new Error(`The dev host made no world: ${await answer.text()}`);
      made.push(address);
      const { me, people } = (await answer.json()) as Pick<World, "me" | "people">;
      const as = (name: string): Acting => {
        const command: Acting["command"] = async (command, args = {}, chat) => {
          const asked = await fetch(`${address}/as/${encodeURIComponent(name)}`, { method: "POST", body: JSON.stringify({ command, args, chat }) });
          const answered = (await asked.json()) as { ok?: unknown; error?: unknown };
          if (!asked.ok || "error" in answered) throw new Error(`${name}: ${command}: ${JSON.stringify(answered.error)}`);
          return answered.ok;
        };
        return {
          command,
          // A token of its own for each: the core takes a second send with a token it knows as the first again.
          say: async (chat, text) => void (await command("send_text_with_client_token", { text, tags: [], clientToken: randomUUID() }, chat)),
        };
      };
      // The page asks for its world with what its address says, so the address says the same as the test.
      return { search: `?${new URLSearchParams({ ...options, host: hostPort, world: id, scenario })}`, me, people, as };
    });
    for (const address of made) await fetch(address, { method: "DELETE" });
  },
  /** A world on a Mac, as the dev host makes one that is asked nothing. */
  world: async ({ makeWorld }, use) => use(await makeWorld()),
});
export { expect } from "@playwright/test";
