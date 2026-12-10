// SPDX-License-Identifier: AGPL-3.0-only
// "Bring your people", step 2 of a sign-up on a phone (#397, board 7.1.3; the design's m-invite), in the app as main.tsx
// starts it. White Noise has no such step. A computer opens the list with its pane (#396).
import { expect, type Page, test, type TestInfo } from "@playwright/test";
import { fakePeople } from "../../src/backend/fake/fixtures";
import { bringPeopleKey } from "../../src/features/onboarding/signUpDraft";

const [ava] = fakePeople;
if (!ava) throw new Error("the fake knows nobody");

const isDesktop = ({ project }: TestInfo) => project.name.startsWith("desktop");
const shot = (page: Page, name: string, { project }: TestInfo) =>
  page.screenshot({ path: `evidence/397/${name}-${project.name}.png`, animations: "disabled" });

type Command = Parameters<Window["fake"]["calls"]>[0];
const calls = (page: Page, name: Command) => page.evaluate((command) => window.fake.calls(command), name);

function watch(page: Page): string[] {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });
  return errors;
}

async function fits(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(page.viewportSize()?.width);
}

/** A new install on a phone, its owner not yet asked about notifications, and Create profile filled in. */
async function createProfile(page: Page) {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/?new&phone");
  await page.getByTestId("create-account").click();
  await page.getByTestId("name").fill("Nora Vind");
}

test("after Create profile, step 2 of 2 brings people, and Do this later lands on the list", async ({ page }, testInfo) => {
  const errors = watch(page);
  await createProfile(page);
  if (isDesktop(testInfo)) {
    // A computer has no step: the list opens with its pane.
    await expect(page.getByTestId("create-profile-step")).toHaveCount(0);
    await page.getByTestId("continue").click();
    await expect(page.getByTestId("shell")).toBeVisible();
    await expect(page.getByTestId("bring-people-pane")).toBeVisible();
    await expect(page.getByTestId("bring-people")).toHaveCount(0);
    await fits(page);
    await shot(page, "computer-no-step", testInfo);
    expect(errors).toEqual([]);
    return;
  }
  await expect(page.getByTestId("create-profile-step")).toHaveText("Step 1 of 2");
  await fits(page);
  await shot(page, "create-profile-step-1", testInfo);

  await page.getByTestId("continue").click();
  const step = page.getByTestId("bring-people");
  await expect(step).toBeVisible();
  await expect(step.getByRole("heading", { level: 1 })).toHaveText("Bring your people");
  await expect(step.getByTestId("bring-people-step")).toHaveText("Step 2 of 2");
  await expect(step).toContainText(
    "Your contacts are never uploaded, so peoples.chat cannot find your friends for you. Send each of them a link. They land in a chat with you.",
  );
  await expect(step.getByTestId("bring-people-share")).toHaveText("Send my invite link");
  await expect(step.getByTestId("bring-people-here")).toHaveText("Add someone who is here");
  await expect(step.getByTestId("bring-people-later")).toHaveText("Do this later");
  await expect(step.getByTestId("bring-people-share")).toBeEnabled();
  await fits(page);
  await shot(page, "bring-people", testInfo);
  // Not asked yet: the question comes after the first share or message.
  expect(await calls(page, "askToNotify")).toEqual([]);

  await page.getByTestId("bring-people-later").click();
  await expect(page.getByTestId("shell")).toBeVisible();
  await expect(page.getByTestId("first-invite")).toBeVisible();
  await expect(step).toHaveCount(0);
  expect(await calls(page, "askToNotify")).toEqual([]);
  await shot(page, "after-do-this-later", testInfo);
  expect(errors).toEqual([]);
});

test("Send my invite link shares in one tap, ends on Invite sent, whose Go to my chats asks to notify", async ({ page }, testInfo) => {
  test.skip(isDesktop(testInfo), "a computer has no step");
  await createProfile(page);
  await page.getByTestId("continue").click();
  await expect(page.getByTestId("bring-people-share")).toBeEnabled();
  await page.getByTestId("bring-people-share").click();
  // #409, board 7.1.6.
  const sent = page.getByTestId("invite-sent");
  await expect(sent).toBeVisible();
  await expect(sent.getByRole("heading", { level: 1 })).toHaveText("Invite sent");
  await expect(sent.getByTestId("invite-sent-reason")).toBeVisible();
  expect(await calls(page, "makeInvite")).toHaveLength(1);
  expect(await calls(page, "askToNotify")).toEqual([]);
  await sent.getByTestId("invite-sent-done").click();
  await expect(sent).toHaveCount(0);
  await expect(page.getByTestId("shell")).toBeVisible();
  await expect.poll(() => calls(page, "askToNotify")).toHaveLength(1);
  // The card about people now says the invite is out (#396).
  await expect(page.getByTestId("first-invite")).toHaveAttribute("data-card", "out");
  await shot(page, "after-share", testInfo);
});

test("a restart during the step returns to it once, and not again", async ({ page }, testInfo) => {
  test.skip(isDesktop(testInfo), "a computer has no step");
  // A reload is a new fake, which forgets a profile made in the page: the fake's own profile is the one that owes the step,
  // as a sign-up leaves it.
  await page.goto("/?phone");
  await expect(page.getByTestId("shell")).toBeVisible();
  await page.evaluate(
    ([key, accountIdHex]) => localStorage.setItem(key, JSON.stringify({ accountIdHex, returned: false })),
    [bringPeopleKey, ava.accountIdHex] as const,
  );
  await page.reload();
  await expect(page.getByTestId("bring-people")).toBeVisible();
  await page.reload();
  await expect(page.getByTestId("shell")).toBeVisible();
  await expect(page.getByTestId("bring-people")).toHaveCount(0);
  expect(await page.evaluate((key) => localStorage.getItem(key), bringPeopleKey)).toBeNull();
});
