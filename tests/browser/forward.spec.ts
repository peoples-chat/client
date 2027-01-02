// SPDX-License-Identifier: AGPL-3.0-only
// Forwarding messages (#915) in the conversation of tests/browser/actions/, with the fake back end.
import { expect, type Locator, type Page, test, type TestInfo } from "@playwright/test";

declare global {
  interface Window {
    people: string[];
    letForwardGo: () => void;
  }
}

const shot = (page: Page, name: string, { project }: TestInfo) =>
  page.screenshot({ path: `evidence/915/${name}-${project.name}.png`, animations: "disabled" });

test.use({ timezoneId: "UTC" });

test.beforeEach(async ({ page }) => {
  await page.clock.setFixedTime(new Date("2026-03-02T09:30:00Z"));
  await page.emulateMedia({ reducedMotion: "reduce" });
});

const rows = (page: Page) => page.getByTestId("action-row");
const row = (page: Page, text: string) => rows(page).filter({ hasText: text });
const menu = (page: Page) => page.getByTestId("action-menu");
const sheet = (page: Page) => page.getByTestId("forward-sheet");
const chat = (page: Page, title: string) => sheet(page).getByRole("checkbox", { name: title });

/** What the last forward sent into each of its chats, newest last: the text and the names of the files of each message. */
async function forwardedInto(page: Page, count: number) {
  return page.evaluate(async (last) => {
    const [scopeId = "", , destinations = []] = window.fake.calls("sendForward").at(-1) ?? [];
    const chats: [string, string[]][][] = [];
    for (const groupIdHex of destinations) {
      const found = await window.fake.commands.timelineMessages(scopeId, { groupIdHex, limit: 200 });
      const messages = found.status === "ok" ? found.data.messages.filter(({ sender }) => sender === window.people[0]) : [];
      chats.push(
        messages
          .slice(-last)
          .map(({ plaintext, media }) => [plaintext, media.map((one) => (one.type === "accepted" ? one.reference.fileName : ""))]),
      );
    }
    return chats;
  }, count);
}

async function open(page: Page) {
  await page.goto("/tests/browser/actions/index.html?chat=Book%20club");
  await page.getByTestId("open-chat").click();
  await expect(rows(page).last()).toBeInViewport();
}

/** A message of Ana's: text, or a photo and a document under a caption. */
async function receive(page: Page, text: string, files: string[] = []) {
  await page.evaluate(
    ([said, names]) => {
      const [, ana] = window.people;
      const media = (names ?? []).map((fileName, attachmentIndex) => ({
        type: "accepted" as const,
        attachmentIndex,
        reference: {
          locators: [{ kind: "blossom-v1", value: `https://media.example/${fileName}` }],
          ciphertextSha256: "ab".repeat(32),
          plaintextSha256: (attachmentIndex + 1).toString(16).padStart(64, "0"),
          nonceHex: "33".repeat(12),
          fileName,
          mediaType: fileName.endsWith(".pdf") ? "application/pdf" : "image/jpeg",
          version: "v2" as const,
          sourceEpoch: "1",
          sourceEpochIdentity: null,
          dim: fileName.endsWith(".pdf") ? null : "1600x900",
          thumbhash: null,
        },
      }));
      const content = typeof said === "string" ? said : "";
      window.fake.receiveEvent(window.group, {
        timeline: {
          sender: ana,
          plaintext: content,
          media,
        },
      });
    },
    [text, files] as const,
  );
  await expect(rows(page).last()).toBeInViewport();
}

async function forwardFromMenu(page: Page, message: Locator) {
  await message.getByTestId("bubble").click({ button: "right" });
  await expect(menu(page)).toBeVisible();
  await menu(page).getByTestId("action-forward").click();
  await expect(sheet(page)).toBeVisible();
}

async function fits(page: Page, part: Locator) {
  const box = await part.boundingBox();
  const size = page.viewportSize();
  if (!box || !size) throw new Error("not shown");
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.y).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(size.width + 0.5);
  expect(box.y + box.height).toBeLessThanOrEqual(size.height + 0.5);
}

test("a message is forwarded from its menu to two chats", async ({ page }, testInfo) => {
  await open(page);
  await receive(page, "The next one is at Carla's.");
  await row(page, "at Carla's").getByTestId("bubble").click({ button: "right" });
  // After Reply, as in White Noise.
  const items = menu(page).getByRole("menuitem");
  await expect(items.nth(1)).toHaveText("Forward");
  await shot(page, "menu", testInfo);
  await menu(page).getByTestId("action-forward").click();

  await expect(sheet(page).getByRole("heading", { name: "Forward to" })).toBeVisible();
  await expect(sheet(page).getByTestId("forward-chat")).toHaveCount(5);
  await expect(sheet(page).getByTestId("forward-search")).toBeFocused();
  await expect(sheet(page).getByTestId("forward-send")).toBeDisabled();
  await chat(page, "Weekend trip").click();
  // The keyboard too: Tab to a chat, Space to choose it.
  await chat(page, "Neighbours").focus();
  await page.keyboard.press("Space");
  await expect(chat(page, "Weekend trip")).toHaveAttribute("aria-checked", "true");
  await expect(chat(page, "Neighbours")).toHaveAttribute("aria-checked", "true");
  await fits(page, sheet(page));
  await shot(page, "sheet", testInfo);

  // While it sends, the button is busy and the chats cannot be changed.
  await page.evaluate(() => {
    const gate = window.fake.hold("sendForward");
    window.letForwardGo = () => gate.release();
  });
  await sheet(page).getByTestId("forward-send").click();
  await expect(sheet(page).getByTestId("forward-send")).toHaveAttribute("aria-busy", "true");
  await expect(chat(page, "Ana")).toBeDisabled();
  await shot(page, "sending", testInfo);
  await page.evaluate(() => window.letForwardGo());
  await expect(sheet(page)).toBeHidden();
  const sent = await page.evaluate(() => window.fake.calls("sendTextWithClientToken").map(([, , text]) => text));
  expect(sent).toEqual(["The next one is at Carla's.", "The next one is at Carla's."]);
});

test("chats are searched, and five can be chosen at most", async ({ page }, testInfo) => {
  await open(page);
  await receive(page, "Hello all");
  await forwardFromMenu(page, row(page, "Hello all"));
  for (const title of ["Weekend trip", "Ana", "Book club", "Ben", "Neighbours"]) await chat(page, title).click();
  await expect(sheet(page).getByRole("checkbox", { checked: true })).toHaveCount(5);
  await sheet(page).getByTestId("forward-search").fill("zzz");
  await expect(sheet(page).getByTestId("empty-state")).toContainText("No matching chats");
  await shot(page, "no-matches", testInfo);
  await sheet(page).getByTestId("forward-search").fill("week");
  await expect(sheet(page).getByTestId("forward-chat")).toHaveCount(1);
  // Escape empties the search first, then closes.
  await page.keyboard.press("Escape");
  await expect(sheet(page).getByTestId("forward-chat")).toHaveCount(5);
  await page.keyboard.press("Escape");
  await expect(sheet(page)).toBeHidden();
});

test("the chats load, fail to load, and may be none", async ({ page }, testInfo) => {
  await open(page);
  await receive(page, "Hello all");
  await page.evaluate(() => {
    const gate = window.fake.hold("forwardDestinations");
    window.letForwardGo = () => gate.release();
  });
  await forwardFromMenu(page, row(page, "Hello all"));
  await expect(sheet(page).getByTestId("loading-state")).toBeVisible();
  await shot(page, "loading", testInfo);
  await page.evaluate(() => window.letForwardGo());
  await expect(sheet(page).getByTestId("forward-chat")).toHaveCount(5);
  await page.keyboard.press("Escape");

  await page.evaluate(() => window.fake.fail("chatListIds", { code: "ChatPresentationNotReady" }));
  await forwardFromMenu(page, row(page, "Hello all"));
  await expect(sheet(page).getByTestId("error-state")).toContainText("Couldn't load chats");
  await shot(page, "load-failed", testInfo);
  await sheet(page).getByTestId("error-state").getByRole("button").click();
  await expect(sheet(page).getByTestId("forward-chat")).toHaveCount(5);
  await page.keyboard.press("Escape");

  await page.evaluate(() => {
    window.fake.commands.chatListIds = async () => ({ status: "ok", data: [] });
  });
  await forwardFromMenu(page, row(page, "Hello all"));
  await expect(sheet(page).getByTestId("empty-state")).toContainText("No chats");
  await shot(page, "empty", testInfo);
});

test("files that are not available are named before anything is sent", async ({ page }, testInfo) => {
  await open(page);
  await receive(page, "Both files", ["harbour.jpg", "missing.pdf"]);
  const id = await page.getByTestId("timeline-row").filter({ hasText: "Both files" }).getAttribute("data-message-id");
  await page.evaluate(
    ([messageIdHex]) => {
      const target = { messageIdHex: messageIdHex ?? "", sourceMessageIdHex: messageIdHex ?? "", attachmentIndex: 1 };
      window.fake.setAttachment(window.group, target, { state: "unavailable" });
    },
    [id] as const,
  );
  await forwardFromMenu(page, row(page, "Both files"));
  await chat(page, "Weekend trip").click();
  await sheet(page).getByTestId("forward-send").click();
  const question = page.getByTestId("forward-unavailable");
  await expect(question).toContainText("These files aren’t available and will be left out:");
  await expect(question).toContainText("missing.pdf");
  await fits(page, question);
  await shot(page, "unavailable", testInfo);
  await question.getByTestId("confirm").click();
  await expect(sheet(page)).toBeHidden();
  expect(await forwardedInto(page, 1)).toEqual([[["Both files", ["harbour.jpg"]]]]);
});

test("a chat that fails stays chosen, with what went wrong", async ({ page }, testInfo) => {
  await open(page);
  await receive(page, "Hello all");
  await forwardFromMenu(page, row(page, "Hello all"));
  await chat(page, "Weekend trip").click();
  await chat(page, "Ana").click();
  await page.evaluate(() => window.fake.fail("sendTextWithClientToken", { code: "Runtime", details: "x" }));
  await sheet(page).getByTestId("forward-send").click();
  await expect(sheet(page).getByTestId("forward-error")).toHaveText("Send failed");
  await expect(sheet(page).getByRole("checkbox", { checked: true })).toHaveCount(1);
  await shot(page, "send-failed", testInfo);
  await sheet(page).getByTestId("forward-send").click();
  await expect(sheet(page)).toBeHidden();
});

test("several chosen messages are forwarded from the selection bar", async ({ page }, testInfo) => {
  await open(page);
  await receive(page, "First of two");
  await receive(page, "", ["harbour.jpg"]);
  await row(page, "First of two").getByTestId("bubble").click({ button: "right" });
  await menu(page).getByTestId("action-select").click();
  const bar = page.getByTestId("selection-bar");
  await page.getByTestId("choose-message").last().click();
  await expect(bar).toContainText("2 selected");
  await expect(bar.getByTestId("selection-forward")).toBeEnabled();
  await shot(page, "selection", testInfo);
  await bar.getByTestId("selection-forward").click();
  // Choosing ends as the sheet opens.
  await expect(bar).toBeHidden();
  await chat(page, "Neighbours").click();
  await sheet(page).getByTestId("forward-send").click();
  await expect(sheet(page)).toBeHidden();
  expect(await forwardedInto(page, 2)).toEqual([
    [
      ["First of two", []],
      ["", ["harbour.jpg"]],
    ],
  ]);
});
