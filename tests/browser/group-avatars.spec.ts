// SPDX-License-Identifier: AGPL-3.0-only
// Group avatars (#505): a round seal is a person and a square stamp a group, with a picture or a print.
// The chat list, the header of a group and search, at both widths, light and dark.
import { expect, type Page, test, type TestInfo } from "@playwright/test";
import type { FakeBackend } from "../../src/backend/fake";

declare global {
  interface Window {
    fake: FakeBackend;
  }
}

const shot = (page: Page, name: string, { project }: TestInfo) =>
  page.screenshot({ path: `evidence/505/${name}-${project.name}.png`, animations: "disabled" });

test.use({ timezoneId: "UTC", locale: "en-US" });

test.beforeEach(async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.clock.setFixedTime(new Date("2026-03-02T09:30:00Z"));
});

/** The app on the fake's own chats, whose groups it knows; "Weekend trip" gets a picture of its own. */
async function open(page: Page) {
  await page.goto("/");
  await expect(page.getByTestId("chats")).toBeVisible();
  await page.evaluate(async () => {
    const { fake } = window;
    const [scopeId] = fake.calls("openChatListWindow")[0] ?? [];
    const { data: ids } = (await fake.commands.chatListIds(String(scopeId), { view: "chats", filter: [] })) as {
      data: string[];
    };
    for (const id of ids) {
      const { data: chat } = (await fake.commands.presentedChatListRow(String(scopeId), id)) as {
        data: { row: { title: string } } | null;
      };
      if (chat?.row.title === "Weekend trip") await fake.commands.updateGroupImage(String(scopeId), id, "AAAA", "image/png");
    }
  });
}

const row = (page: Page, title: string) =>
  page.locator(".chat-row").filter({ has: page.locator(".chat-row-title", { hasText: title }) }).first();

/** The width of the avatar, and whether it is a stamp or a seal, with a picture or without one. */
const avatar = (locator: ReturnType<Page["locator"]>) =>
  locator.locator(".ui-avatar").first().evaluate((element) => ({
    width: element.getBoundingClientRect().width,
    group: element.classList.contains("ui-avatar-group"),
    picture: element.querySelector("img") !== null,
  }));

test("the chat list: a person on a seal, a group on a stamp", async ({ page }, testInfo) => {
  await open(page);
  const width = (page.viewportSize()?.width ?? 0) < 600 ? 54 : 48;
  await expect(row(page, "Weekend trip").getByTestId("avatar-picture")).toBeVisible();
  expect(await avatar(row(page, "Book club"))).toEqual({ width, group: true, picture: false });
  expect(await avatar(row(page, "Weekend trip"))).toEqual({ width, group: true, picture: true });
  expect(await avatar(row(page, "Ana"))).toMatchObject({ width, group: false });
  await shot(page, "list", testInfo);
});

test("the header of a group: its stamp at 46", async ({ page }, testInfo) => {
  await open(page);
  await row(page, "Book club").locator(".chat-open").click();
  await expect(page.getByTestId("chat-title")).toHaveText("Book club");
  await expect(page.getByTestId("timeline-row").last()).toBeInViewport();
  expect(await avatar(page.getByTestId("open-details"))).toEqual({ width: 46, group: true, picture: false });
  await shot(page, "header", testInfo);
});

test("search: the stamps at 28", async ({ page }, testInfo) => {
  await open(page);
  const field = page.getByRole("combobox", { name: "Search" });
  const option = page.getByTestId("global-search-results").getByRole("option").first();
  await field.fill("Friday");
  await expect(option).toContainText("Book club");
  expect(await avatar(option)).toEqual({ width: 28, group: true, picture: false });
  await shot(page, "search", testInfo);
  await field.fill("tent");
  await expect(option).toContainText("Weekend trip");
  await expect(option.getByTestId("avatar-picture")).toBeVisible();
  expect(await avatar(option)).toEqual({ width: 28, group: true, picture: true });
  await shot(page, "search-picture", testInfo);
});
