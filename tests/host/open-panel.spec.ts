// SPDX-License-Identifier: AGPL-3.0-only
// The + of a world on a computer: the dev host's open panel gives the files of the world's user at once, since nobody
// is there to choose, and on a Mac "Photos and videos" is the Photos picker. The fake's own tests of this are
// tests/browser/attach-dialog.spec.ts.
import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures.ts";
import { signUp, startChat } from "./steps.ts";

/** An entry of the + menu: a menu at a computer's width, a sheet at a phone's. */
async function choose(page: Page, option: "photosAndVideos" | "files") {
  await page.getByTestId("attach-button").click();
  await page.getByTestId(`menu-item-${option}`).or(page.getByTestId(`attach-option-${option}`)).click();
}

test("a Mac's Photos picker and its open panel fill the tray, and the message is sent", async ({ page, world }) => {
  await page.goto(`/${world.search}`);
  await signUp(page, "Mia");
  await startChat(page, world.people.find((person) => person.name === "Ana"));
  const tiles = page.getByTestId("attach-tile");
  await choose(page, "photosAndVideos");
  await expect(tiles).toHaveCount(2);
  await choose(page, "files");
  await expect(tiles).toHaveCount(3);
  await expect(page.getByTestId("attach-staging")).toHaveCount(0);
  await expect(tiles.nth(0)).toHaveAttribute("data-kind", "image");
  await expect(tiles.nth(1)).toHaveAttribute("data-kind", "video");
  await expect(tiles.nth(2)).toContainText("Plan.pdf");

  await page.getByTestId("composer-text").fill("From the harbour");
  await page.getByTestId("composer-send").click();
  await expect(page.getByTestId("outgoing-media")).toHaveCount(0);
  const message = page.getByTestId("message").last();
  await expect(message).toContainText("From the harbour");
  await expect(message).not.toHaveAttribute("data-state", "failed");
  await expect(message).toContainText("Plan.pdf");
});

test("a film too large to send is refused when it is chosen", async ({ page, makeWorld }) => {
  const world = await makeWorld({ computer: "windows", dialog: "long-video" });
  await page.goto(`/${world.search}`);
  await signUp(page, "Mia");
  await startChat(page, world.people.find((person) => person.name === "Ana"));
  await choose(page, "photosAndVideos");
  const refused = page.getByTestId("attach-rejected");
  await expect(refused).toContainText("Long video.mov");
  await expect(page.getByTestId("attach-tile")).toHaveCount(0);
  await expect(page.getByTestId("attach-staging")).toHaveCount(0);
});
