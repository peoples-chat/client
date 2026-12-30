// SPDX-License-Identifier: AGPL-3.0-only
// The wall on a profile, which waits for its back end (docs/wall-plan.md): nowhere in the app as it is, and all of it with the
// fake's, at /?wall.
import { expect, type Page, test, type TestInfo } from "@playwright/test";
import { toSettings } from "./shell/toSettings";

test.use({ locale: "en-GB" });

const shot = (page: Page, name: string, { project }: TestInfo) =>
  page.screenshot({ path: `evidence/wall/${name}-${project.name}.png`, animations: "disabled" });

async function openChat(page: Page, name: string) {
  await page.getByRole("button", { name: new RegExp(`^${name}`) }).first().click();
  await expect(page.getByTestId("chat-title")).toHaveText(name);
}
async function openDetails(page: Page, name: string) {
  await openChat(page, name);
  await page.getByTestId("open-details").click();
  await expect(page.getByTestId("chat-details")).toBeVisible();
}
async function openOwnProfile(page: Page, info: TestInfo) {
  await toSettings(page, info.project.name.startsWith("desktop"));
  await page.getByTestId("settings-profile").click();
  await expect(page.getByTestId("own-profile")).toBeVisible();
}
/** From wherever the settings or a chat's details led, back to the chats, without loading the page again. */
async function toChats(page: Page, info: TestInfo) {
  if (info.project.name.startsWith("desktop")) await page.getByTestId("rail-chats").click();
  else while (!(await page.getByTestId("chats").isVisible())) await page.locator('[data-testid$="back"]:visible').first().click();
}
async function fits(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(page.viewportSize()?.width);
}
/** How much of a thing is drawn. */
const drawn = (page: Page, at = 0) =>
  page.locator(".wall-thing canvas").nth(at).evaluate((canvas: HTMLCanvasElement) => {
    const { data } = canvas.getContext("2d")?.getImageData(0, 0, canvas.width, canvas.height) ?? { data: [] };
    let solid = 0;
    for (let i = 3; i < data.length; i += 4) if ((data[i] ?? 0) > 200) solid++;
    return solid / (canvas.width * canvas.height);
  });

test("off: there is no wall anywhere, and none of it is loaded", async ({ page }, info) => {
  const loaded: string[] = [];
  page.on("request", (request) => loaded.push(request.url()));
  await page.goto("/?previews");
  await openDetails(page, "Ana");
  await expect(page.getByTestId("somebodys-wall")).toHaveCount(0);
  await page.goto("/");
  await openOwnProfile(page, info);
  await expect(page.getByTestId("own-wall")).toHaveCount(0);
  expect(loaded.filter((url) => /wall\/(Own|Somebodys|ChatThing|renderer|meshes)|objects\/wall|styles\/wall/.test(url))).toEqual([]);
});

test("turning Profile wall (experimental) on in Developer tools shows the wall, and off hides it", async ({ page }, info) => {
  await page.goto("/");
  await toSettings(page, info.project.name.startsWith("desktop"));
  await page.getByTestId("settings-advanced").click();
  await page.getByTestId("settings-developer").click();
  const toggle = page.getByTestId("wall-experimental");
  await expect(toggle).not.toBeChecked();
  await toggle.click();
  await expect(toggle).toBeChecked();
  // The core keeps the choice for the device, and the web view nothing of it.
  expect(await page.evaluate(() => window.fake.calls("setDeviceSettings"))).toEqual([[{ wallEnabled: true }]]);
  expect(await page.evaluate(() => localStorage.getItem("wall.enabled"))).toBeNull();

  await toChats(page, info);
  await openDetails(page, "Ana");
  await expect(page.getByTestId("somebodys-wall")).toBeVisible();

  await toChats(page, info);
  await toSettings(page, info.project.name.startsWith("desktop"));
  await page.getByTestId("settings-advanced").click();
  await page.getByTestId("settings-developer").click();
  await page.getByTestId("wall-experimental").click();
  await expect(page.getByTestId("wall-experimental")).not.toBeChecked();

  await toChats(page, info);
  await openDetails(page, "Ana");
  await expect(page.getByTestId("somebodys-wall")).toHaveCount(0);
});

test("somebody's wall hangs on their details, and a press brings a thing closer", async ({ page }, info) => {
  await page.goto("/?wall");
  await openDetails(page, "Ana");
  const wall = page.getByTestId("somebodys-wall");
  await expect(wall.getByTestId("wall-piece")).toHaveCount(5);
  await expect.poll(() => drawn(page)).toBeGreaterThan(0.4);
  await fits(page);
  await wall.scrollIntoViewIfNeeded();
  await shot(page, "somebodys", info);

  await wall.getByTestId("wall-piece").nth(1).click();
  const near = page.getByTestId("wall-near");
  await expect(near.getByRole("heading")).toHaveText("A Trip to the Moon");
  await expect(near.getByTestId("wall-go")).toHaveText("Look it up on IMDb");
  await page.waitForTimeout(700);
  await shot(page, "closer", info);
  await near.getByTestId("wall-glue-too").click();
  await expect(near.getByTestId("wall-glue-too")).toHaveText("On your wall");
  await page.keyboard.press("Escape");
  await expect(near).toHaveCount(0);
  await expect(page.getByTestId("chat-details")).toBeVisible();

  const mine = page.getByTestId("wall-sees-mine");
  await expect(mine).toBeChecked();
  await mine.click();
  await expect(mine).not.toBeChecked();
});

test("one glues something on with a link, peels it off and glues it back", async ({ page }, info) => {
  await page.goto("/?wall");
  await openOwnProfile(page, info);
  await page.getByTestId("wall-add").click();
  await page.getByTestId("wall-link").fill("https://boardgamegeek.com/boardgame/188/go");
  await expect(page.getByTestId("wall-title")).toHaveValue("Go");
  await page.getByTestId("wall-by").fill("Nobody knows");
  await page.getByTestId("wall-why").fill("Sundays with my grandmother");
  await shot(page, "glue", info);
  await page.getByTestId("wall-glue-on").click();
  const wall = page.getByTestId("own-wall");
  await expect(wall.getByTestId("wall-piece")).toHaveCount(1);
  await page.waitForTimeout(800);
  await wall.scrollIntoViewIfNeeded();
  await shot(page, "own", info);
  await fits(page);

  await wall.getByTestId("wall-piece").click();
  await page.getByTestId("wall-peel").click();
  await expect(wall.getByTestId("wall-piece")).toHaveCount(0);
  await page.getByTestId("wall-drawer").click();
  await page.getByTestId("wall-glue-back").click();
  await expect(wall.getByTestId("wall-piece")).toHaveCount(1);
  await expect(page.getByTestId("wall-drawer")).toHaveCount(0);
});

test("a link in a chat becomes the thing itself, and only when previews are on", async ({ page }, info) => {
  const open = async (search: string) => {
    await page.goto(`/tests/browser/previews/index.html?set=things${search}`);
    await page.getByTestId("open-chat").click();
    await expect(page.getByText("This one next?")).toBeVisible();
  };
  const things = page.getByTestId("chat-thing");
  for (const search of ["&previews", "&wall"]) {
    await open(search);
    await page.waitForTimeout(500);
    await expect(things, search).toHaveCount(0);
  }
  await open("&wall&previews");
  await expect(things).toHaveCount(2);
  await expect(things.first()).toContainText("Lewis Carroll");
  await page.waitForTimeout(700);
  await shot(page, "chat", info);
  await fits(page);
  await things.first().getByTestId("chat-thing-look").click();
  await expect(page.getByTestId("wall-near")).toContainText("Read on Project Gutenberg");
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("wall-near")).toHaveCount(0);
});
