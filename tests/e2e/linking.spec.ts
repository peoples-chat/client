// SPDX-License-Identifier: AGPL-3.0-only
// No White Noise source: White Noise has no keyless linking. Linking by code end to end (docs/device-linking-protocol.md,
// sections 6.2 to 6.8 and 7): two apps over the tests' relay, flow A, flow B, a code of the wrong role, an expired code,
// a declined approval, and the import of the key for a device without a camera. Then the join (spike #474, card 4): a
// device that signed in with the key is linked by code in both directions, with no key sent and no emoji for anyone to
// compare, and a third device joins a profile that has two. See docs/e2e.md.
//
// The apps here are computers, and a computer has no camera in this app (6.13): where a phone's camera would read the
// other screen's code, the test hands the code that screen shows to the command the camera hands it to
// (`scan_link_code`, `scan_source_link_code`), through the same bridge and IPC as the screens.
import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { TestInfo } from "@playwright/test";
import { expect, type Person, START_TIMEOUT_MS, test } from "./fixtures.ts";
import { command, createAccount, enterKey, openSettings, revealKey, scopeOf } from "./steps.ts";

interface Emoji {
  emoji: string;
  description: string;
}

type State =
  | { type: "showingCode"; code: string; expiresAt: number }
  | { type: "checkEmoji"; emoji: Emoji[] }
  | { type: "pickRow"; deviceName: string; platform: string; accountIdHex: string; rows: Emoji[][]; join: boolean }
  | { type: "approve"; deviceName: string; platform: string; accountIdHex: string; join: boolean }
  | { type: "ended"; reason: string }
  | { type: string };

/** A screenshot of the person's page into evidence/<issue>/ (#1020's by default; the joins' are #485's), first run only. */
async function shot(person: Person, step: string, issue = "1020") {
  const info = test.info();
  if (info.repeatEachIndex !== 0 || info.retry !== 0) return;
  const folder = join(import.meta.dirname, "../../evidence", issue);
  mkdirSync(folder, { recursive: true });
  // A sheet that is still fading in shows the page through it: wait for the animations that end (not a spinner's).
  await person.page.evaluate(() =>
    Promise.all(
      document
        .getAnimations()
        .filter((animation) => animation.effect?.getComputedTiming().iterations !== Infinity)
        .map((animation) => animation.finished.catch(() => {})),
    ),
  );
  await person.page.screenshot({ path: join(folder, `${step}-${person.name.toLowerCase()}.png`) });
}

const state = (person: Person) => command<State>(person, "code_link_state");

/** The screens' state, as `data-testid="link-state-…"` names it. */
const shows = (person: Person, type: string) => expect(person.page.getByTestId(`link-state-${type}`)).toBeVisible();

/** Why the link ended, as the screen tells it. */
const ended = (person: Person, reason: string) =>
  expect(person.page.getByTestId(`link-ended-${reason}`)).toBeVisible({ timeout: 120_000 });

/** New device: on a computer "I already have a profile" shows its code at once (#413, flow A). */
async function openLinkOnNewDevice(person: Person) {
  await person.page.getByTestId("welcome").getByTestId("sign-in").click();
  await expect(person.page.getByTestId("link-state-showingCode")).toBeVisible({ timeout: START_TIMEOUT_MS });
}

/** Old device: Settings → Linked devices → Link a new device, to the warning that comes before any code (6.6). */
async function openLinkOnOldDevice(person: Person) {
  await openSettings(person, "devices");
  await person.page.getByTestId("add-device").click();
  await expect(person.page.getByTestId("link-warning")).toBeVisible();
}

/** The code the person's screen draws now. */
async function shownCode(person: Person): Promise<string> {
  await shows(person, "showingCode");
  const now = await state(person);
  expect(now.type).toBe("showingCode");
  const { code } = now as { code: string };
  expect(code).toMatch(/^PCL1:[A-Z2-7]+$/);
  return code;
}

/** Old device, flow A: what its camera read, for its account. */
async function scanAsOld(person: Person, text: string): Promise<State> {
  return command<State>(person, "scan_link_code", { scopeId: await scopeOf(person), text });
}

/** New device, flow B: what its camera read on the old device's screen, with the name it suggests for itself. */
function scanAsNew(person: Person, text: string, deviceName = "New laptop"): Promise<State> {
  return command<State>(person, "scan_source_link_code", { text, deviceName, platform: "macOS" });
}

/** The profiles in the person's app: a new device that was not signed in has none. */
async function accounts(person: Person): Promise<number> {
  const listed = await command<{ accounts: unknown[] }>(person, "list_accounts");
  return listed.accounts.length;
}

/** The 32 bytes of an `Your profile key` as hex (BIP-173's bech32), to look for them in the logs too. */
function nsecHex(nsec: string): string {
  const charset = "qpzry9x8gf2tvdw0s3jn54khce6mua7l";
  const data = [...nsec.slice(nsec.lastIndexOf("1") + 1, -6)].map((c) => charset.indexOf(c));
  let bits = 0;
  let value = 0;
  const bytes: number[] = [];
  for (const d of data) {
    value = (value << 5) | d;
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      bytes.push((value >> bits) & 0xff);
    }
  }
  return Buffer.from(bytes.slice(0, 32)).toString("hex");
}

/** Neither the key, in either form, nor any of the codes is in the relay's or the apps' logs (6.5). */
function logsKeep(info: TestInfo, people: Person[], secrets: string[]) {
  for (const log of ["relay", ...people.map(({ name }) => name.toLowerCase())]) {
    const text = readFileSync(info.outputPath(`${log}.log`), "utf8").toLowerCase();
    for (const secret of secrets) expect(text.includes(secret.toLowerCase()), `${log}.log has a secret`).toBe(false);
  }
}

/** Both devices list each other under Settings → Linked devices, the new one by `name`. */
async function bothListed(old: Person, added: Person, name: string) {
  await openSettings(old, "devices");
  await expect(old.page.getByTestId("device-row")).toHaveCount(1);
  await expect(old.page.getByTestId("device-row")).toContainText(name);
  // In the chats, the new device first shows what came over (#424, UI spec U35).
  await expect(added.page.getByTestId("link-summary-done")).toBeVisible({ timeout: 120_000 });
  await added.page.getByTestId("link-summary-done").click();
  await openSettings(added, "devices");
  const back = added.page.getByTestId("subpage-back");
  if (await back.isVisible()) await back.click();
  await expect(added.page.getByTestId("this-device")).toContainText(name);
  await expect(added.page.getByTestId("device-row")).toHaveCount(1);
}

/** New device, after the key arrived: "Sign in as Alice?", Yes, and into the chats once linked. */
async function signInAs(added: Person, owner: string) {
  await expect(added.page.getByTestId("link-confirm")).toBeVisible({ timeout: 120_000 });
  await expect(added.page.getByTestId("link-confirm")).toContainText(owner);
  await shot(added, "sign-in-as");
  await added.page.getByTestId("link-confirm-yes").click();
}

test("flow A: the new device shows its code, the old device scans it and approves, and both are linked", async ({
  alice,
  carol,
}, info) => {
  // Carol's app is Alice's new laptop: it never makes an account of its own.
  const laptop = carol;
  await createAccount(alice);
  let code = "";

  await test.step("the new device shows its code; the old device warns before its camera", async () => {
    await Promise.all([openLinkOnNewDevice(laptop), openLinkOnOldDevice(alice)]);
    code = await shownCode(laptop);
    await shot(laptop, "a-1-code");
    await shot(alice, "a-1-warning");
  });

  await test.step("the old device scans it and asks to approve; the new device waits", async () => {
    const answer = await scanAsOld(alice, code);
    expect(answer.type).toBe("approve");
    await shows(alice, "approve");
    // The name the new device suggests for itself on its screen, a computer's (6.4: only a claim).
    await expect(alice.page.getByTestId("link-device")).toContainText("Computer");
    await expect(alice.page.getByTestId("link-device")).toContainText("macOS");
    await shows(laptop, "waitingForApproval");
    await shot(alice, "a-2-approve");
    await shot(laptop, "a-2-waiting");
  });

  await test.step("approved, the key moves; the new device asks Sign in as Alice? before it stores anything", async () => {
    await alice.page.getByTestId("link-approve").click();
    await expect(laptop.page.getByTestId("link-confirm")).toBeVisible({ timeout: 120_000 });
    expect(await accounts(laptop)).toBe(0);
    await signInAs(laptop, "Alice");
  });

  await test.step("the devices compare MDK's code themselves, and both say linked", async () => {
    // 6.7 step 4: no emoji comparison for the user on either device.
    await expect(laptop.page.getByTestId("link-linked")).toBeVisible({ timeout: START_TIMEOUT_MS });
    await expect(alice.page.getByTestId("link-linked")).toBeVisible({ timeout: START_TIMEOUT_MS });
    await expect(alice.page.getByTestId("approve-link")).toHaveCount(0);
    await shot(laptop, "a-3-linked");
    await shot(alice, "a-3-linked");
    await laptop.page.getByTestId("link-open-chats").click();
    await expect(laptop.page.getByTestId("shell")).toBeVisible({ timeout: START_TIMEOUT_MS });
    await alice.page.getByTestId("link-done").click();
  });

  await test.step("each lists the other device, and nothing secret is in a log", async () => {
    await bothListed(alice, laptop, "Computer");
    await shot(alice, "a-4-devices");
    await shot(laptop, "a-4-devices");
    const nsec = await revealKey(alice);
    logsKeep(info, [alice, laptop], [nsec, nsecHex(nsec), code.slice("PCL1:".length)]);
  });
});

test("flow B: the old device shows its code, the new device scans it, and the user taps the same row", async ({
  alice,
  carol,
}, info) => {
  const laptop = carol;
  await createAccount(alice);
  let code = "";
  let emoji: Emoji[] = [];

  await test.step("the old device, a computer, shows its code after the warning", async () => {
    await Promise.all([openLinkOnNewDevice(laptop), openLinkOnOldDevice(alice)]);
    await alice.page.getByTestId("link-continue").click();
    code = await shownCode(alice);
    await shot(alice, "b-1-code");
  });

  await test.step("the new device scans it and shows three pictures; the old device shows three rows", async () => {
    const answer = await scanAsNew(laptop, code);
    expect(answer.type).toBe("checkEmoji");
    emoji = (answer as { emoji: Emoji[] }).emoji;
    expect(emoji).toHaveLength(3);
    await shows(laptop, "checkEmoji");
    for (const { emoji: picture } of emoji) await expect(laptop.page.getByTestId("check-emoji")).toContainText(picture);
    await shows(alice, "pickRow");
    await expect(alice.page.getByTestId("link-rows").getByRole("button")).toHaveCount(3);
    await expect(alice.page.getByTestId("link-device")).toContainText("New laptop");
    await shot(laptop, "b-2-emoji");
    await shot(alice, "b-2-rows");
  });

  await test.step("the right row moves the key; the new device asks Sign in as Alice?", async () => {
    const rows = await state(alice);
    expect(rows.type).toBe("pickRow");
    const pictures = (row: Emoji[]) => row.map((item) => item.emoji).join("");
    const right = (rows as { rows: Emoji[][] }).rows.findIndex((row) => pictures(row) === pictures(emoji));
    expect(right).toBeGreaterThanOrEqual(0);
    await alice.page.getByTestId(`link-row-${right}`).click();
    expect(await accounts(laptop)).toBe(0);
    await signInAs(laptop, "Alice");
  });

  await test.step("the devices compare MDK's code themselves, and both say linked", async () => {
    await expect(laptop.page.getByTestId("link-linked")).toBeVisible({ timeout: START_TIMEOUT_MS });
    await expect(alice.page.getByTestId("link-linked")).toBeVisible({ timeout: START_TIMEOUT_MS });
    await shot(laptop, "b-3-linked");
    await shot(alice, "b-3-linked");
    await laptop.page.getByTestId("link-open-chats").click();
    await expect(laptop.page.getByTestId("shell")).toBeVisible({ timeout: START_TIMEOUT_MS });
    await alice.page.getByTestId("link-done").click();
  });

  await test.step("each lists the other device, and nothing secret is in a log", async () => {
    await bothListed(alice, laptop, "New laptop");
    const nsec = await revealKey(alice);
    logsKeep(info, [alice, laptop], [nsec, nsecHex(nsec), code.slice("PCL1:".length)]);
  });
});

test("flow B checks: two devices scan one code, a wrong row, and None of these, and no key moves", async ({
  alice,
  bob,
  carol,
}) => {
  // Bob's and Carol's apps are new devices here: neither makes an account.
  await createAccount(alice);
  await Promise.all([openLinkOnNewDevice(bob), openLinkOnNewDevice(carol), openLinkOnOldDevice(alice)]);
  await alice.page.getByTestId("link-continue").click();

  await test.step("two devices scan the same code: the old device stops and says why", async () => {
    const code = await shownCode(alice);
    await Promise.all([scanAsNew(bob, code, "Bob's laptop"), scanAsNew(carol, code, "Carol's laptop")]);
    await ended(alice, "twoAnswers");
    await shot(alice, "checks-1-two-answers");
    // Neither new device gets anything: each ends, one of them told why once its channel was up.
    for (const added of [bob, carol]) {
      await expect(added.page.locator('[data-testid^="link-ended-"]')).toBeVisible({ timeout: 120_000 });
      await expect(added.page.getByTestId("link-confirm")).toHaveCount(0);
    }
  });

  for (const [step, pick] of [
    ["a row that is not the new device's", "wrong"],
    ["None of these", "none"],
  ] as const) {
    await test.step(`${step}: both devices stop, and nothing moved`, async () => {
      await alice.page.getByTestId("link-retry").click();
      const code = await shownCode(alice);
      const answer = await scanAsNew(carol, code);
      expect(answer.type).toBe("checkEmoji");
      const emoji = (answer as { emoji: Emoji[] }).emoji.map((item) => item.emoji).join("");
      await shows(alice, "pickRow");
      if (pick === "none") {
        await alice.page.getByTestId("link-none").click();
      } else {
        const rows = (await state(alice)) as { rows: Emoji[][] };
        const wrong = rows.rows.findIndex((row) => row.map((item) => item.emoji).join("") !== emoji);
        await alice.page.getByTestId(`link-row-${wrong}`).click();
      }
      await ended(alice, "notMatched");
      await ended(carol, "notMatched");
      await shot(alice, `checks-2-${pick}`);
      await shot(carol, `checks-2-${pick}`);
    });
  }
  expect(await accounts(bob)).toBe(0);
  expect(await accounts(carol)).toBe(0);
});

test("a declined approval: Cancel on the old device, then No, stop on the new one, and no profile is stored", async ({
  alice,
  carol,
}) => {
  const laptop = carol;
  await createAccount(alice);
  await Promise.all([openLinkOnNewDevice(laptop), openLinkOnOldDevice(alice)]);

  await test.step("the old device cancels its approval: the new device is told", async () => {
    expect((await scanAsOld(alice, await shownCode(laptop))).type).toBe("approve");
    await alice.page.getByTestId("link-cancel").click();
    await ended(alice, "cancelled");
    await ended(laptop, "cancelledElsewhere");
    await shot(laptop, "declined-1-cancelled-elsewhere");
  });

  await test.step("approved again, the new device answers No, stop: the old device is told, nothing is stored", async () => {
    await laptop.page.getByTestId("link-retry").click();
    expect((await scanAsOld(alice, await shownCode(laptop))).type).toBe("approve");
    await alice.page.getByTestId("link-approve").click();
    await expect(laptop.page.getByTestId("link-confirm")).toContainText("Alice", { timeout: 120_000 });
    await laptop.page.getByTestId("link-confirm-no").click();
    // S5 "declined" (6.10): the old device says it was stopped on the other device.
    await ended(laptop, "declined");
    await ended(alice, "cancelledElsewhere");
    await shot(alice, "declined-2-declined");
    await shot(laptop, "declined-2-declined");
    expect(await accounts(laptop)).toBe(0);
  });
});

test("a code of the wrong role: a new device scans another new device's code", async ({ bob, carol }) => {
  await Promise.all([openLinkOnNewDevice(bob), openLinkOnNewDevice(carol)]);
  const code = await shownCode(bob);
  // Refused before anything starts: Carol's own code stays, and Bob's code was not answered.
  expect(await scanAsNew(carol, code)).toEqual({ type: "ended", reason: "sameRole" });
  await shows(carol, "showingCode");
  await shows(bob, "showingCode");
  expect(await shownCode(bob)).toBe(code);
});

test("a code of the wrong role: an old device scans another old device's code", async ({ alice, bob }) => {
  await Promise.all([createAccount(alice), createAccount(bob)]);
  await Promise.all([openLinkOnOldDevice(alice), openLinkOnOldDevice(bob)]);
  await bob.page.getByTestId("link-continue").click();
  const code = await shownCode(bob);
  // None, or what the Welcome's own code left when the account was made there.
  const before = await state(alice);
  expect(["idle", "ended"]).toContain(before.type);
  expect(await scanAsOld(alice, code)).toEqual({ type: "ended", reason: "sameRole" });
  // Nothing started on either device.
  await expect(alice.page.getByTestId("link-warning")).toBeVisible();
  expect(await state(alice)).toEqual(before);
  expect(await shownCode(bob)).toBe(code);
});

test("an expired code: after two minutes a new code shows, and a scan of the old one gets no answer", async ({
  alice,
  bob,
  carol,
}) => {
  // Bob's and Carol's apps are new devices.
  await createAccount(alice);
  await Promise.all([openLinkOnNewDevice(bob), openLinkOnNewDevice(carol), openLinkOnOldDevice(alice)]);
  await alice.page.getByTestId("link-continue").click();
  const [oldOfAlice, oldOfCarol] = await Promise.all([shownCode(alice), shownCode(carol)]);

  await test.step("both codes renew by themselves after two minutes (6.8)", async () => {
    for (const [person, code] of [
      [alice, oldOfAlice],
      [carol, oldOfCarol],
    ] as const) {
      await expect
        .poll(async () => ((await state(person)) as { code?: string }).code, { timeout: 240_000, intervals: [5_000] })
        .not.toBe(code);
      await shows(person, "showingCode");
    }
  });

  await test.step("flow B: the new device scans the old device's expired code and gets no answer", async () => {
    expect(await scanAsNew(bob, oldOfAlice)).toEqual({ type: "ended", reason: "noAnswer" });
    await ended(bob, "noAnswer");
    await shows(alice, "showingCode");
    await shot(bob, "expired-1-no-answer");
  });

  await test.step("flow A: the old device scans the new device's expired code and gets no answer", async () => {
    expect(await scanAsOld(alice, oldOfCarol)).toEqual({ type: "ended", reason: "noAnswer" });
    await ended(alice, "noAnswer");
    await shows(carol, "showingCode");
    await shot(alice, "expired-2-no-answer");
  });
  expect(await accounts(bob)).toBe(0);
  expect(await accounts(carol)).toBe(0);
});

test("no camera: the new device imports the key instead, which signs it in and links nothing (#473)", async ({
  alice,
  carol,
}) => {
  const laptop = carol;
  await createAccount(alice);
  const key = await revealKey(alice);
  await openLinkOnNewDevice(laptop);
  // A computer has no camera in this app: beside its code it offers the key (#1019, Brian 2026-12-03; #413).
  await expect(laptop.page.getByTestId("link-scan-instead")).toHaveCount(0);
  await shot(laptop, "import-1-offer");
  await importKey(laptop, key);
  // The key links nothing by itself: the new device asks nobody (spike #474, section 2), so the old device has nothing to
  // review, and the new one is offered Link this device, a join by code (#484), not an emoji comparison.
  await expect(laptop.page.getByTestId("chats")).toBeVisible();
  await notNow(laptop);
  await openSettings(laptop, "devices");
  await expect(laptop.page.getByTestId("not-linked")).toBeVisible();
  await expect(laptop.page.getByTestId("link-this-device")).toBeVisible();
  await openSettings(alice, "devices");
  await expect(alice.page.getByTestId("device-row")).toHaveCount(0);
  await expect(alice.page.getByTestId("link-request")).toHaveCount(0);
  await expect(alice.page.getByTestId("approve-link")).toHaveCount(0);
  await shot(laptop, "import-2-not-linked");
});

// The join (spike #474, card 4; docs/device-linking-protocol.md 6.7): a device that signed in with the profile key is
// linked by code. The old device sends no key (S7 in place of S2), the new device stores nothing new and asks no "Sign in
// as …?", and MDK's pairing is checked by the devices with each other: no emoji for either user to compare.

/** New computer: Use my profile key beside its code, then the key, to the chats. Nothing is linked or asked for yet. */
async function signInWithKey(added: Person, key: string) {
  await openLinkOnNewDevice(added);
  await importKey(added, key);
}

/** From the new device's code: "Use my profile key", the key, and through the account's checks to the chats. */
async function importKey(added: Person, key: string) {
  await added.page.getByTestId("sign-in").click();
  // Leaving the link screen ended the code.
  await expect.poll(async () => (await state(added)).type).not.toBe("showingCode");
  await enterKey(added, key);
  await expect(added.page.getByTestId("shell")).toBeVisible({ timeout: START_TIMEOUT_MS });
  expect(await accounts(added)).toBe(1);
}

/** "Your chats are on your other device", which the new device offers once its setup is done and it sees the others. */
const offer = (added: Person) => added.page.getByTestId("join-offer");

/**
 * The offer, put away with Not now. A device that signed in with the key reads the profile's pairing messages too, so it
 * can first be shown the request of a device that joined earlier, as a sign-in to review (#484); the offer waits behind it.
 * That sheet is closed, which keeps the request listed.
 */
async function notNow(added: Person) {
  const review = added.page.getByTestId("approve-link");
  for (;;) {
    await expect(offer(added).or(review)).toBeVisible({ timeout: 120_000 });
    if (await offer(added).isVisible()) break;
    await expect(review.getByTestId("link-approve")).toHaveCount(0);
    await expect(review.getByTestId("check-emoji")).toHaveCount(0);
    await shot(added, "join-3-earlier-request", "485");
    await review.getByTestId("sheet-close").click();
    await expect(review).toHaveCount(0);
  }
  await offer(added).getByTestId("join-offer-no-device").click();
  await expect(offer(added)).toHaveCount(0);
}

/** Entry point 1: the offer's Link this device, which shows this device's join code (flow A). */
async function joinFromOffer(added: Person): Promise<string> {
  await expect(offer(added)).toBeVisible({ timeout: 120_000 });
  await shot(added, "join-a-0-offer", "485");
  await offer(added).getByTestId("join-offer-link").click();
  await expect(added.page.getByTestId("join-link-sheet")).toBeVisible();
  return shownCode(added);
}

/** Entry point 2: Settings → Linked devices on a device that is not linked → Link this device. */
async function joinFromDevices(added: Person) {
  await notNow(added);
  await openSettings(added, "devices");
  await expect(added.page.getByTestId("not-linked")).toBeVisible();
  await added.page.getByTestId("link-this-device").click();
  await expect(added.page.getByTestId("join-link-sheet")).toBeVisible();
}

/** New device, flow B: what its camera read on the old device's screen, for the account it signed in to. */
async function scanAsJoining(added: Person, text: string, deviceName: string): Promise<State> {
  return command<State>(added, "scan_join_code", { scopeId: await scopeOf(added), text, deviceName, platform: "macOS" });
}

/** Nobody is shown an emoji comparison or asked "Sign in as …?"; the new device still has only its one profile. */
async function noComparison(old: Person, added: Person) {
  await expect(added.page.getByTestId("link-confirm")).toHaveCount(0);
  for (const person of [old, added]) await expect(person.page.getByTestId("approve-link")).toHaveCount(0);
  expect(await accounts(added)).toBe(1);
}

/** Both say linked; the new device then shows what came over, and both are put away. */
async function joined(old: Person, added: Person, step: string) {
  await expect(added.page.getByTestId("link-linked")).toBeVisible({ timeout: START_TIMEOUT_MS });
  await expect(old.page.getByTestId("link-linked")).toBeVisible({ timeout: START_TIMEOUT_MS });
  await noComparison(old, added);
  await shot(added, `${step}-linked`, "485");
  await shot(old, `${step}-linked`, "485");
  await added.page.getByTestId("link-done").click();
  await expect(added.page.getByTestId("link-summary-done")).toBeVisible({ timeout: 120_000 });
  await added.page.getByTestId("link-summary-done").click();
  await old.page.getByTestId("link-done").click();
}

/** Settings → Linked devices lists `others` other devices; this one by `name` when given. */
async function listsDevices(person: Person, others: number, name?: string) {
  await openSettings(person, "devices");
  const back = person.page.getByTestId("subpage-back");
  if (await back.isVisible()) await back.click();
  await expect(person.page.getByTestId("device-row")).toHaveCount(others, { timeout: 120_000 });
  if (name) await expect(person.page.getByTestId("this-device")).toContainText(name);
}

test("join, flow A: signed in with the key, the new device shows its code, the old device scans and approves", async ({
  alice,
  carol,
}, info) => {
  const laptop = carol;
  await createAccount(alice);
  const nsec = await revealKey(alice);
  let code = "";

  await test.step("the new device signs in with the key and offers Link this device, which shows its code", async () => {
    await signInWithKey(laptop, nsec);
    code = await joinFromOffer(laptop);
    await openLinkOnOldDevice(alice);
    await shot(laptop, "join-a-1-code", "485");
  });

  await test.step("the old device scans it: a join, which asks to approve and sends no key", async () => {
    const answer = await scanAsOld(alice, code);
    expect(answer).toMatchObject({ type: "approve", join: true });
    await shows(alice, "approve");
    await expect(alice.page.getByTestId("link-device")).toContainText("macOS");
    await shows(laptop, "waitingForApproval");
    await shot(alice, "join-a-2-approve", "485");
    await alice.page.getByTestId("link-approve").click();
  });

  await test.step("the devices check MDK's pairing themselves, and both say linked", async () => {
    await joined(alice, laptop, "join-a-3");
  });

  await test.step("each lists the other device, and nothing of the session is in a log", async () => {
    await listsDevices(alice, 1);
    await listsDevices(laptop, 1, "Computer");
    await shot(laptop, "join-a-4-devices", "485");
    logsKeep(info, [alice, laptop], [nsec, nsecHex(nsec), code.slice("PCL1:".length)]);
  });
});

test("join, flow B: signed in with the key, the new device scans the old device's code, the user taps the same row", async ({
  alice,
  carol,
}, info) => {
  const laptop = carol;
  await createAccount(alice);
  const nsec = await revealKey(alice);
  let code = "";
  let emoji: Emoji[] = [];

  await test.step("the new device signs in with the key and opens Link this device from Linked devices", async () => {
    await signInWithKey(laptop, nsec);
    await joinFromDevices(laptop);
    await openLinkOnOldDevice(alice);
    await alice.page.getByTestId("link-continue").click();
    code = await shownCode(alice);
    await shot(alice, "join-b-1-code", "485");
  });

  await test.step("the new device scans it and shows three pictures; the old device shows three rows, for a join", async () => {
    const answer = await scanAsJoining(laptop, code, "New laptop");
    expect(answer.type).toBe("checkEmoji");
    emoji = (answer as { emoji: Emoji[] }).emoji;
    expect(emoji).toHaveLength(3);
    await shows(laptop, "checkEmoji");
    for (const { emoji: picture } of emoji) await expect(laptop.page.getByTestId("check-emoji")).toContainText(picture);
    await shows(alice, "pickRow");
    await expect(alice.page.getByTestId("link-device")).toContainText("New laptop");
    await shot(laptop, "join-b-2-emoji", "485");
    await shot(alice, "join-b-2-rows", "485");
  });

  await test.step("the right row links it, with no key sent and no comparison", async () => {
    const rows = await state(alice);
    expect(rows).toMatchObject({ type: "pickRow", join: true });
    const pictures = (row: Emoji[]) => row.map((item) => item.emoji).join("");
    const right = (rows as { rows: Emoji[][] }).rows.findIndex((row) => pictures(row) === pictures(emoji));
    expect(right).toBeGreaterThanOrEqual(0);
    await alice.page.getByTestId(`link-row-${right}`).click();
    await joined(alice, laptop, "join-b-3");
  });

  await test.step("each lists the other device, and nothing of the session is in a log", async () => {
    await listsDevices(alice, 1);
    await listsDevices(laptop, 1, "New laptop");
    logsKeep(info, [alice, laptop], [nsec, nsecHex(nsec), code.slice("PCL1:".length)]);
  });
});

test("a third device: it signs in with the key and joins through a device that joined itself", async ({
  alice,
  bob,
  carol,
}, info) => {
  // Carol's and Bob's apps are Alice's laptop and a third computer: neither makes an account of its own.
  const [laptop, third] = [carol, bob];
  // MDK on the first device may answer the third device's request too (spike #474, section 1). The first device is in
  // no session then, so its app may present that request as from outside one (#484), wherever the user is: it offers no
  // Link and no emoji, and says how it ended once the laptop linked the third device. Whenever it is in the way, it is
  // checked and closed.
  const request = alice.page.getByTestId("approve-link");
  await alice.page.addLocatorHandler(request, async () => {
    await expect(request.getByTestId("link-approve")).toHaveCount(0);
    await expect(request.getByTestId("check-emoji")).toHaveCount(0);
    await shot(alice, "join-3-answered-by-itself", "485");
    await request.getByTestId("sheet-close").click();
  });
  await createAccount(alice);
  const nsec = await revealKey(alice);
  const codes: string[] = [];

  await test.step("the laptop joins, flow A, through the first device", async () => {
    await signInWithKey(laptop, nsec);
    const code = await joinFromOffer(laptop);
    codes.push(code);
    await openLinkOnOldDevice(alice);
    expect(await scanAsOld(alice, code)).toMatchObject({ type: "approve", join: true });
    await alice.page.getByTestId("link-approve").click();
    await joined(alice, laptop, "join-3-1");
  });

  await test.step("the third device joins, flow B, through the laptop, with two linked devices to answer it", async () => {
    await signInWithKey(third, nsec);
    await joinFromDevices(third);
    await openLinkOnOldDevice(laptop);
    await laptop.page.getByTestId("link-continue").click();
    // Each linked device answers MDK's request by itself and the first answer counts (spike #474, section 6). When the
    // first device's answer comes first, the new device asks again, three times; then both say why and the user tries
    // again, as the words ask. Three sessions, so this fails only when the wrong device wins nine times in a row.
    for (let session = 1; ; session += 1) {
      const code = await shownCode(laptop);
      codes.push(code);
      const answer = await scanAsJoining(third, code, "Third laptop");
      expect(answer.type).toBe("checkEmoji");
      const pictures = (answer as { emoji: Emoji[] }).emoji.map((item) => item.emoji).join("");
      await shows(laptop, "pickRow");
      const rows = (await state(laptop)) as { rows: Emoji[][]; join: boolean };
      expect(rows.join).toBe(true);
      const right = rows.rows.findIndex((row) => row.map((item) => item.emoji).join("") === pictures);
      await laptop.page.getByTestId(`link-row-${right}`).click();
      const linked = third.page.getByTestId("link-linked");
      const elsewhere = third.page.getByTestId("link-ended-answeredElsewhere");
      await expect(linked.or(elsewhere)).toBeVisible({ timeout: START_TIMEOUT_MS });
      if (await linked.isVisible()) break;
      expect(session, "another device answered first in three sessions").toBeLessThan(3);
      await shot(third, "join-3-answered-elsewhere", "485");
      await expect(laptop.page.locator('[data-testid^="link-ended-"]')).toBeVisible({ timeout: 120_000 });
      await third.page.getByTestId("link-retry").click();
      await laptop.page.getByTestId("link-retry").click();
    }
    await joined(laptop, third, "join-3-2");
  });

  await test.step("all three list the two others, and nothing of the sessions is in a log", async () => {
    await listsDevices(alice, 2);
    await listsDevices(laptop, 2, "Computer");
    await listsDevices(third, 2, "Third laptop");
    await shot(third, "join-3-3-devices", "485");
    logsKeep(info, [alice, laptop, third], [nsec, nsecHex(nsec), ...codes.map((code) => code.slice("PCL1:".length))]);
  });
});
