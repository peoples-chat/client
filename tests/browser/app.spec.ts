// SPDX-License-Identifier: AGPL-3.0-only
// The app as main.tsx starts it, on the fake.
import { expect, type Locator, type Page, test, type TestInfo } from "@playwright/test";
import type { FakeBackend } from "../../src/backend/fake";
import { seedChats } from "../../src/backend/fake/chats";
import { fakePeople } from "../../src/backend/fake/fixtures";

const isDesktop = ({ project }: TestInfo) => project.name.startsWith("desktop");
const shot = (page: Page, name: string, { project }: TestInfo) =>
  page.screenshot({ path: `evidence/905/${name}-${project.name}.png` });
/** Of the conversation as the app shows it (#925). */
const shotOfChat = (page: Page, name: string, { project }: TestInfo) =>
  page.screenshot({ path: `evidence/925/${name}-${project.name}.png`, animations: "disabled" });
/** Of the shared media and the search as the app shows them (#926). */
const shotOfMedia = (page: Page, name: string, { project }: TestInfo) =>
  page.screenshot({ path: `evidence/926/${name}-${project.name}.png`, animations: "disabled" });

const self = fakePeople[0]?.accountIdHex ?? "";
const ana = fakePeople[1]?.accountIdHex ?? "";
const groupOf = (title: string) => seedChats(self).find(({ row }) => row.title === title)?.row.groupIdHex ?? "";
/** The fake of the page, as create.ts leaves it there. */
type WithFake = { fake: FakeBackend };

async function fits(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(page.viewportSize()?.width);
  expect(await page.evaluate(() => document.documentElement.scrollHeight)).toBe(page.viewportSize()?.height);
}

test("from the welcome to the chats, and back by signing out", async ({ page }, testInfo) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });
  const desktop = isDesktop(testInfo);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/?new");
  await expect(page.getByTestId("create-account")).toBeVisible();
  await expect(page.getByTestId("sign-in")).toBeVisible();
  await fits(page);
  await shot(page, "welcome", testInfo);

  await page.getByTestId("create-account").click();
  await expect(page.getByTestId("name")).toHaveValue("");
  await page.getByTestId("name").fill("Nora Vind");
  await page.getByTestId("continue").click();
  await expect(page.getByTestId("shell")).toBeVisible();
  await expect(page.getByText("No chats yet")).toHaveCount(1);
  await fits(page);
  await shot(page, "chats-new-profile", testInfo);

  await page.getByTestId(desktop ? "rail-settings" : "open-settings").click();
  await expect(page.getByTestId("settings-home").getByText("Nora Vind")).toBeVisible();
  await page.getByTestId("settings-account").click();
  await shot(page, "account", testInfo);
  await page.getByTestId("sign-out").click();
  await page.getByTestId("leave-confirm").click();
  await expect(page.getByTestId("welcome")).toBeVisible();
  await fits(page);
  expect(errors).toEqual([]);
});

test("goes straight to the chats with an account", async ({ page }, testInfo) => {
  await page.goto("/");
  await expect(page.getByText("Weekend trip")).toBeVisible();
  await expect(page.getByTestId("welcome")).toHaveCount(0);
  await shot(page, "chats", testInfo);
});

// ---------------------------------------------------------------------------------------------------------------------
// The conversation (#925)

const rows = (page: Page) => page.getByTestId("timeline-row");
const row = (page: Page, text: string) => rows(page).filter({ hasText: text });
const menu = (page: Page) => page.getByTestId("action-menu");

/** What goes wrong in the page while a test runs: none of it is expected. */
function watch(page: Page): string[] {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });
  return errors;
}

async function start(page: Page, search = "") {
  await page.clock.setFixedTime(new Date("2026-03-02T09:30:00Z"));
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto(`/${search}`);
  await expect(page.getByTestId("chats")).toBeVisible();
}

async function openChat(page: Page, title: string) {
  // A phone shows one screen: back to the list from a chat that is open.
  if (await page.getByTestId("back").isVisible()) await page.getByTestId("back").click();
  await page.getByRole("button", { name: new RegExp(`^${title}`) }).first().click();
  await expect(page.getByTestId("chat-title")).toHaveText(title);
}

async function openMenu(page: Page, message: Locator) {
  await message.getByTestId("bubble").click({ button: "right" });
  await expect(menu(page)).toBeVisible();
}

async function send(page: Page, text: string) {
  await page.getByTestId("composer-text").fill(text);
  await page.getByTestId("composer-send").click();
  await expect(page.getByTestId("composer-text")).toHaveValue("");
}

test.describe("a conversation in the app", () => {
  test.use({ timezoneId: "UTC", locale: "en-US" });

  test("opens with its messages, and one is sent, answered, reacted to and its picture opened", async ({ page }, testInfo) => {
    const errors = watch(page);
    await start(page);
    await openChat(page, "Book club");

    // Read: what the others wrote is there, with the header of a group and every control of the composer.
    await expect(row(page, "The next one is on Friday")).toBeInViewport();
    await expect(row(page, "chapter 3")).toHaveCount(1);
    await expect(page.getByTestId("chat-secondary")).toHaveText("4 members");
    await expect(page.getByTestId("open-conversation-search")).toBeVisible();
    await expect(page.getByTestId("open-group-details")).toBeVisible();
    await expect(page.getByTestId("attach-button")).toBeVisible();
    await expect(page.getByTestId("emoji-button")).toBeVisible();
    await expect(page.getByTestId("voice-mic")).toBeVisible();
    await expect(page.getByText("The conversation goes here")).toHaveCount(0);
    // What is on the screen is read.
    await expect
      .poll(() => page.evaluate(() => (window as unknown as WithFake).fake.calls("markTimelineMessageRead").length))
      .toBeGreaterThan(0);
    await fits(page);
    await shotOfChat(page, "conversation", testInfo);

    // Send.
    await send(page, "I will bring the cake");
    const sent = row(page, "I will bring the cake");
    await expect(sent).toBeInViewport();
    await expect(sent.getByTestId("delivery")).toHaveCount(1);

    // Reply: to the last of the others, whose words the answer then quotes.
    // The answer quotes the same words: the first row with them is the message itself.
    const theirs = row(page, "The next one is on Friday").first();
    await openMenu(page, theirs);
    await shotOfChat(page, "message-actions", testInfo);
    await menu(page).getByTestId("action-reply").click();
    await expect(page.getByTestId("composer-reply")).toContainText("The next one is on Friday");
    await send(page, "See you there");
    const answer = row(page, "See you there");
    await expect(answer).toBeInViewport();
    await expect(answer.getByTestId("quote")).toContainText("The next one is on Friday");
    await expect(page.getByTestId("composer-reply")).toHaveCount(0);

    // React.
    await openMenu(page, theirs);
    await menu(page).getByTestId("quick-reaction").first().click();
    await expect(theirs.getByTestId("reaction")).toHaveCount(1);
    await expect(theirs.getByTestId("reaction")).toHaveAttribute("aria-pressed", "true");

    // Open an attachment: a picture that comes while the chat is open.
    await page.evaluate(
      ([group, sender]) => {
        (window as unknown as WithFake).fake.receiveEvent(group ?? "", {
          timeline: {
            sender,
            plaintext: "The mast is finally up.",
            contentTokens: {
              blocks: [{ type: "paragraph", inlines: [{ type: "text", content: "The mast is finally up." }] }],
              truncated: false,
              blankLinesBefore: [0],
            },
            media: [
              {
                type: "accepted",
                attachmentIndex: 0,
                reference: {
                  locators: [{ kind: "blossom-v1", value: "https://media.example/mast" }],
                  ciphertextSha256: "11".repeat(32),
                  plaintextSha256: "22".repeat(32),
                  nonceHex: "33".repeat(12),
                  fileName: "mast.jpg",
                  mediaType: "image/jpeg",
                  version: "v2",
                  sourceEpoch: "1",
                  sourceEpochIdentity: null,
                  dim: "1600x900",
                  thumbhash: "1QcSHQRnh493V4dIh4eXh1h4kJUI",
                },
              },
            ],
          },
        });
      },
      [groupOf("Book club"), ana],
    );
    const picture = row(page, "The mast is finally up.").getByTestId("media-tile");
    await expect(picture).toBeVisible();
    await picture.scrollIntoViewIfNeeded();
    await shotOfChat(page, "conversation-after", testInfo);
    await picture.click();
    const viewer = page.getByTestId("viewer");
    await expect(viewer).toBeVisible();
    await expect(viewer.getByTestId("viewer-caption")).toHaveText("The mast is finally up.");
    await fits(page);
    await shotOfChat(page, "viewer", testInfo);
    await page.keyboard.press("Escape");
    await expect(viewer).toHaveCount(0);
    expect(errors).toEqual([]);
  });

  test("has every part: the menu of attachments with polls and stickers, the tray, the search and the safety actions", async ({
    page,
  }, testInfo) => {
    await start(page);
    await openChat(page, "Book club");
    await expect(row(page, "The next one is on Friday")).toBeInViewport();

    // One + before the text, with what the features there are offer; the polls are in it, not beside it.
    await expect(page.getByTestId("new-poll")).toHaveCount(0);
    await page.getByTestId("attach-button").click();
    const option = (id: string) =>
      isDesktop(testInfo) ? page.getByRole("menuitem", { name: id }) : page.getByTestId("attach-sheet").getByRole("button", { name: id });
    await expect(option("File")).toBeVisible();
    await expect(option("Poll")).toBeVisible();
    // Stickers are the smiley's alone (#1006).
    await expect(option("Stickers")).toHaveCount(0);
    await shotOfChat(page, "attach-menu", testInfo);
    await option("Poll").click();
    await expect(page.getByTestId("poll-composer")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("poll-composer")).toHaveCount(0);

    // The smiley opens the tray on its emoji, with the stickers a tab away.
    await page.getByTestId("emoji-button").click();
    await expect(page.getByTestId("composer-tray")).toBeVisible();
    await expect(page.getByTestId("tray-tab-emoji")).toHaveAttribute("aria-pressed", "true");
    await page.getByTestId("tray-tab-stickers").click();
    await expect(page.getByTestId("tray-tab-stickers")).toHaveAttribute("aria-pressed", "true");
    await page.getByTestId("emoji-button").click();
    await expect(page.getByTestId("composer-tray")).toHaveCount(0);
    await page.getByTestId("emoji-button").click();
    await expect(page.getByTestId("tray-tab-emoji")).toHaveAttribute("aria-pressed", "true");
    await fits(page);
    await shotOfChat(page, "emoji-tray", testInfo);
    await page.getByTestId("emoji-button").click();

    // The menu of another's message has the actions of both features that add some: Report and Block.
    await openMenu(page, row(page, "The next one is on Friday"));
    await expect(menu(page).getByTestId("action-report")).toBeVisible();
    await expect(menu(page).getByTestId("action-block")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(menu(page)).toBeHidden();

    // The search of this chat.
    await page.getByTestId("open-conversation-search").click();
    await page.getByTestId("conversation-search-field").fill("friday");
    await expect(page.getByTestId("conversation-search-status")).toHaveText(/^1 of \d+$/);
    await fits(page);
    await shotOfChat(page, "conversation-search", testInfo);
    await page.getByTestId("conversation-search-close").click();
    await expect(page.getByTestId("conversation-search")).toHaveCount(0);
  });

  test("a poll's votes and the safety actions are in one menu", async ({ page }) => {
    await start(page);
    await openChat(page, "Book club");
    await expect(row(page, "The next one is on Friday")).toBeInViewport();
    await page.evaluate(
      ([group, sender]) => {
        const { fake } = window as unknown as WithFake;
        const id = fake.receiveEvent(group ?? "", {
          timeline: {
            kind: 1068,
            sender,
            plaintext: "Which book next?",
            contentTokens: { blocks: [], truncated: false, blankLinesBefore: [] },
            poll: {
              question: "Which book next?",
              pollType: "singleChoice",
              participants: 0,
              localSelection: [],
              creator: sender ?? "",
              endsAt: null,
              open: true,
              options: ["Dune", "Emma"].map((label, index) => ({ id: String(index), label, votes: 0 })),
            },
          },
        });
        fake.receivePollVote(group ?? "", id, sender ?? "", ["0"]);
      },
      [groupOf("Book club"), ana],
    );
    const poll = rows(page).filter({ has: page.getByTestId("poll") });
    await expect(poll).toBeVisible();
    await poll.getByTestId("poll").click({ button: "right", position: { x: 8, y: 8 } });
    await expect(menu(page)).toBeVisible();
    const ids = await menu(page)
      .locator("[data-testid^=action-]")
      .evaluateAll((items) => items.map((item) => item.getAttribute("data-testid")));
    expect(ids).toContain("action-votes");
    expect(ids).toContain("action-report");
    expect(ids).toContain("action-block");
    // View Votes stands before Copy, Select and Info; Report and Block after them (MessageActionsMenu.swift).
    expect(ids.indexOf("action-votes")).toBeLessThan(ids.indexOf("action-select"));
    expect(ids.indexOf("action-report")).toBeGreaterThan(ids.indexOf("action-info"));
    expect(ids.indexOf("action-block")).toBe(ids.indexOf("action-report") + 1);
  });

  test("a result of the search of all messages opens the conversation at the message", async ({ page }, testInfo) => {
    await start(page);
    // The chat list's one field searches all messages too.
    const field = page.getByRole("combobox", { name: "Search" });
    await field.fill("plan");
    await expect(page.getByTestId(/^global-search-result-/).first()).toBeVisible();
    // One in the long chat, far from its end.
    const inTrip = page.locator('[data-testid^="global-search-result-"]').filter({ hasText: "Weekend trip" }).last();
    const messageId = ((await inTrip.getAttribute("data-testid")) ?? "").replace("global-search-result-", "");
    await inTrip.click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(page.getByTestId("chat-title")).toHaveText("Weekend trip");
    await expect(page.locator(`[data-message-id="${messageId}"]`)).toBeInViewport();
    await expect(page.getByTestId("conversation-search-field")).toHaveValue("plan");
    await expect(page.getByTestId("conversation-search-status")).toHaveText(/^\d+ of \d+$/);
    // The composer is there with the search: the conversation is the app's own.
    await expect(page.getByTestId("composer-text")).toBeVisible();
    await fits(page);
    await shotOfChat(page, "opened-at-message", testInfo);
  });

  test("an accepted invitation keeps its messages, and can be written in", async ({ page }, testInfo) => {
    await start(page);
    await openChat(page, "Choir");
    await expect(page.getByTestId("invitation-prompt")).toBeVisible();
    await page.evaluate(
      (id) => (window as unknown as WithFake).fake.receiveMessage(id, "Hi Emil, can I add you to the planning group?"),
      groupOf("Choir"),
    );
    const invited = row(page, "Hi Emil, can I add you to the planning group?");
    await expect(invited).toBeVisible();
    await expect(page.getByTestId("composer-text")).toHaveCount(0);
    await expect(page.getByTestId("accept-invitation")).toBeVisible();
    await fits(page);
    await shotOfChat(page, "invitation", testInfo);

    await page.getByTestId("accept-invitation").click();
    await expect(page.getByTestId("invitation")).toHaveCount(0);
    await expect(invited).toBeVisible();
    await expect(page.getByTestId("composer-text")).toBeVisible();
    await send(page, "Yes, please do");
    await expect(row(page, "Yes, please do")).toBeInViewport();
    await expect(invited).toBeVisible();
    await fits(page);
    await shotOfChat(page, "invitation-accepted", testInfo);
  });

  test("what stands in the composer's place, and what stays above the messages", async ({ page }, testInfo) => {
    await start(page);
    const footer = page.getByTestId("conversation").locator("footer");

    // A group that is ending: the notice is where the composer was.
    await openChat(page, "Neighbours");
    await expect(page.getByTestId("composer-text")).toBeVisible();
    await page.evaluate(
      ([account, group]) => (window as unknown as WithFake).fake.setGroupLifecycle(account ?? "", group ?? "", { disbanding: true }),
      [self, groupOf("Neighbours")],
    );
    await expect(footer.getByTestId("group-ending-notice")).toHaveText("This group is ending. New messages are disabled.");
    await expect(page.getByTestId("composer-text")).toHaveCount(0);
    await fits(page);
    await shotOfChat(page, "group-ending", testInfo);

    // A leave that cannot finish, with its Cancel; a chat that stopped syncing says so above the messages.
    await openChat(page, "Weekend trip");
    await expect(page.getByTestId("composer-text")).toBeVisible();
    await page.evaluate(
      ([account, group]) =>
        (window as unknown as WithFake).fake.setGroupLifecycle(account ?? "", group ?? "", {
          leaveRequestedAtMs: Date.now(),
          leaveBlocked: true,
          convergenceParked: true,
        }),
      [self, groupOf("Weekend trip")],
    );
    await expect(footer.getByTestId("chat-blocked-leave")).toContainText("Can't leave: you're the only admin");
    await expect(footer.getByTestId("chat-blocked-leave-cancel")).toBeVisible();
    await expect(page.getByTestId("composer-text")).toHaveCount(0);
    const banner = page.getByTestId("group-status").getByTestId("sync-parked");
    await expect(banner).toContainText("This chat stopped syncing");
    const [above, messages] = [await banner.boundingBox(), await page.getByTestId("timeline").boundingBox()];
    expect((above?.y ?? 0) + (above?.height ?? 0)).toBeLessThanOrEqual(messages?.y ?? 0);
    await fits(page);
    await shotOfChat(page, "blocked-leave", testInfo);

    // A chat with somebody the account blocked.
    await openChat(page, "Ana");
    await expect(page.getByTestId("composer-text")).toBeVisible();
    await page.evaluate((person) => (window as unknown as WithFake).fake.setBlockedUsers([person]), ana);
    await expect(footer.getByText("You blocked this user. Unblock them to send messages.")).toBeVisible();
    await expect(page.getByTestId("composer-text")).toHaveCount(0);
    await fits(page);
    await shotOfChat(page, "blocked-person", testInfo);
    await page.getByTestId("blocked-unblock").click();
    await expect(page.getByTestId("composer-text")).toBeVisible();
  });

  // #926: the shared media from the group's details, and the viewer from its tiles (GroupDetailsView, SharedMediaLibraryView).
  test("the group's details show its shared media; a tile opens the viewer, which goes to the message", async ({ page }, testInfo) => {
    const errors = watch(page);
    await start(page);
    await openChat(page, "Book club");
    const ids = await page.evaluate(
      ([group, sender]) => {
        const { fake } = window as unknown as WithFake;
        const now = Math.floor(Date.now() / 1000);
        const attach = (fileName: string, mediaType: string, minutesAgo: number) =>
          fake.receiveEvent(group ?? "", {
            timeline: {
              sender,
              plaintext: `Shared ${fileName}`,
              timelineAt: now - minutesAgo * 60,
              media: [
                {
                  type: "accepted",
                  attachmentIndex: 0,
                  reference: {
                    locators: [{ kind: "blossom-v1", value: `https://media.example/${fileName}` }],
                    ciphertextSha256: "11".repeat(32),
                    plaintextSha256: "22".repeat(32),
                    nonceHex: "33".repeat(12),
                    fileName,
                    mediaType,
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
        return { harbour: attach("harbour.jpg", "image/jpeg", 30), walk: attach("walk.mp4", "video/mp4", 20), mast: attach("mast.jpg", "image/jpeg", 10) };
      },
      [groupOf("Book club"), ana],
    );

    const sender = await row(page, "Shared harbour.jpg").getByTestId("sender").textContent();
    expect(sender).not.toBe("Unknown user");

    // The details have a Shared Media section: the newest in a strip, and the way into the library.
    await page.getByTestId("open-group-details").click();
    const section = page.getByTestId("group-shared-media");
    await expect(section.getByRole("heading", { name: "Shared Media" })).toBeVisible();
    const strip = page.getByTestId("group-shared-media-strip");
    await expect(strip.getByRole("button")).toHaveCount(3);
    await expect(strip.locator(".shared-media-tile img")).toHaveCount(2);
    await expect(section.getByTestId("open-shared-media")).toHaveText(/View Shared Media/);
    await fits(page);
    await shotOfMedia(page, "details-shared-media", testInfo);

    // A tile of the strip opens the viewer on it.
    await strip.getByRole("button", { name: "harbour.jpg" }).click();
    const viewer = page.getByTestId("viewer");
    await expect(viewer).toBeVisible();
    // The newest first, as the strip shows them: the oldest is the last.
    await expect(viewer.getByTestId("viewer-page")).toHaveText("3 of 3");
    await page.keyboard.press("Escape");
    await expect(viewer).toHaveCount(0);

    // The library opens in the details' column, under their header with Back.
    await section.getByTestId("open-shared-media").click();
    const library = page.getByTestId("shared-media");
    await expect(library).toBeVisible();
    await expect(page.getByRole("heading", { name: "Shared Media", exact: true })).toBeVisible();
    await expect(page.getByTestId("group-details")).toHaveCount(0);
    // The conversation stays beside it on a desktop.
    await expect(page.getByTestId("conversation")).toBeVisible({ visible: isDesktop(testInfo) });
    // Each picture and film is a button.
    await expect(library.locator(".shared-media-tile")).toHaveCount(3);
    await expect(library.locator("div.shared-media-tile, [role=img].shared-media-tile")).toHaveCount(0);
    await expect(library.locator(".shared-media-tile img")).toHaveCount(2);
    await fits(page);
    await shotOfMedia(page, "library", testInfo);
    await page.getByTestId("details-page-back").click();
    await expect(page.getByTestId("group-details")).toBeVisible();
    await section.getByTestId("open-shared-media").click();

    // A film opens in the viewer too.
    await library.getByRole("button", { name: "walk.mp4" }).click();
    await expect(viewer).toBeVisible();
    await expect(viewer.getByTestId("viewer-page")).toHaveText("2 of 3");
    await page.keyboard.press("Escape");
    await expect(viewer).toHaveCount(0);

    // A picture: the viewer, and from it Go to message, which closes the details and shows the message.
    await library.getByRole("button", { name: "harbour.jpg" }).click();
    await expect(viewer).toBeVisible();
    await expect(viewer.getByTestId("viewer-page")).toHaveText("3 of 3");
    // Who sent it and what they wrote, as the conversation has them.
    await expect(viewer.getByTestId("viewer-title")).toHaveText(sender ?? "");
    await expect(viewer.getByTestId("viewer-caption")).toHaveText("Shared harbour.jpg");
    await fits(page);
    await shotOfMedia(page, "library-viewer", testInfo);
    await viewer.getByTestId("viewer-more").click();
    await page.getByRole("menuitem", { name: "Go to message" }).click();
    await expect(viewer).toHaveCount(0);
    await expect(library).toHaveCount(0);
    await expect(page.getByTestId("group-details")).toHaveCount(0);
    await expect(page.getByTestId("chat-title")).toHaveText("Book club");
    await expect(page.locator(`[data-message-id="${ids.harbour}"]`)).toBeInViewport();
    await fits(page);
    await shotOfMedia(page, "went-to-message", testInfo);
    expect(errors).toEqual([]);
  });

  test("the search of a chat opens from its header, and stays with the conversation", async ({ page }, testInfo) => {
    await start(page);
    await openChat(page, "Weekend trip");
    await page.getByRole("button", { name: "Search messages" }).click();
    await page.getByRole("searchbox", { name: "Search messages" }).fill("plan");
    await expect(page.getByTestId("conversation-search-status")).toHaveText(/^\d+ of \d+$/);
    await expect(page.getByTestId("composer-text")).toBeVisible();
    await fits(page);
    await shotOfMedia(page, "conversation-search", testInfo);
  });

  test("a chat of two has no line under the name, and its header opens the chat's details", async ({ page }, testInfo) => {
    await start(page);
    await openChat(page, "Ana");
    await expect(row(page, "See you at eight")).toBeInViewport();
    await expect(page.getByTestId("chat-secondary")).toHaveCount(0);
    await expect(page.getByTestId("open-group-details")).toHaveCount(0);
    await expect(page.getByTestId("composer-text")).toBeVisible();
    await fits(page);
    await shotOfChat(page, "direct", testInfo);
    await page.getByTestId("open-details").click();
    await expect(page.getByTestId("chat-details")).toBeVisible();
    await expect(page.getByTestId("profile-sheet")).toHaveCount(0);
  });

  test("a message that expires leaves the open chat at once (#958)", async ({ page }, testInfo) => {
    const errors = watch(page);
    const shot = (name: string) =>
      page.screenshot({ path: `evidence/958/${name}-${testInfo.project.name}.png`, animations: "disabled" });
    await start(page);
    await openChat(page, "Book club");
    const expiring = row(page, "The next one is on Friday").first();
    await expect(expiring).toBeInViewport();
    await shot("before-expiry");
    const opened = () =>
      page.evaluate(() => (window as unknown as WithFake).fake.calls("openConversationWindow").length);
    const before = await opened();
    // The sweep removes it and says so (messagesExpired); MDK does not tell the window.
    await page.evaluate(async (group) => {
      const { fake } = window as unknown as WithFake;
      const scopeId = fake.calls("openConversationWindow").at(-1)?.[0] ?? "";
      const found = await fake.commands.timelineMessages(scopeId, { groupIdHex: group, search: "The next one is on Friday" });
      const id = found.status === "ok" ? (found.data.messages[0]?.messageIdHex ?? "") : "";
      fake.expireMessages(group, [id]);
    }, groupOf("Book club"));
    await expect(row(page, "The next one is on Friday")).toHaveCount(0);
    expect(await opened()).toBe(before + 1);
    await expect(row(page, "chapter 3")).toHaveCount(1);
    await expect(page.getByTestId("composer-text")).toBeVisible();
    await fits(page);
    await shot("after-expiry");
    expect(errors).toEqual([]);
  });
});
