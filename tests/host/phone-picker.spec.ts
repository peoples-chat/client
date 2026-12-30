// SPDX-License-Identifier: AGPL-3.0-only
// The + and the viewer's Save of a world on a phone: the dev host's phone has a photo library, a photo picker and a
// share sheet, and nobody is there to choose or to answer, so each answers at once and a world's address says how
// (`photos`, `save`). The fake's own tests of these screens are tests/browser/attach-recent.spec.ts,
// save-to-phone.spec.ts and share.spec.ts.
import type { Page, TestInfo } from "@playwright/test";
import { expect, test } from "./fixtures.ts";
import type { World } from "./fixtures.ts";
import { signUp, startChat } from "./steps.ts";

// The page takes a web view with a touch screen for a phone's, and offers the photo library only there
// (useAttachments.tsx): a world's address says what the back end's device is, not what the browser is.
test.use({ hasTouch: true, isMobile: true });

/** The strip of the library's newest is in the sheet a phone's width has; the menu of a computer's width has none. */
const hasSheet = ({ project }: TestInfo) => project.name === "phone";

/**
 * What the page asks its core, and what the core answers: the page's socket to its world carries both. The share
 * sheet of the dev host shows nothing, so that it was asked is seen only here.
 */
function listen(page: Page) {
  const asked = new Map<number, string>();
  const answers: { command: string; ok: unknown }[] = [];
  page.on("websocket", (socket) => {
    socket.on("framesent", ({ payload }) => {
      const frame = JSON.parse(String(payload)) as { id: number; command: string };
      asked.set(frame.id, frame.command);
    });
    socket.on("framereceived", ({ payload }) => {
      const frame = JSON.parse(String(payload)) as { id?: number; ok?: unknown };
      const command = frame.id === undefined ? undefined : asked.get(frame.id);
      if (command !== undefined) answers.push({ command, ok: frame.ok });
    });
  });
  return (command: string) => answers.filter((answer) => answer.command === command).map((answer) => answer.ok);
}

async function openChat(page: Page, world: World) {
  await page.goto(`/${world.search}`);
  await signUp(page, "Mia");
  await startChat(page, world.people.find((person) => person.name === "Ana"));
}

/** Adds a photo to the tray: the strip's first where there is a strip, else what the phone's picker gives. */
async function addPhoto(page: Page, testInfo: TestInfo, from: "strip" | "picker") {
  await page.getByTestId("attach-button").click();
  if (from === "strip" && hasSheet(testInfo)) await page.getByTestId("attach-recent-0").click();
  else await page.getByTestId("menu-item-photosAndVideos").or(page.getByTestId("attach-option-photosAndVideos")).click();
  await expect(page.getByTestId("attach-tile").first()).toHaveAttribute("data-kind", "image");
  await expect(page.getByTestId("attach-staging")).toHaveCount(0);
}

/** What the app says under the screen's edge once something was done. */
const said = (page: Page, text: string) => page.getByTestId("toast").filter({ hasText: text });

/** Sends what is in the tray and opens its picture in the viewer. The viewer's Save. */
async function sendAndView(page: Page) {
  await page.getByTestId("composer-send").click();
  await expect(page.getByTestId("outgoing-media")).toHaveCount(0);
  const message = page.getByTestId("message").last();
  await expect(message).not.toHaveAttribute("data-state", "failed");
  const tile = message.getByTestId("media-tile").first();
  // Whether the app gets a picture by itself is its download policy's (media.spec.ts).
  await expect(tile).toHaveAttribute("data-state", /^(ready|tap)$/);
  if ((await tile.getAttribute("data-state")) === "tap") await tile.click();
  await expect(tile).toHaveAttribute("data-state", "ready");
  await tile.click();
  const viewer = page.getByTestId("viewer");
  // A picture that is sent alone is a polaroid, which is first seen from close by, over the chat.
  const whole = page.getByTestId("look-open");
  await expect(whole.or(viewer)).toBeVisible();
  if (await whole.isVisible()) await whole.click();
  await expect(viewer.getByTestId("viewer-image")).toHaveAttribute("data-loaded", "true");
  const save = viewer.getByTestId("viewer-save");
  await expect(save).toBeEnabled();
  return save;
}

test("a phone's library shows its newest, and a photo of it is sent and saved to the phone", async ({ page, makeWorld }, testInfo) => {
  await openChat(page, await makeWorld({ phone: "" }));
  if (hasSheet(testInfo)) {
    await page.getByTestId("attach-button").click();
    const strip = page.getByTestId("attach-recent");
    await expect(strip.getByRole("button")).toHaveCount(20);
    // Every fifth is a film, and says how long it is.
    await expect(page.getByTestId("attach-recent-2")).toHaveText("0:10");
    const thumbnail = page.getByTestId("attach-recent-0").locator("img");
    await expect.poll(() => thumbnail.evaluate((image: HTMLImageElement) => image.naturalWidth)).toBeGreaterThan(0);
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("attach-sheet")).toHaveCount(0);
  }
  await addPhoto(page, testInfo, "strip");
  // The strip gives the one that was pressed; the picker a photo and a film.
  await expect(page.getByTestId("attach-tile")).toHaveCount(hasSheet(testInfo) ? 1 : 2);
  const save = await sendAndView(page);
  await expect(save).toHaveAccessibleName("Save to phone");
  await save.click();
  await expect(said(page, "Saved to Photos")).toBeVisible();
});

test("an owner who chose a few photos sees those, and a library that takes nothing says so", async ({ page, makeWorld }, testInfo) => {
  await openChat(page, await makeWorld({ phone: "android", photos: "limited", save: "failed" }));
  if (hasSheet(testInfo)) {
    await page.getByTestId("attach-button").click();
    await expect(page.getByTestId("attach-recent").getByRole("button")).toHaveCount(6);
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("attach-sheet")).toHaveCount(0);
  }
  await addPhoto(page, testInfo, "strip");
  const save = await sendAndView(page);
  await save.click();
  await expect(said(page, "Couldn't save media.")).toBeVisible();
});

test("an owner who refused the library has no strip, and Save goes to the share sheet", async ({ page, makeWorld }, testInfo) => {
  const answered = listen(page);
  await openChat(page, await makeWorld({ phone: "", photos: "denied", save: "denied" }));
  if (hasSheet(testInfo)) {
    await page.getByTestId("attach-button").click();
    await expect(page.getByTestId("attach-option-photosAndVideos")).toBeVisible();
    await expect(page.getByTestId("attach-recent")).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("attach-sheet")).toHaveCount(0);
  }
  // The picker needs no leave to read the library.
  await addPhoto(page, testInfo, "picker");
  await expect(page.getByTestId("attach-tile")).toHaveCount(2);
  const save = await sendAndView(page);
  await save.click();
  // The library refuses, so the page opens the share sheet, which takes the picture and is gone: nothing is said.
  await expect.poll(() => answered("share_out")).toEqual([{ type: "shared", completed: true }]);
  expect(answered("save_to_photos")).toEqual([{ type: "denied" }]);
  await expect(page.getByTestId("toast")).toHaveCount(0);
  await expect(page.getByTestId("viewer")).toBeVisible();
});
