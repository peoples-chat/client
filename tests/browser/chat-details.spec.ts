// SPDX-License-Identifier: AGPL-3.0-only
// The details of a chat of two (#982), as main.tsx starts the app on the fake: m-contact on a phone, d-details on a desktop.
import { expect, type Page, test, type TestInfo } from "@playwright/test";

const isDesktop = ({ project }: TestInfo) => project.name.startsWith("desktop");
const shot = (page: Page, name: string, { project }: TestInfo) =>
  page.screenshot({ path: `evidence/982/${name}-${project.name}.png`, animations: "disabled" });

/** Nothing sticks out of the window, and the details scroll inside their column. */
async function fits(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(page.viewportSize()?.width);
  expect(await page.evaluate(() => document.documentElement.scrollHeight)).toBe(page.viewportSize()?.height);
  expect(
    await page.evaluate(() => [...document.querySelectorAll(".chat-details")].every((box) => box.scrollWidth <= box.clientWidth)),
  ).toBe(true);
}

function watch(page: Page): string[] {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });
  return errors;
}

async function openAna(page: Page) {
  await page.clock.setFixedTime(new Date("2026-03-02T09:30:00Z"));
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/");
  await expect(page.getByTestId("chats")).toBeVisible();
  await page.getByRole("button", { name: /^Ana/ }).first().click();
  await expect(page.getByTestId("chat-title")).toHaveText("Ana");
}

test("the chat's title opens its details: the panel beside it on a desktop, a page on a phone", async ({ page }, testInfo) => {
  const errors = watch(page);
  await openAna(page);
  await page.getByTestId("open-details").click();
  const details = page.getByTestId("chat-details");
  await expect(details.getByTestId("profile-name")).toBeVisible();
  await expect(details.getByTestId("profile-address")).toBeVisible();
  await expect(details.getByTestId("chat-details-timer")).toContainText("Disappearing messages");
  await expect(page.getByTestId("conversation")).toBeVisible({ visible: isDesktop(testInfo) });
  if (isDesktop(testInfo)) {
    await expect(page.getByRole("heading", { name: "Chat details" })).toBeVisible();
    expect((await page.getByTestId("details").boundingBox())?.width).toBe(280);
  }
  // Every control is big enough to touch.
  for (const id of ["chat-details-mute", "chat-details-search", "chat-details-timer", "chat-details-media", "nickname", "follow", "block-toggle", "chat-details-delete", "chat-details-more"]) {
    expect((await page.getByTestId(id).boundingBox())?.height).toBeGreaterThanOrEqual(44);
  }
  await fits(page);
  await shot(page, "details", testInfo);

  // The end of the page: Block and Delete chat.
  await details.getByTestId("chat-details-delete").scrollIntoViewIfNeeded();
  await shot(page, "details-end", testInfo);

  await page.getByTestId("chat-details-more").click();
  await expect(page.getByRole("menuitem", { name: "Copy code" })).toBeVisible();
  await expect(page.getByRole("menuitem", { name: "Add to a group" })).toBeVisible();
  await shot(page, "details-more", testInfo);
  await page.keyboard.press("Escape");

  await page.getByTestId("chat-details-mute").click();
  await expect(page.getByTestId("mute-picker")).toBeVisible();
  await shot(page, "details-mute", testInfo);
  await page.getByTestId("mute-oneHour").click();
  await expect(page.getByTestId("chat-details-mute")).toHaveText("Unmute");

  await page.getByTestId("chat-details-media").click();
  await expect(page.getByTestId("shared-media")).toBeVisible();
  await expect(page.getByRole("heading", { name: "Media, links and files" })).toBeVisible();
  await fits(page);
  await shot(page, "details-media", testInfo);
  await page.getByTestId("details-page-back").click();
  await expect(details).toBeVisible();
  expect(errors).toEqual([]);
});

test("Search in the details opens the conversation's search", async ({ page }, testInfo) => {
  await openAna(page);
  await page.getByTestId("open-details").click();
  await page.getByTestId("chat-details-search").click();
  await expect(page.getByTestId("conversation-search")).toBeVisible();
  await expect(page.getByTestId("conversation-search-field")).toBeFocused();
  // On a phone the conversation comes back; on a desktop the details stay beside it.
  await expect(page.getByTestId("chat-details")).toHaveCount(isDesktop(testInfo) ? 1 : 0);
  await fits(page);
  await shot(page, "details-search", testInfo);
});

test("a group's title opens its details too", async ({ page }, testInfo) => {
  await openAna(page);
  if (!isDesktop(testInfo)) await page.getByTestId("back").click();
  await page.getByRole("button", { name: /^Neighbours/ }).first().click();
  await expect(page.getByTestId("chat-title")).toHaveText("Neighbours");
  await page.getByTestId("open-details").click();
  await expect(page.getByTestId("group-details")).toBeVisible();
  await shot(page, "group-title", testInfo);
});
