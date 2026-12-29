// SPDX-License-Identifier: AGPL-3.0-only
// The app in a plain browser with the real core behind it: what P3.1 of docs/core-split/README.md is done with.
import { expect, test } from "./fixtures.ts";

test("a person signs up, starts a chat with somebody on the relay, and sends", async ({ page, world }) => {
  const ana = world.people.find((person) => person.name === "Ana");
  expect(ana?.npub).toMatch(/^npub1/);
  await page.goto(`/${world.search}`);

  // Sign up: keys are made, and the profile, the relay lists and a key package are published on the world's relay.
  await page.getByTestId("create-account").click();
  await page.getByTestId("name").fill("Mia");
  await page.getByTestId("continue").click();
  // A phone's sign-up has a second step, "Bring your people"; a computer's does not.
  const later = page.getByTestId("bring-people-later");
  await expect(page.getByTestId("shell").or(later)).toBeVisible();
  if (await later.isVisible()) await later.click();
  await expect(page.getByTestId("shell")).toBeVisible();

  // Start a chat with Ana, found by her profile ID on the relay.
  await page.getByTestId("new-chat").click();
  const sheet = page.getByTestId("new-chat-sheet");
  await sheet.getByTestId("people-search").fill(ana?.npub ?? "");
  const found = sheet.locator('[data-testid^="person-"]').filter({ hasText: "Ana" });
  await expect(found).toBeVisible();
  await found.click();
  await expect(sheet).toHaveCount(0);
  await expect(page.getByTestId("chat-title")).toHaveText("Ana");

  // Send. The message is on the screen from the core's own window of the chat.
  const field = page.getByTestId("composer-text");
  await field.fill("Hello from a browser");
  await expect(page.getByTestId("composer-send")).toBeEnabled();
  await field.press("Enter");
  const sent = page.getByTestId("action-row").filter({ hasText: "Hello from a browser" });
  await expect(sent).toBeVisible();
  await expect(field).toHaveValue("");

  // Loading the page again finds the same world: the account, the chat and the message are the core's, not the page's.
  await page.reload();
  await expect(page.getByTestId("shell")).toBeVisible();
  await expect(page.getByTestId("chats").locator("button.chat-open", { hasText: "Ana" })).toBeVisible();
});

test("a page that names no world chooses one, and keeps it in its address", async ({ page, hostPort }) => {
  // As `npm run dev:host` opens the app: no test made a world for it.
  await page.goto(`/?host=${hostPort}`);
  await expect(page.getByTestId("create-account")).toBeVisible();
  const world = new URL(page.url()).searchParams.get("world");
  expect(world).toMatch(/^[0-9a-f-]{36}$/);

  await page.getByTestId("create-account").click();
  await page.getByTestId("name").fill("Mia");
  await page.getByTestId("continue").click();
  const later = page.getByTestId("bring-people-later");
  await expect(page.getByTestId("shell").or(later)).toBeVisible();
  if (await later.isVisible()) await later.click();
  await expect(page.getByTestId("shell")).toBeVisible();

  // Loaded again, it is the same world's page: Mia has her account.
  await page.reload();
  await expect(page.getByTestId("shell")).toBeVisible();
  expect(new URL(page.url()).searchParams.get("world")).toBe(world);
  await fetch(`http://127.0.0.1:${hostPort}/worlds/${world}`, { method: "DELETE" });
});
