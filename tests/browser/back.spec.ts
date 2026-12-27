// SPDX-License-Identifier: AGPL-3.0-only
// The system's back (Android's back gesture, a browser's Back) closes the top sheet, dialog, menu or viewer and steps back
// in onboarding before it leaves a screen (#928).
import { expect, type Page, test, type TestInfo } from "@playwright/test";
import { openAdvanced } from "./advanced";
import { seedChats } from "../../src/backend/fake/chats";
import { fakePeople } from "../../src/backend/fake/fixtures";
import type { FakeBackend } from "../../src/backend/fake";
import { toSettings } from "./shell/toSettings";

const isDesktop = ({ project }: TestInfo) => project.name.startsWith("desktop");
const shot = (page: Page, name: string, { project }: TestInfo) =>
  page.screenshot({ path: `evidence/928/${name}-${project.name}.png`, animations: "disabled" });
/** How many entries the app has put in the window's history above its first. */
const depth = (page: Page) => page.evaluate(() => (history.state as { depth?: number } | null)?.depth ?? 0);

test.beforeEach(async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
});

test.describe("each kind of layer, alone", () => {
  test.beforeEach(async ({ page }) => {
    await page.goto("/tests/browser/gallery/index.html");
    await expect(page.getByTestId("gallery")).toBeVisible();
  });
  const press = (page: Page, name: string) => page.getByRole("button", { name, exact: true }).click();

  test("a sheet", async ({ page }) => {
    await press(page, "Sheet");
    await expect(page.getByTestId("sheet")).toBeVisible();
    await expect.poll(() => depth(page)).toBe(1);
    await page.goBack();
    await expect(page.getByTestId("sheet")).toHaveCount(0);
    await expect(page.getByTestId("gallery")).toBeVisible();
    await expect.poll(() => depth(page)).toBe(0);
  });

  test("a dialog", async ({ page }) => {
    await press(page, "Dialog");
    await expect(page.getByTestId("dialog")).toBeVisible();
    await page.goBack();
    await expect(page.getByTestId("dialog")).toHaveCount(0);
    await expect(page.getByTestId("gallery")).toBeVisible();
  });

  test("an alert: back is its Cancel", async ({ page }) => {
    await press(page, "Alert");
    await expect(page.getByTestId("alert")).toBeVisible();
    await page.goBack();
    await expect(page.getByTestId("alert")).toHaveCount(0);
    await expect(page.getByTestId("gallery")).toBeVisible();
  });

  test("a menu", async ({ page }) => {
    await page.getByTestId("menu").click();
    await expect(page.getByRole("menu")).toBeVisible();
    await page.goBack();
    await expect(page.getByRole("menu")).toHaveCount(0);
    await expect(page.getByTestId("menu")).toHaveAttribute("aria-expanded", "false");
    await expect(page.getByTestId("gallery")).toBeVisible();
    await expect.poll(() => depth(page)).toBe(0);
  });

  test("closed by its own button, it takes its entry along", async ({ page }) => {
    await press(page, "Sheet");
    await expect.poll(() => depth(page)).toBe(1);
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("sheet")).toHaveCount(0);
    await expect.poll(() => depth(page)).toBe(0);
    await page.getByTestId("menu").click();
    await expect.poll(() => depth(page)).toBe(1);
    await page.keyboard.press("Escape");
    await expect.poll(() => depth(page)).toBe(0);
  });
});

// ---------------------------------------------------------------------------------------------------------------------
// In the app as main.tsx starts it, on the fake.

const self = fakePeople[0]?.accountIdHex ?? "";
const ana = fakePeople[1]?.accountIdHex ?? "";
const groupOf = (title: string) => seedChats(self).find(({ row }) => row.title === title)?.row.groupIdHex ?? "";

async function start(page: Page, search = "") {
  await page.clock.setFixedTime(new Date("2026-03-02T09:30:00Z"));
  await page.goto(`/${search}`);
  await expect(page.getByTestId("chats")).toBeVisible();
}

async function openChat(page: Page, title: string) {
  await page.getByRole("button", { name: new RegExp(`^${title}`) }).first().click();
  await expect(page.getByTestId("chat-title")).toHaveText(title);
}

test.describe("in the app", () => {
  test.use({ timezoneId: "UTC", locale: "en-US" });

  test("a sheet over the chat list closes, and the app stays", async ({ page }, testInfo) => {
    await start(page);
    await page.getByTestId("new-chat").click();
    await expect(page.getByTestId("new-chat-sheet")).toBeVisible();
    await shot(page, "sheet-over-list", testInfo);
    await page.goBack();
    await expect(page.getByTestId("new-chat-sheet")).toHaveCount(0);
    await expect(page.getByTestId("chats")).toBeVisible();
    await expect.poll(() => depth(page)).toBe(0);
    await shot(page, "sheet-over-list-after-back", testInfo);
  });

  test("a sheet or menu over a chat closes, and the chat stays", async ({ page }, testInfo) => {
    await start(page);
    await openChat(page, "Book club");
    const chatDepth = await depth(page);
    // On a phone the attachments are a sheet, on a desktop a menu.
    await page.getByTestId("attach-button").click();
    const layer = isDesktop(testInfo) ? page.getByRole("menu") : page.getByTestId("attach-sheet");
    await expect(layer).toBeVisible();
    await expect.poll(() => depth(page)).toBe(chatDepth + 1);
    await shot(page, "attach-over-chat", testInfo);
    await page.goBack();
    await expect(layer).toHaveCount(0);
    await expect(page.getByTestId("chat-title")).toHaveText("Book club");
    await expect.poll(() => depth(page)).toBe(chatDepth);

    // The next back leaves the chat on a phone.
    if (!isDesktop(testInfo)) {
      await page.goBack();
      await expect(page.getByTestId("chat-title")).toHaveCount(0);
      await expect(page.getByTestId("chats")).toBeVisible();
    }
  });

  test("Calls goes back to Chats, and a chosen filter to All, before the app is left (#546)", async ({ page }, testInfo) => {
    await start(page);
    const place = isDesktop(testInfo) ? "rail" : "tab";
    const pressed = (id: string) => expect(page.getByTestId(id)).toHaveAttribute("aria-pressed", "true");
    await page.getByTestId("list-filter-groups").click();
    await pressed("list-filter-groups");
    if (isDesktop(testInfo)) {
      // Everything is in view beside each other: a tab and a filter are no steps there.
      await page.getByTestId(`${place}-calls`).click();
      await expect.poll(() => depth(page)).toBe(0);
      return;
    }
    // One step, however many filters were tried.
    await page.getByTestId("list-filter-direct").click();
    await page.getByTestId("list-filter-groups").click();
    await expect.poll(() => depth(page)).toBe(1);

    // A chat opened from the filtered list closes first, and the filter stays.
    await openChat(page, "Book club");
    await expect.poll(() => depth(page)).toBe(2);
    await page.goBack();
    await expect(page.getByTestId("chat-title")).toHaveCount(0);
    await pressed("list-filter-groups");
    await page.goBack();
    await pressed("list-filter-all");
    await expect.poll(() => depth(page)).toBe(0);

    await page.getByTestId("tab-calls").click();
    await expect(page.getByTestId("shell")).toHaveAttribute("data-section", "calls");
    await expect.poll(() => depth(page)).toBe(1);
    await page.goBack();
    await expect(page.getByTestId("shell")).toHaveAttribute("data-section", "chats");
    await expect.poll(() => depth(page)).toBe(0);
  });

  test("the actions of a message close", async ({ page }) => {
    await start(page);
    await openChat(page, "Book club");
    const message = page.getByTestId("timeline-row").filter({ hasText: "The next one is on Friday" }).first();
    await message.getByTestId("bubble").click({ button: "right" });
    await expect(page.getByTestId("action-menu")).toBeVisible();
    await page.goBack();
    await expect(page.getByTestId("action-menu")).toHaveCount(0);
    await expect(page.getByTestId("chat-title")).toHaveText("Book club");
  });

  test("the viewer closes, and the chat stays", async ({ page }, testInfo) => {
    await start(page);
    await openChat(page, "Book club");
    await page.evaluate(
      ([group, sender]) => {
        (window as unknown as { fake: FakeBackend }).fake.receiveEvent(group ?? "", {
          timeline: {
            sender,
            plaintext: "The mast is finally up.",
            contentTokens: {
              blocks: [{ type: "paragraph", inlines: [{ type: "text", content: "The mast is finally up." }] }],
              truncated: false,
              blankLinesBefore: [0],
            },
            media: [
              {
                type: "accepted",
                attachmentIndex: 0,
                reference: {
                  locators: [{ kind: "blossom-v1", value: "https://media.example/mast" }],
                  ciphertextSha256: "11".repeat(32),
                  plaintextSha256: "22".repeat(32),
                  nonceHex: "33".repeat(12),
                  fileName: "mast.jpg",
                  mediaType: "image/jpeg",
                  version: "v2",
                  sourceEpoch: "1",
                  sourceEpochIdentity: null,
                  dim: "1600x900",
                  thumbhash: "1QcSHQRnh493V4dIh4eXh1h4kJUI",
                },
              },
            ],
          },
        } as unknown as Parameters<FakeBackend["receiveEvent"]>[1]);
      },
      [groupOf("Book club"), ana],
    );
    const picture = page.getByTestId("timeline-row").filter({ hasText: "The mast is finally up." }).getByTestId("media-tile");
    await picture.scrollIntoViewIfNeeded();
    await picture.click();
    await page.getByTestId("look-open").click();
    const viewer = page.getByTestId("viewer");
    await expect(viewer).toBeVisible();
    await shot(page, "viewer", testInfo);
    await page.goBack();
    await expect(viewer).toHaveCount(0);
    await expect(page.getByTestId("chat-title")).toHaveText("Book club");
    await shot(page, "viewer-after-back", testInfo);
  });

  test("onboarding steps back to the welcome", async ({ page }, testInfo) => {
    await page.goto("/?new");
    await expect(page.getByTestId("welcome")).toBeVisible();
    await expect.poll(() => depth(page)).toBe(0);

    await page.getByTestId("create-account").click();
    await expect(page.getByTestId("create-profile")).toBeVisible();
    await expect(page.getByTestId("onboarding-back")).toBeEnabled();
    await expect.poll(() => depth(page)).toBe(1);
    await shot(page, "create-profile", testInfo);
    await page.goBack();
    await expect(page.getByTestId("welcome")).toBeVisible();
    await expect.poll(() => depth(page)).toBe(0);
    await shot(page, "create-profile-after-back", testInfo);

    // On a computer the code to link comes first, and "Use my profile key" on it opens the key form (#413).
    await page.getByTestId("sign-in").click();
    const code = page.getByTestId("link-welcome");
    await expect(code).toBeVisible();
    await expect.poll(() => depth(page)).toBe(1);
    await code.getByTestId("sign-in").click();
    await expect(page.getByTestId("sign-in-screen")).toBeVisible();
    await expect.poll(() => depth(page)).toBe(1);
    await page.goBack();
    await expect(code).toBeVisible();
    await expect.poll(() => depth(page)).toBe(1);
    await page.goBack();
    await expect(page.getByTestId("welcome")).toBeVisible();
    await expect.poll(() => depth(page)).toBe(0);
  });

  test("layers over layers close one at a time, the top one first", async ({ page }, testInfo) => {
    await start(page);
    await toSettings(page, isDesktop(testInfo));
    await expect.poll(() => depth(page)).toBe(isDesktop(testInfo) ? 0 : 1);
    // The fake has two profiles: Add Profile is in the switcher, from Advanced's "Other profiles" (U13). On a phone,
    // Advanced is two screens up: the settings, Advanced, the home's last row (#530).
    await openAdvanced(page);
    const settingsDepth = isDesktop(testInfo) ? 0 : 2;
    await expect.poll(() => depth(page)).toBe(settingsDepth);
    await page.getByTestId("other-profiles").click();
    await page.getByTestId("switcher-add").click();
    const sheet = page.getByTestId("add-profile-sheet");
    await sheet.getByTestId("create-account").click();
    await expect(sheet.getByTestId("create-profile")).toBeVisible();
    await expect(sheet.getByTestId("onboarding-back")).toBeEnabled();
    await expect.poll(() => depth(page)).toBe(settingsDepth + 2);
    await shot(page, "step-in-sheet", testInfo);

    // The step in the sheet, then the sheet, then (on a phone) Advanced and the settings.
    await page.goBack();
    await expect(sheet.getByTestId("welcome")).toBeVisible();
    await page.goBack();
    await expect(sheet).toHaveCount(0);
    await expect(page.getByTestId("other-profiles")).toBeVisible();
    await expect.poll(() => depth(page)).toBe(settingsDepth);
    if (!isDesktop(testInfo)) {
      await page.goBack();
      await expect(page.getByTestId("settings-home")).toBeVisible();
      await expect(page.getByTestId("page-privacy")).toHaveCount(0);
      await page.goBack();
      await expect(page.getByTestId("chats")).toBeVisible();
    }
  });
});
