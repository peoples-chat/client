// SPDX-License-Identifier: AGPL-3.0-only
// UI spec P0 card 5 (boards 7.1.9 and 7.1.10) in the browser: somebody joins by the account's invite link. The toast and
// the row marked New, the first chat with its lines and quick replies, and the chat after a quick reply, at both widths in
// light and dark (evidence/394).
import { expect, type Page, test, type TestInfo } from "@playwright/test";
import { seedChats } from "../../src/backend/fake/chats";
import { fakePeople } from "../../src/backend/fake/fixtures";
import type { FakeBackend } from "../../src/backend/fake";

declare global {
  interface Window {
    backend: FakeBackend;
  }
}

const shot = (page: Page, name: string, { project }: TestInfo) =>
  page.screenshot({ path: `evidence/394/${name}-${project.name}.png`, animations: "disabled" });
const isDesktop = ({ project }: TestInfo) => project.name.startsWith("desktop");

const self = fakePeople[0]?.accountIdHex ?? "";
const peers = new Set(seedChats(self).flatMap(({ presentation }) => presentation.peerId ?? []));
const stranger = fakePeople.slice(1).find(({ accountIdHex }) => !peers.has(accountIdHex))?.accountIdHex ?? "";

/** The app with the chats; then Mor opens the account's link. Answers the chat's id. */
async function joined(page: Page, info: TestInfo): Promise<string> {
  await page.goto(`/tests/browser/lock/index.html${isDesktop(info) ? "?computer" : ""}`);
  await expect(page.getByTestId("chats")).toBeVisible();
  // The active account's scope is open once the list has its rows.
  await expect(page.locator("button.chat-open").first()).toBeVisible();
  return page.evaluate(async (joiner) => {
    const { backend } = window;
    let groupIdHex = "";
    const stop = await backend.listen("inviteJoined", (event) => {
      groupIdHex = event.groupIdHex;
    });
    const token = backend.inviting.invite("Mor");
    if (token === null || !backend.inviting.join(token, joiner)) throw new Error("nobody joined");
    stop();
    return groupIdHex;
  }, stranger);
}

test("the inviter is told at once, and the first message is one tap", async ({ page }, info) => {
  const groupIdHex = await joined(page, info);
  const row = page.getByTestId(`chat-${groupIdHex}`);

  // 7.1.9: the toast, and the chat on top of the list, marked New, saying to say hello.
  await expect(page.getByTestId("toast")).toContainText("Mor joined from your invite");
  await expect(row.getByTestId("row-preview-text")).toHaveText("Joined from your invite. Say hello.");
  await expect(row.getByTestId("chat-row-new")).toHaveText("New");
  await shot(page, "1-joined-list", info);

  // 7.1.10: the line above the encryption line, and the quick replies above the message field.
  // Hidden, not removed: React removes the toast itself when it expires, and throws if the node is already gone.
  await page.getByTestId("toast").evaluate((toast) => {
    toast.style.display = "none";
  });
  await row.click();
  const conversation = page.getByTestId("conversation");
  await expect(conversation.getByTestId("invite-joined-line")).toHaveText("Mor joined from your invite link");
  await expect(conversation.getByTestId("encrypted-line")).toHaveText("Messages and calls here are end-to-end encrypted");
  const replies = conversation.getByTestId("quick-reply");
  await expect(replies).toHaveText(["Hi Mor!", "You made it"]);
  await expect(replies.first()).toBeEnabled();
  // No row is wider than the screen.
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(page.viewportSize()?.width);
  await shot(page, "2-first-chat", info);

  // A tap sends an ordinary message, and the replies go.
  await replies.first().click();
  await expect(conversation.getByTestId("timeline-row").filter({ hasText: "Hi Mor!" })).toBeVisible();
  await expect(conversation.getByTestId("quick-replies")).toHaveCount(0);
  await expect(conversation.getByTestId("invite-joined-line")).toBeVisible();
  if (isDesktop(info)) await expect(row.getByTestId("chat-row-new")).toHaveCount(0);
  await shot(page, "3-after-quick-reply", info);
});
