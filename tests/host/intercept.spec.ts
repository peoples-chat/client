// SPDX-License-Identifier: AGPL-3.0-only
// What a test asks of a command in the page, over the real core (src/backend/testing/intercept.ts): that it waits, is
// refused, fails or answers what the test gives, and which were called. In the words of the fake's address and of
// `window.fake`, here `window.host`. The first test is tests/browser/backend-states.spec.ts against the dev host.
import type { Page } from "@playwright/test";
import type { Backend } from "../../src/backend/backend";
import type { Intercept } from "../../src/backend/testing/intercept";
import { expect, test } from "./fixtures.ts";
import { toSettings } from "./steps.ts";

type Host = Backend & Intercept;
const host = (page: Page) => page.evaluateHandle(() => (window as unknown as { host: Host }).host);

test("the settings while the version is asked for, when the call is refused, and when it is answered", async ({ page, makeWorld }) => {
  const world = await makeWorld({}, "default");

  // The same world each time: what is held and refused is the page's, and the dev host is not told.
  await page.goto(`/${world.search}&hold=appInfo`);
  await toSettings(page);
  await expect(page.getByTestId("version-loading")).toHaveText("Loading…");
  await expect(page.getByTestId("settings-invite")).toBeVisible();

  await page.goto(`/${world.search}&refuse=appInfo`);
  await toSettings(page);
  await expect(page.getByRole("alert")).toHaveText("Something went wrong. Please try again.");
  await expect(page.getByTestId("version-retry")).toBeVisible();

  await page.goto(`/${world.search}`);
  await toSettings(page);
  await expect(page.getByTestId("version")).toHaveText(/^Version \d+\.\d+\.\d+$/);
  // The core answered this one, and the page knows it was asked.
  expect(await (await host(page)).evaluate((host) => host.calls("appInfo").length)).toBeGreaterThan(0);
});

test("a command answers what the test makes of the core's own answer", async ({ page, makeWorld }) => {
  const world = await makeWorld({}, "default");
  await page.goto(`/${world.search}`);
  await expect(page.getByTestId("shell")).toBeVisible();
  await (await host(page)).evaluate((host) =>
    host.answer("appInfo", async (appInfo) => ({ ...(await appInfo()), version: "9.9.9" }), Number.POSITIVE_INFINITY),
  );
  await toSettings(page);
  await expect(page.getByTestId("version")).toHaveText("Version 9.9.9");
});

test("a send that the test fails is not sent, and the next one is", async ({ page, makeWorld }) => {
  const world = await makeWorld({}, "default");
  await page.goto(`/${world.search}`);
  await page.getByTestId("chats").locator("button.chat-open", { hasText: "Ben" }).click();
  const field = page.getByTestId("composer-text");
  await expect(field).toHaveValue("I will be a bit");

  await (await host(page)).evaluate((host) => host.fail("sendComposer", { code: "UserBlocked" }));
  await field.fill("Not this one");
  await field.press("Enter");
  await expect.poll(async () => (await host(page)).evaluate((host) => host.calls("sendComposer").length)).toBe(1);
  // By test id: a toast's words are in the page twice.
  await expect(page.getByTestId("toast").filter({ hasText: "Send failed" })).toBeVisible();
  // It is in the composer again.
  await expect(field).toHaveValue("Not this one");

  await field.fill("But this one");
  await field.press("Enter");
  await expect(page.getByTestId("action-row").filter({ hasText: "But this one" })).toBeVisible();
  expect(await (await host(page)).evaluate((host) => host.calls("sendComposer").length)).toBe(2);
});
