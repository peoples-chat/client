// SPDX-License-Identifier: AGPL-3.0-only
import { expect, type Page, test, type TestInfo } from "@playwright/test";

const shot = (page: Page, name: string, { project }: TestInfo) =>
  page.screenshot({ path: `evidence/221/${name}-${project.name}.png` });

test.use({ timezoneId: "UTC" });

// The fake's chats end in the morning of 2 March 2026. Timers run.
test.beforeEach(async ({ page }) => {
  await page.clock.setFixedTime(new Date("2026-03-02T09:30:00Z"));
  await page.emulateMedia({ reducedMotion: "reduce" });
});

async function open(page: Page, search = "", chat = "Weekend trip") {
  await page.goto(`/tests/browser/timeline/index.html?chat=${encodeURIComponent(chat)}${search}`);
  await page.getByTestId(`chat-${chat}`).click();
}

const scroller = (page: Page) => page.getByTestId("timeline-scroller");
const rows = (page: Page) => page.getByTestId("timeline-row");
const row = (page: Page, id: string) => page.locator(`[data-message-id="${id}"]`);
const idOf = (page: Page, index: number) =>
  page.evaluate((number) => window.group + (0x1000 + number).toString(16).padStart(32, "0"), index);
const distance = (page: Page) =>
  scroller(page).evaluate((element) => element.scrollHeight - element.scrollTop - element.clientHeight);
const receive = (page: Page, text: string) =>
  page.evaluate((message) => window.fake.receiveMessage(window.group, message), text);
const calls = (page: Page, name: "pageConversationWindow" | "setConversationWindowAnchor" | "returnConversationWindowToLatest") =>
  page.evaluate((command) => window.fake.calls(command).length, name);

async function ready(page: Page) {
  await expect(rows(page).first()).toBeAttached();
  // The first pages come by themselves.
  await settle(page);
}

/** Nothing moves or loads any more. */
async function settle(page: Page) {
  let before = "";
  await expect
    .poll(async () => {
      const now = await scroller(page).evaluate((element) => `${element.scrollTop} ${element.scrollHeight}`);
      const same = now === before;
      before = now;
      return same;
    }, { intervals: [200] })
    .toBe(true);
}

async function wheel(page: Page, by: number) {
  const box = await scroller(page).boundingBox();
  if (!box) throw new Error("no timeline");
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.wheel(0, by);
  await settle(page);
}

async function fits(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(page.viewportSize()?.width);
  expect(await page.evaluate(() => document.documentElement.scrollHeight)).toBe(page.viewportSize()?.height);
}

test("opens at the end and follows new messages", async ({ page }, testInfo) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await open(page);
  await ready(page);
  expect(await distance(page)).toBeLessThanOrEqual(1);
  await expect(page.getByText("Who brings the tent?")).toBeInViewport();
  await expect(page.getByTestId("scroll-down")).toBeHidden();
  await expect(page.getByTestId("unread-divider")).toBeHidden();
  await fits(page);
  await shot(page, "latest", testInfo);

  for (const text of ["I have one", "Good", "See you"]) await receive(page, text);
  await expect(page.getByText("See you", { exact: true })).toBeInViewport();
  expect(await distance(page)).toBeLessThanOrEqual(1);
  // A shorter window, as with a keyboard, stays at the end.
  const size = page.viewportSize();
  if (size) await page.setViewportSize({ ...size, height: 500 });
  await expect(page.getByText("See you", { exact: true })).toBeInViewport();
  await expect.poll(() => distance(page)).toBeLessThanOrEqual(1);
  expect(errors).toEqual([]);
});

test("keeps the reader's place while older pages land", async ({ page }) => {
  await open(page);
  await ready(page);
  const loaded = await rows(page).count();
  // Pages are asked for ahead of the reader; hold one to see it land.
  await page.evaluate(() => {
    const gate = window.fake.hold("pageConversationWindow");
    window.release = () => gate.release();
  });
  await scroller(page).evaluate((element) => {
    element.scrollTop = 300;
  });
  await expect(page.getByTestId("scroll-down")).toBeVisible();
  await settle(page);
  expect(await rows(page).count()).toBe(loaded);
  const place = await page.evaluate(() => window.visible.ids[0] ?? "");
  const before = (await row(page, place).boundingBox())?.y ?? 0;
  await page.evaluate(() => window.release());
  await expect(rows(page)).toHaveCount(loaded + 50);
  await settle(page);
  expect((await row(page, place).boundingBox())?.y).toBeCloseTo(before, 0);
});

test("keeps the place of every message while the history is read to its start", async ({ page }) => {
  await open(page);
  await ready(page);
  const seen = new Set<string>();
  let jumps = 0;
  for (let step = 0; step < 60; step += 1) {
    const first = await scroller(page).evaluate((element) => {
      element.scrollTop = Math.max(0, element.scrollTop - element.clientHeight / 2);
      const top = element.getBoundingClientRect().top;
      const shown = [...element.querySelectorAll<HTMLElement>("[data-message-id]")];
      const found = shown.find((item) => item.getBoundingClientRect().bottom > top);
      return { id: found?.dataset.messageId ?? "", y: (found?.getBoundingClientRect().top ?? 0) - top };
    });
    await settle(page);
    const box = await row(page, first.id).evaluate((element) => {
      const frame = element.closest("[data-testid=timeline-scroller]")?.getBoundingClientRect();
      return element.getBoundingClientRect().top - (frame?.top ?? 0);
    });
    if (Math.abs(box - first.y) > 1.5) jumps += 1;
    for (const id of await rows(page).evaluateAll((all) => all.map((item) => item.dataset.messageId ?? ""))) seen.add(id);
    if (seen.size === 260 && (await page.getByTestId("older-edge").count()) === 0) break;
  }
  expect(seen.size).toBe(260);
  expect(jumps).toBe(0);
  // MDK's window is never more than 200.
  expect(await rows(page).count()).toBeLessThanOrEqual(200);
});

test("the down arrow leads to the latest message", async ({ page }, testInfo) => {
  await open(page);
  await ready(page);
  await wheel(page, -1800);
  await expect(page.getByTestId("scroll-down")).toBeVisible();
  const place = await page.evaluate(() => window.visible.ids[0] ?? "");
  const before = (await row(page, place).boundingBox())?.y ?? 0;
  // What comes meanwhile moves nothing.
  await receive(page, "Are you there?");
  await settle(page);
  expect((await row(page, place).boundingBox())?.y).toBeCloseTo(before, 0);
  await fits(page);
  await shot(page, "scrolled-up", testInfo);

  await page.getByTestId("scroll-down").click();
  await expect(page.getByText("Are you there?")).toBeInViewport();
  await expect(page.getByTestId("scroll-down")).toBeHidden();
  // The focus is not lost with the button.
  await expect(scroller(page)).toBeFocused();
  await settle(page);
  expect(await distance(page)).toBeLessThanOrEqual(1);
  await receive(page, "And now?");
  await expect(page.getByText("And now?")).toBeInViewport();
});

test("reading back down to the end follows again", async ({ page }) => {
  await open(page);
  await ready(page);
  await wheel(page, -1500);
  await receive(page, "while away");
  for (let step = 0; step < 12; step += 1) await wheel(page, 1500);
  await expect(page.getByText("while away")).toBeInViewport();
  await expect(page.getByTestId("scroll-down")).toBeHidden();
  await receive(page, "and back");
  await expect(page.getByText("and back")).toBeInViewport();
});

test("opens at the first unread message, and the arrow stops there once", async ({ page }, testInfo) => {
  await open(page, "&unread=40");
  await ready(page);
  const divider = page.getByTestId("unread-divider");
  await expect(divider).toHaveText("New messages");
  await expect(divider).toBeInViewport();
  await expect(divider.locator("xpath=..").getByTestId("timeline-row")).toBeInViewport();
  const top = (await scroller(page).boundingBox())?.y ?? 0;
  expect(((await divider.boundingBox())?.y ?? 0) - top).toBeLessThan(60);
  await fits(page);
  await shot(page, "unread", testInfo);

  // From above it, the arrow stops at it, and then goes on to the end.
  await wheel(page, -1500);
  await page.getByTestId("scroll-down").click();
  await settle(page);
  await expect(divider).toBeInViewport();
  await page.getByTestId("scroll-down").click();
  await expect(page.getByText("Who brings the tent?")).toBeInViewport();
});

test("reading past the first unread message leaves the divider and passes the stop", async ({ page }) => {
  await open(page, "&unread=40");
  await ready(page);
  const divider = page.getByTestId("unread-divider");
  const first = await divider.locator("xpath=..").getByTestId("timeline-row").getAttribute("data-message-id");
  await wheel(page, 900);
  await expect(divider).not.toBeInViewport();
  const under = await divider.locator("xpath=..").getByTestId("timeline-row").getAttribute("data-message-id");
  expect(under).toBe(first);
  await wheel(page, -2000);
  await page.getByTestId("scroll-down").click();
  await expect(page.getByText("Who brings the tent?")).toBeInViewport();
});

test("no divider for unread messages that are on the screen anyway", async ({ page }, testInfo) => {
  await open(page, "&at=258&unread=3");
  await ready(page);
  await expect(page.getByTestId("timeline-row").last()).toBeInViewport();
  await expect(page.getByTestId("unread-divider")).toBeHidden();
  await open(page, "", "Book club");
  await ready(page);
  await expect(page.getByTestId("unread-divider")).toBeVisible();
  await fits(page);
  await shot(page, "short", testInfo);
});

test("the days, and the one that is pinned", async ({ page }, testInfo) => {
  await open(page);
  await ready(page);
  await expect(page.getByTestId("day-heading").last()).toHaveText(/Today|Yesterday/);
  await wheel(page, -700);
  await expect(page.getByTestId("pinned-date")).toHaveText(/Today|Yesterday/);
  await fits(page);
  await shot(page, "pinned-date", testInfo);
  // Where two days meet, the next one pushes the pinned one away; they never overlap.
  const heading = page.getByTestId("day-heading").last();
  for (const offset of [0, 10, 20, 30, 60]) {
    await scroller(page).evaluate(
      (element, by) => {
        const all = element.querySelectorAll<HTMLElement>("[data-heading-id]");
        const last = all[all.length - 1];
        const y = (last?.getBoundingClientRect().top ?? 0) - element.getBoundingClientRect().top;
        element.scrollTop += y - by;
      },
      offset,
    );
    await settle(page);
    const pinned = await page.getByTestId("pinned-date").boundingBox().catch(() => null);
    const shown = await heading.evaluate((element) => !element.hasAttribute("data-passed"));
    const label = await heading.boundingBox();
    if (pinned && shown && label) expect(pinned.y + pinned.height).toBeLessThanOrEqual(label.y + 8);
  }
});

for (const { name, now, label } of [
  { name: "days-weekday", now: "2026-03-20T09:30:00Z", label: "Mon, Mar 2" },
  { name: "days-year", now: "2026-11-17T09:30:00Z", label: "Mar 2, 2026" },
]) {
  test(`a day that is past is called ${label} on ${now.slice(0, 10)}`, async ({ page }, testInfo) => {
    await page.clock.setFixedTime(new Date(now));
    await open(page);
    await ready(page);
    await expect(page.getByTestId("day-heading").last()).toHaveText(label);
    await wheel(page, -300);
    await expect(page.getByTestId("pinned-date")).toHaveText(label);
    // The heading itself, on the screen.
    await scroller(page).evaluate((element) => {
      const all = element.querySelectorAll<HTMLElement>("[data-heading-id]");
      const y = (all[all.length - 1]?.getBoundingClientRect().top ?? 0) - element.getBoundingClientRect().top;
      element.scrollTop += y - 200;
    });
    await settle(page);
    await expect(page.getByTestId("day-heading").last()).toBeInViewport();
    await fits(page);
    await shot(page, name, testInfo);
  });
}

test("opens at a message, and at the end when it is gone", async ({ page }, testInfo) => {
  await open(page, "&at=100");
  await ready(page);
  const id = await idOf(page, 100);
  await expect(row(page, id)).toBeInViewport();
  const top = (await scroller(page).boundingBox())?.y ?? 0;
  expect(((await row(page, id).boundingBox())?.y ?? 0) - top).toBeLessThan(80);
  await expect(page.getByTestId("scroll-down")).toBeVisible();

  await open(page, "&at=gone");
  await expect(page.getByTestId("toast")).toContainText("Original message is no longer available");
  await ready(page);
  expect(await distance(page)).toBeLessThanOrEqual(1);
  await fits(page);
  await shot(page, "message-gone", testInfo);
});

test("a quote leads to its message and the arrow back", async ({ page }) => {
  // A low window, so that the two are not on the screen together.
  await page.setViewportSize({ width: page.viewportSize()?.width ?? 0, height: 480 });
  await open(page, "", "Book club");
  await ready(page);
  const quote = page.getByTestId("quote");
  // The quoted message, and the one that quotes it, with a tall one between them.
  await row(page, await idOf(page, 3)).evaluate((element) => {
    element.style.paddingBottom = "500px";
  });
  const origin = row(page, await idOf(page, 4));
  await quote.scrollIntoViewIfNeeded();
  await settle(page);
  await quote.click();
  await expect(row(page, await idOf(page, 3))).toBeInViewport();
  await settle(page);
  await expect(origin).not.toBeInViewport();
  await page.getByTestId("scroll-down").click();
  await expect(origin).toBeInViewport();
});

test("a message that leaves the window does not move the others", async ({ page }) => {
  await open(page);
  await ready(page);
  await wheel(page, -1200);
  const ids = await page.evaluate(() => window.visible.ids);
  const [first = "", second = ""] = ids;
  const before = (await row(page, second).boundingBox())?.y ?? 0;
  await page.evaluate((id) => window.fake.removeMessage(window.group, id), first);
  await expect(row(page, first)).toHaveCount(0);
  await settle(page);
  expect((await row(page, second).boundingBox())?.y).toBeCloseTo(before, 0);
});

test("a row that grows late does not move the reader", async ({ page }) => {
  await open(page);
  await ready(page);
  const grow = (id: string, height: number) =>
    row(page, id).evaluate((element, size) => {
      element.style.minHeight = `${size}px`;
    }, height);
  // At the end: the end stays.
  const last = await page.evaluate(() => window.visible.ids.at(-2) ?? "");
  await grow(last, 300);
  await expect.poll(() => distance(page)).toBeLessThanOrEqual(1);
  // Above the reader: what is read stays.
  await wheel(page, -1500);
  const [place, above] = await page.evaluate(() => {
    const all = [...document.querySelectorAll<HTMLElement>("[data-message-id]")].map((item) => item.dataset.messageId ?? "");
    const first = window.visible.ids[0] ?? "";
    return [first, all[all.indexOf(first) - 2] ?? ""];
  });
  const before = (await row(page, place ?? "").boundingBox())?.y ?? 0;
  await grow(above ?? "", 400);
  await settle(page);
  expect((await row(page, place ?? "").boundingBox())?.y).toBeCloseTo(before, 0);
});

test("rows that become shorter at the end, as when the font comes, are no scrolling of the reader", async ({ page }) => {
  await open(page);
  await ready(page);
  const last = await page.evaluate(() => window.visible.ids.at(-2) ?? "");
  await row(page, last).evaluate((element) => {
    element.style.minHeight = "300px";
  });
  await expect.poll(() => distance(page)).toBeLessThanOrEqual(1);
  // Shorter again: the browser moves the timeline to its new end. A message comes before the reader could have done anything.
  await row(page, last).evaluate(
    (element) =>
      new Promise<void>((resolve) => {
        element.closest("[data-testid=timeline-scroller]")?.addEventListener("scroll", () => resolve(), { once: true });
        element.style.minHeight = "";
      }),
  );
  await receive(page, "Just in");
  await expect(page.getByText("Just in", { exact: true })).toBeInViewport();
  await expect.poll(() => distance(page)).toBeLessThanOrEqual(1);
  await expect(page.getByTestId("scroll-down")).toBeHidden();
});

test("with the keyboard, and named for a screen reader", async ({ page }) => {
  await open(page);
  await ready(page);
  const region = page.getByRole("region", { name: "Messages", exact: true });
  await region.focus();
  await page.keyboard.press("PageUp");
  await settle(page);
  await page.keyboard.press("PageUp");
  await settle(page);
  await expect(page.getByRole("button", { name: "Scroll down" })).toBeVisible();
  await expect(page.getByRole("heading", { level: 3 }).last()).toHaveText(/Today|Yesterday/);
  await expect(region.getByRole("listitem").first()).toBeAttached();
  // The messages first, then the arrow, then the composer.
  await page.keyboard.press("Tab");
  await expect(page.getByTestId("scroll-down")).toBeFocused();
  const box = await page.getByTestId("scroll-down").boundingBox();
  expect(Math.min(box?.width ?? 0, box?.height ?? 0)).toBeGreaterThanOrEqual(44);
  await page.keyboard.press("Tab");
  await expect(page.getByLabel("Message", { exact: true })).toBeFocused();
  await page.getByTestId("scroll-down").focus();
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("scroll-down")).toBeHidden();
  await expect(region).toBeFocused();
});

test("no messages", async ({ page }, testInfo) => {
  await open(page, "", "Choir");
  await expect(page.getByTestId("empty-state")).toContainText("No messages yet");
  // An invitation has nothing to send yet.
  await expect(page.getByTestId("empty-state")).not.toContainText("Send the first message");
  await fits(page);
  await shot(page, "empty-invitation", testInfo);

  // Every message of a chat can disappear.
  await open(page, "", "Ana");
  await ready(page);
  for (let left = await rows(page).count(); left > 0; left = await rows(page).count()) {
    const id = await rows(page).first().getAttribute("data-message-id");
    await page.evaluate((gone) => window.fake.removeMessage(window.group, gone ?? ""), id);
    await expect(row(page, id ?? "")).toHaveCount(0);
  }
  await expect(page.getByTestId("empty-state")).toContainText("Send the first message to get started.");
  await shot(page, "empty", testInfo);
  await receive(page, "First!");
  await expect(page.getByText("First!")).toBeInViewport();
});

test("loading, connecting and failed", async ({ page }, testInfo) => {
  await open(page, "&hold=openConversationWindow");
  await expect(page.getByTestId("loading-state")).toContainText("Loading…");
  await fits(page);
  await shot(page, "loading", testInfo);

  await open(page, "&suspended");
  await expect(page.getByTestId("loading-state")).toContainText("Connecting…");
  await shot(page, "connecting", testInfo);
  await page.evaluate(() => window.fake.setRuntimePhase("running"));
  await expect(rows(page).first()).toBeAttached();

  await open(page, "&fail=openConversationWindow:StorageBusy");
  await expect(page.getByTestId("error-state")).toContainText("Couldn't load conversation");
  await expect(page.getByTestId("retry")).toBeVisible();
  await fits(page);
  await shot(page, "failed", testInfo);
});

test("a page that loads, and one that fails", async ({ page }, testInfo) => {
  await open(page, "&hold=pageConversationWindow");
  await expect(rows(page).first()).toBeAttached();
  await scroller(page).evaluate((element) => {
    element.scrollTop = 0;
  });
  await expect(page.getByRole("status").filter({ hasText: "Loading older messages" })).toBeAttached();
  await fits(page);
  await shot(page, "page-loading", testInfo);

  await open(page, "&fail=pageConversationWindow:StorageBusy");
  await expect(rows(page).first()).toBeAttached();
  await scroller(page).evaluate((element) => {
    element.scrollTop = 0;
  });
  await expect(page.getByTestId("timeline-error")).toHaveText("Peoples.chat is busy saving. Try again in a moment.");
  await fits(page);
  await shot(page, "page-failed", testInfo);
  // It asks no more until the reader comes back to this end.
  await settle(page);
  const asked = await calls(page, "pageConversationWindow");
  await page.waitForTimeout(400);
  expect(await calls(page, "pageConversationWindow")).toBe(asked);
});
