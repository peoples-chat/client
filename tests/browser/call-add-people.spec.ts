// SPDX-License-Identifier: AGPL-3.0-only
// "Add people" in a group call (#1067, design audit P6): the header button of boards 1.7.4 (m-call-group) and 2.1.5
// (d-call), its sheet of the members not in the call with Ring again, and for an admin Add members (#924). A call of two
// has no such button. On the design's chats, where Familien is a group whose fake has this account and Bo in it; the test
// adds Cleo and Dani through the sheet. At both widths, light and dark.
import { expect, type Page, test, type TestInfo } from "@playwright/test";
import type { FakeBackend } from "../../src/backend/fake";
import { fakePeople } from "../../src/backend/fake/fixtures";

test.use({
  launchOptions: { args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"] },
  permissions: ["camera"],
});

const shot = (page: Page, name: string, { project }: TestInfo) =>
  page.screenshot({ path: `evidence/1067/${name}-${project.name}.png`, animations: "disabled" });
type WithFake = { fake: FakeBackend };

const [, bo, cleo, dani] = fakePeople.map((person) => person.accountIdHex);

async function fits(page: Page) {
  const { width, height } = page.viewportSize() ?? { width: 0, height: 0 };
  expect(await page.evaluate(() => [document.documentElement.scrollWidth, document.documentElement.scrollHeight])).toEqual([
    width,
    height,
  ]);
}

test.beforeEach(async ({ page }) => {
  // Calls are off on a device until turned on in Developer tools (#508).
  await page.addInitScript(() => localStorage.setItem("calls.enabled", "true"));
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.clock.install({ time: new Date(2026, 11, 5, 21, 40) });
});

async function openFamilien(page: Page) {
  await page.goto("/tests/browser/calls/index.html");
  await page.getByRole("button", { name: /^Familien/ }).first().click();
  await expect(page.getByTestId("chat-title")).toHaveText("Familien");
}

const join = (page: Page, callId: string, member: string | undefined) =>
  page.evaluate(([call, who]) => (window as unknown as WithFake).fake.calling.join(call, who), [callId, member ?? ""] as const);

const rungAgain = (page: Page, callId: string) =>
  page.evaluate((call) => (window as unknown as WithFake).fake.calling.rungAgain(call), callId);

const outNames = (page: Page) => page.getByTestId("call-not-in-call-member").locator(".ui-row-label").allTextContents();

/** Starts a group call in Familien that Bo joins; answers its id. */
async function inGroupCall(page: Page): Promise<string> {
  await openFamilien(page);
  await page.getByTestId("chat-call-group").click();
  const screen = page.getByTestId("call-group");
  const callId = (await screen.getAttribute("data-call-id")) ?? "";
  await join(page, callId, bo);
  await page.clock.runFor(1_500);
  await expect(screen).toHaveAttribute("data-phase", "connected");
  return callId;
}

/** Adds `people` to the group from the sheet's Add members, as an admin (#924); back on the Add people sheet. */
async function addMembers(page: Page, people: (string | undefined)[]) {
  await page.getByTestId("call-add-members").click();
  const picker = page.getByTestId("add-members-sheet");
  await expect(picker).toBeVisible();
  for (const id of people) await picker.getByTestId(`person-${id}`).click();
  await page.getByTestId("add-members-invite").click();
  await expect(picker).toHaveCount(0);
  await expect(page.getByTestId("call-add-people-sheet")).toBeVisible();
}

test("Add people lists the members not in the call; Ring again rings them under the same call; an admin adds members (1.7.4, 2.1.5)", async ({
  page,
}, testInfo) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const callId = await inGroupCall(page);

  // At the end of the header, as m-call-group and d-call draw it.
  const button = page.getByTestId("call-add-people");
  await expect(button).toHaveAccessibleName("Add people");
  const header = await page.locator(".call-header-group > *").evaluateAll((all) => all.at(-1)?.getAttribute("data-testid"));
  expect(header).toBe("call-add-people");
  await fits(page);
  await shot(page, "group-call-header", testInfo);

  await button.click();
  const sheet = page.getByTestId("call-add-people-sheet");
  await expect(sheet).toBeVisible();
  await expect(sheet.getByRole("heading", { name: "Add people" })).toBeVisible();
  // Everyone in the group is in the call: nobody to ring.
  await expect(page.getByTestId("call-everyone-in")).toHaveText("Everyone in the group is in the call.");
  await expect(page.getByTestId("call-ring-again")).toBeDisabled();

  // This account is an admin: it adds Cleo and Dani, who are then not in the call.
  await addMembers(page, [cleo, dani]);
  await expect.poll(() => outNames(page)).toEqual(["Cleo Hart", "Dani Roe"]);
  await expect(page.getByTestId("call-ring-again")).toBeEnabled();
  await fits(page);
  await shot(page, "add-people", testInfo);

  await page.getByTestId("call-ring-again").click();
  await expect(page.getByTestId("call-rang-again")).toHaveText("Ringing them again.");
  await expect(page.getByTestId("call-ring-again")).toBeDisabled();
  expect(await rungAgain(page, callId)).toBe(1);
  expect(await page.evaluate(() => (window as unknown as WithFake).fake.calls("ringAgain").map((args) => args[1]))).toEqual([
    callId,
  ]);
  await shot(page, "add-people-rang", testInfo);

  // Cleo joins: she leaves the list, and her tile comes.
  await join(page, callId, cleo);
  await page.clock.runFor(200);
  await expect.poll(() => outNames(page)).toEqual(["Dani Roe"]);
  await page.keyboard.press("Escape");
  await expect(sheet).toHaveCount(0);
  await expect(page.getByTestId("call-status")).toHaveText("3 people in the call");
  expect(errors).toEqual([]);
});

test("with four in the call it is full: the sheet says so and Ring again is off", async ({ page }, testInfo) => {
  const callId = await inGroupCall(page);
  await page.getByTestId("call-add-people").click();
  await addMembers(page, [cleo, dani]);
  // Cleo joins, and one more whom the fake's group does not list: four in the call, Dani not.
  await join(page, callId, cleo);
  await join(page, callId, fakePeople[4]?.accountIdHex);
  await page.clock.runFor(200);
  await expect(page.getByTestId("call-status")).toHaveText("4 people in the call");
  await expect.poll(() => outNames(page)).toEqual(["Dani Roe"]);
  await expect(page.getByTestId("call-add-people-full")).toContainText("Up to four people can be in a call.");
  await expect(page.getByTestId("call-ring-again")).toBeDisabled();
  await fits(page);
  await shot(page, "add-people-full", testInfo);
});

test("a member who is no admin can ring again but not add members", async ({ page }) => {
  // The fake's group behind the design's Familien.
  const familien = (2).toString(16).padStart(32, "0");
  await page.goto("/tests/browser/calls/index.html");
  await page.evaluate(
    ([self, group, admin]) => (window as unknown as WithFake).fake.setGroupAdmins(self, group, [admin]),
    [fakePeople[0]?.accountIdHex ?? "", familien, bo ?? ""] as const,
  );
  await page.getByRole("button", { name: /^Familien/ }).first().click();
  await page.getByTestId("chat-call-group").click();
  const callId = (await page.getByTestId("call-group").getAttribute("data-call-id")) ?? "";
  await page.getByTestId("call-add-people").click();
  await expect(page.getByTestId("call-add-people-sheet")).toBeVisible();
  await expect(page.getByTestId("call-not-in-call")).toBeVisible();
  // Bo has not answered yet: he is not in the call, and rings again.
  await expect.poll(() => outNames(page)).toEqual(["Bo Marsh"]);
  await expect(page.getByTestId("call-add-members")).toHaveCount(0);
  await page.getByTestId("call-ring-again").click();
  await expect(page.getByTestId("call-rang-again")).toBeVisible();
  expect(await rungAgain(page, callId)).toBe(1);
});

test("a call of two has no Add people", async ({ page }) => {
  await page.goto("/tests/browser/calls/index.html?call=answered");
  const screen = page.getByTestId("call-voice");
  await expect(screen).toBeVisible();
  await page.clock.runFor(3_500);
  await expect(screen).toHaveAttribute("data-phase", "connected");
  await expect(page.getByTestId("call-add-people")).toHaveCount(0);
});
