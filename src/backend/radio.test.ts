// SPDX-License-Identifier: AGPL-3.0-only
// The radio path over the fake, and what the real commands send. The rules are those of src-tauri/src/radio/ (#1029,
// #1031).
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { afterEach, describe, expect, it } from "vitest";
import { unwrap } from "./call";
import { createFakeBackend, FAKE_OTHER_PORT, FAKE_RADIO_PORT, fakePeople, fakePhone, fakeRadio } from "./fake";
import { HOURLY_AIRTIME_MS } from "./fake/areas/radio";
import { createTauriBackend } from "./tauri";

const [alice, bob] = fakePeople;
if (!alice || !bob) throw new Error("the fake knows too few people");

afterEach(() => clearMocks());

const pairingProblem = (problem: string) => ({ status: "error", error: { code: "RadioPairing", problem } });

describe("the radio path over the fake", () => {
  it("has no radio paired at first, the hour's airtime free, and every chat on the internet", async () => {
    const { commands } = createFakeBackend();
    const { scopeId } = await unwrap(commands.activateAccountScope(alice.accountIdHex));
    expect(await unwrap(commands.radioState(scopeId))).toEqual({
      radio: null,
      canPair: true,
      sharing: true,
      airtime: { usedMs: 0, capMs: 36_000, left: true, freesAtMs: null },
      transmissions: [],
    });
    expect(HOURLY_AIRTIME_MS).toBe(36 * 1000);
    const group = "ab".repeat(32);
    expect(await unwrap(commands.chatReach(scopeId, group.toUpperCase()))).toEqual({ reach: "internet", radioIssue: null });
    expect(await unwrap(commands.radioMessages(scopeId, group))).toEqual([]);
    expect(await commands.chatReach(scopeId, "not hex")).toMatchObject({ status: "error", error: { code: "InvalidHex" } });
  });

  it("opens the radio's changes with `radio`", async () => {
    const { commands } = createFakeBackend();
    const { scopeId } = await unwrap(commands.activateAccountScope(alice.accountIdHex));
    const opened = await unwrap(commands.openRadioChanges(scopeId, "channel-1"));
    expect(opened.snapshot).toEqual({ kind: "radio" });
  });

  it("answers only the active account's scope", async () => {
    const { commands } = createFakeBackend();
    const { scopeId } = await unwrap(commands.activateAccountScope(alice.accountIdHex));
    await unwrap(commands.activateAccountScope(bob.accountIdHex));
    const closed = { status: "error", error: { code: "scopeClosed" } };
    expect(await commands.radioState(scopeId)).toMatchObject(closed);
    expect(await commands.radioPorts(scopeId)).toMatchObject(closed);
    expect(await commands.pairRadio(scopeId, FAKE_RADIO_PORT)).toMatchObject(closed);
    expect(await commands.forgetRadio(scopeId)).toMatchObject(closed);
    expect(await commands.radioContacts(scopeId)).toMatchObject(closed);
    expect(await commands.openRadioChanges(scopeId, "channel-2")).toMatchObject(closed);
  });
});

describe("pairing over USB in the fake", () => {
  it("lists the ports, refuses what isn't a radio, pairs the radio and forgets it", async () => {
    const backend = createFakeBackend();
    const { commands } = backend;
    const { scopeId } = await unwrap(commands.activateAccountScope(alice.accountIdHex));
    const updates: unknown[] = [];
    const channel = backend.channel<unknown>((message) => updates.push(message));
    await unwrap(commands.openRadioChanges(scopeId, channel));

    expect(await unwrap(commands.radioPorts(scopeId))).toEqual([
      { path: FAKE_RADIO_PORT, description: "T1000-E" },
      { path: FAKE_OTHER_PORT, description: "CP2102 USB to UART" },
    ]);
    expect(await commands.pairRadio(scopeId, FAKE_OTHER_PORT)).toEqual(pairingProblem("noAnswer"));
    expect(await commands.pairRadio(scopeId, "/dev/cu.gone")).toEqual(pairingProblem("portGone"));
    expect((await unwrap(commands.radioState(scopeId))).radio).toBeNull();

    await unwrap(commands.pairRadio(scopeId, FAKE_RADIO_PORT));
    expect((await unwrap(commands.radioState(scopeId))).radio).toEqual({
      mesh: "meshcore",
      name: fakeRadio.name,
      publicKey: fakeRadio.publicKey,
      connected: true,
      connection: "connected",
      port: FAKE_RADIO_PORT,
      frequencyKhz: 869_618,
      bandwidthHz: 62_500,
      spreadingFactor: 8,
      codingRate: 8,
      expectedPreset: true,
    });
    expect(updates).toContainEqual(expect.objectContaining({ type: "update", data: { kind: "radio" } }));

    // Unplugged, the app looks for it; plugged in elsewhere, it is back there.
    backend.radio.unplug(FAKE_RADIO_PORT);
    expect((await unwrap(commands.radioState(scopeId))).radio).toMatchObject({ connection: "connecting", connected: false });
    backend.radio.plug("/dev/cu.usbmodem2101", fakeRadio);
    expect((await unwrap(commands.radioState(scopeId))).radio).toMatchObject({
      connection: "connected",
      port: "/dev/cu.usbmodem2101",
    });

    await unwrap(commands.forgetRadio(scopeId));
    expect((await unwrap(commands.radioState(scopeId))).radio).toBeNull();
  });

  it("says when the radio is on another preset", async () => {
    const backend = createFakeBackend();
    const { commands } = backend;
    const { scopeId } = await unwrap(commands.activateAccountScope(alice.accountIdHex));
    backend.radio.plug("/dev/cu.usbmodem3101", { ...fakeRadio, frequencyKhz: 869_525, bandwidthHz: 250_000, spreadingFactor: 11, codingRate: 5 });
    await unwrap(commands.pairRadio(scopeId, "/dev/cu.usbmodem3101"));
    expect((await unwrap(commands.radioState(scopeId))).radio).toMatchObject({ expectedPreset: false, frequencyKhz: 869_525 });
  });

  it("can't pair on a phone", async () => {
    const { commands } = createFakeBackend({}, { phone: fakePhone() });
    const { scopeId } = await unwrap(commands.activateAccountScope(alice.accountIdHex));
    expect((await unwrap(commands.radioState(scopeId))).canPair).toBe(false);
    expect(await commands.radioPorts(scopeId)).toEqual(pairingProblem("cantPair"));
    expect(await commands.pairRadio(scopeId, FAKE_RADIO_PORT)).toEqual(pairingProblem("cantPair"));
  });

  it("counts the contacts by mesh, and those heard once a radio is paired", async () => {
    const backend = createFakeBackend();
    const { commands } = backend;
    const { scopeId } = await unwrap(commands.activateAccountScope(alice.accountIdHex));
    const before = await unwrap(commands.radioContacts(scopeId));
    expect(before).toMatchObject({
      directContacts: fakePeople.length - 1,
      byMesh: [
        { mesh: "meshcore", contacts: 2 },
        { mesh: "meshtastic", contacts: 1 },
      ],
      onSeveralMeshes: 1,
      onExpectedPreset: 2,
      heard: [],
    });
    await unwrap(commands.pairRadio(scopeId, FAKE_RADIO_PORT));
    const heard = async () => (await unwrap(commands.radioContacts(scopeId))).heard.map(({ accountIdHex }) => accountIdHex);
    const carol = fakePeople[2]?.accountIdHex ?? "";
    // Newest first.
    expect(await heard()).toEqual([bob.accountIdHex, carol]);
    // Heard more than a day ago is not recent.
    backend.radio.hear(carol, 25 * 60 * 60 * 1000);
    expect(await heard()).toEqual([bob.accountIdHex]);
    backend.radio.hear(carol, 1000);
    expect(await heard()).toEqual([carol, bob.accountIdHex]);
  });
});

describe("the real commands", () => {
  it("send the scope and the chat", async () => {
    const calls: unknown[] = [];
    mockIPC((command, args) => {
      calls.push([command, args]);
      return command === "chat_reach" ? { reach: "radio", radioIssue: null } : command === "pair_radio" ? null : [];
    });
    const { commands } = createTauriBackend();
    expect(await unwrap(commands.chatReach("7", "c1c1"))).toEqual({ reach: "radio", radioIssue: null });
    await unwrap(commands.radioMessages("7", "c1c1"));
    await unwrap(commands.radioPorts("7"));
    await unwrap(commands.pairRadio("7", FAKE_RADIO_PORT));
    expect(calls).toEqual([
      ["chat_reach", { scopeId: "7", groupIdHex: "c1c1" }],
      ["radio_messages", { scopeId: "7", groupIdHex: "c1c1" }],
      ["radio_ports", { scopeId: "7" }],
      ["pair_radio", { scopeId: "7", path: FAKE_RADIO_PORT }],
    ]);
  });
});
