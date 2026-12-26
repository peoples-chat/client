// SPDX-License-Identifier: AGPL-3.0-only
import { expect, type Page, test } from "@playwright/test";
import { face } from "./face";

const background = { light: "rgb(244, 234, 214)", dark: "rgb(31, 22, 23)" };

test.beforeEach(async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/tests/browser/gallery/index.html");
  await expect(page.getByTestId("gallery")).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
});

const shot = (page: Page, name: string, project: string, fullPage = false) =>
  page.screenshot({ path: `evidence/206/${name}-${project}.png`, fullPage });

const press = (page: Page, name: string) => page.getByRole("button", { name, exact: true }).click();

test("components", async ({ page }, { project }) => {
  // The font is ours, and nothing comes from elsewhere.
  expect(await page.evaluate(() => document.fonts.check("600 16px 'Peoples Text'"))).toBe(true);
  expect(await page.evaluate(() => ["Peoples Text", "Peoples Cut"].every((name) => [...document.fonts].some((f) => f.family.includes(name) && f.status === "loaded")))).toBe(true);
  const hosts = await page.evaluate(() =>
    performance.getEntriesByType("resource").map((entry) => new URL(entry.name).host).filter((host) => host !== location.host),
  );
  expect(hosts).toEqual([]);

  // Nothing sticks out sideways.
  const width = page.viewportSize()?.width ?? 0;
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);

  // Everything to press is at least 44 px high.
  const small = await page.evaluate(() =>
    [...document.querySelectorAll("button, .ui-input, .ui-search")].flatMap((element) => {
      const { height } = element.getBoundingClientRect();
      return height < 44 ? [`${element.outerHTML.slice(0, 80)}: ${height}`] : [];
    }),
  );
  expect(small).toEqual([]);

  // Loading changes nothing in the size of a button.
  const [plain, loading] = await Promise.all(["primary", "loading"].map((id) => page.getByTestId(id).boundingBox()));
  expect([loading?.width, loading?.height]).toEqual([plain?.width, plain?.height]);

  // Nothing has no name.
  const nameless = await page.evaluate(() =>
    [...document.querySelectorAll("button")].filter((b) => !b.textContent?.trim() && !b.ariaLabel && !b.getAttribute("aria-labelledby")).length,
  );
  expect(nameless).toBe(0);

  await shot(page, "components", project.name, true);
});

test("a chosen theme wins over the system's, and is remembered", async ({ page }) => {
  const body = page.locator("body");
  for (const theme of ["dark", "light"] as const) {
    await page.getByRole("radio", { name: theme === "dark" ? "Dark" : "Light" }).click();
    await expect(body).toHaveCSS("background-color", background[theme]);
    await page.reload();
    await expect(body).toHaveCSS("background-color", background[theme]);
  }
  await page.getByRole("radio", { name: "Same as the computer" }).click();
  for (const colorScheme of ["dark", "light"] as const) {
    await page.emulateMedia({ colorScheme });
    await expect(body).toHaveCSS("background-color", background[colorScheme]);
  }
});

test("a chosen theme reaches an open sheet", async ({ page }) => {
  await press(page, "Sheet");
  await page.evaluate(() => document.documentElement.setAttribute("data-theme", "dark"));
  await expect.poll(() => face(page.getByTestId("sheet"))).toBe("rgb(45, 33, 34)");
});

test("fields: focus, growth, chrome", async ({ page }, { project }) => {
  const about = page.getByTestId("about");
  const height = async () => (await about.boundingBox())?.height ?? 0;
  const two = await height();
  await about.fill("1\n2\n3");
  const three = await height();
  expect(three).toBeGreaterThan(two);
  await about.fill("1\n2\n3\n4");
  const four = await height();
  expect(four).toBeGreaterThan(three);
  await about.fill("1\n2\n3\n4\n5\n6\n7");
  expect(Math.abs((await height()) - four)).toBeLessThan(1);

  // A press on the edge of a field is a press on the field.
  const name = page.locator(".ui-input", { has: page.getByTestId("name") });
  await name.click({ position: { x: 4, y: 25 } });
  await expect(page.getByTestId("name")).toBeFocused();
  // The caret shows the focus.
  await expect(name).toHaveCSS("outline-style", "none");
  await name.scrollIntoViewIfNeeded();
  await shot(page, "field-focus", project.name);
});

test("the sheet", async ({ page }, { project }) => {
  const desktop = project.name.startsWith("desktop");
  await press(page, "Sheet");
  const sheet = page.getByTestId("sheet");
  await expect(sheet).toBeFocused();
  await shot(page, "sheet", project.name);
  const box = await sheet.boundingBox();
  const view = page.viewportSize() ?? { width: 0, height: 0 };
  // From the bottom on a phone, in the middle on a desktop.
  if (desktop) expect([box?.width, Math.round((box?.x ?? 0) * 2 + (box?.width ?? 0))]).toEqual([440, view.width]);
  else expect([box?.width, Math.round((box?.y ?? 0) + (box?.height ?? 0))]).toEqual([view.width, view.height]);
  await expect(sheet.getByRole("button", { name: "Close" })).toHaveCount(1);

  // Tab goes round in it, both ways.
  const stops = await sheet.locator("button:visible").count();
  for (let i = 0; i < stops; i++) await page.keyboard.press("Tab");
  await expect(sheet.getByRole("button", { name: "Toast" })).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(sheet.getByRole("button", { name: "Close" })).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await expect(sheet.getByRole("button", { name: "Toast" })).toBeFocused();

  // A toast is above it, and can be used.
  await press(page, "Toast");
  await page.getByTestId("toast-expand").click();
  await expect(page.getByText("RelayTimeout")).toBeVisible();
  await shot(page, "toast-over-sheet", project.name);
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("toast")).toHaveCount(0);
  await expect(sheet).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(sheet).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Sheet", exact: true })).toBeFocused();
});

test("a sheet closes with a press beside it, and with its handle on a phone", async ({ page }, { project }) => {
  await press(page, "Sheet");
  await page.mouse.click(10, 10);
  await expect(page.getByTestId("sheet")).toHaveCount(0);
  if (project.name.startsWith("desktop")) return;
  await press(page, "Sheet");
  const box = await page.getByTestId("sheet").boundingBox();
  const y = (box?.y ?? 0) + 12;
  await page.mouse.move(195, y);
  await page.mouse.down();
  await page.mouse.move(195, y + 60);
  await page.mouse.move(195, y + 120);
  await page.mouse.up();
  await expect(page.getByTestId("sheet")).toHaveCount(0);
});

test("dialog and alert", async ({ page }, { project }) => {
  await press(page, "Dialog");
  await shot(page, "dialog", project.name);
  await page.getByTestId("dialog").getByRole("button", { name: "Close" }).click();
  await press(page, "Alert");
  await expect(page.getByTestId("cancel")).toBeFocused();
  await shot(page, "alert", project.name);
  await page.mouse.click(10, 10);
  await expect(page.getByTestId("alert")).toBeVisible();
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("alert")).toHaveCount(0);
});

test("the menu opens inside the window", async ({ page }, { project }) => {
  await page.getByTestId("menu").click();
  const menu = page.getByRole("menu");
  await expect(page.getByRole("menuitem", { name: "Reply" })).toBeFocused();
  const box = await menu.boundingBox();
  const view = page.viewportSize() ?? { width: 0, height: 0 };
  expect(box && box.x >= 0 && box.x + box.width <= view.width && box.y >= 0 && box.y + box.height <= view.height).toBe(true);
  await shot(page, "menu", project.name);
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("menu")).toBeFocused();
});

test("toasts", async ({ page }, { project }) => {
  for (const style of ["Success", "Warning", "Error"]) {
    await press(page, style);
    await expect(page.getByTestId("toast")).toHaveCount(1);
    await shot(page, `toast-${style.toLowerCase()}`, project.name);
  }
  // A swipe up puts it away.
  const box = await page.getByTestId("toast").boundingBox();
  const x = (box?.x ?? 0) + 60;
  const y = (box?.y ?? 0) + 30;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x, y - 15);
  await page.mouse.move(x, y - 30);
  await page.mouse.up();
  await expect(page.getByTestId("toast")).toHaveCount(0);
});

test("a toast slides in and out, and never pops", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  /** Where its lower edge is in each frame, until it is gone or has stood still for a while. */
  const frames = (selector: string) =>
    page.evaluate(
      (selector) =>
        new Promise<number[]>((resolve) => {
          const seen: number[] = [];
          const started = performance.now();
          const look = () => {
            const toast = document.querySelector(selector);
            if (toast) seen.push(Math.round(toast.getBoundingClientRect().bottom));
            if (performance.now() - started > 700) resolve(seen);
            else requestAnimationFrame(look);
          };
          look();
        }),
      selector,
    );
  const coming = frames(".ui-toast");
  await press(page, "Success");
  const down = await coming;
  expect(down[0]).toBeLessThanOrEqual(0);
  expect(new Set(down).size).toBeGreaterThan(5);
  const rest = down.at(-1) ?? 0;
  expect(rest).toBeGreaterThan(40);

  // What leaves is a picture: the toast itself is gone at once, also for a screen reader.
  const going = frames(".ui-toast-leaving");
  await page.evaluate(() => {
    const toast = document.querySelector<HTMLElement>(".ui-toast");
    toast?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  });
  const up = await going;
  await expect(page.getByTestId("toast")).toHaveCount(0);
  expect(new Set(up).size).toBeGreaterThan(5);
  expect(up.at(-1)).toBeLessThan(rest / 2);
  await expect(page.locator(".ui-toast-leaving")).toHaveCount(0);
});

test("the switch works with the keyboard", async ({ page }) => {
  const toggle = page.getByTestId("switch");
  await toggle.focus();
  await page.keyboard.press("Space");
  await expect(toggle).toHaveAttribute("aria-checked", "false");
});

test("larger text stays inside", async ({ page }, { project }) => {
  await page.evaluate(() => {
    document.documentElement.style.fontSize = "28px";
  });
  const about = await page.getByTestId("about").evaluate((area) => area.scrollHeight - area.clientHeight);
  expect(about).toBeLessThanOrEqual(1);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(page.viewportSize()?.width);
  await shot(page, "large-text", project.name, true);
});
