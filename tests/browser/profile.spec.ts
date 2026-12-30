// SPDX-License-Identifier: AGPL-3.0-only
import { expect, type Page, test, type TestInfo } from "@playwright/test";
import { fakePeople } from "../../src/backend/fake/fixtures";
import { toSettings } from "./shell/toSettings";

const isDesktop = ({ project }: TestInfo) => project.name.startsWith("desktop");
const shot = (page: Page, name: string, { project }: TestInfo) =>
  page.screenshot({ path: `evidence/242/${name}-${project.name}.png`, animations: "disabled" });
const link = `https://on.peoples.chat/${fakePeople[0]?.npub}`;

/** Nothing sticks out of the screen, or of the sheet that is open. */
async function fits(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(page.viewportSize()?.width);
  expect(await page.evaluate(() => document.documentElement.scrollHeight)).toBe(page.viewportSize()?.height);
  expect(
    await page.evaluate(() =>
      [...document.querySelectorAll(".ui-modal-body, .settings-pane")].every((box) => box.scrollWidth <= box.clientWidth),
    ),
  ).toBe(true);
}

const goto = (page: Page, query = "") => page.goto(`/tests/browser/profile/index.html?${query}`);

async function openPerson(page: Page, query = "", person = "1") {
  await goto(page, `person=${person}&${query}`);
  await expect(page.getByTestId("profile-sheet")).toBeVisible();
}

async function openSettings(page: Page, testInfo: TestInfo, query = "") {
  await goto(page, query);
  await toSettings(page, isDesktop(testInfo));
}

async function openOwn(page: Page, testInfo: TestInfo, query = "") {
  await openSettings(page, testInfo, query);
  await page.getByTestId("settings-profile").click();
  await expect(page.getByTestId("page-profile")).toBeVisible();
}

test.beforeEach(async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.clock.setFixedTime(new Date(2026, 10, 18, 14, 8));
});

test("somebody's profile", async ({ page }, testInfo) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await openPerson(page);
  // The checked address, without a Verified mark (5.1.v, #1059).
  await expect(page.getByTestId("profile-address")).toBeVisible();
  await expect(page.locator(".profile-verified")).toHaveCount(0);
  await expect(page.getByTestId("follow")).toBeEnabled();
  await fits(page);
  await shot(page, "person", testInfo);
  for (const id of ["nickname", "groups", "add-to-group", "follow", "profile-message"]) {
    expect((await page.getByTestId(id).boundingBox())?.height).toBeGreaterThanOrEqual(44);
  }
  await openPerson(page, "long&unverified");
  await expect(page.getByTestId("follow")).toBeEnabled();
  await fits(page);
  await shot(page, "person-long", testInfo);
  await openPerson(page, "empty");
  await expect(page.getByTestId("groups")).toContainText("None");
  await fits(page);
  await shot(page, "person-empty", testInfo);
  expect(errors).toEqual([]);
});

test("somebody's profile while it loads, when it fails, and one that cannot be read", async ({ page }, testInfo) => {
  await openPerson(page, "hold=personProfile");
  await expect(page.getByTestId("profile-sheet").getByTestId("loading-state")).toBeVisible();
  await shot(page, "person-loading", testInfo);
  await openPerson(page, "fail=personProfile:StorageBusy");
  await expect(page.getByTestId("profile-sheet").getByTestId("error-state")).toBeVisible();
  await shot(page, "person-failed", testInfo);
  await openPerson(page, "", "nobody");
  await expect(page.getByText("Couldn't read this profile code.")).toBeVisible();
  await fits(page);
  await shot(page, "person-unreadable", testInfo);
  await openPerson(page, "fail=groupsWithPerson:StorageBusy&fail=isFollowing:StorageBusy");
  await expect(page.getByText("Couldn't load follow status. Retry.")).toBeVisible();
  await fits(page);
  await shot(page, "person-rows-failed", testInfo);
});

test("a nickname, with the keyboard", async ({ page }, testInfo) => {
  await openPerson(page);
  await page.getByTestId("nickname").focus();
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("nickname-field")).toBeFocused();
  await page.keyboard.type("Mor");
  await fits(page);
  await shot(page, "nickname-set", testInfo);
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("profile-name")).toHaveText("Mor");
  await expect(page.getByText("Name from profile: Astrid Holm")).toBeVisible();
  await expect(page.getByTestId("nickname")).toBeFocused();
  await shot(page, "nickname-shown", testInfo);
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("nickname-remove")).toBeVisible();
  await shot(page, "nickname-edit", testInfo);
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("profile-sheet")).toBeVisible();
  // It is shown in the list. That it is kept over a restart is the core's (core/crates/domain/src/chats/people/
  // nicknames.rs): a page that is loaded again has a new fake.
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("chats").getByText("Mor", { exact: true })).toBeVisible();
  await shot(page, "nickname-in-list", testInfo);
});

test("the focus goes through a profile from the top", async ({ page }) => {
  await openPerson(page, "pictures");
  await expect(page.getByTestId("follow")).toBeEnabled();
  // The person has a chat of two: its notifications come first.
  await expect(page.getByTestId("chat-notifications")).toBeVisible();
  await page.getByTestId("view-photo").focus();
  await page.keyboard.press("Tab");
  await expect(page.getByRole("button", { name: "Copy code" })).toBeFocused();
  for (const id of ["profile-message", "chat-notifications", "nickname", "groups", "add-to-group", "follow"]) {
    await page.keyboard.press("Tab");
    await expect(page.getByTestId(id)).toBeFocused();
  }
});

test("clicking another person's avatar maximizes it as a circle fitting the screen, without zooming", async ({
  page,
}, testInfo) => {
  await openPerson(page, "pictures");
  await page.getByTestId("view-photo").click();
  const picture = page.getByTestId("photo-viewer-picture");
  await expect(picture).toBeVisible();
  await expect(page.getByTestId("photo-viewer-zoom")).toHaveCount(0);
  const box = await picture.boundingBox();
  const viewport = page.viewportSize();
  if (!box || !viewport) throw new Error("no box");
  expect(Math.abs(box.width - box.height)).toBeLessThan(2);
  expect(box.width).toBeGreaterThanOrEqual(Math.min(viewport.width, viewport.height - 80) - 2);
  await fits(page);
  await shot(page, "photo", testInfo);
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("photo-viewer")).toHaveCount(0);
  await expect(page.getByTestId("view-photo")).toBeFocused();
});

test("groups in common, and adding to one", async ({ page }, testInfo) => {
  await openPerson(page);
  await page.getByTestId("groups").click();
  await expect(page.getByTestId("groups-sheet")).toBeVisible();
  await fits(page);
  await shot(page, "groups", testInfo);
  // Somebody who is in no group yet.
  await openPerson(page, "", "4");
  await page.getByTestId("add-to-group").click();
  await expect(page.getByTestId("add-to-group-sheet").getByText("4 members").first()).toBeVisible();
  await fits(page);
  await shot(page, "add-to-group", testInfo);
  await openPerson(page, "empty");
  await page.getByTestId("add-to-group").click();
  await expect(page.getByText("No available groups")).toBeVisible();
  await shot(page, "add-to-group-none", testInfo);
});

test("the chat's title opens the chat's details, not the profile, on a chat with one person", async ({ page }, testInfo) => {
  await goto(page);
  await page.getByTestId("chats").getByText("Ana", { exact: true }).click();
  await page.getByTestId("open-details").click();
  await expect(page.getByTestId("chat-details").getByTestId("profile-name")).toBeVisible();
  await expect(page.getByTestId("profile-sheet")).toHaveCount(0);
  await page.getByTestId(isDesktop(testInfo) ? "details-close" : "details-back").click();
  await expect(page.getByTestId("chat-details")).toHaveCount(0);
  await fits(page);
  await shot(page, "chat-title", testInfo);
});

/** #1052: the profile edited in place (5.1.t). */
const shot1052 = (page: Page, name: string, { project }: TestInfo) =>
  page.screenshot({ path: `evidence/1052/${name}-${project.name}.png`, animations: "disabled" });

test("the own profile", async ({ page }, testInfo) => {
  await openOwn(page, testInfo);
  await expect(page.getByTestId("edit-name")).toHaveValue("Emil Dahl");
  // Edited where it is shown: no Edit button, and no Save until something changed.
  await expect(page.getByTestId("edit-profile")).toHaveCount(0);
  await expect(page.getByTestId("save-profile")).toHaveCount(0);
  await fits(page);
  await shot(page, "own", testInfo);
  await shot1052(page, "profile", testInfo);
  await page.getByTestId("edit-about").fill("Aarhus. Usually reachable by radio, never on Sundays.");
  await expect(page.getByTestId("save-profile")).toBeVisible();
  await page.getByTestId("save-profile").scrollIntoViewIfNeeded();
  await fits(page);
  await shot(page, "own-edited", testInfo);
  await shot1052(page, "profile-changed", testInfo);
  await page.getByTestId("edit-address").fill("emil");
  await page.getByTestId("edit-about").focus();
  await expect(page.getByText("Enter an address like name@example.com.")).toBeVisible();
  await shot(page, "own-invalid", testInfo);
  await page.getByTestId("edit-address").fill("emil@example.com");
  await page.getByTestId("edit-name").fill("Emil D.");
  await page.getByTestId("save-profile").click();
  await expect(page.getByTestId("save-profile")).toHaveCount(0);
  await expect(page.getByTestId("edit-name")).toHaveValue("Emil D.");
  await expect(page.getByTestId("own-profile")).toBeFocused();
  await shot1052(page, "profile-saved", testInfo);

  await openOwn(page, testInfo, "long");
  await expect(page.getByTestId("edit-about")).toHaveValue(/astronomer/);
  await fits(page);
  await shot(page, "own-long", testInfo);
  await openOwn(page, testInfo, "empty");
  await expect(page.getByTestId("edit-about")).toHaveValue("");
  await shot(page, "own-empty", testInfo);
});

test("the own profile while it loads, and when it fails", async ({ page }, testInfo) => {
  await openOwn(page, testInfo, "hold=personProfile");
  await expect(page.getByTestId("page-profile").getByTestId("loading-state")).toBeVisible();
  await shot(page, "own-loading", testInfo);
  await openOwn(page, testInfo, "fail=personProfile:StorageBusy");
  await expect(page.getByText("Couldn’t load your profile")).toBeVisible();
  await shot(page, "own-failed", testInfo);
  await openOwn(page, testInfo, "hold=publishUserProfile");
  await page.getByTestId("edit-name").fill("Emil D.");
  await page.getByTestId("save-profile").click();
  await expect(page.getByTestId("save-profile")).toHaveAttribute("aria-busy", "true");
  await shot(page, "own-publishing", testInfo);
  await openOwn(page, testInfo, "fail=publishUserProfile:StorageBusy");
  await page.getByTestId("edit-name").fill("Emil D.");
  await page.getByTestId("save-profile").click();
  await expect(page.getByTestId("save-failure")).toBeVisible();
  await fits(page);
  await shot(page, "own-save-failed", testInfo);
});

/** A picture of the browser's own drawing, as a file to choose. */
async function aPhoto(page: Page) {
  const data = await page.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = 600;
    canvas.height = 400;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("no canvas");
    context.fillStyle = "#7a9c86";
    context.fillRect(0, 0, 600, 400);
    context.fillStyle = "#d4a53a";
    context.beginPath();
    context.arc(300, 200, 120, 0, 2 * Math.PI);
    context.fill();
    return canvas.toDataURL("image/png").split(",")[1] ?? "";
  });
  return { name: "photo.png", mimeType: "image/png", buffer: Buffer.from(data, "base64") };
}

test("the own photo: what is asked, cropped and uploaded", async ({ page }, testInfo) => {
  await openOwn(page, testInfo, "pictures&hold=uploadProfileImage");
  // A changed form takes the photo in, to be saved with the rest.
  await page.getByTestId("edit-name").fill("Emil D.");
  await page.getByTestId("photo").click();
  await expect(page.getByRole("menu")).toBeVisible();
  await shot(page, "photo-menu", testInfo);
  await page.getByRole("menuitem", { name: "Choose a photo" }).click();
  await expect(page.getByTestId("public-photo")).toBeVisible();
  await shot(page, "photo-public", testInfo);
  const chooser = page.waitForEvent("filechooser");
  await page.getByTestId("confirm").click();
  await (await chooser).setFiles(await aPhoto(page));
  await expect(page.getByTestId("crop-image")).toBeVisible();
  await page.getByTestId("crop-canvas").focus();
  await page.keyboard.press("+");
  await fits(page);
  await shot(page, "photo-crop", testInfo);
  await page.getByTestId("crop-done").click();
  await expect(page.getByText("Uploading photo…")).toBeAttached();
  await expect(page.getByTestId("save-profile")).toBeDisabled();
  await shot(page, "photo-uploading", testInfo);

  await openOwn(page, testInfo, "fail=uploadProfileImage:StorageBusy");
  await page.getByTestId("photo-file").setInputFiles(await aPhoto(page));
  await page.getByTestId("crop-done").click();
  await expect(page.getByTestId("upload-failure")).toBeVisible();
  await shot(page, "photo-upload-failed", testInfo);
});

test("clicking the own avatar opens the crop editor with the uncropped photo so the zoom can be changed back", async ({
  page,
}, testInfo) => {
  await openOwn(page, testInfo);
  await page.getByTestId("photo-file").setInputFiles(await aPhoto(page));
  await page.getByTestId("crop-zoom").fill("3");
  await page.getByTestId("crop-done").click();
  await expect(page.getByTestId("crop")).toHaveCount(0);
  await expect(page.getByTestId("photo-edit")).toBeEnabled();
  await page.getByTestId("photo-edit").click();
  await expect(page.getByTestId("crop")).toBeVisible();
  await expect(page.getByTestId("crop-zoom")).toHaveValue("3");
  await page.getByTestId("crop-zoom").fill("1");
  await expect(page.getByTestId("crop-zoom")).toHaveValue("1");
  await page.getByTestId("crop-done").click();
  await expect(page.getByTestId("crop")).toHaveCount(0);
});

test("the own photo is changed on the unchanged form: taken on a phone, chosen on a computer, and removed (#1012)", async ({
  page,
}, testInfo) => {
  const phone = !isDesktop(testInfo);
  const evidence = (name: string) =>
    page.screenshot({ path: `evidence/1012/${name}-${testInfo.project.name}.png`, animations: "disabled" });
  if (phone) {
    // A phone's web view: a coarse pointer, as `hasCamera` asks.
    await page.addInitScript(() => {
      const match = window.matchMedia.bind(window);
      window.matchMedia = (query) => match(query.includes("pointer: coarse") ? "all" : query);
    });
  }
  await openOwn(page, testInfo, "pictures");
  await expect(page.getByTestId("edit-name")).toHaveValue("Emil Dahl");
  await fits(page);
  await evidence("shown");
  await page.getByTestId("photo").click();
  const rows = ["Choose a photo", "Remove photo"];
  await expect(page.getByRole("menuitem")).toHaveText(phone ? ["Take photo", ...rows] : rows);
  await evidence("menu");

  await page.getByRole("menuitem", { name: phone ? "Take photo" : "Choose a photo" }).click();
  await expect(page.getByTestId("public-photo")).toBeVisible();
  const chooser = page.waitForEvent("filechooser");
  await page.getByTestId("confirm").click();
  const opened = await chooser;
  // The camera on a phone; the system's panel of files on a computer.
  expect(await opened.element().getAttribute("capture")).toBe(phone ? "user" : null);
  await opened.setFiles(await aPhoto(page));
  await expect(page.getByTestId("crop-image")).toBeVisible();
  await evidence("crop");
  await page.getByTestId("crop-done").click();
  // Published at once: the new photo is on the profile, and there is nothing else to save.
  await expect(page.getByTestId("own-profile").locator(".ui-avatar img")).toHaveAttribute("src", /^data:image\/jpeg;base64,/);
  await expect(page.getByTestId("edit-name")).toBeEnabled();
  await expect(page.getByTestId("save-profile")).toHaveCount(0);
  await fits(page);
  await evidence("changed");

  await page.getByTestId("photo").click();
  await page.getByRole("menuitem", { name: "Remove photo" }).click();
  await expect(page.getByRole("button", { name: "Choose a photo" })).toBeVisible();
  await expect(page.getByTestId("own-profile").locator(".ui-avatar img")).toHaveCount(0);
  await evidence("removed");
});

test("on a Mac the own photo comes from Photos or from Files (#1095)", async ({ page }, testInfo) => {
  const evidence = (name: string) =>
    page.screenshot({ path: `evidence/1095/${name}-${testInfo.project.name}.png`, animations: "disabled" });
  await openOwn(page, testInfo, "pictures&dialog");
  await page.getByTestId("photo").click();
  await expect(page.getByRole("menuitem")).toHaveText(["Choose from Photos", "Choose from Files", "Remove photo"]);
  await fits(page);
  await evidence("profile-menu");

  // Files: the open panel, as before.
  await page.getByRole("menuitem", { name: "Choose from Files" }).click();
  const chooser = page.waitForEvent("filechooser");
  await page.getByTestId("confirm").click();
  await (await chooser).setFiles([]);

  // Photos: the picker's picture goes through the same crop as a file, and is published.
  await page.getByTestId("photo").click();
  await page.getByRole("menuitem", { name: "Choose from Photos" }).click();
  await expect(page.getByTestId("public-photo")).toBeVisible();
  await page.getByTestId("confirm").click();
  await expect(page.getByTestId("crop-image")).toBeVisible();
  await fits(page);
  await evidence("profile-crop");
  await page.getByTestId("crop-done").click();
  await expect(page.getByTestId("own-profile").locator(".ui-avatar img")).toHaveAttribute("src", /^data:image\/jpeg;base64,/);
  await evidence("profile-changed");
});

test("elsewhere the own photo menu is as it was (#1095)", async ({ page }, testInfo) => {
  await openOwn(page, testInfo, "pictures&dialog&computer=windows");
  await page.getByTestId("photo").click();
  await expect(page.getByRole("menuitem")).toHaveText(["Choose a photo", "Remove photo"]);
});

test("the own code and link", async ({ page, context }, testInfo) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await openSettings(page, testInfo);
  await expect(page.getByTestId("open-share")).toBeVisible();
  await fits(page);
  await shot(page, "settings-home", testInfo);
  await page.getByTestId("open-share").click();
  const code = page.getByTestId("add-here").getByTestId("qr-code");
  await expect(code).toBeVisible();
  await fits(page);
  await shot(page, "share", testInfo);
  // The code with the web link (#1114).
  await page.screenshot({ path: `evidence/1114/own-code-${testInfo.project.name}.png`, animations: "disabled" });

  // A reader that is not ours reads it, where the browser has one.
  const read = await code.evaluate(async (svg) => {
    const Detector = (globalThis as { BarcodeDetector?: new (o: object) => { detect(i: ImageBitmapSource): Promise<{ rawValue: string }[]> } })
      .BarcodeDetector;
    if (!Detector) return null;
    const image = new Image();
    image.src = `data:image/svg+xml,${encodeURIComponent(svg.outerHTML.replace("<svg", '<svg xmlns="http://www.w3.org/2000/svg" width="450" height="450"'))}`;
    await image.decode();
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 450;
    canvas.getContext("2d")?.drawImage(image, 0, 0);
    const found = await new Detector({ formats: ["qr_code"] }).detect(canvas).catch(() => null);
    return found && found.map(({ rawValue }) => rawValue);
  });
  testInfo.annotations.push({ type: "reader", description: read === null ? "none in this browser" : "read" });
  if (read !== null) expect(read).toEqual([link]);

  await page.getByTestId("copy-own-link").click();
  await expect(page.getByTestId("toast")).toContainText("Link copied");
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(link);
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("open-share")).toBeFocused();
});

test("a profile without a name, and its code", async ({ page }, testInfo) => {
  await openSettings(page, testInfo, "empty");
  await page.getByTestId("open-share").click();
  await expect(page.getByTestId("add-here").getByTestId("qr-code")).toBeVisible();
  await fits(page);
  await shot(page, "share-empty", testInfo);
  await openSettings(page, testInfo, "long");
  await page.getByTestId("open-share").click();
  await expect(page.getByTestId("add-here").getByTestId("letter")).toBeVisible();
  await fits(page);
  await shot(page, "share-long", testInfo);
});

test("the picture to share", async ({ page }, testInfo) => {
  await goto(page);
  const data = await page.evaluate(async (npub) => {
    const { renderShareCard } = await import("/src/features/profile/share.ts" as string);
    await document.fonts.ready;
    const blob: Blob = await renderShareCard({ name: "Emil Dahl", npub });
    const url = URL.createObjectURL(blob);
    const image = new Image();
    image.src = url;
    await image.decode();
    document.body.replaceChildren(image);
    image.style.width = "390px";
    return [image.naturalWidth, image.naturalHeight];
  }, fakePeople[0]?.npub ?? "");
  expect(data).toEqual([1440, 1980]);
  await page.locator("img").screenshot({ path: `evidence/242/share-picture-${testInfo.project.name}.png` });
});

test("New chat leads to an invite link and the own code", async ({ page, context }, testInfo) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  // The browser's own share sheet cannot be pressed here.
  await page.addInitScript(() => Object.defineProperty(navigator, "share", { value: undefined }));
  await goto(page);
  await page.getByTestId("new-chat").click();
  // A new one-time invite (#393): a phone shares it from Add someone (here: copied, as there is no share sheet); a computer copies it
  // (d-new-chat) and shows it in "Invite people".
  if (!isDesktop(testInfo)) await page.getByTestId("new-chat-add-here").click();
  await page.getByTestId(isDesktop(testInfo) ? "new-chat-copy-link" : "share-invite-link").click();
  await expect(page.getByTestId("toast")).toContainText(isDesktop(testInfo) ? "Invite link copied" : "Invite copied");
  expect(await page.evaluate(() => navigator.clipboard.readText())).toMatch(
    /^(I am on peoples\.chat now\. Tap to chat with me: )?https:\/\/on\.peoples\.chat\/npub1[a-z0-9]{58}#[\w-]{22}$/,
  );
  await page.screenshot({ path: `evidence/393/new-chat-${testInfo.project.name}.png`, animations: "disabled" });
  if (isDesktop(testInfo)) {
    await page.getByTestId("invite-done").click();
    await expect(page.getByTestId("invite-dialog")).toHaveCount(0);
  }
  // "Add someone who is here" (#392): the own code with a one-time invite.
  if (isDesktop(testInfo)) await page.getByTestId("new-chat-add-here").click();
  await expect(page.getByTestId("add-here").getByTestId("invite-code")).toBeVisible();
});

test("a direct chat's notifications from the person's profile", async ({ page }, testInfo) => {
  const evidence = (name: string) =>
    page.screenshot({ path: `evidence/939/${name}-${testInfo.project.name}.png`, animations: "disabled" });
  await openPerson(page);
  const row = page.getByTestId("chat-notifications");
  await expect(row).toContainText("On");
  await fits(page);
  await evidence("profile-notifications-row");
  await row.click();
  const sheet = page.getByTestId("chat-notifications-sheet");
  await sheet.getByRole("radio", { name: "Nothing" }).click();
  await expect(sheet.getByRole("radio", { name: "Nothing" })).toHaveAttribute("aria-checked", "true");
  await fits(page);
  await evidence("profile-notifications-sheet");
});

// #941: the profile of somebody blocked offers what White Noise offers, and nothing else.
test("somebody blocked", async ({ page }, testInfo) => {
  await openPerson(page);
  await expect(page.getByTestId("follow")).toBeEnabled();
  await expect(page.getByTestId("block-toggle")).toBeEnabled();
  await page.getByTestId("block-toggle").click();
  await page.getByTestId("block-confirm").click();
  await expect(page.getByTestId("block-toggle")).toHaveText("Unblock");
  await expect(page.getByTestId("profile-message")).toHaveCount(0);
  await expect(page.getByTestId("follow")).toBeDisabled();
  await expect(page.getByTestId("add-to-group")).toBeDisabled();
  await expect(page.getByTestId("nickname")).toBeEnabled();
  await fits(page);
  await page.screenshot({ path: `evidence/941/profile-blocked-${testInfo.project.name}.png`, animations: "disabled" });
});
