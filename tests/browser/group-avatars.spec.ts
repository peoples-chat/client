// SPDX-License-Identifier: AGPL-3.0-only
// Group avatars (#505, board 7.4.8 A "Overlap means group"): one circle is one person, two overlapping circles a group.
// The chat list, the header of a group and search, at both widths, light and dark.
import { expect, type Page, test, type TestInfo } from "@playwright/test";
import type { FakeBackend } from "../../src/backend/fake";
import { fakePeople } from "../../src/backend/fake/fixtures";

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

/**
 * The app on the fake's own chats, whose groups it knows; "Weekend trip" gets a picture of its own. The second member of
 * the groups has no picture, so that a face with initials is seen beside one with a picture.
 */
async function open(page: Page) {
  await page.addInitScript((withoutPicture) => {
    let fake: FakeBackend | undefined;
    Object.defineProperty(window, "fake", {
      configurable: true,
      get: () => fake,
      set(value: FakeBackend) {
        fake = value;
        const cached = value.commands.cachedIdentities;
        value.commands.cachedIdentities = async (ids) => {
          const answer = await cached(ids);
          if (answer.status !== "ok") return answer;
          const data = answer.data.map((one) => (one.requestedId === withoutPicture ? { ...one, pictureUrl: null } : one));
          return { ...answer, data };
        };
      },
    });
  }, fakePeople[2]?.accountIdHex ?? "");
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

async function circles(locator: ReturnType<Page["locator"]>) {
  return locator.evaluate((element) => {
    const box = (selector: string) => {
      const found = element.querySelector(selector);
      if (!found) return null;
      const { left, top, width, height } = found.getBoundingClientRect();
      return { left, top, width, height };
    };
    return { pair: box(".ui-avatar-pair"), back: box(".ui-avatar-pair-back"), front: box(".ui-avatar-pair-front") };
  });
}

test("the chat list: a person in one circle, a group in two", async ({ page }, testInfo) => {
  await open(page);
  const phone = (page.viewportSize()?.width ?? 0) < 600;
  // A group without a picture: two faces, the front one at the bottom left.
  const book = row(page, "Book club");
  await expect(book.getByTestId("chat-avatar-group-faces")).toBeVisible();
  const faces = await circles(book);
  const size = phone ? 52 : 48;
  expect(faces.pair?.width).toBe(size);
  expect(faces.front?.width).toBe(Math.round((size * 32) / 52));
  expect(faces.front && faces.back && faces.front.left < faces.back.left && faces.front.top > faces.back.top).toBe(true);
  // The first member's picture in front, the second's initials behind.
  await expect(book.locator(".ui-avatar-pair-front img")).toHaveCount(1);
  await expect(book.locator(".ui-avatar-pair-back img")).toHaveCount(0);
  await expect(book.locator(".ui-avatar-pair-back .ui-avatar")).toHaveText(/^\p{Lu}{1,2}$/u);
  // A group with its own picture: in front of a plain circle.
  const trip = row(page, "Weekend trip");
  await expect(trip.getByTestId("chat-avatar-group-picture")).toBeVisible();
  expect((await circles(trip)).front?.width).toBe(Math.round((size * 44) / 52));
  await shot(page, "list", testInfo);
});

test("the header of a group: the two faces at 40", async ({ page }, testInfo) => {
  await open(page);
  await row(page, "Book club").locator(".chat-open").click();
  await expect(page.getByTestId("chat-title")).toHaveText("Book club");
  await expect(page.getByTestId("timeline-row").last()).toBeInViewport();
  const header = page.getByTestId("open-details");
  await expect(header.getByTestId("chat-avatar-group-faces")).toBeVisible();
  const faces = await circles(header);
  expect(faces.pair?.width).toBe(40);
  expect(faces.front?.width).toBe(25);
  await shot(page, "header", testInfo);
});

test("search: the two faces at 28", async ({ page }, testInfo) => {
  await open(page);
  const field = page.getByRole("combobox", { name: "Search" });
  const results = page.getByTestId("global-search-results");
  const option = results.getByRole("option").first();
  // A group without a picture: its two faces.
  await field.fill("Friday");
  await expect(option).toContainText("Book club");
  await expect(option.getByTestId("chat-avatar-group-faces")).toBeVisible();
  let found = await circles(option);
  expect([found.pair?.width, found.front?.width]).toEqual([28, 17]);
  await shot(page, "search", testInfo);
  // A group with its picture.
  await field.fill("tent");
  await expect(option).toContainText("Weekend trip");
  await expect(option.getByTestId("chat-avatar-group-picture")).toBeVisible();
  found = await circles(option);
  expect([found.pair?.width, found.front?.width]).toEqual([28, 24]);
  await shot(page, "search-picture", testInfo);
});
