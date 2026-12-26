// SPDX-License-Identifier: AGPL-3.0-only
// The chat list and a chat on radio (#1032): boards 1.4.1, 1.4.2, 1.4.3, 1.5.2, 1.6.1 and 2.1.1, at both widths, light
// and dark, over the fake back end's radio. The browser goes offline as the internet does.
import { expect, type Page, test, type TestInfo } from "@playwright/test";
import { toSettings } from "./shell/toSettings";

const isDesktop = ({ project }: TestInfo) => project.name.startsWith("desktop");
const shot = (page: Page, name: string, { project }: TestInfo) =>
  page.screenshot({ path: `evidence/1032/${name}-${project.name}.png`, animations: "disabled" });
const id = (number: number) => number.toString(16).padStart(32, "0");
const chat = (page: Page, number: number) => page.getByTestId(`chat-${id(number)}`);
// The design's chats: 1 Astrid Holm and 4 Jonas Kjær have a radio, 2 is the group Familien.
const astrid = 1;
const familien = 2;

async function fits(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(page.viewportSize()?.width);
}

test.beforeEach(async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.clock.setFixedTime(new Date(2026, 11, 4, 21, 44));
});

async function openList(page: Page) {
  await page.goto("/tests/browser/chats/index.html?radio");
  await expect(chat(page, astrid)).toBeVisible();
}

async function goOffline(page: Page) {
  await page.context().setOffline(true);
  // The app waits 3 seconds before it says that the network is gone.
  await expect(page.getByTestId("radio-banner")).toBeVisible({ timeout: 10_000 });
}

async function openChat(page: Page, number: number) {
  await chat(page, number).click();
  await expect(page.getByTestId("conversation")).toBeVisible();
}

test.afterEach(async ({ page }) => {
  await page.context().setOffline(false);
});

test("the chat list with a radio, online: the radio marks (1.4.1)", async ({ page }, testInfo) => {
  await openList(page);
  await expect(chat(page, astrid).getByTestId("radio-mark")).toBeVisible();
  await expect(chat(page, familien).getByTestId("radio-mark")).toHaveCount(0);
  await expect(page.getByTestId("offline-band")).toHaveCount(0);
  await fits(page);
  await shot(page, "list-online", testInfo);
});

test("the chat list on radio: the banner, the marks and a message that waits (1.4.2)", async ({ page }, testInfo) => {
  await openList(page);
  await goOffline(page);
  await expect(page.getByTestId("radio-banner")).toHaveText("Internet’s out. Radio’s on!Short messages still get to your people.");
  await expect(page.getByTestId("offline-band")).toHaveCount(0);
  await expect(chat(page, astrid).getByRole("img", { name: "Reachable by radio" })).toBeVisible();
  await expect(chat(page, familien)).toContainText("Message waits for internet");
  await fits(page);
  await shot(page, "list-radio", testInfo);

  // Back online, the neutral parts come back.
  await page.context().setOffline(false);
  await expect(page.getByTestId("radio-banner")).toHaveCount(0);
  await expect(chat(page, familien)).not.toContainText("Message waits for internet");
});

// Told once (UI spec U23, #427): the band over the chat list (the list screen on a phone, the list column on a
// computer), the button in the header of the open chat, and no band over the chat.
test("the band is over the chat list, and a chat on radio says so in its header, and has no band (#427)", async ({ page }, testInfo) => {
  const evidence = (name: string) =>
    page.screenshot({ path: `evidence/427/${name}-${testInfo.project.name}.png`, animations: "disabled" });
  await openList(page);
  await goOffline(page);
  const band = page.getByTestId("radio-banner");
  await expect(page.getByTestId("chats").getByTestId("radio-banner")).toBeVisible();
  await expect(page.getByTestId("offline-band")).toHaveCount(0);
  // Under the search field, inside the list's width.
  const search = await page.getByTestId("chat-search").boundingBox();
  const box = await band.boundingBox();
  const list = await page.getByTestId("chats").boundingBox();
  expect(box && search && box.y >= search.y + search.height).toBe(true);
  expect(box && list && box.x >= list.x && box.x + box.width <= list.x + list.width).toBe(true);
  await fits(page);
  await evidence("list-band");

  await openChat(page, astrid);
  await expect(page.getByTestId("radio-notice")).toHaveAccessibleName(/^Internet is down\. Messages now go by radio\./);
  await expect(page.getByTestId("conversation").getByTestId("radio-banner")).toHaveCount(0);
  await expect(page.getByTestId("offline-band")).toHaveCount(0);
  if (isDesktop(testInfo)) {
    // The list column keeps its band beside the chat; nothing spans the chat.
    const chatBox = await page.getByTestId("conversation").boundingBox();
    const bandBox = await band.boundingBox();
    expect(chatBox && bandBox && bandBox.x + bandBox.width <= chatBox.x).toBe(true);
  } else {
    await expect(band).toBeHidden();
  }
  await fits(page);
  await evidence("chat-pill");
});

test("a chat on radio: received and sent by radio, confirmed, and a photo that waits (1.5.2)", async ({ page }, testInfo) => {
  await openList(page);
  await goOffline(page);
  await openChat(page, astrid);
  await expect(page.getByTestId("radio-reach")).toHaveText("Reachable by radio");
  await expect(page.getByTestId("radio-notice")).toHaveAccessibleName(/^Internet is down\. Messages now go by radio\./);
  await expect(page.getByTestId("attach-waits")).toBeDisabled();
  const field = page.getByTestId("composer-text");
  await expect(field).toHaveAttribute("placeholder", "Keep it short and sweet");
  await expect(page.getByTestId("composer-send")).toHaveAccessibleName("Send by radio");

  await page.evaluate((group) => {
    const fake = (window as unknown as { fake: { radio: { receiveByRadio(g: string, t: string): string } } }).fake;
    fake.radio.receiveByRadio(group, "Power is out on the whole street. Are you okay?");
  }, id(astrid));
  await expect(page.getByTestId("message-radio").first()).toHaveText("Radio");

  await field.fill("All fine here. Check on Jonas next door if you can.");
  // It counts near the end of what fits.
  await expect(page.getByTestId("composer-radio-count")).toHaveCount(0);
  await field.fill("All fine here. Check on Jonas next door if you can. And bring some candles.");
  await expect(page.getByTestId("composer-radio-count")).toContainText("75/96");
  await field.fill("All fine here. Check on Jonas next door if you can.");
  await expect(page.getByTestId("composer-send")).toBeEnabled();
  await shot(page, "composer-count", testInfo);
  await page.getByTestId("composer-send").click();
  const sent = page.getByTestId("bubble").filter({ hasText: "All fine here." });
  await expect(sent.getByRole("img", { name: "Confirmed by the other radio" })).toBeVisible();
  await expect(sent).toHaveClass(/message-bubble-radio/);

  // A photo sent meanwhile waits for the internet: media never goes by radio.
  await page.evaluate(
    ({ group, self }) => {
      const fake = (window as unknown as { fake: { receiveEvent(g: string, e: unknown): string } }).fake;
      const hash = "ab".repeat(32);
      fake.receiveEvent(group, {
        timeline: {
          sender: self,
          direction: "sent",
          sourceMessageIdHex: null,
          plaintext: "",
          media: [
            {
              type: "accepted",
              attachmentIndex: 0,
              reference: {
                locators: [{ kind: "blossom-v1", value: `https://media.example/${hash}` }],
                ciphertextSha256: hash,
                plaintextSha256: hash,
                nonceHex: "33".repeat(12),
                fileName: "mast.jpg",
                mediaType: "image/jpeg",
                version: "v2",
                sourceEpoch: "1",
                sourceEpochIdentity: null,
                dim: null,
                thumbhash: null,
              },
            },
          ],
        },
      });
    },
    { group: id(astrid), self: await page.evaluate(() => (window as unknown as { self: string }).self) },
  );
  await expect(page.getByTestId("message-waiting")).toHaveText("Photo waits for internet");
  await fits(page);
  await shot(page, "chat-radio", testInfo);
});

test("a chat on radio: a text too long for radio waits, and Radio and privacy", async ({ page }, testInfo) => {
  await openList(page);
  await goOffline(page);
  await openChat(page, astrid);
  // 113 bytes: more than the radio's 96.
  await page
    .getByTestId("composer-text")
    .fill("The storm took the antenna off the roof. I will put it back tomorrow morning, once the wind has gone down.");
  await expect(page.getByTestId("composer-radio-count")).toContainText("Waits for internet");
  await expect(page.getByTestId("composer-send")).toHaveAccessibleName("Send when the internet is back");
  await expect(page.getByTestId("composer-send")).toBeEnabled();
  await shot(page, "composer-too-long", testInfo);

  await page.getByTestId("radio-notice").click();
  const sheet = page.getByTestId("radio-privacy-sheet");
  await expect(sheet).toContainText("Radio and privacy");
  await expect(sheet.getByRole("listitem")).toHaveCount(5);
  await shot(page, "privacy", testInfo);
});

test("a chat that can't go by radio says why (1.5.2)", async ({ page }, testInfo) => {
  await openList(page);
  await goOffline(page);
  // Mikkel has no radio.
  await openChat(page, 7);
  await expect(page.getByTestId("radio-reach")).toHaveText("Not reachable");
  await expect(page.getByTestId("radio-notice")).toHaveText(
    "Internet is down. Mikkel Østergaard hasn’t shared a radio. Messages wait until it is back.",
  );
  await expect(page.getByTestId("composer-text")).toHaveAttribute("placeholder", "Message");
  await shot(page, "chat-unreachable", testInfo);
});

test("online with a radio: the By radio pill on a desktop (2.1.1, UI spec U9)", async ({ page }, testInfo) => {
  await openList(page);
  await openChat(page, astrid);
  if (isDesktop(testInfo)) await expect(page.getByTestId("radio-mesh-pill")).toHaveText("By radio");
  else await expect(page.getByTestId("radio-mesh-pill")).toHaveCount(0);
  await expect(page.getByTestId("radio-notice")).toHaveCount(0);
  await shot(page, "chat-online", testInfo);
});

test("the contact's Radio row: Heard 5 minutes ago (1.6.1, UI spec U9)", async ({ page }, testInfo) => {
  // The fake's own chats, whose people have keys: Ana's chat is with Bob, whose radio was heard 5 minutes ago.
  await page.goto("/tests/browser/chats/index.html?chats=usual&radio");
  await openChat(page, 2);
  await page.getByTestId("open-details").click();
  await expect(page.getByTestId("contact-radio")).toHaveText("RadioHeard 5 minutes ago");
  await fits(page);
  await shot(page, "contact-radio", testInfo);
});

test("Radio and privacy in the settings", async ({ page }, testInfo) => {
  await openList(page);
  await toSettings(page, isDesktop(testInfo));
  const radio = page.getByTestId("settings-radio");
  // The fake has a paired radio, so the Radio settings show at every width.
  await expect(radio).toBeVisible();
  await radio.click();
  await page.getByTestId("radio-privacy-row").click();
  await expect(page.getByTestId("radio-privacy")).toContainText("Radio protects less than the internet:");
  await fits(page);
  await shot(page, "privacy-page", testInfo);
});

// The sheet that slides over: what is under it changes while it is covered, and once.
test.describe("with motion", () => {
  for (const [name, away] of [
    ["the internet", (page: Page, up: boolean) => page.context().setOffline(!up)],
    [
      "the relays alone",
      (page: Page, up: boolean) =>
        page.evaluate((up) => (window as unknown as { fake: { radio: { setInternet(up: boolean): void } } }).fake.radio.setInternet(up), up),
    ],
  ] as const) {
    test(`a sheet covers the open chat while it goes over to radio, and back: ${name}`, async ({ page }) => {
      await page.emulateMedia({ reducedMotion: "no-preference" });
      await openList(page);
      await openChat(page, astrid);
      const header = page.locator(".pane-header");
      await expect(header).toHaveAttribute("data-tone", "direct");
      // What was seen, one after the other: the sheet and the chat's tone.
      await page.evaluate(() => {
        const seen: string[] = [];
        Object.assign(window, { seen });
        const look = () => {
          const sheet = document.querySelector<HTMLElement>(".radio-sweep")?.dataset.to ?? "none";
          const now = `${sheet} ${document.querySelector<HTMLElement>(".pane-header")?.dataset.tone}`;
          if (seen.at(-1) !== now) seen.push(now);
          requestAnimationFrame(look);
        };
        look();
      });
      await away(page, false);
      await expect(header).toHaveAttribute("data-tone", "radio", { timeout: 10_000 });
      await expect(page.getByTestId("radio-sweep")).toHaveCount(0);
      await away(page, true);
      await expect(header).toHaveAttribute("data-tone", "direct");
      await expect(page.getByTestId("radio-sweep")).toHaveCount(0);
      expect(await page.evaluate(() => (window as unknown as { seen: string[] }).seen)).toEqual([
        "none direct",
        "night direct",
        "night radio",
        "none radio",
        "day radio",
        "day direct",
        "none direct",
      ]);
    });
  }
});

test("a poll is a slip of the night while the radio is on, its people lit, and paper again after", async ({ page }, testInfo) => {
  await openList(page);
  await openChat(page, familien);
  await page.evaluate((group) => {
    const { fake } = window as unknown as { fake: { receiveEvent(group: string, event: unknown): string; receivePollVote(...of: unknown[]): void } };
    const sender = "a".repeat(64);
    const options = ["Friday", "Saturday"].map((label, index) => ({ id: String(index), label, votes: 0 }));
    const poll = { question: "Dinner in the yard", pollType: "singleChoice", participants: 0, localSelection: [], creator: sender, endsAt: null, open: true, options };
    const contentTokens = { blocks: [], truncated: false, blankLinesBefore: [] };
    const id = fake.receiveEvent(group, { timeline: { kind: 1068, sender, plaintext: poll.question, contentTokens, poll } });
    fake.receivePollVote(group, id, sender, ["1"]);
  }, id(familien));
  const card = page.locator(".message-poll .message-bubble");
  const face = () => card.evaluate((one) => getComputedStyle(one).getPropertyValue("--face").trim());
  /** The colour most of an answer's people have in the picture itself. */
  const printed = () =>
    page.locator(".poll-people canvas").last().evaluate((one: HTMLCanvasElement) => {
      const { data } = one.getContext("2d")!.getImageData(0, 0, one.width, one.height);
      for (let i = 0; i < data.length; i += 4) if (data[i + 3] === 255) return [...data.slice(i, i + 3)].join(" ");
      return "";
    });
  await expect(card).toBeVisible();
  const paper = await face();
  await expect.poll(printed).toBe("191 47 85");
  await page.context().setOffline(true);
  await expect(page.getByTestId("shell")).toHaveAttribute("data-radio", "true", { timeout: 10_000 });
  await expect.poll(face).not.toBe(paper);
  await expect.poll(printed).toBe("242 207 42");
  await expect(card).toHaveCSS("color", "rgb(252, 246, 232)");
  // A name is lit as its seal is.
  await expect(page.locator(".message-sender:not(.message-poll *)").first()).toHaveCSS("color", "rgb(242, 207, 42)");
  await fits(page);
  await shot(page, "poll-on-radio", testInfo);
  await page.context().setOffline(false);
  await expect.poll(face, { timeout: 10_000 }).toBe(paper);
  await expect.poll(printed).toBe("191 47 85");
});
