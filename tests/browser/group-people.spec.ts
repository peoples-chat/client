// SPDX-License-Identifier: AGPL-3.0-only
// UI spec U26 (#431): in a group, a small picture at the end of each person's run and a colour of their own for each name,
// in the app as main.tsx starts it, on the fake. Board 7.7.3 (m-group-chat), at both widths, light and dark.
import { expect, type Page, test } from "@playwright/test";
import type { FakeBackend } from "../../src/backend/fake";
import { seedChats } from "../../src/backend/fake/chats";
import { fakePeople } from "../../src/backend/fake/fixtures";

const [self = "", ana = "", ben = "", carla = ""] = fakePeople.map(({ accountIdHex }) => accountIdHex);
const group = seedChats(self).find(({ row }) => row.title === "Book club")?.row.groupIdHex ?? "";

type WithFake = { fake: FakeBackend };

test.use({ timezoneId: "UTC", locale: "en-US" });

async function openGroup(page: Page) {
  await page.clock.setFixedTime(new Date("2026-03-02T09:30:00Z"));
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/");
  await expect(page.getByTestId("chats")).toBeVisible();
  await page.getByRole("button", { name: /^Book club/ }).first().click();
  await expect(page.getByTestId("chat-title")).toHaveText("Book club");
  // Runs of one, two and three, as a family writes.
  const said: [string, string][] = [
    [ana, "Dinner at ours on Sunday?"],
    [ana, "I am making stegt flæsk."],
    [ben, "Yes! I will bring dessert."],
    [carla, "Count me in."],
    [carla, "Can someone bring the spare radio?"],
    [carla, "Ours is flat."],
    [ben, "On it."],
  ];
  await page.evaluate(
    ([group, said]) => {
      const { fake } = window as unknown as WithFake;
      for (const [sender, plaintext] of said) fake.receiveEvent(group, { timeline: { sender, plaintext, direction: "received" } });
    },
    [group, said] as const,
  );
  await expect(page.getByTestId("timeline-row").filter({ hasText: "On it." })).toBeVisible();
}

const rowWith = (page: Page, text: string) => page.getByTestId("timeline-row").filter({ hasText: text });

test("a group shows each person's picture at the end of their run, and their name in a colour of their own", async ({
  page,
}) => {
  await openGroup(page);

  // The picture at the end of each run only; the name at its start only.
  for (const last of ["I am making stegt flæsk.", "Yes! I will bring dessert.", "Ours is flat.", "On it."]) {
    await expect(rowWith(page, last).getByTestId("sender-avatar")).toBeVisible();
  }
  for (const before of ["Dinner at ours on Sunday?", "Count me in.", "Can someone bring the spare radio?"]) {
    await expect(rowWith(page, before).getByTestId("sender-avatar")).toHaveCount(0);
    await expect(rowWith(page, before).getByTestId("sender-lane")).toHaveCount(1);
  }
  await expect(rowWith(page, "Ours is flat.").getByTestId("sender")).toHaveCount(0);

  // The picture is beside its bubble, level with its bottom, and the bubbles of a run line up.
  const lane = await rowWith(page, "Ours is flat.").getByTestId("sender-avatar").boundingBox();
  const bubble = await rowWith(page, "Ours is flat.").getByTestId("bubble").boundingBox();
  const above = await rowWith(page, "Count me in.").getByTestId("bubble").boundingBox();
  expect(lane && bubble && above).toBeTruthy();
  if (lane && bubble && above) {
    expect(lane.width).toBe(30);
    expect(Math.round(bubble.x - (lane.x + lane.width))).toBe(7);
    expect(Math.abs(lane.y + lane.height - (bubble.y + bubble.height))).toBeLessThanOrEqual(1);
    expect(above.x).toBe(bubble.x);
  }

  // The group's three other members, three colours; Ben's the same in both his runs.
  const firsts = ["Dinner at ours on Sunday?", "Yes! I will bring dessert.", "Count me in.", "On it."];
  const tones = await Promise.all(firsts.map((text) => rowWith(page, text).getByTestId("sender").getAttribute("data-tone")));
  expect(new Set(tones).size).toBe(3);
  expect(tones[3]).toBe(tones[1]);
  const colours = await Promise.all(
    firsts.map((text) =>
      rowWith(page, text)
        .getByTestId("sender")
        .evaluate((name) => getComputedStyle(name).color),
    ),
  );
  expect(new Set(colours).size).toBe(3);

  // Nothing is wider than the screen.
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(page.viewportSize()?.width);
});

test("screenshots of a group's people (U26)", async ({ page }, { project }) => {
  await openGroup(page);
  await rowWith(page, "On it.").scrollIntoViewIfNeeded();
  // No pointer over a bubble: its menu button would show.
  await page.mouse.move(0, 0);
  await page.screenshot({ path: `evidence/431/group-chat-${project.name}.png` });
});
