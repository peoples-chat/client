// SPDX-License-Identifier: AGPL-3.0-only
// The radio path over the fake, and what the real commands send. The rules are those of core/crates/domain/src/radio/ (#1029,
// #1031).
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { afterEach, describe, expect, it } from "vitest";
import { unwrap } from "./call";
import { createFakeBackend, FAKE_OTHER_PORT, FAKE_RADIO_PORT, fakePeople, fakePhone, fakeRadio } from "./fake";
import {
  FAKE_BLUETOOTH_PORT,
  FAKE_FAR_BLUETOOTH_PORT,
  FAKE_PHONE_USB_PORT,
  fakeFarRadio,
  HOURLY_AIRTIME_MS,
} from "./fake/areas/radio";
import { fakeBackendFromUrl } from "./fake/fromUrl";
import { createTauriBackend } from "./tauri";

function person(place: number) {
  const found = fakePeople[place];
  if (!found) throw new Error("the fake knows too few people");
  return found;
}
const alice = person(0);
const bob = person(1);

afterEach(() => clearMocks());

const pairingProblem = (problem: string) => ({ status: "error", error: { code: "RadioPairing", problem } });

describe("the radio path over the fake", () => {
  it("has no radio paired at first, the hour's airtime free, and every chat on the internet", async () => {
    const { commands } = createFakeBackend();
    const { scopeId } = await unwrap(commands.activateAccountScope(alice.accountIdHex));
    expect(await unwrap(commands.radioState(scopeId))).toEqual({
      radio: null,
      canPair: true,
      // The fake's computer is a Mac: USB and Bluetooth (#1045).
      pairsBy: ["usb", "bluetooth"],
      sharing: true,
      inRangeNotices: false,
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
    expect(await commands.radioPorts(scopeId, null)).toMatchObject(closed);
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

    expect(await unwrap(commands.radioPorts(scopeId, "usb"))).toEqual([
      { path: FAKE_RADIO_PORT, description: "T1000-E", link: "usb", signalDbm: null },
      { path: FAKE_OTHER_PORT, description: "CP2102 USB to UART", link: "usb", signalDbm: null },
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
      link: "usb",
      frequencyKhz: 869_618,
      bandwidthHz: 62_500,
      spreadingFactor: 8,
      codingRate: 8,
      expectedPreset: true,
      // What it told when its link opened (#1071); on USB no link check reads the battery.
      model: fakeRadio.model,
      firmware: fakeRadio.firmware,
      battery: null,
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

  it("pairs over Bluetooth on an Android phone: the radios nearby, the strongest first", async () => {
    const backend = createFakeBackend({}, { phone: fakePhone({ system: "android" }) });
    const { commands } = backend;
    const { scopeId } = await unwrap(commands.activateAccountScope(alice.accountIdHex));
    const state = await unwrap(commands.radioState(scopeId));
    // Also by a USB cable (#1072), as `ComputerPorts::links`.
    expect([state.canPair, state.pairsBy]).toEqual([true, ["usb", "bluetooth"]]);
    expect(await unwrap(commands.radioPorts(scopeId, "bluetooth"))).toEqual([
      { path: FAKE_BLUETOOTH_PORT, description: fakeRadio.name, link: "bluetooth", signalDbm: -58 },
      { path: FAKE_FAR_BLUETOOTH_PORT, description: fakeFarRadio.name, link: "bluetooth", signalDbm: -84 },
    ]);
    await unwrap(commands.pairRadio(scopeId, FAKE_BLUETOOTH_PORT));
    expect((await unwrap(commands.radioState(scopeId))).radio).toMatchObject({
      connection: "connected",
      port: FAKE_BLUETOOTH_PORT,
      link: "bluetooth",
    });
    // Out of range, the app looks for it; back, it is connected again.
    backend.radio.unplug(FAKE_BLUETOOTH_PORT);
    expect((await unwrap(commands.radioState(scopeId))).radio).toMatchObject({ connection: "connecting", link: "bluetooth" });
    backend.radio.plug(FAKE_BLUETOOTH_PORT, fakeRadio);
    expect((await unwrap(commands.radioState(scopeId))).radio).toMatchObject({ connection: "connected" });
    await unwrap(commands.forgetRadio(scopeId));
    expect((await unwrap(commands.radioState(scopeId))).radio).toBeNull();
  });

  it("pairs by USB cable on an Android phone (#1072), after the USB dialog", async () => {
    const backend = createFakeBackend({}, { phone: fakePhone({ system: "android" }) });
    const { commands } = backend;
    const { scopeId } = await unwrap(commands.activateAccountScope(alice.accountIdHex));
    // Only a device with a serial interface: the radio.
    expect(await unwrap(commands.radioPorts(scopeId, "usb"))).toEqual([
      { path: FAKE_PHONE_USB_PORT, description: "T1000-E", link: "usb", signalDbm: null },
    ]);
    backend.radio.denyUsb(true);
    expect(await commands.pairRadio(scopeId, FAKE_PHONE_USB_PORT)).toEqual(pairingProblem("usbRefused"));
    expect((await unwrap(commands.radioState(scopeId))).radio).toBeNull();
    backend.radio.denyUsb(false);
    await unwrap(commands.pairRadio(scopeId, FAKE_PHONE_USB_PORT));
    expect((await unwrap(commands.radioState(scopeId))).radio).toMatchObject({
      connection: "connected",
      port: FAKE_PHONE_USB_PORT,
      link: "usb",
    });
    // Unplugged, the app looks for it; plugged in again, it is back.
    backend.radio.unplug(FAKE_PHONE_USB_PORT);
    expect((await unwrap(commands.radioState(scopeId))).radio).toMatchObject({ connection: "connecting", link: "usb" });
    backend.radio.plug(FAKE_PHONE_USB_PORT, fakeRadio);
    expect((await unwrap(commands.radioState(scopeId))).radio).toMatchObject({ connection: "connected" });
  });

  it("pairs over Bluetooth on an iPhone too (#1044): the radios nearby, then the connected radio", async () => {
    const backend = createFakeBackend({}, { phone: fakePhone() });
    const { commands } = backend;
    const { scopeId } = await unwrap(commands.activateAccountScope(alice.accountIdHex));
    const state = await unwrap(commands.radioState(scopeId));
    expect([state.canPair, state.pairsBy]).toEqual([true, ["bluetooth"]]);
    const ports = await unwrap(commands.radioPorts(scopeId, null));
    expect(ports.map(({ description, link, signalDbm }) => [description, link, signalDbm])).toEqual([
      [fakeRadio.name, "bluetooth", -58],
      [fakeFarRadio.name, "bluetooth", -84],
    ]);
    // No USB port on an iPhone (#1072: not possible there).
    expect(await commands.pairRadio(scopeId, FAKE_RADIO_PORT)).toEqual(pairingProblem("portGone"));
    expect(await commands.pairRadio(scopeId, FAKE_PHONE_USB_PORT)).toEqual(pairingProblem("portGone"));
    expect(await unwrap(commands.radioPorts(scopeId, "usb"))).toEqual([]);
    await unwrap(commands.pairRadio(scopeId, FAKE_BLUETOOTH_PORT));
    expect((await unwrap(commands.radioState(scopeId))).radio).toMatchObject({
      connection: "connected",
      link: "bluetooth",
      name: fakeRadio.name,
    });
    // Out of range, the app looks for it; back, it is connected again.
    backend.radio.unplug(FAKE_BLUETOOTH_PORT);
    expect((await unwrap(commands.radioState(scopeId))).radio).toMatchObject({ connection: "connecting" });
    backend.radio.plug(FAKE_BLUETOOTH_PORT, fakeRadio);
    expect((await unwrap(commands.radioState(scopeId))).radio).toMatchObject({ connection: "connected" });
  });

  it("pairs over Bluetooth and over USB on a Mac (#1045), each link listed on its own", async () => {
    const backend = createFakeBackend({}, { computer: "macos" });
    const { commands } = backend;
    const { scopeId } = await unwrap(commands.activateAccountScope(alice.accountIdHex));
    expect((await unwrap(commands.radioState(scopeId))).pairsBy).toEqual(["usb", "bluetooth"]);
    const paths = async (link: "usb" | "bluetooth" | null) =>
      (await unwrap(commands.radioPorts(scopeId, link))).map(({ path }) => path);
    expect(await paths("usb")).toEqual([FAKE_RADIO_PORT, FAKE_OTHER_PORT]);
    expect(await paths("bluetooth")).toEqual([FAKE_BLUETOOTH_PORT, FAKE_FAR_BLUETOOTH_PORT]);
    // Both, USB first, as `ComputerPorts::list`.
    expect(await paths(null)).toEqual([FAKE_RADIO_PORT, FAKE_OTHER_PORT, FAKE_BLUETOOTH_PORT, FAKE_FAR_BLUETOOTH_PORT]);

    await unwrap(commands.pairRadio(scopeId, FAKE_BLUETOOTH_PORT));
    expect((await unwrap(commands.radioState(scopeId))).radio).toMatchObject({ connection: "connected", link: "bluetooth" });
    // A radio on USB takes its place.
    await unwrap(commands.pairRadio(scopeId, FAKE_RADIO_PORT));
    expect((await unwrap(commands.radioState(scopeId))).radio).toMatchObject({ connection: "connected", link: "usb" });
  });

  it("pairs over USB alone on Windows and Linux (#1045)", async () => {
    for (const computer of ["windows", "linux"] as const) {
      const { commands } = createFakeBackend({}, { computer });
      const { scopeId } = await unwrap(commands.activateAccountScope(alice.accountIdHex));
      expect((await unwrap(commands.radioState(scopeId))).pairsBy).toEqual(["usb"]);
      expect(await unwrap(commands.radioPorts(scopeId, "bluetooth"))).toEqual([]);
      expect((await unwrap(commands.radioPorts(scopeId, null))).map(({ link }) => link)).toEqual(["usb", "usb"]);
      expect(await commands.pairRadio(scopeId, FAKE_BLUETOOTH_PORT)).toEqual(pairingProblem("portGone"));
      expect(await commands.desktopSystem()).toBe(computer);
    }
  });

  it("takes the computer from the page's address, a bare ?computer being a Mac (#1045)", async () => {
    for (const [search, computer] of [["", "macos"], ["?computer", "macos"], ["?computer=linux", "linux"], ["?computer=windows", "windows"]]) {
      expect(await fakeBackendFromUrl(search ?? "").commands.desktopSystem()).toBe(computer);
    }
    expect(() => fakeBackendFromUrl("?computer=amiga")).toThrow("There is no computer amiga");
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

describe("without the internet in the fake (#1032)", () => {
  // The usual chats' ids are their place, from 1.
  const groupOf = (place: number) => place.toString(16).padStart(32, "0");
  const weekend = groupOf(1); // a group
  const ana = groupOf(2); // with Bob, on MeshCore
  const ben = groupOf(4); // with Carol, on MeshCore

  async function paired() {
    const backend = createFakeBackend();
    const { commands } = backend;
    const { scopeId } = await unwrap(commands.activateAccountScope(alice.accountIdHex));
    const updates: unknown[] = [];
    await unwrap(commands.openRadioChanges(scopeId, backend.channel<unknown>((message) => updates.push(message))));
    await unwrap(commands.pairRadio(scopeId, FAKE_RADIO_PORT));
    return { backend, commands, scopeId, updates };
  }

  const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

  it("goes by radio in a direct chat whose contact has a radio, and tells the chats asked about", async () => {
    const { backend, commands, scopeId, updates } = await paired();
    expect(await unwrap(commands.chatReach(scopeId, ana))).toEqual({ reach: "internet", radioIssue: null });
    expect(await unwrap(commands.chatReach(scopeId, weekend))).toEqual({ reach: "internet", radioIssue: null });
    backend.radio.setInternet(false);
    expect(await unwrap(commands.chatReach(scopeId, ana))).toEqual({ reach: "radio", radioIssue: null });
    // A group never goes by radio.
    expect(await unwrap(commands.chatReach(scopeId, weekend))).toEqual({ reach: "unreachable", radioIssue: null });
    expect(updates).toContainEqual(
      expect.objectContaining({ data: { kind: "reach", groupIdHex: ana, reach: { reach: "radio", radioIssue: null } } }),
    );
    backend.radio.setInternet(true);
    expect(updates.slice(-2)).toContainEqual(
      expect.objectContaining({ data: { kind: "reach", groupIdHex: ana, reach: { reach: "internet", radioIssue: null } } }),
    );
  });

  it("says why a chat can't go by radio", async () => {
    const backend = createFakeBackend();
    const { commands } = backend;
    const { scopeId } = await unwrap(commands.activateAccountScope(alice.accountIdHex));
    backend.radio.setInternet(false);
    expect(await unwrap(commands.chatReach(scopeId, ana))).toEqual({ reach: "unreachable", radioIssue: "noRadio" });
    await unwrap(commands.pairRadio(scopeId, FAKE_RADIO_PORT));
    backend.radio.setContactRadio(bob.accountIdHex, false);
    expect(await unwrap(commands.chatReach(scopeId, ana))).toEqual({ reach: "unreachable", radioIssue: "noContactRadio" });
    backend.radio.setContactRadio(bob.accountIdHex, true);
    backend.radio.unplug(FAKE_RADIO_PORT);
    expect(await unwrap(commands.chatReach(scopeId, ana))).toEqual({ reach: "unreachable", radioIssue: "noRadio" });
    backend.radio.plug("/dev/cu.far", { ...fakeRadio, publicKey: "ff".repeat(32), spreadingFactor: 11 });
    await unwrap(commands.pairRadio(scopeId, "/dev/cu.far"));
    expect(await unwrap(commands.chatReach(scopeId, ana))).toEqual({ reach: "unreachable", radioIssue: "otherPreset" });
  });

  it("sends a short text by radio, which the other radio confirms, and publishes it once a relay is back", async () => {
    const { backend, commands, scopeId, updates } = await paired();
    backend.radio.setInternet(false);
    const sent = await unwrap(commands.sendTextWithClientToken(scopeId, ana, "All fine here", [], "radio-1"));
    await tick();
    await tick();
    const [radio] = await unwrap(commands.radioMessages(scopeId, ana));
    expect(radio).toMatchObject({ messageIdHex: sent.messageIdHex, outgoing: true, confirmation: "confirmed" });
    expect(updates).toContainEqual(
      expect.objectContaining({ data: { kind: "message", groupIdHex: ana, messageIdHex: sent.messageIdHex } }),
    );
    expect(await unwrap(commands.localSendStatus(scopeId, ana, "radio-1"))).toMatchObject({ type: "completed" });
  });

  it("keeps what doesn't fit the radio, a reply or a group's for the internet", async () => {
    const { backend, commands, scopeId } = await paired();
    backend.radio.setInternet(false);
    await unwrap(commands.sendTextWithClientToken(scopeId, ana, "x".repeat(97), [], "long"));
    await unwrap(commands.sendTextWithClientToken(scopeId, weekend, "Hi all", [], "group"));
    await tick();
    expect(await unwrap(commands.radioMessages(scopeId, ana))).toEqual([]);
    expect(await unwrap(commands.radioMessages(scopeId, weekend))).toEqual([]);
    // 96 bytes go: "ø" is two.
    await unwrap(commands.sendTextWithClientToken(scopeId, ana, "ø".repeat(48), [], "fits"));
    await tick();
    expect(await unwrap(commands.radioMessages(scopeId, ana))).toHaveLength(1);
  });

  it("can leave a radio message unconfirmed", async () => {
    const { backend, commands, scopeId } = await paired();
    backend.radio.setInternet(false);
    backend.radio.setOutcome("timedOut");
    await unwrap(commands.sendTextWithClientToken(scopeId, ben, "Are you there?", [], "lost"));
    await tick();
    await tick();
    expect(await unwrap(commands.radioMessages(scopeId, ben))).toEqual([
      expect.objectContaining({ outgoing: true, confirmation: "timedOut" }),
    ]);
  });

  it("receives a text by radio before its relay copy", async () => {
    const { backend, commands, scopeId } = await paired();
    backend.radio.setInternet(false);
    const id = backend.radio.receiveByRadio(ana, "Power is out on the whole street.");
    expect(await unwrap(commands.radioMessages(scopeId, ana))).toEqual([
      expect.objectContaining({ messageIdHex: id, outgoing: false, confirmation: null }),
    ]);
  });
});

describe("the radio's settings over the fake (#486)", () => {
  const narrowAt22 = { frequencyKhz: 869_618, bandwidthHz: 62_500, spreadingFactor: 8, codingRate: 8, txPowerDbm: 22 };
  const upperAt22 = { ...narrowAt22, frequencyKhz: 869_900 };

  async function scope() {
    const backend = createFakeBackend();
    const { commands } = backend;
    const { scopeId } = await unwrap(commands.activateAccountScope(alice.accountIdHex));
    return { backend, commands, scopeId };
  }

  it("checks nothing without a radio, and nothing without a country it knows", async () => {
    const { commands, scopeId } = await scope();
    expect(await unwrap(commands.radioSettingsCheck(scopeId, "DK"))).toBeNull();
    await unwrap(commands.pairRadio(scopeId, FAKE_RADIO_PORT));
    expect(await unwrap(commands.radioSettingsCheck(scopeId, "IS"))).toEqual({
      current: narrowAt22,
      currentName: "EU/UK (Narrow)",
      country: null,
      legal: { kind: "unknown" },
      suggestion: null,
    });
  });

  it("flags a radio outside Denmark's limits and suggests its contacts' preset at a legal power", async () => {
    const { backend, commands, scopeId } = await scope();
    backend.radio.plug("/dev/cu.upper", { ...fakeRadio, publicKey: "ee".repeat(32), frequencyKhz: 869_900 });
    await unwrap(commands.pairRadio(scopeId, "/dev/cu.upper"));
    expect(await unwrap(commands.radioSettingsCheck(scopeId, "dk"))).toEqual({
      current: upperAt22,
      currentName: null,
      country: { code: "DK", name: "Denmark" },
      legal: { kind: "abovePower", band: "869.7–870 MHz", maxPowerDbm: 13.97 },
      suggestion: {
        settings: narrowAt22,
        presetName: "EU/UK (Narrow)",
        // Bob and Cara: the fake's contacts with a MeshCore radio, other than Alice.
        why: { kind: "contacts", using: 2, withRadio: 2 },
        power: { kind: "kept" },
        changes: true,
      },
    });
    // With fewer than two contacts with a radio: the Danish community's preset.
    backend.radio.setContactRadio(bob.accountIdHex, false);
    const check = await unwrap(commands.radioSettingsCheck(scopeId, "DK"));
    expect(check?.suggestion?.why).toMatchObject({ kind: "community", country: "Denmark", sourceSite: "meshguide.dk" });
  });

  it("applies legal settings when asked, and says when it can't", async () => {
    const { backend, commands, scopeId } = await scope();
    expect(await unwrap(commands.applyRadioSettings(scopeId, "DK", narrowAt22))).toEqual({ kind: "noRadio" });
    backend.radio.plug("/dev/cu.upper", { ...fakeRadio, publicKey: "ee".repeat(32), frequencyKhz: 869_900 });
    await unwrap(commands.pairRadio(scopeId, "/dev/cu.upper"));
    expect(await unwrap(commands.applyRadioSettings(scopeId, "DK", upperAt22))).toEqual({ kind: "notAllowed" });
    expect(await unwrap(commands.applyRadioSettings(scopeId, null, narrowAt22))).toEqual({ kind: "notAllowed" });
    backend.radio.onSettings("refuse");
    expect(await unwrap(commands.applyRadioSettings(scopeId, "DK", narrowAt22))).toEqual({ kind: "failed", problem: "refused" });
    backend.radio.onSettings("ignore");
    expect(await unwrap(commands.applyRadioSettings(scopeId, "DK", narrowAt22))).toEqual({ kind: "notTaken", readBack: upperAt22 });
    expect((await unwrap(commands.radioState(scopeId))).radio?.frequencyKhz).toBe(869_900);
    backend.radio.onSettings("take");
    expect(await unwrap(commands.applyRadioSettings(scopeId, "DK", narrowAt22))).toEqual({ kind: "applied", settings: narrowAt22 });
    const radio = (await unwrap(commands.radioState(scopeId))).radio;
    expect(radio).toMatchObject({ frequencyKhz: 869_618, expectedPreset: true });
    expect((await unwrap(commands.radioSettingsCheck(scopeId, "DK")))?.suggestion?.changes).toBe(false);
  });
});

describe("the radio's channels in the fake (#509)", () => {
  const channelProblem = (problem: string) => ({ status: "error", error: { code: "RadioChannel", problem } });

  it("lists the paired radio's channels, keeps what arrives on them and tells it", async () => {
    const backend = createFakeBackend();
    const { commands } = backend;
    const { scopeId } = await unwrap(commands.activateAccountScope(alice.accountIdHex));
    expect(await commands.radioChannels(scopeId)).toEqual(channelProblem("noRadio"));
    expect(await unwrap(commands.radioChannelMessages(scopeId, 0))).toEqual([]);

    const updates: unknown[] = [];
    await unwrap(commands.openRadioChanges(scopeId, backend.channel<unknown>((message) => updates.push(message))));
    await unwrap(commands.pairRadio(scopeId, FAKE_RADIO_PORT));
    expect(await unwrap(commands.radioChannels(scopeId))).toEqual([{ index: 0, name: "Public" }]);
    const before = await unwrap(commands.radioChannelMessages(scopeId, 0));

    backend.radio.setChannels([
      { index: 0, name: "Public" },
      { index: 2, name: "Hikers" },
    ]);
    backend.radio.receiveOnChannel(2, "Cai", "trail is clear");
    const [message] = await unwrap(commands.radioChannelMessages(scopeId, 2));
    expect(message).toMatchObject({ channelIndex: 2, sender: "Cai", text: "trail is clear", outgoing: false, hops: 0 });
    expect(await unwrap(commands.radioChannelMessages(scopeId, 0))).toEqual(before);
    expect(updates).toContainEqual(
      expect.objectContaining({
        type: "update",
        data: { kind: "channelMessage", radioPublicKey: fakeRadio.publicKey, channelIndex: 2 },
      }),
    );
  });

  it("sends to a channel within the hour's airtime, with the radio's name in front", async () => {
    const backend = createFakeBackend();
    const { commands } = backend;
    const { scopeId } = await unwrap(commands.activateAccountScope(alice.accountIdHex));
    expect(await commands.sendRadioChannelMessage(scopeId, 0, "hi")).toEqual(channelProblem("noRadio"));
    await unwrap(commands.pairRadio(scopeId, FAKE_RADIO_PORT));

    const sent = await unwrap(commands.sendRadioChannelMessage(scopeId, 0, "hi all"));
    expect(sent).toMatchObject({ channelIndex: 0, sender: fakeRadio.name, text: "hi all", outgoing: true });
    expect((await unwrap(commands.radioChannelMessages(scopeId, 0))).at(-1)).toEqual(sent);
    expect((await unwrap(commands.radioState(scopeId))).airtime.usedMs).toBeGreaterThan(0);

    expect(await commands.sendRadioChannelMessage(scopeId, 3, "hi")).toEqual(channelProblem("unknownChannel"));
    expect(await commands.sendRadioChannelMessage(scopeId, 0, " ")).toEqual(channelProblem("empty"));
    // "MeshCore-4F2A: " goes in front of the text, in 160 bytes.
    const room = 160 - fakeRadio.name.length - 2;
    expect(await commands.sendRadioChannelMessage(scopeId, 0, "x".repeat(room + 1))).toEqual(channelProblem("tooLong"));
    await unwrap(commands.sendRadioChannelMessage(scopeId, 0, "x".repeat(room)));
    backend.radio.setAirtime(HOURLY_AIRTIME_MS, Date.now() + 60_000);
    expect(await commands.sendRadioChannelMessage(scopeId, 0, "hi")).toEqual(channelProblem("airtimeUsed"));
  });
});

describe("the real commands", () => {
  it("send the channel's index and text (#509)", async () => {
    const calls: unknown[] = [];
    mockIPC((command, args) => {
      calls.push([command, args]);
      return command === "send_radio_channel_message" ? {} : [];
    });
    const { commands } = createTauriBackend();
    await unwrap(commands.radioChannels("7"));
    await unwrap(commands.radioChannelMessages("7", 2));
    await unwrap(commands.sendRadioChannelMessage("7", 2, "hello"));
    expect(calls).toEqual([
      ["radio_channels", { scopeId: "7" }],
      ["radio_channel_messages", { scopeId: "7", channelIndex: 2 }],
      ["send_radio_channel_message", { scopeId: "7", channelIndex: 2, text: "hello" }],
    ]);
  });

  it("send the scope and the chat", async () => {
    const calls: unknown[] = [];
    mockIPC((command, args) => {
      calls.push([command, args]);
      return command === "chat_reach" ? { reach: "radio", radioIssue: null } : command === "pair_radio" ? null : [];
    });
    const { commands } = createTauriBackend();
    expect(await unwrap(commands.chatReach("7", "c1c1"))).toEqual({ reach: "radio", radioIssue: null });
    await unwrap(commands.radioMessages("7", "c1c1"));
    await unwrap(commands.radioPorts("7", "bluetooth"));
    await unwrap(commands.pairRadio("7", FAKE_RADIO_PORT));
    await commands.radioSettingsCheck("7", "DK");
    const settings = { frequencyKhz: 869_618, bandwidthHz: 62_500, spreadingFactor: 8, codingRate: 8, txPowerDbm: 22 };
    await commands.applyRadioSettings("7", "DK", settings);
    expect(calls).toEqual([
      ["chat_reach", { scopeId: "7", groupIdHex: "c1c1" }],
      ["radio_messages", { scopeId: "7", groupIdHex: "c1c1" }],
      ["radio_ports", { scopeId: "7", link: "bluetooth" }],
      ["pair_radio", { scopeId: "7", path: FAKE_RADIO_PORT }],
      ["radio_settings_check", { scopeId: "7", country: "DK" }],
      ["apply_radio_settings", { scopeId: "7", country: "DK", settings }],
    ]);
  });
});
