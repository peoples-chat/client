// SPDX-License-Identifier: AGPL-3.0-only
// What a file of tests/browser/ that runs against either back end gets here for the address it loads
// (tests/browser/either.ts).
import { expect, test } from "../browser/either.ts";

const asked = (address: string) => new URL(address).searchParams;

test("the app is a world of the scenario default, and the same one however often it is loaded", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByTestId("chats")).toContainText("Weekend trip");
  const world = asked(page.url()).get("world");
  expect(asked(page.url()).get("scenario")).toBe("default");

  await page.goto("/");
  expect(asked(page.url()).get("world")).toBe(world);
});

test("a new install is a world of the scenario new, and the other parameters are its options", async ({ page }) => {
  await page.goto("/?new&phone=android");
  await expect(page.getByTestId("create-account")).toBeVisible();
  expect(asked(page.url()).get("scenario")).toBe("new");
  expect(asked(page.url()).get("phone")).toBe("android");
  expect(asked(page.url()).has("new")).toBe(false);
  const world = asked(page.url()).get("world");

  // Another device is another world.
  await page.goto("/?new");
  expect(asked(page.url()).get("world")).not.toBe(world);
});

test("what the page is to hold, refuse or fail stays in its address, and is no other world", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByTestId("chats")).toBeVisible();
  const world = asked(page.url()).get("world");

  await page.goto("/?refuse=appInfo");
  await expect(page.getByTestId("chats")).toBeVisible();
  expect(asked(page.url()).get("refuse")).toBe("appInfo");
  expect(asked(page.url()).get("world")).toBe(world);
});

test("a page of a test's own is loaded as it is", async ({ page }) => {
  await page.goto("/tests/browser/messages/index.html?set=states");
  expect(new URL(page.url()).pathname).toBe("/tests/browser/messages/index.html");
  expect(new URL(page.url()).search).toBe("?set=states");
});
