// SPDX-License-Identifier: AGPL-3.0-only
// No White Noise source: White Noise has no keyless linking. Linking by code end to end (docs/device-linking-protocol.md,
// sections 6.2 to 6.8 and 7): two apps over the tests' relay, flow A, flow B, a code of the wrong role, an expired code,
// a declined approval, and the import of the key for a device without a camera. See docs/e2e.md.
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
  | { type: "pickRow"; deviceName: string; platform: string; accountIdHex: string; rows: Emoji[][] }
  | { type: "approve"; deviceName: string; platform: string; accountIdHex: string }
  | { type: "ended"; reason: string }
  | { type: string };

const EVIDENCE = join(import.meta.dirname, "../../evidence/1020");

/** A screenshot of the person's page into evidence/1020/, first run only. */
async function shot(person: Person, step: string) {
  const info = test.info();
  if (info.repeatEachIndex !== 0 || info.retry !== 0) return;
  mkdirSync(EVIDENCE, { recursive: true });
  await person.page.screenshot({ path: join(EVIDENCE, `${step}-${person.name.toLowerCase()}.png`) });
}

const state = (person: Person) => command<State>(person, "code_link_state");

/** The screens' state, as `data-testid="link-state-…"` names it. */
const shows = (person: Person, type: string) => expect(person.page.getByTestId(`link-state-${type}`)).toBeVisible();

/** Why the link ended, as the screen tells it. */
const ended = (person: Person, reason: string) =>
  expect(person.page.getByTestId(`link-ended-${reason}`)).toBeVisible({ timeout: 120_000 });

/** New device: a computer's Welcome is the code to link it (#413). It shows its code at once (flow A). */
async function openLinkOnNewDevice(person: Person) {
  await expect(person.page.getByTestId("welcome")).toBeVisible();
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
  expect(await scanAsOld(alice, code)).toEqual({ type: "ended", reason: "sameRole" });
  // Nothing started on either device.
  await expect(alice.page.getByTestId("link-warning")).toBeVisible();
  expect((await state(alice)).type).toBe("idle");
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
  await laptop.page.getByTestId("sign-in").click();
  // Leaving the link screen ended the code.
  await expect.poll(async () => (await state(laptop)).type).not.toBe("showingCode");
  await enterKey(laptop, key);
  await expect(laptop.page.getByTestId("shell")).toBeVisible({ timeout: START_TIMEOUT_MS });
  // Devices link by QR code only (#473): no "Signed in on another device?", and no emoji comparison on either device.
  await expect(laptop.page.getByTestId("chats")).toBeVisible();
  await expect(laptop.page.getByTestId("new-device-offer")).toHaveCount(0);
  await openSettings(laptop, "devices");
  await expect(laptop.page.getByTestId("not-linked")).toBeVisible();
  await laptop.page.getByTestId("open-devices-advanced").click();
  await expect(laptop.page.getByTestId("link-this-device")).toHaveCount(0);
  await openSettings(alice, "devices");
  await expect(alice.page.getByTestId("device-row")).toHaveCount(0);
  await expect(alice.page.getByTestId("approve-link")).toHaveCount(0);
  await shot(laptop, "import-2-not-linked");
});
