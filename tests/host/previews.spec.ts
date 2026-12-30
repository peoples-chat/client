// SPDX-License-Identifier: AGPL-3.0-only
// Link previews in a world of the dev host: on when the page's address says `previews`, and read by the core from the
// pages the dev host has, which are the fake's. Nothing is fetched from anywhere. The fake's own tests of the cards
// are tests/browser/previews.spec.ts.
import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures.ts";
import { signUp, startChat } from "./steps.ts";

const quietWeb = "https://news.example.com/2026/03/the-quiet-web";

async function send(page: Page, text: string) {
  await page.getByTestId("composer-text").fill(text);
  await page.getByTestId("composer-send").click();
  await expect(page.getByTestId("message").last()).toContainText(text);
}

test("a link to a page the dev host has gets its card, with the page's picture", async ({ page, makeWorld }) => {
  const world = await makeWorld({ previews: "" });
  await page.goto(`/${world.search}`);
  await signUp(page, "Mia");
  await startChat(page, world.people.find((person) => person.name === "Ana"));
  await send(page, `Read this: ${quietWeb}`);
  const card = page.getByTestId("link-preview");
  await expect(card).toHaveCount(1);
  await expect(card.getByTestId("link-preview-title")).toHaveText("The quiet web: why small chats are coming back");
  await expect(card.getByTestId("preview-image")).toHaveAttribute("data-state", "loaded");
});

test("a new install has previews off: a link gets no card", async ({ page, world }) => {
  await page.goto(`/${world.search}`);
  await signUp(page, "Mia");
  await startChat(page, world.people.find((person) => person.name === "Ana"));
  await send(page, `Read this: ${quietWeb}`);
  await send(page, "And tell me what you think");
  await expect(page.getByTestId("link-preview")).toHaveCount(0);
});
