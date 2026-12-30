// SPDX-License-Identifier: AGPL-3.0-only
// The fake's `?call=incoming`, `answered` and `failed` as scenarios of the dev host: Ava's account with its chats, and
// a call between her and Ana that begins when the page follows its calls. Nobody presses Call: Ana's app calls, or
// Ava's does and Ana's takes it. The fake's own tests of these screens are tests/browser/calls.spec.ts,
// call-screen.spec.ts and call-failed.spec.ts.
import { expect, test } from "./fixtures.ts";

// Calls are off on a device until they are turned on in Developer tools (#508), which is the page's own choice.
test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("calls.enabled", "true"));
});

test("call-incoming: Ana calls, and the call is connected once it is accepted", async ({ page, makeWorld }) => {
  const world = await makeWorld({}, "call-incoming");
  await page.goto(`/${world.search}`);
  const incoming = page.getByTestId("call-incoming");
  await expect(incoming).toBeVisible();
  await expect(incoming.getByTestId("call-name")).toHaveText("Ana");
  await page.getByTestId("call-accept").click();
  await expect(page.getByTestId("call-voice")).toHaveAttribute("data-phase", "connected");
  await page.getByTestId("call-end").click();
  await expect(page.getByTestId("call-voice")).toHaveCount(0);
});

test("call-answered: a call to Ana rings, and she takes it", async ({ page, makeWorld }) => {
  const world = await makeWorld({}, "call-answered");
  await page.goto(`/${world.search}`);
  const call = page.getByTestId("call-voice");
  await expect(call).toHaveAttribute("data-phase", "ringingOut");
  await expect(call.getByTestId("call-name")).toHaveText("Ana");
  await expect(call).toHaveAttribute("data-phase", "connected");
});

test("call-failed: the call to Ana connects and then fails", async ({ page, makeWorld }) => {
  const world = await makeWorld({}, "call-failed");
  await page.goto(`/${world.search}`);
  const failed = page.getByTestId("call-failed");
  await expect(failed).toBeVisible();
  await expect(page.getByTestId("call-failed-message")).toHaveText("The call with Ana could not connect.");
  await expect(page.getByTestId("call-voice")).toHaveCount(0);
});
