// SPDX-License-Identifier: AGPL-3.0-only
// UI spec P0 card 9 (boards 7.2.2 and 7.2.3) in the browser, in the app as main.tsx starts it: somebody opens a one-time
// invite link before having a profile, adds a name, and is in the chat with the inviter. A restart in between keeps the
// invite; a link without a token leads to the ordinary Welcome; with a profile, the link opens the chat at once. At both
// widths in light and dark (evidence/398). White Noise has no invite links.
import { expect, type Page, test, type TestInfo } from "@playwright/test";
import { fakePeople } from "../../src/backend/fake/fixtures";
import type { FakeBackend } from "../../src/backend/fake";

declare global {
  interface Window {
    fake: FakeBackend;
    backend: FakeBackend;
  }
}

const isDesktop = ({ project }: TestInfo) => project.name.startsWith("desktop");
const shot = (page: Page, name: string, { project }: TestInfo) =>
  page.screenshot({ path: `evidence/398/${name}-${project.name}.png`, animations: "disabled" });

/** Bo Marsh, of the fake's people, invites. */
const inviter = fakePeople[1]?.npub ?? "";
const token = "Ab-_0123456789abcdefgh";
const inviteLink = `https://on.peoples.chat/${inviter}#${token}`;
const profileLink = `https://on.peoples.chat/${inviter}`;

/** The app on a phone, or on a computer, as the project is; with `search` besides. */
const app = (info: TestInfo, search: string) => `/?${search}${isDesktop(info) ? "" : "&phone"}`;

async function fits(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(page.viewportSize()?.width);
}

/** The tokens the app sent, as the back end received them. */
const sentTokens = (page: Page, fake: "fake" | "backend" = "fake") =>
  page.evaluate((name) => window[name].calls("sendInviteToken").map(([, , sent]) => sent), fake);

test.beforeEach(async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
});

test("a link with a token and no profile leads to the inviter's welcome, then the chat; a restart keeps it", async ({ page }, info) => {
  await page.goto(app(info, `new&link=${encodeURIComponent(inviteLink)}`));

  // 7.2.2: the inviter in place of Welcome.
  const welcome = page.getByTestId("invited-welcome");
  await expect(welcome).toBeVisible();
  await expect(page.getByTestId("welcome")).toHaveCount(0);
  await expect(welcome.getByTestId("invited-title")).toHaveText("Bo Marsh invited you");
  await expect(welcome).toContainText("Add your name and you are in. Bo is waiting in your first chat.");
  await expect(welcome.getByTestId("invited-photo")).toContainText("Add a photo");
  await expect(welcome.getByTestId("continue")).toHaveText("Continue");
  await expect(welcome.getByTestId("invited-sign-in")).toHaveText("I already have a profile");
  // No step back to a Welcome, and nothing of "Your profile".
  await expect(welcome.getByTestId("onboarding-back")).toHaveCount(0);
  await fits(page);
  await shot(page, "1-invited-welcome", info);

  // A restart in between: the link is not opened again, and the welcome and the name are kept.
  await welcome.getByTestId("name").fill("Nora Vind");
  await expect.poll(() => page.evaluate(() => localStorage.getItem("onboarding.signUpDraft") ?? "")).toContain("Nora Vind");
  await page.goto(app(info, "new"));
  await expect(welcome).toBeVisible();
  await expect(welcome.getByTestId("invited-title")).toHaveText("Bo Marsh invited you");
  await expect(welcome.getByTestId("name")).toHaveValue("Nora Vind");

  // After the name: the chat with the inviter, with the token sent in it.
  await welcome.getByTestId("continue").click();
  const conversation = page.getByTestId("conversation");
  await expect(conversation).toBeVisible();
  await expect(page.getByTestId("chat-title")).toHaveText("Bo Marsh");
  expect(await sentTokens(page)).toEqual([token]);

  // 7.2.3: the line, and the quick replies above the message field.
  await expect(conversation.getByTestId("invited-line")).toHaveText("Bo invited you. Say hello.");
  await expect(conversation.getByTestId("encrypted-line")).toBeVisible();
  const replies = conversation.getByTestId("quick-reply");
  await expect(replies).toHaveText(["Hi Bo!", "I am here"]);
  await expect(replies.first()).toBeEnabled();
  // No "Bring your people" step, and no question about notifications before the first message (#397).
  await expect(page.getByTestId("notification-prompt")).toHaveCount(0);
  await fits(page);
  await shot(page, "2-invited-first-chat", info);

  // The invite is used: a restart does not lead to the welcome again.
  expect(await page.evaluate(() => localStorage.getItem("onboarding.signUpDraft"))).toBeNull();

  // A tap sends an ordinary message, and the replies go.
  await replies.last().click();
  await expect(conversation.getByTestId("timeline-row").filter({ hasText: "I am here" })).toBeVisible();
  await expect(conversation.getByTestId("quick-replies")).toHaveCount(0);
  await expect(conversation.getByTestId("invited-line")).toBeVisible();
  await shot(page, "3-after-quick-reply", info);
});

test("a link without a token leads to the ordinary Welcome", async ({ page }, info) => {
  await page.goto(app(info, `new&link=${encodeURIComponent(profileLink)}`));
  await expect(page.getByTestId("welcome")).toBeVisible();
  await expect(page.getByTestId("create-account")).toBeVisible();
  await expect(page.getByTestId("invited-welcome")).toHaveCount(0);
});

test("I already have a profile leads to signing in, and back to the inviter's welcome", async ({ page }, info) => {
  await page.goto(app(info, `new&link=${encodeURIComponent(inviteLink)}`));
  await page.getByTestId("invited-sign-in").click();
  await expect(page.getByTestId("invited-welcome")).toHaveCount(0);
  await expect(page.getByTestId("welcome-back").or(page.getByTestId("sign-in-screen"))).toBeVisible();
  await page.getByTestId("onboarding-back").click();
  await expect(page.getByTestId("invited-welcome")).toBeVisible();
});

/**
 * The app with profiles and chats, opened with `link` (tests/browser/lock): its accounts are the first three of the fake's
 * people, so Dani Roe is somebody else.
 */
const withProfile = (info: TestInfo, link: string) =>
  `/tests/browser/lock/index.html?link=${encodeURIComponent(link)}${isDesktop(info) ? "&computer" : ""}`;
const dani = fakePeople[3]?.npub ?? "";

test("with a profile, a link with a token opens the chat directly", async ({ page }, info) => {
  await page.goto(withProfile(info, `https://on.peoples.chat/${dani}#${token}`));
  const conversation = page.getByTestId("conversation");
  await expect(conversation).toBeVisible();
  await expect(page.getByTestId("chat-title")).toHaveText("Dani Roe");
  await expect(conversation.getByTestId("invited-line")).toHaveText("Dani invited you. Say hello.");
  await expect(page.getByTestId("profile-sheet")).toHaveCount(0);
  await expect(page.getByTestId("invited-welcome")).toHaveCount(0);
  expect(await sentTokens(page, "backend")).toEqual([token]);
});

test("with a profile, a link without a token opens the profile, as before", async ({ page }, info) => {
  await page.goto(withProfile(info, `https://on.peoples.chat/${dani}`));
  await expect(page.getByTestId("profile-sheet")).toBeVisible();
  await expect(page.getByTestId("conversation")).toHaveCount(0);
  expect(await sentTokens(page, "backend")).toEqual([]);
});

test("an invite of the active profile's own opens that profile, and sends nothing", async ({ page }, info) => {
  await page.goto(withProfile(info, `https://on.peoples.chat/${fakePeople[0]?.npub}#${token}`));
  await expect(page.getByTestId("profile-sheet")).toBeVisible();
  await expect(page.getByTestId("conversation")).toHaveCount(0);
  expect(await sentTokens(page, "backend")).toEqual([]);
});
