// SPDX-License-Identifier: AGPL-3.0-only
// The attachment menu, the tray, paste, drop and the upload states (#236), over the fake, at both widths, light and dark.
import { deflateSync } from "node:zlib";
import { expect, type Page, test, type TestInfo } from "@playwright/test";

const shot = (page: Page, name: string, { project }: TestInfo) =>
  page.screenshot({ path: `evidence/236/${name}-${project.name}.png` });

test.use({ timezoneId: "UTC" });

test.beforeEach(async ({ page }) => {
  await page.clock.setFixedTime(new Date("2026-03-02T09:30:00Z"));
  await page.emulateMedia({ reducedMotion: "reduce" });
});

async function open(page: Page, search = "") {
  await page.goto(`/tests/browser/attach/index.html?chat=Weekend%20trip${search}`);
  await page.getByTestId("chat-Weekend trip").click();
  await expect(page.getByTestId("bubble").first()).toBeAttached();
}

const isDesktop = ({ project }: TestInfo) => project.name.startsWith("desktop");
const plus = (page: Page) => page.getByRole("button", { name: "Add attachment" });
const tiles = (page: Page) => page.getByTestId("attach-tile");
const text = (page: Page) => page.getByTestId("composer-text");
const send = (page: Page) => page.getByTestId("composer-send");

/** A small picture: a 48 px square in the design's green, with a lighter band across it. */
function square(): Buffer {
  const size = 48;
  const rows = Array.from({ length: size }, (_, y) => {
    const band = y > 18 && y < 30;
    const pixel = band ? [0xdc, 0xe8, 0xdd] : [0x3a, 0x66, 0x47];
    return Buffer.concat([Buffer.from([0]), Buffer.from(Array.from({ length: size }, () => pixel).flat())]);
  });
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

function crc32(bytes: Buffer): number {
  let crc = ~0;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
  }
  return ~crc >>> 0;
}

const png = square();
const picture = { name: "Harbour.png", mimeType: "image/png", buffer: png };
const plan = { name: "Plan.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.4 a plan") };

async function pick(page: Page, files: { name: string; mimeType: string; buffer: Buffer }[]) {
  await page.getByTestId("attach-input-files").setInputFiles(files);
}

async function withTwo(page: Page) {
  await pick(page, [picture, plan]);
  await expect(tiles(page)).toHaveCount(2);
}

test("+ offers what this device and conversation can do, in the redrawn board's order, and no stickers", async ({ page }, testInfo) => {
  await open(page, "&phone-media&others");
  await plus(page).click();
  const names = ["Photos and videos", "Camera", "File", "Ask everyone something"];
  if (isDesktop(testInfo)) {
    const menu = page.getByRole("menu", { name: "Add attachment" });
    await expect(menu.getByRole("menuitem")).toHaveText(names);
    await expect(menu.getByRole("menuitem").first()).toBeFocused();
  } else {
    const sheet = page.getByRole("dialog", { name: "Send something" });
    await expect(sheet.locator(".attach-option")).toHaveText(names);
  }
  await shot(page, "menu", testInfo);
  // Another feature's option is that feature's.
  if (isDesktop(testInfo)) await page.getByRole("menuitem", { name: "Ask everyone something" }).click();
  else await page.getByTestId("attach-option-poll").click();
  expect(await page.evaluate(() => window.chosen)).toBe("poll");
  await expect(page.getByRole("dialog")).toHaveCount(0);
});

test("a desktop has files only, and + works from the keyboard", async ({ page }, testInfo) => {
  await open(page);
  await plus(page).focus();
  await page.keyboard.press("Enter");
  if (isDesktop(testInfo)) {
    await expect(page.getByRole("menuitem")).toHaveText(["File"]);
    await page.keyboard.press("Escape");
    await expect(page.getByRole("menu")).toHaveCount(0);
    await expect(plus(page)).toBeFocused();
  } else {
    await expect(page.getByRole("dialog", { name: "Send something" }).locator(".attach-option")).toHaveText(["File"]);
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toHaveCount(0);
  }
});

test("where media cannot be sent, + says so", async ({ page }, testInfo) => {
  await open(page, "&no-media");
  await plus(page).click();
  await expect(page.getByRole("status").filter({ hasText: "Media is not available in this group" })).toBeVisible();
  await expect(page.getByRole("menu")).toHaveCount(0);
  await shot(page, "unavailable", testInfo);
  await page.mouse.click(5, 5);
  await expect(page.getByTestId("attach-unavailable")).toHaveText("");
});

test("picked files show while they are added, then in the tray, and can be removed", async ({ page }, testInfo) => {
  await open(page);
  await page.evaluate(() => {
    const gate = window.fake.hold("stageDraftAttachment");
    Object.assign(window, { release: () => gate.release() });
  });
  await pick(page, [picture, plan]);
  await expect(page.getByTestId("attach-staging")).toHaveCount(2);
  await expect(page.getByTestId("attach-tray")).toHaveAttribute("aria-busy", "true");
  await expect(send(page)).toBeDisabled();
  await shot(page, "adding", testInfo);
  await page.evaluate(() => (window as unknown as { release: () => void }).release());
  await expect(tiles(page)).toHaveCount(2);
  await expect(page.getByTestId("attach-staging")).toHaveCount(0);
  await expect(tiles(page).first()).toHaveAttribute("data-kind", "image");
  await expect(tiles(page).first().locator("img")).toBeVisible();
  await expect(tiles(page).nth(1)).toContainText("Plan.pdf");
  await expect(send(page)).toBeEnabled();
  await shot(page, "tray", testInfo);

  await page.getByRole("button", { name: "Remove Plan.pdf" }).click();
  await expect(tiles(page)).toHaveCount(1);
  await expect(tiles(page)).toHaveAttribute("data-kind", "image");
  // Taken out of MDK's draft, not only off the screen.
  const removed = await page.evaluate(() => window.fake.calls("saveMessageDraftInputsIfRevision").at(-1)?.[4]);
  expect(removed).toEqual([{ type: "removed", id: expect.any(String) }]);
});

test("Send empties the composer at once and sends them with the text behind it (#1080)", async ({ page }) => {
  await open(page);
  await withTwo(page);
  await text(page).fill("The harbour, and the plan");
  await page.evaluate(() => window.fake.holdOutgoing(true));
  await send(page).click();
  // Free at once: the message waits in the conversation (tests/browser/media-send.spec.ts).
  await expect(page.getByTestId("attach-tray")).toHaveCount(0);
  await expect(text(page)).toHaveValue("");
  await expect(text(page)).not.toHaveAttribute("readonly");
  await expect(page.getByTestId("bubble").last()).toHaveAttribute("data-status", "sending");
  await page.evaluate(() => window.fake.holdOutgoing(false));
  const last = page.getByTestId("bubble").last();
  await expect(last.getByTestId("bubble-media")).toHaveText("📎 2");
  await expect(last).toContainText("The harbour, and the plan");
  await expect(last).toHaveAttribute("data-status", "sent");
});

test("a refused file says why until it is dismissed, and the eleventh is refused", async ({ page }, testInfo) => {
  await open(page);
  await pick(page, [{ name: "setup.exe", mimeType: "application/x-msdownload", buffer: Buffer.from("MZ") }]);
  const refused = page.getByTestId("attach-rejected");
  await expect(refused).toContainText("setup.exe");
  await expect(refused).toContainText("That file type is not supported.");
  await shot(page, "refused", testInfo);
  await page.getByRole("button", { name: "Dismiss" }).click();
  await expect(refused).toHaveCount(0);

  const eleven = Array.from({ length: 11 }, (_, index) => ({ ...plan, name: `Page ${index + 1}.pdf` }));
  await pick(page, eleven);
  await expect(tiles(page)).toHaveCount(10);
  await expect(refused).toHaveCount(1);
  await expect(refused).toContainText("You can send up to 10 attachments at once");
});

// On a Mac Photos and videos opens the Photos picker (#1078); on Windows and Linux the open panel.
for (const computer of ["macos", "linux"]) {
  test(`a video too large to send is refused when it is picked on ${computer}, said so, and nothing is staged (#1083)`, async ({
    page,
  }, testInfo) => {
    await open(page, `&dialog=long-video&computer=${computer}`);
    await plus(page).click();
    if (isDesktop(testInfo)) await page.getByRole("menuitem", { name: "Photos and videos" }).click();
    else await page.getByTestId("attach-option-photosAndVideos").click();
    const refused = page.getByTestId("attach-rejected");
    await expect(refused).toContainText("Long video.mov");
    await expect(refused.getByRole("alert")).toHaveText("This video is too large to send. A video can be up to 100 MB.");
    await expect(tiles(page)).toHaveCount(0);
    await expect(page.getByTestId("attach-staging")).toHaveCount(0);
    const staged = await page.evaluate(() =>
      (window as unknown as { fake: { calls: (name: string) => unknown[] } }).fake.calls("stageDraftAttachment"),
    );
    expect(staged).toEqual([]);
    if (computer === "macos") await page.screenshot({ path: `evidence/1083/video-too-large-${testInfo.project.name}.png` });
  });
}

test("a picture pasted into the text is attached; text is pasted as text", async ({ page }, testInfo) => {
  await open(page);
  await text(page).fill("Look:");
  await text(page).evaluate((field, bytes) => {
    const data = new DataTransfer();
    data.items.add(new File([new Uint8Array(bytes)], "image.png", { type: "image/png" }));
    field.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
  }, [...png]);
  await expect(tiles(page)).toHaveCount(1);
  await expect(text(page)).toHaveValue("Look:");
  const prevented = await text(page).evaluate((field) => {
    const data = new DataTransfer();
    data.setData("text/plain", " words");
    const event = new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true });
    field.dispatchEvent(event);
    return event.defaultPrevented;
  });
  expect(prevented).toBe(false);
  await expect(tiles(page)).toHaveCount(1);
  await shot(page, "pasted", testInfo);
});

test("files dropped on the conversation are attached", async ({ page }, testInfo) => {
  await open(page);
  const data = await page.evaluateHandle(() => {
    const transfer = new DataTransfer();
    transfer.items.add(new File(["%PDF-1.4"], "Dropped.pdf", { type: "application/pdf" }));
    return transfer;
  });
  const target = page.getByTestId("drop-target");
  await target.dispatchEvent("dragenter", { dataTransfer: data });
  await target.dispatchEvent("dragover", { dataTransfer: data });
  await expect(page.getByTestId("attach-drop")).toBeVisible();
  await shot(page, "drop", testInfo);
  await target.dispatchEvent("drop", { dataTransfer: data });
  await expect(page.getByTestId("attach-drop")).toHaveCount(0);
  await expect(tiles(page)).toHaveCount(1);
  await expect(tiles(page)).toContainText("Dropped.pdf");
});

test("the page fits at its width with a full tray", async ({ page }) => {
  await open(page);
  await pick(page, Array.from({ length: 6 }, (_, index) => ({ ...picture, name: `Photo ${index}.png` })));
  await expect(tiles(page)).toHaveCount(6);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(page.viewportSize()?.width);
});
