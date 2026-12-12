// SPDX-License-Identifier: AGPL-3.0-only
// "Add someone who is here" (#392): the code with a one-time invite link from New chat, its renewal once somebody joined,
// "Turn off link", and "Your code" with the profile link. White Noise has no invite links (docs/invite-protocol.md).
import { expect, type Page, test, type TestInfo } from "@playwright/test";
import { fakePeople } from "../../src/backend/fake/fixtures";
import { toSettings } from "./shell/toSettings";

const isDesktop = ({ project }: TestInfo) => project.name.startsWith("desktop");
const shot = (page: Page, name: string, { project }: TestInfo) =>
  page.screenshot({ path: `evidence/392/${name}-${project.name}.png`, animations: "disabled" });
/** Somebody the account has no chat with. */
const stranger = "5a".repeat(32);

/** Nothing sticks out of the screen, or of the sheet. */
async function fits(page: Page) {
  const { width, height } = page.viewportSize() ?? { width: 0, height: 0 };
  expect(await page.evaluate(() => [document.documentElement.scrollWidth, document.documentElement.scrollHeight])).toEqual([width, height]);
  expect(await page.evaluate(() => [...document.querySelectorAll(".ui-modal-body")].every((box) => box.scrollWidth <= box.clientWidth))).toBe(
    true,
  );
}

/** The stranger opens the invite link with `token`, as `backend.inviting.join` makes it happen. */
const join = (page: Page, token: string) =>
  page.evaluate(({ value, joiner }) => window.backend.inviting.join(value, joiner), { value: token, joiner: stranger });

function watch(page: Page): string[] {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  return errors;
}

/** A phone, or a computer; the shared links are kept, as the browser's share sheet cannot be pressed. */
async function open(page: Page, testInfo: TestInfo) {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.addInitScript(() => {
    const shared: string[] = [];
    Object.assign(window, { shared });
    Object.defineProperty(navigator, "share", { value: async ({ text }: { text: string }) => void shared.push(text) });
  });
  await page.goto(`/tests/browser/lock/index.html?${isDesktop(testInfo) ? "computer" : ""}`);
}

/** The link the code holds, as "Share my invite link instead" sends it: to the phone's share sheet, or the browser's. */
async function sharedLink(page: Page): Promise<string> {
  await expect(page.getByTestId("invite-code")).toHaveAttribute("data-state", "ready");
  const sent = () =>
    page.evaluate(() => [
      ...(window as unknown as { shared: string[] }).shared,
      ...window.backend.calls("shareOut").map((call) => (call[0] as { text: string }).text),
    ]);
  const before = (await sent()).length;
  await page.getByTestId("share-invite-link").click();
  await expect.poll(async () => (await sent()).length).toBe(before + 1);
  // With the words of #393 before it.
  const text = (await sent()).at(-1) ?? "";
  expect(text).toMatch(/^I am on peoples\.chat now\. Tap to chat with me: https:\/\//);
  return text.slice(text.indexOf("https://"));
}

test("from New chat: the code with an invite link, renewed once somebody joined, and turned off", async ({ page }, testInfo) => {
  const errors = watch(page);
  await open(page, testInfo);
  await page.getByTestId("new-chat").click();
  await expect(page.getByTestId("new-chat-add-here")).toHaveText(/Add someone who is here/);
  await page.getByTestId("new-chat-add-here").click();
  const sheet = page.getByTestId("add-here");
  await expect(sheet.getByRole("heading", { name: "Add someone who is here" })).toBeVisible();
  // A phone scans beside its code; a computer has no camera to.
  await expect(page.getByTestId("add-here-scan")).toHaveCount(isDesktop(testInfo) ? 0 : 1);
  await expect(sheet.getByText("Ask them to point their camera at this code. You both land in a chat together.")).toBeVisible();
  await expect(page.getByTestId("turn-off-link")).toBeVisible();
  const first = await sharedLink(page);
  expect(first).toMatch(new RegExp(`^https://on\\.peoples\\.chat/${fakePeople[0]?.npub}#[A-Za-z0-9_-]{22}$`));
  await fits(page);
  await shot(page, "invite-code", testInfo);

  // Somebody scanned it: the chat is there, and the next person gets a new code.
  const token = first.split("#")[1] ?? "";
  expect(await join(page, token)).toBe(true);
  // One toast, the app's (#394); the screen shows the new code.
  await expect(page.getByTestId("toast")).toHaveCount(1);
  await expect(page.getByTestId("toast")).toContainText("joined from your invite");
  const second = await sharedLink(page);
  expect(second).not.toBe(first);
  await shot(page, "renewed", testInfo);

  await page.getByTestId("turn-off-link").click();
  await expect(page.getByTestId("invite-off")).toBeVisible();
  await fits(page);
  await shot(page, "link-off", testInfo);
  // A token that comes after it was turned off leads to a request.
  expect(await join(page, second.split("#")[1] ?? "")).toBe(false);
  await page.getByTestId("new-invite-code").click();
  expect(await sharedLink(page)).not.toBe(second);
  expect(errors).toEqual([]);
});

test("Your code: the same screen with the profile link", async ({ page }, testInfo) => {
  const errors = watch(page);
  await open(page, testInfo);
  await toSettings(page, isDesktop(testInfo));
  await page.getByTestId("open-share").click();
  const sheet = page.getByTestId("add-here");
  await expect(sheet.getByRole("heading", { name: "Add someone who is here" })).toBeVisible();
  await expect(sheet.getByRole("img", { name: "Profile QR code" })).toBeVisible();
  await expect(page.getByTestId("invite-code")).toHaveCount(0);
  await expect(page.getByTestId("share-picture")).toBeVisible();
  await fits(page);
  await shot(page, "your-code", testInfo);
  expect(errors).toEqual([]);
});

test("an opened invite link starts the chat and opens it", async ({ page }, testInfo) => {
  const errors = watch(page);
  const person = fakePeople[3];
  await page.emulateMedia({ reducedMotion: "reduce" });
  const link = `https://on.peoples.chat/${person?.npub}#AbCdEfGhIjKlMnOpQrSt-_`;
  // A link reaches the fake through a phone: at computer width, a tablet.
  await page.goto(`/tests/browser/lock/index.html?link=${encodeURIComponent(link)}`);
  await expect(page.getByTestId("chat-title")).toHaveText("Dani Roe");
  await expect(page.getByTestId("profile-sheet")).toHaveCount(0);
  expect(await page.evaluate(() => window.backend.calls("sendInviteToken").length)).toBe(1);
  await fits(page);
  await shot(page, "opened-invite", testInfo);
  expect(errors).toEqual([]);
});
