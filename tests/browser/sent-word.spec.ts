// SPDX-License-Identifier: AGPL-3.0-only
// "Sent" in a word under the user's newest message (UI spec U10, #412), in a chat of two and a group (boards 7.5.1 and
// 7.7.3), at both widths, light and dark; on radio the line stays m-chat-radio's (7.5.7).
import { expect, type Page, test, type TestInfo } from "@playwright/test";

const shot = (page: Page, name: string, { project }: TestInfo) =>
  page.screenshot({ path: `evidence/412/${name}-${project.name}.png`, animations: "disabled" });

async function fits(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(page.viewportSize()?.width);
}

async function send(page: Page, text: string) {
  await page.getByTestId("composer-text").fill(text);
  await page.getByTestId("composer-send").click();
}

const bubbleRow = (page: Page, text: string) =>
  page.getByTestId("timeline-row").filter({ has: page.getByTestId("bubble").filter({ hasText: text }) });

test.beforeEach(async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
});

for (const [name, chat] of [["chat", /^Ana/], ["group", /^Book club/]] as const) {
  test(`in a ${name}: once, under the newest message that went out, and it moves to the next`, async ({ page }, testInfo) => {
    await page.goto("/");
    await expect(page.getByTestId("chats")).toBeVisible();
    await page.getByRole("button", { name: chat }).first().click();
    await expect(page.getByTestId("conversation")).toBeVisible();

    await send(page, "I will bring the cake");
    await expect(bubbleRow(page, "I will bring the cake").getByTestId("message-sent")).toHaveText("Sent");
    await send(page, "And candles");
    const newest = bubbleRow(page, "And candles").getByTestId("message-sent");
    await expect(newest).toHaveText("Sent");
    await expect(newest).toBeInViewport();
    await expect(page.getByTestId("message-sent")).toHaveCount(1);
    // Under the bubble, at its end.
    const bubble = await bubbleRow(page, "And candles").getByTestId("bubble").boundingBox();
    const word = await newest.boundingBox();
    expect(word && bubble && word.y >= bubble.y + bubble.height).toBe(true);
    expect(word && bubble && Math.abs(word.x + word.width - (bubble.x + bubble.width))).toBeLessThan(8);
    await fits(page);
    await shot(page, name, testInfo);
  });
}

test("on radio: the newest message has the radio's line, and no word (7.5.7)", async ({ page }, testInfo) => {
  await page.clock.setFixedTime(new Date(2026, 11, 4, 21, 44));
  const astrid = (1).toString(16).padStart(32, "0");
  await page.goto("/tests/browser/chats/index.html?radio");
  await page.getByTestId(`chat-${astrid}`).click();
  await expect(page.getByTestId("conversation")).toBeVisible();
  // Online, the newest of the user's says Sent.
  await expect(page.getByTestId("message-sent")).toHaveCount(1);
  await page.context().setOffline(true);
  await expect(page.getByTestId("radio-notice")).toBeVisible({ timeout: 10_000 });
  await send(page, "All fine here. Check on Jonas next door if you can.");
  const sent = page.getByTestId("bubble").filter({ hasText: "All fine here." });
  await expect(sent.getByRole("img", { name: "Confirmed by the other radio" })).toBeVisible();
  await expect(sent.getByTestId("message-radio")).toHaveText("Radio");
  await expect(page.getByTestId("message-sent")).toHaveCount(0);
  await fits(page);
  await shot(page, "radio", testInfo);
  await page.context().setOffline(false);
});
