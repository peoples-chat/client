// SPDX-License-Identifier: AGPL-3.0-only
// #1080: a message with attachments is sent at once: the composer is empty, and the message waits in the conversation with its
// upload, until it is sent or failed. The whole app over the fake, at both widths, light and dark.
import { deflateSync } from "node:zlib";
import { expect, type Locator, type Page, type TestInfo, test } from "@playwright/test";

const shot = (page: Page, name: string, { project }: TestInfo) =>
  page.screenshot({ path: `evidence/1080/${name}-${project.name}.png`, animations: "disabled" });

test.use({ timezoneId: "UTC" });

test.beforeEach(async ({ page }) => {
  await page.clock.setFixedTime(new Date("2026-12-06T09:30:00Z"));
  await page.emulateMedia({ reducedMotion: "reduce" });
});

/** A small picture: a 48 px square in the design's green, with a lighter band across it. */
function square(): Buffer {
  const size = 48;
  const rows = Array.from({ length: size }, (_, y) => {
    const pixel = y > 18 && y < 30 ? [0xdc, 0xe8, 0xdd] : [0x3a, 0x66, 0x47];
    return Buffer.concat([Buffer.from([0]), Buffer.from(Array.from({ length: size }, () => pixel).flat())]);
  });
  const crc32 = (bytes: Buffer) => {
    let crc = ~0;
    for (const byte of bytes) {
      crc ^= byte;
      for (let bit = 0; bit < 8; bit += 1) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
    }
    return ~crc >>> 0;
  };
  const chunk = (type: string, data: Buffer) => {
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(body));
    return Buffer.concat([length, body, crc]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  header.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(Buffer.concat(rows))),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

const picture = { name: "Harbour.png", mimeType: "image/png", buffer: square() };
const film = { name: "Ferry.mp4", mimeType: "video/mp4", buffer: Buffer.from("pretend this is a film") };

const text = (page: Page) => page.getByTestId("composer-text");
const tiles = (page: Page) => page.getByTestId("attach-tile");
const messages = (page: Page) => page.getByTestId("message");
const outgoing = (page: Page) => page.getByTestId("outgoing-media");

async function openChat(page: Page, title: string) {
  await page.getByTestId("chats").getByRole("button", { name: new RegExp(title) }).first().click();
  await expect(page.getByTestId("chat-title")).toHaveText(title);
}

async function open(page: Page) {
  await page.goto("/");
  await expect(page.getByTestId("chats")).toBeVisible();
  await openChat(page, "Weekend trip");
}

/** The picture and the film in the composer, with a text. */
async function compose(page: Page, words: string) {
  await page.getByTestId("attach-input-files").setInputFiles([picture, film]);
  await expect(tiles(page)).toHaveCount(2);
  await text(page).fill(words);
}

/** What the fake does with uploads: hold them after their first quarter, or fail the next one. */
const holdUploads = (page: Page, held: boolean) =>
  page.evaluate((hold) => (window as unknown as { fake: { holdOutgoing(held: boolean): void } }).fake.holdOutgoing(hold), held);
const failNextUpload = (page: Page) =>
  page.evaluate(() =>
    (window as unknown as { fake: { failNextOutgoing(error: { code: string }): void } }).fake.failNextOutgoing({ code: "AccountWorkerBusy" }),
  );

const lastMessage = (page: Page): Locator => messages(page).last();

test("Send empties the composer at once; the message waits in the list with its progress, then is sent", async ({ page }, testInfo) => {
  await open(page);
  await compose(page, "The harbour, and the ferry");
  await holdUploads(page, true);
  await page.getByTestId("composer-send").click();

  // The composer is empty and ready at once.
  await expect(text(page)).toHaveValue("");
  await expect(text(page)).not.toHaveAttribute("readonly");
  await expect(page.getByTestId("attach-tray")).toHaveCount(0);
  // The message is in the list, clearly not sent yet: a spinner on each attachment, the upload's progress and the clock.
  const message = lastMessage(page);
  await expect(message).toHaveAttribute("data-state", "sending");
  await expect(message).toContainText("The harbour, and the ferry");
  await expect(message.getByTestId("outgoing-media")).toHaveAttribute("data-state", "sending");
  await expect(message.getByTestId("outgoing-tile")).toHaveCount(2);
  await expect(message.getByTestId("outgoing-status")).toHaveCount(2);
  await expect(message.locator('[data-kind="image"] img')).toBeVisible();
  await expect(message.getByTestId("outgoing-progress")).toBeVisible();
  await expect(message.getByTestId("delivery").getByRole("img", { name: "Sending" })).toBeAttached();
  await shot(page, "sending", testInfo);

  await holdUploads(page, false);
  await expect(outgoing(page)).toHaveCount(0);
  await expect(lastMessage(page)).toContainText("The harbour, and the ferry");
  await expect(lastMessage(page)).not.toHaveAttribute("data-state", "sending");
  await expect(lastMessage(page)).not.toHaveAttribute("data-state", "failed");
  await shot(page, "sent", testInfo);
});

test("a message sent meanwhile keeps its place after the one with attachments", async ({ page }) => {
  await open(page);
  await compose(page, "Photos first");
  await holdUploads(page, true);
  await page.getByTestId("composer-send").click();
  await expect(outgoing(page)).toHaveCount(1);
  await text(page).fill("Then this");
  await page.getByTestId("composer-send").click();
  await expect(text(page)).toHaveValue("");
  const lastTwo = async () => (await messages(page).allTextContents()).slice(-2);
  await expect.poll(lastTwo).toEqual([expect.stringContaining("Photos first"), expect.stringContaining("Then this")]);
  await expect(lastMessage(page)).toHaveAttribute("data-state", "sending");

  await holdUploads(page, false);
  await expect(outgoing(page)).toHaveCount(0);
  await expect(lastMessage(page)).not.toHaveAttribute("data-state", "sending");
  await expect.poll(lastTwo).toEqual([expect.stringContaining("Photos first"), expect.stringContaining("Then this")]);
});

test("a failed upload leaves the message as not sent, with a notice; Retry sends it, and Delete removes another", async ({ page }, testInfo) => {
  await open(page);
  await compose(page, "Second try");
  await failNextUpload(page);
  await page.getByTestId("composer-send").click();
  await expect(text(page)).toHaveValue("");

  const message = lastMessage(page);
  await expect(message).toHaveAttribute("data-state", "failed");
  await expect(message.getByTestId("outgoing-media")).toHaveAttribute("data-state", "failed");
  await expect(message.getByTestId("failed-notice")).toBeVisible();
  // The notice names the chat.
  await expect(page.getByTestId("toast").filter({ hasText: "Not sent to Weekend trip" })).toBeVisible();
  await shot(page, "failed", testInfo);

  // Retry: from the copies kept, not a new pick.
  await message.getByTestId("failed-notice").click();
  await page.getByTestId("failed-retry").click();
  await expect(outgoing(page)).toHaveCount(0);
  await expect(lastMessage(page)).toContainText("Second try");
  await expect(lastMessage(page)).not.toHaveAttribute("data-state", "failed");

  // Delete: another that failed is gone, here only.
  await compose(page, "Third try");
  await failNextUpload(page);
  await page.getByTestId("composer-send").click();
  await expect(lastMessage(page)).toHaveAttribute("data-state", "failed");
  await lastMessage(page).getByTestId("failed-notice").click();
  await page.getByTestId("failed-discard").click();
  await expect(outgoing(page)).toHaveCount(0);
  await expect(messages(page).filter({ hasText: "Third try" })).toHaveCount(0);
});

test("a failure while another chat is open is told there, by name, and by the system", async ({ page }) => {
  await open(page);
  await compose(page, "While away");
  await holdUploads(page, true);
  await failNextUpload(page);
  await page.getByTestId("composer-send").click();
  await expect(outgoing(page)).toHaveCount(1);
  // The upload goes on while another chat is open.
  if ((page.viewportSize()?.width ?? 0) < 700) await page.getByTestId("back").click();
  await openChat(page, "Ana");
  await holdUploads(page, false);
  await expect(page.getByTestId("toast").filter({ hasText: "Not sent to Weekend trip" })).toBeVisible();
  const shown = await page.evaluate(() =>
    (window as unknown as { fake: { calls(name: string): { title: string }[][] } }).fake.calls("showDesktopNotification"),
  );
  expect(shown.map(([notification]) => notification?.title)).toContain("Not sent to Weekend trip");
  // Back in its chat, it is there as not sent.
  if ((page.viewportSize()?.width ?? 0) < 700) await page.getByTestId("back").click();
  await openChat(page, "Weekend trip");
  await expect(lastMessage(page)).toHaveAttribute("data-state", "failed");
  await expect(lastMessage(page)).toContainText("While away");
});
