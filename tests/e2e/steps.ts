// SPDX-License-Identifier: AGPL-3.0-only
// Steps that scenarios share: what a person does in their app, and what they then see. See docs/e2e.md.
import { type Locator, type Page, expect } from "@playwright/test";
import { type Person, START_TIMEOUT_MS } from "./fixtures.ts";

/** Welcome, then Create profile with the person's name, until the chat list is there. */
export async function createAccount(person: Person) {
  const { page } = person;
  await page.getByTestId("create-account").click();
  await page.getByTestId("name").fill(person.name);
  await page.getByTestId("continue").click();
  // Keys are made, and the profile, the relay lists and a key package are published: seconds, more on a busy machine.
  await expect(page.getByTestId("shell")).toBeVisible({ timeout: START_TIMEOUT_MS });
  await expect(page.getByTestId("new-chat")).toBeVisible();
}

/**
 * Settings > Profile > Profile key's Copy, after its question, until the app says it copied; then the key it copied. The
 * Copy puts the key on the computer's clipboard from Rust (#976), which is the whole Mac's, shared with every other app
 * and test on it; a nightly run read it empty for two minutes (#1037). So the key is read with the command the Copy reads
 * it with (see revealKey).
 */
export async function copyKey(person: Person): Promise<string> {
  const { page } = person;
  await openSettings(person, "profile");
  await page.getByTestId("profile-key").click();
  // The page is the export; the keys themselves are behind "More options" (#1052).
  await page.getByTestId("key-more-options").click();
  await page.getByTestId("copy-private-key").click();
  await page.getByTestId("key-consent").getByTestId("confirm").click();
  await expect(page.getByTestId("copy-private-key")).toHaveAccessibleName("Copied");
  return revealKey(person);
}

/**
 * The account's key, read with the command Settings' Copy calls (`reveal_nsec`). The clipboard is not dependable: scenarios
 * with three apps lost it (#1020), and one with two did too (#1037).
 */
export async function revealKey(person: Person): Promise<string> {
  const listed = await command<{ accounts: { label: string }[] }>(person, "list_accounts");
  // Once (flow A, at load ~90) the answer never came: fail in two minutes, not at the test's twenty.
  const nsec = await Promise.race([
    command<string>(person, "reveal_nsec", { accountRef: listed.accounts[0]?.label }),
    new Promise<string>((_, failed) => setTimeout(() => failed(new Error("reveal_nsec: no answer in 2 min")), 120_000)),
  ]);
  expect(nsec).toMatch(/^nsec1[0-9a-z]+$/);
  return nsec;
}

/**
 * From Welcome: Sign in with a key, through the checks of the account, to the chat list. An account that is in use on
 * another device asks to be told so ("Chats on this device"); that is acknowledged.
 */
export async function signIn(person: Person, key: string) {
  const { page } = person;
  // On a computer the Welcome is the code to link, and "Use my profile key" opens the key form at once (#413).
  await page.getByTestId("sign-in").click();
  await enterKey(person, key);
}

/** On the sign-in with the key: the key, then through the checks of the account to the chat list. */
export async function enterKey(person: Person, key: string) {
  const { page } = person;
  // An app that has a signed-out profile offers it first, "Ready to sign in"; its Sign In asks for the key.
  const field = page.getByTestId("key");
  const recovery = page.getByTestId("recovery-ready");
  await expect(field.or(recovery)).toBeVisible();
  if (await recovery.isVisible()) await recovery.getByTestId("ready-sign-in").click();
  await field.fill(key);
  await page.getByTestId("submit-key").click();
  const shell = page.getByTestId("shell");
  const open = page.getByTestId("open-chats");
  const review = page.getByTestId("review");
  const acknowledge = page.getByTestId("acknowledge");
  for (;;) {
    await expect(shell.or(open).or(review).or(acknowledge)).toBeVisible({ timeout: START_TIMEOUT_MS });
    if (await shell.isVisible()) return;
    if (await acknowledge.isVisible()) {
      await acknowledge.click();
      await expect(acknowledge).toBeHidden();
    } else if (await review.isVisible()) {
      await review.click();
      await expect(review).toBeHidden();
    } else {
      // Nobody was asked anything: the chats open without a press, and the button only shows progress (#433).
      const pressable = page.locator('[data-testid="open-chats"]:not([aria-busy])');
      await expect(shell.or(pressable)).toBeVisible({ timeout: START_TIMEOUT_MS });
      if (await pressable.isVisible()) await pressable.click();
      await expect(shell).toBeVisible();
      return;
    }
  }
}

/** The person's npub, from Settings > Profile > Profile key as they would copy it to give it to somebody. */
export async function ownNpub(person: Person): Promise<string> {
  const { page } = person;
  await page.getByTestId("rail-profile").click();
  await page.getByTestId("settings-profile").click();
  await page.getByTestId("profile-key").click();
  await page.getByTestId("key-more-options").click();
  const npub = (await page.getByTestId("public-key").textContent())?.trim() ?? "";
  expect(npub).toMatch(/^npub1/);
  await page.getByTestId("rail-chats").click();
  return npub;
}

/** Calls a command of the person's app, through the same bridge and IPC as the front end. Fails on an error. */
export async function command<T>(person: Person, cmd: string, args: Record<string, unknown> = {}): Promise<T> {
  const answer = await person.page.evaluate(
    async ([cmd, args]) => {
      const internals = (window as unknown as { __TAURI_INTERNALS__: { invoke(c: string, a: unknown): Promise<unknown> } })
        .__TAURI_INTERNALS__;
      try {
        return { ok: true, value: await internals.invoke(cmd, args) };
      } catch (error) {
        return { ok: false, value: error instanceof Error ? error.message : error };
      }
    },
    [cmd, args] as const,
  );
  if (!answer.ok) throw new Error(`${person.name}: ${cmd} failed: ${JSON.stringify(answer.value)}`);
  return answer.value as T;
}

/** The account scope the person's screens use. */
export async function scopeOf(person: Person): Promise<string> {
  const scope = await person.page.evaluate(() => (window as unknown as { __e2e: { scopeId: string | null } }).__e2e.scopeId);
  expect(scope, `${person.name} has an open account`).not.toBeNull();
  return scope as string;
}

/** Waits until the person's key package is on the relay: until then nobody can start a chat with them. */
export async function waitUntilReachable(person: Person) {
  const accounts = await command<{ accounts: { label: string }[] }>(person, "list_accounts");
  const accountRef = accounts.accounts[0]?.label;
  expect(accountRef, `${person.name} has an account`).toBeTruthy();
  await expect
    .poll(() => command<string>(person, "account_setup_readiness", { accountRef }))
    .toBe("networkReady");
}

/** A row of the chat list, by the name it shows. */
export function chatRow(page: Page, name: string): Locator {
  return page.getByTestId("chats").locator("button.chat-open", { hasText: name });
}

/** The group id of a chat in the person's list, from its row. */
export async function groupIdOf(person: Person, name: string): Promise<string> {
  const row = chatRow(person.page, name);
  await expect(row).toBeVisible();
  const testId = (await row.getAttribute("data-testid")) ?? "";
  expect(testId).toMatch(/^chat-[0-9a-f]+$/);
  return testId.slice("chat-".length);
}

/** Opens an invitation from the chat list and accepts it. */
export async function acceptInvitation(person: Person, name: string) {
  const { page } = person;
  await expect(chatRow(page, name)).toBeVisible();
  await chatRow(page, name).click();
  await expect(page.getByTestId("invitation")).toBeVisible();
  await page.getByTestId("accept-invitation").click();
  await expect(page.getByTestId("invitation")).toHaveCount(0);
}

export interface Message {
  messageIdHex: string;
  plaintext: string;
  direction: string;
  replyToMessageIdHex: string | null;
  edit: { editCount: number } | null;
  deleted: boolean;
}

/** The messages of a chat as the person's app has them, oldest first. */
export async function messages(person: Person, groupIdHex: string): Promise<Message[]> {
  const page = await command<{ messages: Message[] }>(person, "timeline_messages", {
    scopeId: await scopeOf(person),
    query: { groupIdHex, limit: 200 },
  });
  return page.messages;
}

/** Waits until a message that fits arrived in the person's app, and returns it. */
export async function waitForMessage(
  person: Person,
  groupIdHex: string,
  fits: (message: Message) => boolean,
  what: string,
): Promise<Message> {
  let found: Message | undefined;
  await expect
    .poll(
      async () => {
        found = (await messages(person, groupIdHex)).find(fits);
        return found !== undefined;
      },
      { message: `${person.name} gets ${what}` },
    )
    .toBe(true);
  return found as Message;
}

// The conversation screen

/** The messages on the screen of the open chat. */
export const rows = (page: Page): Locator => page.getByTestId("action-row");
/** The message with this text. */
export const row = (page: Page, text: string): Locator => rows(page).filter({ hasText: text });
/** Any row of the open chat with this text: also a system row, which has no actions. */
export const timelineRow = (page: Page, text: string): Locator => page.getByTestId("timeline-row").filter({ hasText: text });

/** Opens a chat from the list, by the name its row shows. */
export async function openChat(person: Person, name: string) {
  await chatRow(person.page, name).click();
  await expect(person.page.getByTestId("chat-title")).toHaveText(name);
}

/**
 * Writes in the composer of the open chat and sends with Enter; the message is then on the sender's screen, as `shown`
 * where formatting makes that differ from what was typed. Sends follow each other without a pause: the app keeps the order
 * of messages of one second (`src-tauri/src/messages/order.rs`).
 */
export async function send(person: Person, text: string, shown = text) {
  const field = person.page.getByTestId("composer-text");
  await field.fill(text);
  // Not while the chat is still getting ready: Send is disabled until then, and Enter does nothing.
  await expect(person.page.getByTestId("composer-send")).toBeEnabled();
  await field.press("Enter");
  await expect(row(person.page, shown).last()).toBeVisible();
  await expect(field).toHaveValue("");
}

/** Waits until the message is on the person's screen, in the chat they have open. */
export async function sees(person: Person, text: string): Promise<Locator> {
  const message = row(person.page, text);
  await expect(message, `${person.name} sees "${text}"`).toBeVisible();
  return message;
}

/** The menu of a message: a right click on its bubble. */
export async function openMenu(page: Page, message: Locator) {
  await message.getByTestId("bubble").click({ button: "right" });
  await expect(page.getByTestId("action-menu")).toBeVisible();
}

/** An action of a message's menu (`reply`, `edit`, `copy`, `delete`, …). */
export async function choose(page: Page, message: Locator, id: string) {
  await openMenu(page, message);
  await page.getByTestId("action-menu").getByTestId(`action-${id}`).click();
  await expect(page.getByTestId("action-menu")).toBeHidden();
}

// Chats

/** From New chat: finds the other by their npub and starts a direct chat, which is then open. Returns its group id. */
export async function startChat(from: Person, to: Person): Promise<string> {
  const npub = await ownNpub(to);
  await waitUntilReachable(to);
  const { page } = from;
  await page.getByTestId("new-chat").click();
  const sheet = page.getByTestId("new-chat-sheet");
  await sheet.getByTestId("people-search").fill(npub);
  const found = sheet.locator('[data-testid^="person-"]').filter({ hasText: to.name });
  await expect(found).toBeVisible();
  await found.click();
  await expect(sheet).toHaveCount(0);
  await expect(page.getByTestId("chat-title")).toHaveText(to.name);
  return groupIdOf(from, to.name);
}

/**
 * Two people with accounts and a direct chat that both have open: the first invites, the second accepts, and the
 * first's greeting has arrived (it brings the inviter's name to the invitee, see docs/e2e.md). Returns the group id.
 */
export async function directChat(inviter: Person, invitee: Person): Promise<string> {
  await Promise.all([createAccount(inviter), createAccount(invitee)]);
  const group = await startChat(inviter, invitee);
  const invited = invitee.page.getByTestId(`chat-${group}`);
  await expect(invited).toBeVisible();
  await invited.click();
  await invitee.page.getByTestId("accept-invitation").click();
  await expect(invitee.page.getByTestId("invitation")).toHaveCount(0);
  const greeting = `Hello ${invitee.name}`;
  await send(inviter, greeting);
  await sees(invitee, greeting);
  await expect(invitee.page.getByTestId("chat-title")).toHaveText(inviter.name);
  return group;
}

/**
 * A group that its creator made in New group with the others as members, and that they all accepted and have open.
 * Everybody has an account already. Returns the group id.
 */
export async function createGroup(creator: Person, members: Person[], name: string): Promise<string> {
  const npubs: string[] = [];
  for (const member of members) {
    npubs.push(await ownNpub(member));
    await waitUntilReachable(member);
  }
  const { page } = creator;
  await page.getByTestId("new-chat").click();
  await page.getByTestId("new-chat-new-group").click();
  const sheet = page.getByTestId("new-group-sheet");
  for (const [index, npub] of npubs.entries()) {
    // A pasted npub is chosen at once.
    await sheet.getByTestId("people-search").fill(npub);
    await expect(sheet.locator('[data-testid^="chosen-"]')).toHaveCount(index + 1);
  }
  await sheet.getByTestId("new-group-next").click();
  await sheet.getByTestId("group-name").fill(name);
  await sheet.getByTestId("create-group").click();
  await expect(sheet).toHaveCount(0);
  await expect(page.getByTestId("chat-title")).toHaveText(name);
  for (const member of members) {
    await acceptInvitation(member, name);
    await expect(member.page.getByTestId("chat-title")).toHaveText(name);
  }
  return groupIdOf(creator, name);
}

// Settings

/**
 * A device that signed in with the account's key asks to be linked, and the account's device links it after the user
 * compared MDK's code on both, as White Noise does. `shot` takes the code on the new device ("2-code") and the request on
 * the old one ("3-approve").
 */
export async function linkByComparing(
  old: Person,
  added: Person,
  name: string,
  shot: (step: string, who: Person) => Promise<void> = async () => {},
) {
  // Once it sees the account's other device, a device just set up offers the link over its chat list (#945), as White
  // Noise's ChatsListView does; its Link This Device starts the link. Without the offer, it is in the settings.
  const offer = added.page.getByTestId("new-device-offer");
  const offered = await offer.waitFor({ timeout: 60_000 }).then(
    () => true,
    () => false,
  );
  if (offered) {
    await offer.getByTestId("confirm").click();
  } else {
    await openSettings(added, "devices");
    // Linking this device is under Advanced (#974, board 1.9.1).
    await added.page.getByTestId("open-devices-advanced").click();
    await added.page.getByTestId("link-this-device").click();
    await added.page.getByTestId("new-device-link").getByTestId("start-linking").click();
  }
  // The code comes once the old device has answered over the relay: on a loaded machine that took over two minutes.
  await expect(added.page.getByTestId("emoji-code")).toBeVisible({ timeout: START_TIMEOUT_MS });
  await shot("2-code", added);

  // The request comes to the old device wherever it is, as White Noise's MainView presents it.
  const sheet = old.page.getByTestId("approve-link");
  await expect(sheet.getByTestId("emoji-code")).toBeVisible();
  const onNew = (await added.page.getByTestId("emoji-code").textContent())?.trim();
  expect(onNew).toBeTruthy();
  await expect(sheet.getByTestId("emoji-code")).toHaveText(onNew ?? "");
  // One button, no name and no switches (U33): the new device names itself once it is linked.
  await shot("3-approve", old);
  await sheet.getByTestId("link-device").click();
  await added.page.getByTestId("they-match").click();
  await expect(added.page.getByTestId("link-done")).toBeVisible();
  await added.page.getByTestId("own-name").fill(name);
  await added.page.getByTestId("save-own-name").click();
  await expect(added.page.getByTestId("name-saved")).toBeVisible();
  await added.page.getByTestId("link-done").click();
  await expect(sheet.getByTestId("approve-done")).toBeVisible();
  await sheet.getByTestId("approve-done").click();
}

/** The pages whose rows are under More settings. */
const underMore = new Set(["notifications", "storage", "relays", "quarantined", "developer"]);
/** The pages whose rows are on Privacy: Blocked is its first row (#1005). */
const underPrivacy = new Set(["blocked"]);

/** Opens a page of the settings (`profile`, `blocked`, `devices`, `relays`, …). */
export async function openSettings(person: Person, id: string) {
  await person.page.getByTestId("rail-profile").click();
  if (underMore.has(id)) await person.page.getByTestId("settings-more").click();
  if (underPrivacy.has(id)) await person.page.getByTestId("settings-privacy").click();
  await person.page.getByTestId(`settings-${id}`).click();
}

/** Back to the chats. */
export async function openChats(person: Person) {
  await person.page.getByTestId("rail-chats").click();
}

let tokens = 0;
/** A client token, as the composer makes one per send. */
export function clientToken(): string {
  tokens += 1;
  return `e2e-${Date.now()}-${tokens}`;
}
