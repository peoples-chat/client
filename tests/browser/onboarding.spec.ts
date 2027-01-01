// SPDX-License-Identifier: AGPL-3.0-only
import { expect, type Page, test, type TestInfo } from "@playwright/test";
import { pastBringPeople } from "./signUp";

const address = (search = "") => `/tests/browser/onboarding/index.html${search}`;
const isDesktop = ({ project }: TestInfo) => project.name.startsWith("desktop");
const shot = (page: Page, name: string, { project }: TestInfo) =>
  page.screenshot({ path: `evidence/214/${name}-${project.name}.png` });

async function fits(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(page.viewportSize()?.width);
  expect(await page.evaluate(() => document.documentElement.scrollHeight)).toBe(page.viewportSize()?.height);
}

/** The form as it opens, with the name empty, and then with `name` typed in. */
async function openForm(page: Page, search = "", name = "Emil Dahl") {
  await page.goto(address(search));
  await page.getByTestId("create-account").click();
  await expect(page.getByTestId("continue")).toBeVisible();
  await expect(page.getByTestId("name")).toHaveValue("");
  if (name) await page.getByTestId("name").fill(name);
}

/** A picture with a different colour in each quarter, so one sees which part was kept. */
async function picture(page: Page, width: number, height: number) {
  const data = await page.evaluate(
    ([w, h]) => {
      const canvas = document.createElement("canvas");
      canvas.width = w;
      canvas.height = h;
      const context = canvas.getContext("2d") as CanvasRenderingContext2D;
      for (const [index, colour] of ["#d4a53a", "#1f5f6e", "#7a4470", "#3a6647"].entries()) {
        context.fillStyle = colour;
        context.fillRect((index * w) / 4, 0, w / 4, h);
      }
      return canvas.toDataURL("image/png").split(",")[1] ?? "";
    },
    [width, height] as const,
  );
  return { name: "photo.png", mimeType: "image/png", buffer: Buffer.from(data, "base64") };
}

/** The colour in the middle of the avatar's picture, and its size. */
const avatar = (page: Page) =>
  page.locator(".ui-avatar img").evaluate(async (element) => {
    const image = element as HTMLImageElement;
    await image.decode();
    const canvas = document.createElement("canvas");
    canvas.width = image.naturalWidth;
    canvas.height = image.naturalHeight;
    const context = canvas.getContext("2d") as CanvasRenderingContext2D;
    context.drawImage(image, 0, 0);
    const [red = 0, green = 0, blue = 0] = context.getImageData(canvas.width / 2, canvas.height / 2, 1, 1).data;
    return { type: image.src.slice(5, 15), size: [canvas.width, canvas.height], colour: [red, green, blue] };
  });

test.beforeEach(async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
});

test("welcome", async ({ page }, testInfo) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });
  await page.goto(address());
  await expect(page.getByRole("heading", { name: "peoples.chat" })).toBeVisible();
  await fits(page);
  await shot(page, "welcome", testInfo);

  // With the keyboard.
  await page.keyboard.press("Tab");
  await expect(page.getByTestId("create-account")).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(page.getByTestId("sign-in")).toBeFocused();
  for (const id of ["create-account", "sign-in"]) {
    expect((await page.getByTestId(id).boundingBox())?.height).toBeGreaterThanOrEqual(52);
  }
  expect(errors).toEqual([]);
});

test("welcome with terms, and when another profile is added", async ({ page }, testInfo) => {
  await page.goto(address("?terms"));
  await expect(page.getByTestId("terms")).toBeVisible();
  await fits(page);
  await shot(page, "welcome-terms", testInfo);
  await page.getByTestId("agree").click();
  await expect(page.getByTestId("create-account")).toBeFocused();
  // The core keeps that it was agreed to, and the web view nothing. A device that agreed with 0.1.16 has it in the web
  // view's storage, which the core takes over: it is not asked again.
  expect(await page.evaluate(() => localStorage.getItem("welcome.hasAcceptedTerms"))).toBeNull();
  await page.addInitScript(() => localStorage.setItem("welcome.hasAcceptedTerms", "true"));
  await page.reload();
  await expect(page.getByTestId("create-account")).toBeVisible();
  await expect(page.getByTestId("terms")).toHaveCount(0);
  expect(await page.evaluate(() => localStorage.getItem("welcome.hasAcceptedTerms"))).toBeNull();
  await page.goto(address("?adding"));
  await expect(page.getByTestId("onboarding-back")).toBeVisible();
  await fits(page);
  await shot(page, "welcome-adding", testInfo);
});

test("the form: photo, name, the stamps and the way on (#975)", async ({ page }, testInfo) => {
  const evidence = (name: string) =>
    page.screenshot({ path: `evidence/975/${name}-${testInfo.project.name}.png`, animations: "disabled" });
  await openForm(page, "", "");
  await expect(page.getByTestId("continue")).toBeDisabled();
  await fits(page);
  await evidence("create-profile-empty");

  const form = page.getByTestId("create-profile");
  await expect(form.getByRole("textbox")).toHaveCount(1);
  await expect(page.getByTestId("about")).toHaveCount(0);
  await expect(page.getByTestId("learn-more")).toHaveCount(0);
  await expect(form).not.toContainText("public");
  await expect(form.getByRole("heading", { name: "Pick your stamp" })).toBeVisible();

  await page.getByTestId("name").fill("Emil Dahl");
  await expect(page.getByTestId("continue")).toBeEnabled();
  await fits(page);
  await evidence("create-profile");

  // In order: photo, name, stamps, the way on.
  const order = await page.evaluate(() =>
    ["photo", "name", "stamp-picker", "continue"].map((id) => document.querySelector(`[data-testid="${id}"]`)?.getBoundingClientRect().top ?? 0),
  );
  expect(order).toEqual([...order].sort((a, b) => a - b));
  // On a computer the same form sits in the centred card; on a phone it fills the width.
  const card = await page.locator(".onboarding-panel").boundingBox();
  const width = page.viewportSize()?.width ?? 0;
  if (isDesktop(testInfo)) {
    expect(card?.width).toBeLessThan(width / 2);
    expect(Math.abs((card?.x ?? 0) * 2 + (card?.width ?? 0) - width)).toBeLessThan(2);
  } else {
    expect(card?.width).toBe(width);
  }
});

test("the form, its order with the keyboard, and what is empty", async ({ page }, testInfo) => {
  await openForm(page);
  await fits(page);
  await shot(page, "profile", testInfo);

  await page.getByTestId("onboarding-back").focus();
  const inks = ["leaf", "hello", "plum", "ember"].map((ink) => `ink-${ink}`);
  const patterns = ["moons", "seeds", "burst", "weave", "gems", "ripple", "dots", "comb"].map((pattern) => `stamp-${pattern}`);
  for (const id of ["photo", "name", ...patterns, ...inks, "continue"]) {
    await page.keyboard.press("Tab");
    await expect(page.getByTestId(id)).toBeFocused();
  }
  await page.getByTestId("name").fill("");
  await expect(page.getByTestId("continue")).toBeDisabled();
  await shot(page, "profile-empty", testInfo);

  // A long name stays in its field, and a low window scrolls to the last card.
  await page.getByTestId("name").fill("Christina Alexandra Wilhelmina Frederikke Østergaard-Kjærsgaard");
  await fits(page);
  await shot(page, "profile-long", testInfo);
  await page.setViewportSize({ width: page.viewportSize()?.width ?? 0, height: 480 });
  await fits(page);
  await page.getByTestId("ink-ember").scrollIntoViewIfNeeded();
  await expect(page.getByTestId("ink-ember")).toBeInViewport();
  await expect(page.getByTestId("continue")).toBeInViewport();
  await shot(page, "profile-low", testInfo);
});

test("creating the account", async ({ page }, testInfo) => {
  await openForm(page, "?hold=accountSetupReadiness", "");
  await page.getByTestId("name").press("Enter");
  await expect(page.getByTestId("continue")).toBeDisabled();
  await page.getByTestId("name").fill("Emil Dahl");
  // Return in the one field is Continue.
  await page.getByTestId("name").press("Enter");
  await expect(page.getByTestId("continue")).toHaveAttribute("aria-busy", "true");
  await expect(page.getByRole("status")).toHaveText("Finishing setup…");
  await expect(page.getByTestId("onboarding-back")).toBeDisabled();
  await fits(page);
  await shot(page, "profile-creating", testInfo);

  await page.evaluate(() => localStorage.clear());
  await openForm(page);
  await page.getByTestId("continue").click();
  await pastBringPeople(page);
  await expect(page.getByTestId("shell")).toBeVisible();
});

test("failures, starting over, and a draft over a restart", async ({ page }, testInfo) => {
  await openForm(page, "?fail=createIdentity");
  await page.getByTestId("name").fill("Emil Dahl");
  await page.getByTestId("continue").click();
  await expect(page.getByTestId("sign-up-failure")).toContainText("Couldn’t create your profile. Please try again.");
  await expect(page.getByTestId("confirm")).toBeFocused();
  await fits(page);
  await shot(page, "failed", testInfo);
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("sign-up-failure")).toBeHidden();

  await page.getByTestId("sign-up-more").click();
  await page.getByRole("menuitem", { name: "Start over" }).click();
  await expect(page.getByTestId("cancel")).toBeFocused();
  await shot(page, "start-over", testInfo);
  await page.getByTestId("cancel").click();

  // It comes back by itself.
  await page.goto(address());
  await expect(page.getByTestId("name")).toHaveValue("Emil Dahl");
  await page.getByTestId("continue").click();
  await pastBringPeople(page);
  await expect(page.getByTestId("shell")).toBeVisible();

  await page.evaluate(() => localStorage.setItem("fake.signUpJournal", "broken"));
  await page.goto(address());
  await expect(page.getByTestId("restoration-failed")).toBeVisible();
  await fits(page);
  await shot(page, "restoration-failed", testInfo);
  await page.getByTestId("discard-draft").click();
  await shot(page, "discard", testInfo);
  await page.getByTestId("confirm").click();
  await expect(page.getByTestId("create-account")).toBeVisible();
});

test("a photo is cropped to a small square JPEG", async ({ page }, testInfo) => {
  await openForm(page, "?fail=uploadProfileImage");
  const input = page.getByTestId("photo-file");
  await input.setInputFiles(await picture(page, 3000, 1000));
  const image = page.getByTestId("crop-image");
  await expect(image).toBeVisible();
  // At most 2048 pixels are worked on.
  await expect.poll(() => image.evaluate((element) => (element as HTMLImageElement).naturalWidth)).toBe(2048);
  await expect(page.getByTestId("crop-done")).toBeFocused();
  await fits(page);
  await shot(page, "crop", testInfo);

  // To the right, so the left end shows.
  const box = await page.getByTestId("crop-canvas").boundingBox();
  if (!box) throw new Error("no canvas");
  const middle = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  await page.mouse.move(middle.x, middle.y);
  await page.mouse.down();
  await page.mouse.move(middle.x + 900, middle.y, { steps: 5 });
  await page.mouse.up();
  await page.getByTestId("crop-zoom").fill("2");
  await shot(page, "crop-zoomed", testInfo);
  await page.getByTestId("crop-done").click();
  await expect(page.getByTestId("crop")).toBeHidden();
  const kept = await avatar(page);
  expect(kept.type).toBe("image/jpeg");
  expect(kept.size).toEqual([1024, 1024]);
  // Honey, the first quarter.
  for (const [index, value] of [0xd4, 0xa5, 0x3a].entries()) expect(Math.abs((kept.colour[index] ?? 0) - value)).toBeLessThan(8);
  await expect(page.getByTestId("photo")).toBeFocused();
  await shot(page, "profile-photo", testInfo);

  await page.getByTestId("photo").click();
  await expect(page.getByRole("menuitem")).toHaveText(["Choose a photo", "Remove photo"]);
  await shot(page, "photo-menu", testInfo);
  await page.keyboard.press("Escape");

  await page.getByTestId("continue").click();
  await expect(page.getByTestId("sign-up-failure")).toContainText("Couldn’t upload your photo.");
  await shot(page, "photo-upload-failed", testInfo);
  await page.getByTestId("confirm").click();
  await pastBringPeople(page);
  await expect(page.getByTestId("shell")).toBeVisible();
});

test("a photo is taken with the camera on a phone, and chosen as a file on a computer (#1012)", async ({ page }, testInfo) => {
  const phone = !isDesktop(testInfo);
  if (phone) {
    await page.addInitScript(() => {
      const match = window.matchMedia.bind(window);
      window.matchMedia = (query) => match(query.includes("pointer: coarse") ? "all" : query);
    });
  }
  await openForm(page);
  let chooser = page.waitForEvent("filechooser");
  await page.getByTestId("photo").click();
  if (phone) {
    await expect(page.getByRole("menuitem")).toHaveText(["Take photo", "Choose a photo"]);
    await page.screenshot({ path: `evidence/1012/create-profile-menu-${testInfo.project.name}.png`, animations: "disabled" });
    await page.getByRole("menuitem", { name: "Take photo" }).click();
  } else {
    await expect(page.getByRole("menu")).toHaveCount(0);
  }
  let opened = await chooser;
  expect(await opened.element().getAttribute("capture")).toBe(phone ? "user" : null);
  await opened.setFiles(await picture(page, 600, 400));
  await page.getByTestId("crop-done").click();
  await expect(page.locator(".ui-avatar img")).toHaveAttribute("src", /^data:image\/jpeg/);
  await page.getByTestId("photo").click();
  await expect(page.getByRole("menuitem")).toHaveText(phone ? ["Take photo", "Choose a photo", "Remove photo"] : ["Choose a photo", "Remove photo"]);
  await page.screenshot({ path: `evidence/1012/create-profile-photo-${testInfo.project.name}.png`, animations: "disabled" });
  chooser = page.waitForEvent("filechooser");
  await page.getByRole("menuitem", { name: "Choose a photo" }).click();
  opened = await chooser;
  expect(await opened.element().getAttribute("capture")).toBeNull();
});

test("a transparent picture is put on white", async ({ page }) => {
  await openForm(page);
  const data = await page.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = 20;
    canvas.height = 60;
    return canvas.toDataURL("image/png").split(",")[1] ?? "";
  });
  await page
    .getByTestId("photo-file")
    .setInputFiles({ name: "clear.png", mimeType: "image/png", buffer: Buffer.from(data, "base64") });
  await page.getByTestId("crop-done").click();
  await expect(page.getByTestId("crop")).toBeHidden();
  const kept = await avatar(page);
  expect(kept.colour).toEqual([255, 255, 255]);
});

test("files that are no photo", async ({ page }, testInfo) => {
  await openForm(page);
  const input = page.getByTestId("photo-file");
  for (const [mimeType, text] of [
    ["image/png", "no picture"],
    ["image/svg+xml", "<svg xmlns='http://www.w3.org/2000/svg' width='9' height='9'/>"],
  ] as const) {
    await input.setInputFiles({ name: "file", mimeType, buffer: Buffer.from(text) });
    await expect(page.getByTestId("photo-failure")).toContainText("We couldn’t read this image. Choose another image.");
    await shot(page, "photo-unsupported", testInfo);
    await page.getByTestId("cancel").click();
  }
  await input.setInputFiles({ name: "big.jpg", mimeType: "image/jpeg", buffer: Buffer.alloc(25 * 1024 * 1024 + 1) });
  await expect(page.getByTestId("photo-failure")).toContainText("This image is too large.");
  const chooser = page.waitForEvent("filechooser");
  await page.getByTestId("confirm").click();
  await chooser;
});

test("the crop fits a low window", async ({ page }, testInfo) => {
  await page.setViewportSize({ width: page.viewportSize()?.width ?? 0, height: 480 });
  await openForm(page);
  await page.getByTestId("photo-file").setInputFiles(await picture(page, 600, 900));
  await expect(page.getByTestId("crop-done")).toBeInViewport();
  expect((await page.getByTestId("crop-canvas").boundingBox())?.width).toBe(200);
  await fits(page);
  await shot(page, "crop-low", testInfo);
  // Turned around, it keeps its square.
  await page.setViewportSize({ width: isDesktop(testInfo) ? 1280 : 390, height: 800 });
  await expect.poll(async () => (await page.getByTestId("crop-canvas").boundingBox())?.width).toBe(300);
});
