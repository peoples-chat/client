// SPDX-License-Identifier: AGPL-3.0-only
// The page of a chat: its pattern, how messages land on it, and the photos that lie on it. In the app, on the fake.
import { expect, type Locator, type Page, test, type TestInfo } from "@playwright/test";
import type { FakeBackend } from "../../src/backend/fake";
import { seedChats } from "../../src/backend/fake/chats";
import { fakePeople } from "../../src/backend/fake/fixtures";

const self = fakePeople[0]?.accountIdHex ?? "";
const ana = fakePeople[1]?.accountIdHex ?? "";
const groupOf = (title: string) => seedChats(self).find(({ row }) => row.title === title)?.row.groupIdHex ?? "";
const shot = (page: Page, name: string, { project }: TestInfo) => page.screenshot({ path: `evidence/living-chat/${name}-${project.name}.png` });
const row = (page: Page, text: string) => page.getByTestId("timeline-row").filter({ hasText: text });

async function open(page: Page, title: string) {
  await page.goto("/");
  await page.getByText(title, { exact: true }).first().click();
  await expect(page.getByTestId("ground")).toBeAttached();
}

const receive = (page: Page, title: string, plaintext: string, photos = 0) =>
  page.evaluate(
    ([group, sender, text, count]) => {
      const { fake } = window as unknown as { fake: FakeBackend };
      const media = Array.from({ length: count }, (_, index) => ({
        type: "accepted" as const,
        attachmentIndex: index,
        reference: {
          locators: [{ kind: "blossom-v1", value: `https://media.example/${index}` }],
          ciphertextSha256: "11".repeat(32),
          plaintextSha256: "22".repeat(32),
          nonceHex: "33".repeat(12),
          fileName: `lake-${index}.jpg`,
          mediaType: "image/jpeg",
          version: "v2" as const,
          sourceEpoch: "1",
          sourceEpochIdentity: null,
          dim: "1600x900",
          thumbhash: "1QcSHQRnh493V4dIh4eXh1h4kJUI",
        },
      }));
      void fake.commands.setMediaConnectivity(true);
      fake.receiveEvent(group, { timeline: { sender, plaintext: text, media } });
    },
    [groupOf(title), ana, plaintext, photos] as const,
  );

/** How much of the page's pattern is ink. */
const ink = (page: Page) =>
  page.getByTestId("ground").evaluate((canvas) => {
    const { width, height } = canvas as HTMLCanvasElement;
    const data = (canvas as HTMLCanvasElement).getContext("2d")?.getImageData(0, 0, width, height).data ?? [];
    let sum = 0;
    for (let i = 3; i < data.length; i += 4) sum += data[i] ?? 0;
    return sum / 255;
  });

/** Whether the marks grew and shrank again since `watch`: a busy machine may not look while the wave runs. */
const watch = (page: Page) =>
  page.evaluate(() => {
    const seen: number[] = [];
    const small = Object.assign(document.createElement("canvas"), { width: 200, height: 200 });
    const context = small.getContext("2d", { willReadFrequently: true });
    setInterval(() => {
      const canvas = document.querySelector<HTMLCanvasElement>("[data-testid=ground]");
      if (!context || !canvas) return;
      context.clearRect(0, 0, 200, 200);
      context.drawImage(canvas, 0, 0, 200, 200);
      seen.push(context.getImageData(0, 0, 200, 200).data.reduce((sum, value, index) => (index % 4 === 3 ? sum + value : sum), 0));
    }, 100);
    Object.assign(window, { inkSeen: seen });
  });
const waved = (page: Page) =>
  page.evaluate(() => {
    const seen = (window as unknown as { inkSeen: number[] }).inkSeen;
    const last = seen.at(-1) ?? 0;
    const quiet = seen.slice(-4).every((value) => value === last);
    return quiet && Math.max(...seen) > last * 1.04;
  });

const seen = (locator: Locator) => locator.evaluate((element) => getComputedStyle(element).visibility);

test("the pattern says where one is, and makes the page no longer", async ({ page }, testInfo) => {
  await open(page, "Ana");
  await expect(page.getByTestId("ground")).toHaveAttribute("data-kind", "direct");
  expect(await ink(page)).toBeGreaterThan(200);
  await shot(page, "direct", testInfo);
  await open(page, "Book club");
  await expect(page.getByTestId("ground")).toHaveAttribute("data-kind", "group");
  expect(await ink(page)).toBeGreaterThan(200);
  await shot(page, "group", testInfo);
  const { end, last } = await page.getByTestId("timeline-scroller").evaluate((scroller) => ({
    end: scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight,
    last: (scroller.querySelector(".timeline-rows > li:last-child")?.getBoundingClientRect().bottom ?? 0) - scroller.getBoundingClientRect().bottom,
  }));
  expect(Math.abs(end)).toBeLessThan(2);
  expect(last).toBeLessThan(0);
  expect(last).toBeGreaterThan(-40);
});

test("a message glides in, lands once, and a wave runs from it", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await open(page, "Ana");
  await watch(page);
  const text = page.getByTestId("composer-text");
  await text.fill("I have it, I think. In the shed with the bikes");
  await text.press("Enter");
  const sent = row(page, "In the shed with the bikes");
  await expect(sent).toHaveCount(1);
  const bubble = sent.getByTestId("bubble");
  await expect.poll(() => seen(bubble)).toBe("visible");
  // MDK's own row has taken over, and it does not land again.
  await expect(page.locator(".page-layer > *")).toHaveCount(0);
  await expect.poll(() => waved(page)).toBe(true);
  await expect(sent).toHaveCount(1);

  // The next one is still followed: what glides makes the page no longer.
  await receive(page, "Ana", "nice, then I bring the stove");
  const theirs = row(page, "then I bring the stove");
  await expect.poll(() => seen(theirs.getByTestId("bubble"))).toBe("visible");
  await expect(theirs).toBeInViewport({ ratio: 1 });
  await expect(page.getByTestId("scroll-down")).toHaveCount(0);
});

test("with reduced motion a message is simply there", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await open(page, "Ana");
  const still = await ink(page);
  await receive(page, "Ana", "nice, then I bring the stove");
  const bubble = row(page, "then I bring the stove").getByTestId("bubble");
  await expect(bubble).toBeVisible();
  expect(await seen(bubble)).toBe("visible");
  await expect(page.locator(".page-layer")).toHaveCount(0);
  expect(await ink(page)).toBeLessThan(still * 1.03);
});

test("a pile is swiped through, looked at from close by, and lies there again", async ({ page }, testInfo) => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await open(page, "Book club");
  await receive(page, "Book club", "From the lake", 3);
  const pile = row(page, "From the lake").getByTestId("album");
  await expect.poll(() => seen(pile)).toBe("visible");
  await expect(page.locator(".page-layer > *")).toHaveCount(0);
  await expect(pile.locator("[data-testid=polaroid-card]:not([inert]) [data-testid=media-tile]")).toHaveAttribute("data-state", "ready");
  await shot(page, "pile", testInfo);
  const box = await pile.boundingBox();
  if (!box) throw new Error("no pile");
  const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];

  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x - 60, y, { steps: 4 });
  await page.mouse.move(x - 130, y, { steps: 4 });
  await page.mouse.up();
  await expect(pile).toHaveAttribute("data-front", "1");
  // The swipe opened nothing.
  await expect(page.getByTestId("look")).toHaveCount(0);

  await page.mouse.click(x, y);
  const look = page.getByTestId("look");
  await expect(look).toHaveAccessibleName("Image, 2 of 3");
  await expect.poll(async () => (await look.locator(".look-near").boundingBox())?.width ?? 0).toBeGreaterThan(300);
  expect(await seen(pile)).toBe("hidden");
  await expect.poll(() => look.evaluate((element) => element.getAnimations({ subtree: true }).every(({ playState }) => playState === "finished"))).toBe(true);
  await shot(page, "look", testInfo);
  // Zooming right on the lifted polaroid: double-click zooms in and back out, and + / - work too.
  const nearBox = await look.locator(".look-near").boundingBox();
  if (!nearBox) throw new Error("no near polaroid");
  await page.mouse.dblclick(nearBox.x + nearBox.width / 2, nearBox.y + nearBox.height / 2);
  await expect(look).toHaveAttribute("data-zoomed", "true");
  await page.mouse.dblclick(nearBox.x + nearBox.width / 2, nearBox.y + nearBox.height / 2);
  await expect(look).toHaveAttribute("data-zoomed", "false");
  await page.keyboard.press("ArrowRight");
  await expect(look).toHaveAccessibleName("Image, 3 of 3");
  await page.keyboard.press("Escape");
  await expect(look).toHaveCount(0);
  expect(await seen(pile)).toBe("visible");
  await expect(pile).toHaveAttribute("data-front", "2");
  const back = await pile.boundingBox();
  expect(Math.abs((back?.y ?? 0) - box.y)).toBeLessThan(2);
  expect(await page.evaluate(() => [document.documentElement.scrollWidth, document.documentElement.scrollHeight])).toEqual([
    page.viewportSize()?.width,
    page.viewportSize()?.height,
  ]);
});
