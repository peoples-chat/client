// SPDX-License-Identifier: AGPL-3.0-only
// No White Noise source. What 0.1.16 kept in the web view's IndexedDB of the files pictures were cut from is the
// core's after the first start: handed over once, and then gone from the web view (src/backend/originals.ts).
import { expect, test } from "@playwright/test";

const key = "ab".repeat(32);

test("the files pictures were cut from move from the web view to the core at the first start", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByText("Weekend trip")).toBeVisible();
  // As 0.1.16 left it: one that can be read, and one that cannot.
  await page.evaluate(
    (key) =>
      new Promise<void>((resolve, reject) => {
        const request = indexedDB.open("peoples-chat-originals", 1);
        request.onupgradeneeded = () => request.result.createObjectStore("avatars");
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
          const db = request.result;
          const written = db.transaction("avatars", "readwrite");
          const store = written.objectStore("avatars");
          const crop = { side: 320, zoom: 1.5, offset: { x: 10, y: -20 } };
          store.put({ blob: new Blob(["the uncropped file"], { type: "image/jpeg" }), crop, src: null, pending: false }, key);
          store.put({ crop }, "group:abc");
          written.oncomplete = () => {
            db.close();
            resolve();
          };
          written.onerror = () => reject(written.error);
        };
      }),
    key,
  );

  await page.reload();
  await expect(page.getByText("Weekend trip")).toBeVisible();
  await expect
    .poll(() => page.evaluate(async (key) => (await window.fake.commands.originalPicture(key))?.data ?? null, key))
    .toBe(Buffer.from("the uncropped file").toString("base64"));
  expect(await page.evaluate((key) => window.fake.commands.originalPicture(key), key)).toMatchObject({
    mediaType: "image/jpeg",
    crop: { side: 320, zoom: 1.5, offset: { x: 10, y: -20 } },
    src: null,
    pending: false,
  });
  // The one that could not be read is nobody's, and the web view keeps none of it.
  expect(await page.evaluate(() => window.fake.calls("keepOriginalPicture").length)).toBe(1);
  await expect
    .poll(() => page.evaluate(async () => (await indexedDB.databases()).map(({ name }) => name)))
    .not.toContain("peoples-chat-originals");
});
