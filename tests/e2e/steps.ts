// SPDX-License-Identifier: AGPL-3.0-only
// Steps that scenarios share: what a person does in their app, and what they then see. See docs/e2e.md.
import { type Locator, type Page, expect } from "@playwright/test";
import type { Person } from "./fixtures.ts";

/** Welcome, then Create profile with the person's name, until the chat list is there. */
export async function createAccount(person: Person) {
  const { page } = person;
  await page.getByTestId("create-account").click();
  await page.getByTestId("name").fill(person.name);
  await page.getByTestId("continue").click();
  await expect(page.getByTestId("shell")).toBeVisible();
  await expect(page.getByTestId("new-chat")).toBeVisible();
}

/** The person's npub, from Settings > Account as they would copy it to give it to somebody. */
export async function ownNpub(person: Person): Promise<string> {
  const { page } = person;
  await page.getByTestId("rail-settings").click();
  const npub = (await page.getByTestId("public-key").textContent())?.trim() ?? "";
  expect(npub).toMatch(/^npub1/);
  await page.getByTestId("rail-chats").click();
  return npub;
}

/** Calls a command of the person's app, through the same bridge and IPC as the front end. Fails on an error. */
export async function command<T>(person: Person, cmd: string, args: Record<string, unknown> = {}): Promise<T> {
  const answer = await person.page.evaluate(
    async ([cmd, args]) => {
      const internals = (window as unknown as { __TAURI_INTERNALS__: { invoke(c: string, a: unknown): Promise<unknown> } })
        .__TAURI_INTERNALS__;
      try {
        return { ok: true, value: await internals.invoke(cmd, args) };
      } catch (error) {
        return { ok: false, value: error instanceof Error ? error.message : error };
      }
    },
    [cmd, args] as const,
  );
  if (!answer.ok) throw new Error(`${person.name}: ${cmd} failed: ${JSON.stringify(answer.value)}`);
  return answer.value as T;
}

/** The account scope the person's screens use. */
export async function scopeOf(person: Person): Promise<string> {
  const scope = await person.page.evaluate(() => (window as unknown as { __e2e: { scopeId: string | null } }).__e2e.scopeId);
  expect(scope, `${person.name} has an open account`).not.toBeNull();
  return scope as string;
}

/** Waits until the person's key package is on the relay: until then nobody can start a chat with them. */
export async function waitUntilReachable(person: Person) {
  const accounts = await command<{ accounts: { label: string }[] }>(person, "list_accounts");
  const accountRef = accounts.accounts[0]?.label;
  expect(accountRef, `${person.name} has an account`).toBeTruthy();
  await expect
    .poll(() => command<string>(person, "account_setup_readiness", { accountRef }), { timeout: 60_000 })
    .toBe("networkReady");
}

/** A row of the chat list, by the name it shows. */
export function chatRow(page: Page, name: string): Locator {
  return page.getByTestId("chats").locator("button.chat-open", { hasText: name });
}

/** The group id of a chat in the person's list, from its row. */
export async function groupIdOf(person: Person, name: string): Promise<string> {
  const row = chatRow(person.page, name);
  await expect(row).toBeVisible();
  const testId = (await row.getAttribute("data-testid")) ?? "";
  expect(testId).toMatch(/^chat-[0-9a-f]+$/);
  return testId.slice("chat-".length);
}

/** Opens an invitation from the chat list and accepts it. */
export async function acceptInvitation(person: Person, name: string) {
  const { page } = person;
  await expect(chatRow(page, name)).toBeVisible({ timeout: 60_000 });
  await chatRow(page, name).click();
  await expect(page.getByTestId("invitation")).toBeVisible();
  await page.getByTestId("accept-invitation").click();
  await expect(page.getByTestId("invitation")).toHaveCount(0, { timeout: 60_000 });
}

export interface Message {
  messageIdHex: string;
  plaintext: string;
  direction: string;
  replyToMessageIdHex: string | null;
  edit: { editCount: number } | null;
  deleted: boolean;
}

/** The messages of a chat as the person's app has them, oldest first. */
export async function messages(person: Person, groupIdHex: string): Promise<Message[]> {
  const page = await command<{ messages: Message[] }>(person, "timeline_messages", {
    scopeId: await scopeOf(person),
    query: { groupIdHex, limit: 200 },
  });
  return page.messages;
}

/** Waits until a message that fits arrived in the person's app, and returns it. */
export async function waitForMessage(
  person: Person,
  groupIdHex: string,
  fits: (message: Message) => boolean,
  what: string,
): Promise<Message> {
  let found: Message | undefined;
  await expect
    .poll(
      async () => {
        found = (await messages(person, groupIdHex)).find(fits);
        return found !== undefined;
      },
      { message: `${person.name} gets ${what}`, timeout: 60_000 },
    )
    .toBe(true);
  return found as Message;
}

let tokens = 0;
/** A client token, as the composer makes one per send. */
export function clientToken(): string {
  tokens += 1;
  return `e2e-${Date.now()}-${tokens}`;
}
