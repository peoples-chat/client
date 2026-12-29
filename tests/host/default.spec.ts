// SPDX-License-Identifier: AGPL-3.0-only
// The scenario `default`: the app as somebody has used it for a while, with the chats the fake starts with
// (src/backend/fake/chats.ts). Ava's account is there when the page loads, and each chat is in the state that she and
// the other people of the world brought it to.
import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures.ts";

const rows = (page: Page) => page.getByRole("list", { name: "Chats" }).getByRole("listitem");
const row = (page: Page, title: string) => rows(page).filter({ hasText: title });

test("the page starts in an account whose chats are as its people left them", async ({ page, makeWorld }) => {
  const world = await makeWorld({}, "default");
  expect(world.me.name).toBe("Ava");
  expect(world.me.npub).toMatch(/^npub1/);
  expect(world.people.map((person) => person.name)).toEqual(["Ana", "Ben", "Carla"]);
  await page.goto(`/${world.search}`);
  // No Welcome: the account is the core's.
  await expect(page.getByTestId("shell")).toBeVisible();

  // The pinned one, then the latest first; last the group she left.
  await expect(rows(page)).toContainText(["Weekend trip", "Ana", "Book club", "Ben", "Neighbours", "Choir", "Running group"]);
  await expect(row(page, "Weekend trip")).toContainText("Carla: Who brings the tent?");
  await expect(row(page, "Weekend trip").getByRole("img", { name: "Pinned" })).toBeVisible();
  await expect(row(page, "Ana")).toContainText("See you at eight");
  await expect(row(page, "Ana").getByRole("img", { name: "2 unread messages" })).toBeVisible();
  await expect(row(page, "Book club")).toContainText("Carla: The next one is on Friday");
  await expect(row(page, "Book club").getByRole("img", { name: "3 unread messages" })).toBeVisible();
  await expect(row(page, "Ben")).toContainText("Draft: I will be a bit");
  await expect(row(page, "Neighbours")).toContainText("Carla: The lift works again");
  await expect(row(page, "Neighbours").getByRole("img", { name: "Muted" })).toBeVisible();
  await expect(row(page, "Choir")).toContainText("Wants to chat with you");
  await expect(row(page, "Choir")).toContainText("Request");
  await expect(row(page, "Running group")).toContainText("You left");

  // The one she archived is only under Archived.
  await page.getByTestId("list-filter-archived").click();
  const archived = page.getByRole("list", { name: "Archived" }).getByRole("listitem");
  await expect(archived).toContainText(["Old flat"]);
  await expect(archived).toContainText(["Carla: Thanks for everything"]);
});

test("what was said in a chat is there to read, and what she began to write is in its field", async ({ page, makeWorld }) => {
  const world = await makeWorld({}, "default");
  const said = page.getByTestId("action-row");
  const open = async (title: string) => {
    await page.goto(`/${world.search}`);
    await expect(page.getByTestId("shell")).toBeVisible();
    await row(page, title).getByRole("button").first().click();
    await expect(page.getByTestId("chat-title")).toHaveText(title);
  };

  await open("Ben");
  await expect(said.filter({ hasText: "On my way" })).toBeVisible();
  await expect(page.getByTestId("composer-text")).toHaveValue("I will be a bit");

  await open("Ana");
  await expect(said.filter({ hasText: "Are you coming tonight?" })).toBeVisible();
  await expect(said.filter({ hasText: "See you at eight" })).toBeVisible();
  await expect(page.getByTestId("composer-text")).toHaveValue("");
});
