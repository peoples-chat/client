// SPDX-License-Identifier: AGPL-3.0-only
// The call log (#999): boards 1.7.1 (m-calls) and 2.1.6 (d-calls), at both widths, light and dark, over the fake back
// end's log (src/backend/fake/areas/calls.ts) with the design's calls (src/features/calls/log/fixtures.ts).
import { expect, type Page, test, type TestInfo } from "@playwright/test";

test.beforeEach(async ({ page }) => {
  // Calls are off on a device until turned on in Developer tools (#508).
  await page.addInitScript(() => localStorage.setItem("calls.enabled", "true"));
});

test.use({ timezoneId: "Europe/Copenhagen", locale: "en-GB" });

const shot = (page: Page, name: string, { project }: TestInfo) =>
  page.screenshot({ path: `evidence/999/${name}-${project.name}.png`, animations: "disabled" });

const isPhone = (testInfo: TestInfo) => testInfo.project.name.startsWith("phone");

async function fits(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(page.viewportSize()?.width);
}

async function open(page: Page, testInfo: TestInfo, query = "calllog") {
  await page.emulateMedia({ reducedMotion: "reduce" });
  // Saturday 5 December 2026, 21:40: the board's Yesterday, Monday and 14 Nov.
  await page.clock.install({ time: new Date(2026, 11, 5, 21, 40) });
  // The page's clock stands still: a call rung from here rings out after 30 s on it, and with a running clock a busy
  // machine could let it end before the test had read it ringing (#1073, #1075).
  await page.clock.pauseAt(new Date(2026, 11, 5, 21, 40, 1));
  await page.goto(`/tests/browser/calls/index.html?${query}`);
  await page.getByTestId(isPhone(testInfo) ? "tab-calls" : "rail-calls").click();
  await expect(page.getByTestId("call-log")).toBeVisible();
}

const names = (page: Page) => page.getByTestId("call-log-name").allTextContents();

test("the log as the board: rows, All and Missed, call-back buttons and New call (1.7.1, 2.1.6)", async ({ page }, testInfo) => {
  await open(page, testInfo);
  await expect(page.getByRole("heading", { name: "Calls", level: 1 })).toBeVisible();
  await expect(page.getByRole("button", { name: "New call" })).toBeVisible();
  await expect(page.getByTestId("call-log-all")).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByTestId("call-log-missed")).toHaveAttribute("aria-pressed", "false");
  await expect
    .poll(() => names(page))
    .toEqual(["Astrid Holm", "Familien", "Jonas Kjær", "Sofie Lund", "Astrid Holm", "Astrid Holm", "Lars Bak"]);
  const row = (id: string) => page.getByTestId(`call-log-row-${id}`);
  await expect(row("astrid-today").getByTestId("call-log-kind")).toHaveText("Outgoing");
  await expect(row("astrid-today").getByTestId("call-log-time")).toHaveText("13:10");
  await expect(row("familien-yesterday").getByTestId("call-log-kind")).toHaveText("Incoming group call");
  await expect(row("familien-yesterday").getByTestId("call-log-time")).toHaveText("Yesterday");
  await expect(row("jonas-monday").getByTestId("call-log-kind")).toHaveText("Missed");
  await expect(row("jonas-monday").getByTestId("call-log-time")).toHaveText("Monday");
  await expect(row("lars-14-nov").getByTestId("call-log-time")).toHaveText("14 Nov");
  // A missed call is red, name and all; another is not.
  const color = (id: string) => row(id).getByTestId("call-log-name").evaluate((element) => getComputedStyle(element).color);
  expect(await color("jonas-monday")).not.toBe(await color("sofie-monday"));
  await expect(page.getByTestId("call-back-astrid-today")).toHaveAccessibleName("Call Astrid Holm");
  // A group calls back too, since the mesh (#1013).
  await expect(page.getByTestId("call-back-familien-yesterday")).toHaveAccessibleName("Call Familien");
  // The buttons are big enough to touch.
  const box = await page.getByTestId("call-back-astrid-today").boundingBox();
  expect(box?.width).toBeGreaterThanOrEqual(44);
  expect(box?.height).toBeGreaterThanOrEqual(44);
  // No call link: that waits for Brian.
  await expect(page.getByText("Create a call link")).toHaveCount(0);
  if (!isPhone(testInfo)) {
    // d-calls: the newest call's person beside the list.
    await expect(page.getByTestId("call-details-name")).toHaveText("Astrid Holm");
    await expect(page.getByTestId("call-recent").getByRole("listitem")).toHaveCount(3);
  }
  await fits(page);
  await shot(page, "log", testInfo);

  await page.getByTestId("call-log-missed").click();
  await expect.poll(() => names(page)).toEqual(["Jonas Kjær", "Astrid Holm"]);
  await fits(page);
  await shot(page, "log-missed", testInfo);
});

test("a call's page: Voice call, Video call, Message and the Recent calls (2.1.6)", async ({ page }, testInfo) => {
  await open(page, testInfo);
  await page.getByTestId("call-log-open-astrid-today").click();
  const details = page.getByTestId("call-details");
  await expect(details.getByTestId("call-details-name")).toHaveText("Astrid Holm");
  await expect(details.getByTestId("call-details-voice")).toHaveText("Voice call");
  await expect(details.getByTestId("call-details-video")).toHaveText("Video call");
  await expect(details.getByTestId("call-details-message")).toHaveText("Message");
  const recent = details.getByTestId("call-recent");
  await expect(recent.getByRole("heading", { name: "Recent calls" })).toBeVisible();
  await expect(recent.getByTestId("call-recent-astrid-today")).toContainText("Outgoing voice call");
  await expect(recent.getByTestId("call-recent-astrid-today")).toContainText("Today 13:10");
  await expect(recent.getByTestId("call-recent-astrid-today")).toContainText("12 min");
  await expect(recent.getByTestId("call-recent-astrid-18-nov")).toContainText("Incoming video call");
  await expect(recent.getByTestId("call-recent-astrid-18-nov")).toContainText("18 Nov 19:02");
  await expect(recent.getByTestId("call-recent-astrid-18-nov")).toContainText("41 min");
  await expect(recent.getByTestId("call-recent-astrid-15-nov")).toContainText("Missed voice call");
  await expect(recent.getByTestId("call-recent-astrid-15-nov")).toContainText("15 Nov 08:15");
  if (isPhone(testInfo)) await expect(page.getByTestId("back")).toBeVisible();
  await fits(page);
  await shot(page, "details", testInfo);

  await page.getByTestId("call-details-message").click();
  await expect(page.getByTestId("shell")).toHaveAttribute("data-section", "chats");
});

test("a group's page has Voice call, Video call and Message: a group call since the mesh (#1013)", async ({ page }, testInfo) => {
  await open(page, testInfo);
  await page.getByTestId("call-log-open-familien-yesterday").click();
  await expect(page.getByTestId("call-details-name")).toHaveText("Familien");
  await expect(page.getByTestId("call-details-message")).toBeVisible();
  await expect(page.getByTestId("call-recent-familien-yesterday")).toContainText("Incoming video call");
  await page.getByTestId("call-details-video").click();
  await expect(page.getByTestId("call-group")).toHaveAttribute("data-phase", "ringingOut");
  await expect(page.getByTestId("call-name")).toHaveText("Familien");
});

test("calling back rings the person, and the call joins the log when it ends", async ({ page }, testInfo) => {
  await open(page, testInfo);
  await page.getByTestId("call-back-sofie-monday").click();
  await expect(page.getByTestId("call-voice")).toHaveAttribute("data-phase", "ringingOut");
  await expect(page.getByTestId("call-name")).toHaveText("Sofie Lund");
  await page.getByTestId("call-end").click();
  await expect(page.getByTestId("call-voice")).toHaveCount(0);
  await expect.poll(async () => (await names(page))[0]).toBe("Sofie Lund");
  await expect(page.getByTestId("call-log-kind").first()).toHaveText("Outgoing");
});

test("a call that rang out here comes in at the top as missed", async ({ page }, testInfo) => {
  await open(page, testInfo);
  await page.getByTestId("call-log-missed").click();
  await expect.poll(() => names(page)).toEqual(["Jonas Kjær", "Astrid Holm"]);
  const callId = await page.evaluate(() => (window as unknown as { fake: { calling: { ring(): string } } }).fake.calling.ring());
  await expect(page.getByTestId("call-incoming")).toBeVisible();
  await page.evaluate(
    (id) => (window as unknown as { fake: { calling: { hangUp(id: string): void } } }).fake.calling.hangUp(id),
    callId,
  );
  await expect.poll(() => names(page)).toEqual(["Astrid Holm", "Jonas Kjær", "Astrid Holm"]);
  await expect(page.getByTestId(`call-log-row-${callId}`)).toHaveAttribute("data-outcome", "missed");
});

test("New call: the people picker, and a voice call to whoever is picked", async ({ page }, testInfo) => {
  await open(page, testInfo);
  await page.getByTestId("new-call").click();
  const sheet = page.getByTestId("new-call-sheet");
  await expect(sheet).toBeVisible();
  await expect(sheet.getByRole("heading", { name: "New call" })).toBeVisible();
  await fits(page);
  await shot(page, "new-call", testInfo);
  // In the design's fake the first contact's chat is the group Familien: since the mesh (#1013) a group call starts there.
  await sheet.getByTestId(/^person-/).first().click();
  await expect(page.getByTestId("call-group")).toHaveAttribute("data-phase", "ringingOut");
  await expect(sheet).toHaveCount(0);
  await page.getByTestId("call-end").click();
  await expect(page.getByTestId("call-group")).toHaveCount(0);
  // The last one has no chat yet: it is started, and rung.
  await page.getByTestId("new-call").click();
  await sheet.getByTestId(/^person-/).last().click();
  await expect(page.getByTestId("call-voice")).toHaveAttribute("data-phase", "ringingOut");
  await expect(sheet).toHaveCount(0);
});

test("an empty log says so", async ({ page }, testInfo) => {
  await open(page, testInfo, "");
  await expect(page.getByText("No calls yet")).toHaveCount(1);
  await page.getByTestId("call-log-missed").click();
  await expect(page.getByText("No missed calls")).toBeVisible();
  await fits(page);
  await shot(page, "empty", testInfo);
});

test("a long log is read a page at a time as it scrolls", async ({ page }, testInfo) => {
  await open(page, testInfo, "");
  await page.evaluate(() => {
    const groupIdHex = (1).toString(16).padStart(32, "0");
    const entries = Array.from({ length: 120 }, (_, index) => ({
      callId: `old-${String(index).padStart(3, "0")}`,
      groupIdHex,
      direction: "outgoing" as const,
      video: false,
      outcome: "answered" as const,
      startedAtMs: Date.now() - (index + 1) * 3_600_000,
      durationSecs: 60,
      peerAccountIdHex: null,
    }));
    (window as unknown as { fake: { calling: { log(entries: unknown[]): void } } }).fake.calling.log(entries);
  });
  const rows = page.getByTestId(/^call-log-row-/);
  await expect(rows).toHaveCount(50);
  await page.getByTestId("call-log-more").scrollIntoViewIfNeeded();
  await expect(rows).toHaveCount(100);
  await page.getByTestId("call-log-more").scrollIntoViewIfNeeded();
  await expect(rows).toHaveCount(120);
  await expect(page.getByTestId("call-log-more")).toHaveCount(0);
});

test("the system's back goes from Missed to All, then to Chats (#546)", async ({ page }, testInfo) => {
  test.skip(!isPhone(testInfo), "on a computer a tab and a filter are no steps back");
  await open(page, testInfo);
  await page.getByTestId("call-log-missed").click();
  await expect(page.getByTestId("call-log")).toHaveAttribute("data-filter", "missed");
  await expect.poll(() => page.evaluate(() => (history.state as { depth?: number } | null)?.depth ?? 0)).toBe(2);
  await page.goBack();
  await expect(page.getByTestId("call-log")).toHaveAttribute("data-filter", "all");
  await page.goBack();
  await expect(page.getByTestId("shell")).toHaveAttribute("data-section", "chats");
});
