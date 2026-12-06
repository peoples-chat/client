// SPDX-License-Identifier: AGPL-3.0-only
// The Radio settings and pairing over USB (#1031), over the fake back end's radio. After the earlier peoples.chat client's
// core/tests/radio_pairing.rs and src/screens tests (origin/main). White Noise has no radio.
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { StrictMode } from "react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { App } from "../../app/App";
import type { AccountItem, RadioContactsView, RadioView } from "../../backend/backend";
import { BackendProvider } from "../../backend/context";
import {
  createFakeBackend,
  FAKE_OTHER_PORT,
  FAKE_RADIO_PORT,
  type FakeBackend,
  fakeAccount,
  fakePeople,
  fakePhone,
  fakeRadio,
  ok,
} from "../../backend/fake";
import { FAKE_BLUETOOTH_PORT, FAKE_FAR_BLUETOOTH_PORT, fakeFarRadio } from "../../backend/fake/areas/radio";
import { setLanguage, t } from "../../i18n";
import { SignUpProvider } from "../onboarding/context";
import { createFakeIdentityService } from "../onboarding/fakeService";
import { createSignUp } from "../onboarding/signUp";
import { homePages } from "../settings/account/pages";
import { backendAccounts } from "../settings/account/rules";
import { connectionKey, contactsUse, heardText, meshRows, nearbySubtitle, presetText, signalKey } from "./rules";

const account = (): AccountItem =>
  fakeAccount(fakePeople[0]?.accountIdHex ?? "", fakePeople[0]?.npub ?? "", "Emil Dahl");

beforeEach(() => setLanguage("en"));
afterEach(cleanup);

async function openSettings(backend: FakeBackend = createFakeBackend()) {
  backend.setAccounts([account()]);
  render(
    <StrictMode>
      <BackendProvider backend={backend}>
        <SignUpProvider signUp={createSignUp({ service: createFakeIdentityService() })}>
          <App accounts={backendAccounts(backend)} />
        </SignUpProvider>
      </BackendProvider>
    </StrictMode>,
  );
  fireEvent.click(await screen.findByTestId("rail-profile"));
  await screen.findByTestId("sign-out");
  return backend;
}

async function openRadio(backend?: FakeBackend) {
  const opened = await openSettings(backend);
  fireEvent.click(await screen.findByTestId("settings-radio"));
  await screen.findByTestId("radio-settings");
  return opened;
}

/** Pairs the radio on `port`, from Radio or from the pairing page. */
async function pair(port: string) {
  if (!screen.queryByTestId("radio-pair-page")) fireEvent.click(screen.getByTestId("radio-pair"));
  await screen.findByTestId("radio-pair-page");
  const row = (await screen.findAllByTestId("radio-port")).find((candidate) => candidate.textContent?.includes(port));
  if (!row) throw new Error(`no row for ${port}`);
  fireEvent.click(within(row).getByTestId("radio-pair-port"));
}

const text = (testId: string) => screen.getByTestId(testId).textContent;

describe("the Radio row in Settings", () => {
  it("is there where the device can pair a radio, after Linked devices", async () => {
    await openSettings();
    await screen.findByTestId("settings-radio");
    const rows = within(screen.getByRole("navigation", { name: "Settings sections" }))
      .getAllByRole("button")
      .map((row) => row.dataset.testid);
    expect(rows.indexOf("settings-radio")).toBe(rows.indexOf("settings-devices") + 1);
  });

  it("is not there where it can't, as on a device without a radio link", async () => {
    const backend = createFakeBackend({
      radioState: async () =>
        ok({
          radio: null,
          canPair: false,
          pairsBy: [],
          sharing: true,
          inRangeNotices: false,
          airtime: { usedMs: 0, capMs: 36_000, left: true, freesAtMs: null },
          transmissions: [],
        }),
    });
    await openSettings(backend);
    await waitFor(() => expect(backend.calls("radioState").length).toBeGreaterThan(0));
    expect(screen.queryByTestId("settings-radio")).toBeNull();
    expect(homePages(true, false).some((page) => page.id === "radio")).toBe(false);
    expect(homePages(false, true).some((page) => page.id === "radio")).toBe(true);
    // Pairing is reached from Radio, never from the home.
    expect(homePages(false, true).some((page) => page.id === "radio-pair")).toBe(false);
  });
});

describe("the Radio settings", () => {
  it("without a radio: says so, offers pairing, and counts the contacts by mesh", async () => {
    await openRadio();
    expect(text("radio-name")).toBe("No radio paired");
    expect(text("radio-connection")).toBe(t("radio.no-radio-hint"));
    expect(text("radio-pair")).toContain("Pair a radio");
    expect(screen.queryByTestId("radio-forget")).toBeNull();
    expect(screen.queryByTestId("radio-preset-warning")).toBeNull();
    expect(text("radio-changes")).toContain("never changes your radio’s settings");
    await screen.findByTestId("radio-by-mesh");
    expect(text("radio-mesh-meshcore")).toBe("MeshCore2");
    expect(text("radio-mesh-meshtastic")).toBe("Meshtastic1");
    expect(text("radio-mesh-several")).toBe("Both1");
    expect(within(screen.getByTestId("radio-mesh-meshcore")).getByLabelText("2 of 4 contacts")).toBeTruthy();
    // Nothing is heard without a radio.
    expect(screen.queryByTestId("radio-heard")).toBeNull();
  });

  it("pairs the radio over USB: the card with its connection and preset, Pair another radio, and Heard recently", async () => {
    await openRadio();
    await pair(FAKE_RADIO_PORT);
    await screen.findByTestId("radio-settings");
    await waitFor(() => expect(text("radio-name")).toBe(fakeRadio.name));
    expect(text("radio-connection")).toBe("Connected by USB");
    expect(text("radio-preset")).toBe("EU/UK (Narrow)");
    expect(text("radio-shared-with")).toBe("Direct contacts");
    expect(screen.queryByTestId("radio-preset-warning")).toBeNull();
    expect(text("radio-pair")).toContain("Pair another radio");
    expect(screen.getByTestId("radio-forget")).toBeTruthy();
    const heard = await screen.findAllByTestId("radio-heard-row");
    expect(heard).toHaveLength(2);
    // With the hops of the route the radio knows (#1070), as m-radio shows them.
    expect(heard[0]?.textContent).toContain("5 minutes ago, 2 hops");
    expect(heard[1]?.textContent).toContain("12 minutes ago, direct");
    expect(within(heard[0] as HTMLElement).getByRole("img", { name: "Reachable by radio" })).toBeTruthy();
  });

  it("follows the hops of the route to a contact heard recently, and leaves them out while the radio is away", async () => {
    const backend = await openRadio();
    await pair(FAKE_RADIO_PORT);
    const first = async () => (await screen.findAllByTestId("radio-heard-row"))[0]?.textContent ?? "";
    expect(await first()).toContain("5 minutes ago, 2 hops");
    const contact = fakePeople[1]?.accountIdHex ?? "";
    backend.radio.setRoute(contact, 1);
    await waitFor(async () => expect(await first()).toContain("5 minutes ago, 1 hop"));
    // No route: messages flood, and the row tells only when.
    backend.radio.setRoute(contact, null);
    await waitFor(async () => expect(await first()).toMatch(/5 minutes ago$/));
    backend.radio.setRoute(contact, 3);
    await waitFor(async () => expect(await first()).toContain("5 minutes ago, 3 hops"));
    backend.radio.unplug(FAKE_RADIO_PORT);
    await waitFor(async () => expect(await first()).toMatch(/5 minutes ago$/));
  });

  it("warns about another preset", async () => {
    const backend = createFakeBackend();
    backend.radio.plug("/dev/cu.usbmodem3101", {
      ...fakeRadio,
      name: "Far radio",
      frequencyKhz: 869_525,
      bandwidthHz: 250_000,
      spreadingFactor: 11,
      codingRate: 5,
    });
    await openRadio(backend);
    await pair("/dev/cu.usbmodem3101");
    await waitFor(() => expect(text("radio-name")).toBe("Far radio"));
    expect(text("radio-preset")).toBe("869.525 MHz, 250 kHz, SF11, CR 4/5");
    expect(text("radio-preset-warning")).toContain("isn’t the EU/UK (Narrow) preset");
  });

  it("follows the radio's link: looking for it while unplugged, connected again once back", async () => {
    const backend = await openRadio();
    await pair(FAKE_RADIO_PORT);
    await waitFor(() => expect(text("radio-connection")).toBe("Connected by USB"));
    backend.radio.unplug(FAKE_RADIO_PORT);
    await waitFor(() => expect(text("radio-connection")).toBe("Looking for it. Check that it’s plugged in."));
    backend.radio.plug(FAKE_RADIO_PORT, fakeRadio);
    await waitFor(() => expect(text("radio-connection")).toBe("Connected by USB"));
  });

  it("forgets the radio after asking", async () => {
    await openRadio();
    await pair(FAKE_RADIO_PORT);
    fireEvent.click(await screen.findByTestId("radio-forget"));
    const dialog = await screen.findByTestId("radio-forget-dialog");
    expect(dialog.textContent).toContain(`Forget ${fakeRadio.name}?`);
    expect(dialog.textContent).toContain("Nothing on the radio changes.");
    fireEvent.click(within(dialog).getByTestId("confirm"));
    await waitFor(() => expect(text("radio-name")).toBe("No radio paired"));
  });
});

describe("Pair a radio", () => {
  it("lists the USB ports, says what went wrong, and says what the contacts use", async () => {
    await openRadio();
    fireEvent.click(screen.getByTestId("radio-pair"));
    await screen.findByTestId("radio-pair-page");
    const usb = await screen.findByTestId("radio-ports-usb");
    const ports = await within(usb).findAllByTestId("radio-port");
    expect(ports.map((row) => row.textContent)).toEqual([
      `T1000-E${FAKE_RADIO_PORT}Pair`,
      `CP2102 USB to UART${FAKE_OTHER_PORT}Pair`,
    ]);
    expect(text("radio-contacts-use")).toContain("What your contacts use");
    expect(text("radio-contacts-use")).toContain("MeshCore 2, Meshtastic 1. Most use the EU/UK (Narrow) preset.");
    expect(text("radio-pair-changes")).toContain("never changes your radio’s settings");

    await pair(FAKE_OTHER_PORT);
    expect(await screen.findByTestId("radio-pair-error")).toBeTruthy();
    expect(text("radio-pair-error")).toBe(
      "The device didn’t answer. Is it a MeshCore radio with companion firmware for USB?",
    );
    // Still here, to choose another.
    expect(screen.getByTestId("radio-pair-page")).toBeTruthy();
  });

  it("says when nothing is plugged in", async () => {
    const backend = createFakeBackend({}, { computer: "linux" });
    backend.radio.unplug(FAKE_RADIO_PORT);
    backend.radio.unplug(FAKE_OTHER_PORT);
    await openRadio(backend);
    fireEvent.click(screen.getByTestId("radio-pair"));
    expect(await screen.findByTestId("radio-no-ports")).toBeTruthy();
    expect(text("radio-no-ports")).toContain("Nothing plugged in");
  });

  it("names the radio it replaces", async () => {
    await openRadio();
    await pair(FAKE_RADIO_PORT);
    await waitFor(() => expect(text("radio-name")).toBe(fakeRadio.name));
    fireEvent.click(screen.getByTestId("radio-pair"));
    await screen.findByTestId("radio-pair-page");
    await waitFor(() =>
      expect(screen.getByTestId("radio-pair-page").textContent).toContain(
        `The radio you choose takes the place of ${fakeRadio.name}.`,
      ),
    );
  });
});

// A Mac (#1045): Nearby over Bluetooth beside the USB ports. Windows and Linux: USB alone, and the settings say so.
describe("on a computer", () => {
  const nearby = async () => within(await screen.findByTestId("radio-ports-bluetooth")).findAllByTestId("radio-port");

  it("on a Mac lists Nearby radios first, then the USB ports, with the Mac's words", async () => {
    await openRadio(createFakeBackend({}, { computer: "macos" }));
    expect(screen.queryByTestId("radio-usb-only")).toBeNull();
    fireEvent.click(screen.getByTestId("radio-pair"));
    const page = await screen.findByTestId("radio-pair-page");
    expect((await nearby()).map((row) => row.textContent)).toEqual([
      `${fakeRadio.name}MeshCore, Bluetooth, strong signalPair`,
      `${fakeFarRadio.name}MeshCore, Bluetooth, fair signalPair`,
    ]);
    const usb = await within(screen.getByTestId("radio-ports-usb")).findAllByTestId("radio-port");
    expect(usb.map((row) => row.textContent)).toEqual([`T1000-E${FAKE_RADIO_PORT}Pair`, `CP2102 USB to UART${FAKE_OTHER_PORT}Pair`]);
    const sections = [...page.querySelectorAll("section")].map((section) => section.dataset.testid);
    expect(sections).toEqual(["radio-ports-bluetooth", "radio-ports-usb"]);
    expect(page.textContent).toContain("Turn your radio on and keep it close to the Mac, or plug it in with a USB cable.");
    expect(text("radio-pair-pin")).toBe("Your Mac then asks for the radio’s PIN. A radio with a screen shows it.");
    expect(screen.queryByTestId("radio-usb-only")).toBeNull();
  });

  it("on a Mac pairs over Bluetooth, and over USB still", async () => {
    const backend = await openRadio(createFakeBackend({}, { computer: "macos" }));
    await pair(fakeRadio.name);
    await screen.findByTestId("radio-settings");
    await waitFor(() => expect(text("radio-connection")).toBe("Connected by Bluetooth"));
    backend.radio.unplug(FAKE_BLUETOOTH_PORT);
    await waitFor(() => expect(text("radio-connection")).toBe("Looking for it. Check that it’s on and close by."));
    backend.radio.plug(FAKE_BLUETOOTH_PORT, fakeRadio);
    await waitFor(() => expect(text("radio-connection")).toBe("Connected by Bluetooth"));
    await pair(FAKE_RADIO_PORT);
    await screen.findByTestId("radio-settings");
    await waitFor(() => expect(text("radio-connection")).toBe("Connected by USB"));
  });

  it("on a Mac lists the USB ports while Bluetooth is off, and says it in the Mac's words", async () => {
    const backend = createFakeBackend({}, { computer: "macos" });
    const listed = backend.commands.radioPorts;
    backend.commands.radioPorts = async (scopeId, link) =>
      link === "bluetooth" ? { status: "error", error: { code: "RadioPairing", problem: "bluetoothOff" } } : listed(scopeId, link);
    await openRadio(backend);
    fireEvent.click(screen.getByTestId("radio-pair"));
    const usb = await screen.findByTestId("radio-ports-usb");
    expect(await within(usb).findAllByTestId("radio-port")).toHaveLength(2);
    await waitFor(() => expect(text("radio-pair-error")).toBe("Bluetooth is off. Turn it on, then look again."));
    expect(within(screen.getByTestId("radio-ports-bluetooth")).getByTestId("radio-no-ports").textContent).toContain(
      "No radio nearby",
    );
    expect(screen.queryByTestId("radio-pair-pin")).toBeNull();
    cleanup();

    for (const [problem, said] of [
      ["noPermission", "The app may not use Bluetooth. Allow it in System Settings, under Privacy & Security, then look again."],
      ["notBonded", "The Mac didn’t pair with the radio. Check the PIN and try again."],
    ] as const) {
      const refusing = createFakeBackend(
        { pairRadio: async () => ({ status: "error", error: { code: "RadioPairing", problem } }) },
        { computer: "macos" },
      );
      await openRadio(refusing);
      await pair(fakeRadio.name);
      await waitFor(() => expect(text("radio-pair-error")).toBe(said));
      cleanup();
    }
  });

  it.each(["windows", "linux"] as const)("on %s pairs over USB alone, and the settings say so", async (computer) => {
    await openRadio(createFakeBackend({}, { computer }));
    const said = "On Windows and Linux, radios pair with a USB cable for now. Bluetooth works on phones and Macs.";
    expect(text("radio-usb-only")).toBe(said);
    fireEvent.click(screen.getByTestId("radio-pair"));
    const page = await screen.findByTestId("radio-pair-page");
    expect(await screen.findAllByTestId("radio-port")).toHaveLength(2);
    expect(screen.queryByTestId("radio-ports-bluetooth")).toBeNull();
    expect(page.textContent).not.toContain("Nearby");
    expect(page.textContent).toContain(t("radio.pair-intro"));
    expect(text("radio-usb-only")).toBe(said);
  });
});

// The same screens on both phones: Android (#1043) and iPhone (#1044).
describe.each([
  ["an Android phone (#1043)", "android"],
  ["an iPhone (#1044)", "ios"],
] as const)("over Bluetooth on %s", (_, system) => {
  const onPhone = () => createFakeBackend({}, { phone: fakePhone({ system }) });

  it("shows the Radio row, and Nearby radios with their names and signal, and the PIN to come", async () => {
    await openRadio(onPhone());
    fireEvent.click(screen.getByTestId("radio-pair"));
    const page = await screen.findByTestId("radio-pair-page");
    const radios = await screen.findAllByTestId("radio-port");
    expect(radios.map((row) => row.textContent)).toEqual([
      `${fakeRadio.name}MeshCore, Bluetooth, strong signalPair`,
      `${fakeFarRadio.name}MeshCore, Bluetooth, fair signalPair`,
    ]);
    expect(page.textContent).toContain("Turn your radio on and keep it close to the phone.");
    expect(page.textContent).toContain("Nearby");
    expect(page.textContent).not.toContain("USB ports");
    expect(text("radio-pair-pin")).toBe(t("radio.pair-pin"));
  });

  it("pairs the radio it finds: Connected by Bluetooth, looking for it out of range, back again", async () => {
    const backend = await openRadio(onPhone());
    await pair(fakeRadio.name);
    await screen.findByTestId("radio-settings");
    await waitFor(() => expect(text("radio-name")).toBe(fakeRadio.name));
    expect(text("radio-connection")).toBe("Connected by Bluetooth");
    backend.radio.unplug(FAKE_BLUETOOTH_PORT);
    await waitFor(() => expect(text("radio-connection")).toBe("Looking for it. Check that it’s on and close by."));
    backend.radio.plug(FAKE_BLUETOOTH_PORT, fakeRadio);
    await waitFor(() => expect(text("radio-connection")).toBe("Connected by Bluetooth"));
    // Unpairing: forgotten after asking.
    fireEvent.click(screen.getByTestId("radio-forget"));
    fireEvent.click(within(await screen.findByTestId("radio-forget-dialog")).getByTestId("confirm"));
    await waitFor(() => expect(text("radio-name")).toBe("No radio paired"));
  });

  it("says when no radio is nearby", async () => {
    const backend = onPhone();
    backend.radio.unplug(FAKE_BLUETOOTH_PORT);
    backend.radio.unplug(FAKE_FAR_BLUETOOTH_PORT);
    await openRadio(backend);
    fireEvent.click(screen.getByTestId("radio-pair"));
    await screen.findByTestId("radio-no-ports");
    expect(text("radio-no-ports")).toBe("No radio nearbyTurn the radio on and keep it close, then look again.");
    expect(screen.queryByTestId("radio-pair-pin")).toBeNull();
  });

  it("says what Bluetooth refused", async () => {
    for (const [problem, said] of [
      ["bluetoothOff", "Bluetooth is off. Turn it on, then look again."],
      ["noPermission", "The app may not use nearby devices. Allow it in the phone’s settings, then look again."],
      ["notBonded", "The phone didn’t pair with the radio. Check the PIN and try again."],
    ] as const) {
      const backend = createFakeBackend(
        { pairRadio: async () => ({ status: "error", error: { code: "RadioPairing", problem } }) },
        { phone: fakePhone({ system }) },
      );
      await openRadio(backend);
      await pair(fakeRadio.name);
      await waitFor(() => expect(text("radio-pair-error")).toBe(said));
      cleanup();
    }
  });
});

describe("the rules", () => {
  const radio: RadioView = {
    mesh: "meshcore",
    name: "r",
    publicKey: "ab",
    connected: true,
    connection: "connected",
    port: null,
    link: null,
    frequencyKhz: 869_618,
    bandwidthHz: 62_500,
    spreadingFactor: 8,
    codingRate: 8,
    expectedPreset: true,
  };

  it("tell when a contact was heard with the hops of the route (#1070), in English and Danish", () => {
    expect(heardText("5 minutes ago", 2, t)).toBe("5 minutes ago, 2 hops");
    expect(heardText("5 minutes ago", 1, t)).toBe("5 minutes ago, 1 hop");
    expect(heardText("12 minutes ago", 0, t)).toBe("12 minutes ago, direct");
    expect(heardText("12 minutes ago", null, t)).toBe("12 minutes ago");
    setLanguage("da");
    expect(heardText("for 5 minutter siden", 2, t)).toBe("for 5 minutter siden, 2 hop");
    expect(heardText("for 5 minutter siden", 1, t)).toBe("for 5 minutter siden, 1 hop");
    expect(heardText("for 12 minutter siden", 0, t)).toBe("for 12 minutter siden, direkte");
  });

  it("name the preset and the connection", () => {
    expect(presetText(radio, t)).toBe("EU/UK (Narrow)");
    expect(presetText({ ...radio, expectedPreset: false, frequencyKhz: 915_000, bandwidthHz: 125_000 }, t)).toBe(
      "915 MHz, 125 kHz, SF8, CR 4/8",
    );
    expect(connectionKey(radio)).toBe("radio.connected");
    expect(connectionKey({ ...radio, port: "/dev/x" })).toBe("radio.connected-usb");
    expect(connectionKey({ ...radio, connection: "connecting" })).toBe("radio.connecting");
    expect(connectionKey({ ...radio, connection: "disconnected" })).toBe("radio.disconnected");
    const bluetooth = { ...radio, port: "ble:C8:2B:96:0A:4F:2A", link: "bluetooth" as const };
    expect(connectionKey(bluetooth)).toBe("radio.connected-bluetooth");
    expect(connectionKey({ ...bluetooth, connection: "connecting" })).toBe("radio.connecting-bluetooth");
    expect(connectionKey({ ...bluetooth, connection: "disconnected" })).toBe("radio.disconnected");
  });

  it("put a Bluetooth radio's signal in words", () => {
    expect([-40, -70, -71, -85, -86, -100].map(signalKey)).toEqual([
      "radio.signal-strong",
      "radio.signal-strong",
      "radio.signal-fair",
      "radio.signal-fair",
      "radio.signal-weak",
      "radio.signal-weak",
    ]);
    expect(nearbySubtitle(-60, t)).toBe("MeshCore, Bluetooth, strong signal");
    expect(nearbySubtitle(null, t)).toBe("MeshCore, Bluetooth");
  });

  it("count the contacts by mesh", () => {
    const none: RadioContactsView = {
      directContacts: 0,
      byMesh: [{ mesh: "meshcore", contacts: 0 }],
      onSeveralMeshes: 0,
      onExpectedPreset: 0,
      heard: [],
    };
    expect(meshRows(none)).toEqual([{ mesh: "meshcore", label: "radio.meshcore", count: 0, percent: 0 }]);
    expect(contactsUse(none)).toBeNull();
    const some: RadioContactsView = {
      directContacts: 12,
      byMesh: [
        { mesh: "meshcore", contacts: 9 },
        { mesh: "meshtastic", contacts: 2 },
        { mesh: "reticulum", contacts: 1 },
      ],
      onSeveralMeshes: 1,
      onExpectedPreset: 4,
      heard: [],
    };
    expect(meshRows(some).map(({ mesh, percent }) => [mesh, percent])).toEqual([
      ["meshcore", 75],
      ["meshtastic", 17],
      ["several", 8],
    ]);
    // Four of nine is not most.
    expect(contactsUse(some)).toEqual({ meshcore: 9, meshtastic: 2, expected: false });
    expect(contactsUse({ ...some, onExpectedPreset: 5 })?.expected).toBe(true);
  });
});
