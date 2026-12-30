// SPDX-License-Identifier: AGPL-3.0-only
// Calls in a world of the dev host: its build has an engine for them unless the page's address says `calls=none`, and
// a call that is placed is the core's own, ringing at someone of the world. The fake's own tests of these screens are
// tests/browser/call-entry.spec.ts.
import { expect, test } from "./fixtures.ts";
import { signUp, startChat } from "./steps.ts";

// Calls are off on a device until they are turned on in Developer tools (#508), which is the page's own choice.
test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("calls.enabled", "true"));
});

test("a chat offers a call, and the call rings until it is ended", async ({ page, world }) => {
  await page.goto(`/${world.search}`);
  await signUp(page, "Mia");
  await startChat(page, world.people.find((person) => person.name === "Ana"));
  await expect(page.getByTestId("chat-call-video")).toBeVisible();
  await page.getByTestId("chat-call-voice").click();
  // Nobody is at Ana's app to take it.
  await expect(page.getByTestId("call-voice")).toHaveAttribute("data-phase", "ringingOut");
  await page.getByTestId("call-end").click();
  await expect(page.getByTestId("call-voice")).toHaveCount(0);
});

test("a build without an engine offers no call", async ({ page, makeWorld }) => {
  const world = await makeWorld({ calls: "none" });
  await page.goto(`/${world.search}`);
  await signUp(page, "Mia");
  await startChat(page, world.people.find((person) => person.name === "Ana"));
  await expect(page.getByTestId("composer-text")).toBeVisible();
  await expect(page.getByTestId("chat-call-voice")).toHaveCount(0);
  await expect(page.getByTestId("chat-call-video")).toHaveCount(0);
});
