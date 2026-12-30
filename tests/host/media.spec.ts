// SPDX-License-Identifier: AGPL-3.0-only
// What is sent with a file in a world of the dev host: the world has a media server, on this machine, where the page's
// core puts it encrypted. The fake's own tests of these screens are tests/browser/media-send.spec.ts.
import { expect, test } from "./fixtures.ts";
import { signUp, startChat } from "./steps.ts";

test("a picture from the file field is sent in a chat, and shown from what the core keeps", async ({ page, world }) => {
  await page.goto(`/${world.search}`);
  await signUp(page, "Mia");
  await startChat(page, world.people.find((person) => person.name === "Ana"));

  await page.getByTestId("attach-input-files").setInputFiles("src-tauri/icons/128x128.png");
  await expect(page.getByTestId("attach-tile")).toHaveCount(1);
  await page.getByTestId("composer-text").fill("The harbour");
  await page.getByTestId("composer-send").click();

  // It is uploaded and sent: nothing is left waiting, and nothing failed.
  await expect(page.getByTestId("outgoing-media")).toHaveCount(0);
  const message = page.getByTestId("message").last();
  await expect(message).toContainText("The harbour");
  await expect(message).not.toHaveAttribute("data-state", "sending");
  await expect(message).not.toHaveAttribute("data-state", "failed");
  // Whether the app gets a picture by itself is its download policy's, and under load it has waited for a tap at its
  // sender's too. Either way it then comes from the dev host, which answers as the app's `attachment` scheme does.
  const tile = message.getByTestId("media-tile");
  await expect(tile).toHaveAttribute("data-state", /^(ready|tap)$/);
  if ((await tile.getAttribute("data-state")) === "tap") {
    test.info().annotations.push({ type: "the picture waited for a tap" });
    await tile.click();
  }
  await expect(tile).toHaveAttribute("data-state", "ready");
  const picture = tile.getByTestId("media-image");
  await expect.poll(() => picture.evaluate((image: HTMLImageElement) => image.naturalWidth)).toBeGreaterThan(0);
  expect(await picture.getAttribute("src")).toMatch(/\/worlds\/[0-9a-f-]+\/attachment\//);
});
