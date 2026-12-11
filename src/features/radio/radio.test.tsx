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
import {
  FAKE_BLUETOOTH_PORT,
  FAKE_FAR_BLUETOOTH_PORT,
  FAKE_PHONE_USB_PORT,
  fakeFarRadio,
} from "../../backend/fake/areas/radio";
import { setLanguage, t } from "../../i18n";
import { SignUpProvider } from "../onboarding/context";
import { createFakeIdentityService } from "../onboarding/fakeService";
import { createSignUp } from "../onboarding/signUp";
import { homePages } from "../settings/account/pages";
import { backendAccounts } from "../settings/account/rules";
import { parentOf } from "../settings/account/pageIds";
import {
  airtimeRows,
  airtimeSeconds,
  batteryText,
  connectionKey,
  contactsUse,
  heardText,
  meshRows,
  nearbySubtitle,
  pairingLinks,
  presetText,
  signalKey,
} from "./rules";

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
  it("is there where the device can pair a radio, after Chats and storage (U13)", async () => {
    await openSettings();
    await screen.findByTestId("settings-radio");
    const rows = within(screen.getByRole("navigation", { name: "Settings sections" }))
      .getAllByRole("button")
      .map((row) => row.dataset.testid);
    expect(rows.indexOf("settings-radio")).toBe(rows.indexOf("settings-storage") + 1);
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
  // UI spec U23 (#427), board 7.10.1: before pairing, two sentences and "Pair a radio"; the rest after pairing.
  it("without a radio: two sentences and Pair a radio, nothing else", async () => {
    await openRadio();
    expect(text("radio-intro")).toBe(
      "Pair a MeshCore radio to keep chatting when the internet is down. Short texts then go by radio to contacts whose radio is in range.",
    );
    expect(text("radio-pair")).toContain("Pair a radio");
    // The state and the contacts are read together, so the page is complete here.
    for (const gone of [
      "radio-card",
      "radio-forget",
      "radio-preset-warning",
      "radio-privacy-row",
      "radio-changes",
      "radio-by-mesh",
      "radio-heard",
      "radio-usb-only",
    ]) {
      expect(screen.queryByTestId(gone), gone).toBeNull();
    }
    expect(within(screen.getByTestId("radio-settings")).getAllByRole("button")).toHaveLength(1);
  });

  it("pairs the radio over USB: the card with its connection and preset, Pair another radio, and Heard recently", async () => {
    await openRadio();
    await pair(FAKE_RADIO_PORT);
    await screen.findByTestId("radio-settings");
    await waitFor(() => expect(text("radio-name")).toBe(fakeRadio.name));
    // What the page before pairing leaves out shows now (#427).
    expect(screen.queryByTestId("radio-intro")).toBeNull();
    expect(text("radio-changes")).toContain("changes your radio’s settings (frequency, preset, power) only when you ask");
    expect(screen.getByTestId("radio-privacy-row").textContent).toContain("Radio and privacy");
    await screen.findByTestId("radio-by-mesh");
    expect(text("radio-mesh-meshcore")).toBe("MeshCore2");
    expect(text("radio-mesh-meshtastic")).toBe("Meshtastic1");
    expect(text("radio-mesh-several")).toBe("Both1");
    expect(within(screen.getByTestId("radio-mesh-meshcore")).getByLabelText("2 of 4 contacts")).toBeTruthy();
    expect(text("radio-connection")).toBe("Connected by USB");
    expect(text("radio-preset")).toBe("EU/UK (Narrow)");
    expect(text("radio-shared-with")).toBe("Direct contacts");
    expect(screen.queryByTestId("radio-preset-warning")).toBeNull();
    expect(text("radio-pair")).toContain("Pair another radio");
    // Forget is on This radio, behind the card's chevron (#1071).
    expect(screen.queryByTestId("radio-forget")).toBeNull();
    expect(screen.getByTestId("radio-card-open").getAttribute("aria-label")).toBe(`About ${fakeRadio.name}`);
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

  it("forgets the radio after asking, on This radio, and comes back to Radio", async () => {
    await openRadio();
    await pair(FAKE_RADIO_PORT);
    await openThisRadio();
    fireEvent.click(await screen.findByTestId("radio-forget"));
    const dialog = await screen.findByTestId("radio-forget-dialog");
    expect(dialog.textContent).toContain(`Forget ${fakeRadio.name}?`);
    expect(dialog.textContent).toContain("Nothing on the radio changes.");
    fireEvent.click(within(dialog).getByTestId("confirm"));
    await screen.findByTestId("radio-settings");
    await screen.findByTestId("radio-intro");
    expect(screen.queryByTestId("this-radio")).toBeNull();
  });

  it("keeps the radio when the question is cancelled", async () => {
    const backend = await openRadio();
    await pair(FAKE_RADIO_PORT);
    await openThisRadio();
    fireEvent.click(await screen.findByTestId("radio-forget"));
    fireEvent.click(within(await screen.findByTestId("radio-forget-dialog")).getByTestId("cancel"));
    await waitFor(() => expect(screen.queryByTestId("radio-forget-dialog")).toBeNull());
    expect(backend.calls("forgetRadio")).toHaveLength(0);
    expect(screen.getByTestId("this-radio")).toBeTruthy();
  });
});

/** Opens This radio from the radio card's chevron (#1071). */
async function openThisRadio() {
  await screen.findByTestId("radio-settings");
  fireEvent.click(await screen.findByTestId("radio-card-open"));
  return screen.findByTestId("this-radio");
}

// The page behind the radio card's chevron (#1071): model, firmware, battery, the hour's airtime and the link, read-only;
// and Forget.
describe("This radio", () => {
  it("is opened only by a paired radio's card, which shows a chevron", async () => {
    await openRadio();
    expect(screen.queryByTestId("radio-card-open")).toBeNull();
    expect(screen.getByTestId("radio-intro").querySelector(".radio-card-chevron")).toBeNull();
    await pair(FAKE_RADIO_PORT);
    await screen.findByTestId("radio-settings");
    const open = await screen.findByTestId("radio-card-open");
    expect(open.querySelector(".radio-card-chevron")).toBeTruthy();
    await openThisRadio();
    // Its own page under Radio: back leads there, and it has no row of its own on the settings home.
    expect(homePages(false, true).some((page) => page.id === "radio-this")).toBe(false);
    expect(parentOf("radio-this")).toBe("radio");
  });

  it("over USB: model, firmware, the cable and its port; the battery isn't read over USB", async () => {
    await openRadio();
    await pair(FAKE_RADIO_PORT);
    await openThisRadio();
    await waitFor(() => expect(text("this-radio-model")).toBe(fakeRadio.model));
    expect(screen.getByTestId("this-radio-card").textContent).toContain(fakeRadio.name);
    expect(text("this-radio-connection")).toBe("Connected by USB");
    expect(text("this-radio-firmware")).toBe("v1.18.0");
    expect(text("this-radio-battery")).toBe("Not read over USB");
    expect(text("this-radio-link")).toBe("USB cable");
    expect(text("this-radio-port")).toBe(FAKE_RADIO_PORT);
  });

  it("over Bluetooth: the battery the link checks read, and no port", async () => {
    await openRadio(createFakeBackend({}, { phone: fakePhone({ system: "android" }) }));
    await pair(fakeRadio.name);
    await openThisRadio();
    await waitFor(() => expect(text("this-radio-battery")).toBe("92% (3.86 V)"));
    expect(text("this-radio-connection")).toBe("Connected by Bluetooth");
    expect(text("this-radio-link")).toBe("Bluetooth");
    expect(screen.queryByTestId("this-radio-port")).toBeNull();
  });

  it("while the app looks for it: nothing it can't know now", async () => {
    const backend = await openRadio();
    await pair(FAKE_RADIO_PORT);
    await openThisRadio();
    backend.radio.unplug(FAKE_RADIO_PORT);
    await waitFor(() => expect(text("this-radio-connection")).toBe("Looking for it. Check that it’s plugged in."));
    expect(text("this-radio-model")).toBe("Not known");
    expect(text("this-radio-firmware")).toBe("Not known");
    expect(text("this-radio-battery")).toBe("Not known");
    // Forget stays: a radio that is gone for good can still be forgotten.
    expect(screen.getByTestId("radio-forget")).toBeTruthy();
  });

  it("shows the hour's airtime: used of the cap, and when it frees up; full when used up", async () => {
    const backend = await openRadio();
    await pair(FAKE_RADIO_PORT);
    await openThisRadio();
    // Nothing used: nothing frees up.
    await waitFor(() => expect(text("this-radio-airtime-used")).toBe("0 s of 36 s"));
    expect(screen.queryByTestId("this-radio-airtime-frees")).toBeNull();
    expect(text("this-radio-airtime-hint")).toContain("at most 36 seconds of messages an hour by radio");
    const at = new Date(2026, 11, 6, 14, 32).getTime();
    backend.radio.setAirtime(12_400, at);
    await waitFor(() => expect(text("this-radio-airtime-used")).toBe("12.4 s of 36 s"));
    const time = new Intl.DateTimeFormat("en", { hour: "numeric", minute: "2-digit" }).format(at);
    expect(text("this-radio-airtime-frees")).toBe(`At ${time}`);
    const meter = within(screen.getByTestId("this-radio-airtime")).getByRole("meter");
    expect(meter.getAttribute("aria-valuenow")).toBe("34");
    expect(meter.getAttribute("aria-label")).toBe("12.4 of 36 seconds of airtime used this hour");
    expect(meter.querySelector(".radio-airtime-full")).toBeNull();
    backend.radio.setAirtime(35_000, at);
    await waitFor(() => expect(meter.getAttribute("aria-valuenow")).toBe("97"));
    expect(meter.querySelector(".radio-airtime-full")).toBeTruthy();
  });

  it("is read-only but for the settings check (#487): the country and Forget are its controls, and the log its link", async () => {
    await openRadio(createFakeBackend({}, { phone: fakePhone({ system: "ios" }) }));
    await pair(fakeRadio.name);
    const page = await openThisRadio();
    await waitFor(() => expect(text("this-radio-model")).toBe(fakeRadio.model));
    expect(within(page).getAllByRole("button").map((button) => button.dataset.testid)).toEqual([
      "radio-country-row",
      "radio-forget",
      "this-radio-log",
    ]);
    expect(within(page).queryAllByRole("switch")).toHaveLength(0);
    expect(within(page).queryAllByRole("textbox")).toHaveLength(0);
    expect(text("this-radio-read-only")).toBe(t("radio.this-read-only"));
  });

  it("says it in Danish", async () => {
    setLanguage("da");
    await openRadio(createFakeBackend({}, { phone: fakePhone({ system: "android" }) }));
    await pair(fakeRadio.name);
    await openThisRadio();
    await waitFor(() => expect(text("this-radio-battery")).toBe("92 % (3,86 V)"));
    expect(screen.getByTestId("this-radio").textContent).toContain("Sendetid denne time");
  });
});

// The radio log (#498): This radio → Advanced → Radio log, the newest line first, to copy or share.
describe("The radio log", () => {
  async function openLog(backend: FakeBackend) {
    await openRadio(backend);
    await pair(fakeRadio.name);
    await openThisRadio();
    const advanced = await screen.findByTestId("this-radio-advanced");
    expect(within(advanced).getByRole("heading").textContent).toBe(t("accountSettings.advanced"));
    fireEvent.click(within(advanced).getByTestId("this-radio-log"));
    return screen.findByTestId("radio-log-lines");
  }

  const lineTexts = (list: HTMLElement) =>
    within(list)
      .getAllByRole("listitem")
      .map((item) => item.querySelector(".radio-log-text")?.textContent ?? "");

  it("is under This radio's Advanced, and shows the lines newest first, each with its time", async () => {
    const backend = createFakeBackend({}, { phone: fakePhone({ system: "android" }) });
    const list = await openLog(backend);
    expect(parentOf("radio-log")).toBe("radio-this");
    const lines = lineTexts(list);
    // Pairing scanned, connected, greeted the radio, and paired it: the last first.
    expect(lines[0]).toBe("a radio was paired");
    const at = (wanted: string) => lines.findIndex((line) => line.startsWith(wanted));
    for (const [later, earlier] of [
      ["a radio was paired", "APP_START: SELF_INFO"],
      ["APP_START: SELF_INFO", "connected to C8:2B:96:0A:4F:2A: MTU 512 granted"],
      ["notifications on", "services found: MeshCore's companion service"],
      ["connecting to C8:2B:96:0A:4F:2A", "scan found 2: MeshCore-4F2A (C8:2B:96:0A:4F:2A, -58 dBm)"],
      ["scan found 2", "scan started, for 5 s"],
    ] as const) {
      expect(at(later), `${later} after ${earlier}`).toBeGreaterThanOrEqual(0);
      expect(at(later)).toBeLessThan(at(earlier));
    }
    for (const time of within(list).getAllByRole("listitem").map((item) => item.querySelector("time")?.textContent)) {
      expect(time).toMatch(/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d\.\d{3}Z$/);
    }
    // The page reads the log again as the radio changes: the link drops and comes back.
    backend.radio.unplug(FAKE_BLUETOOTH_PORT);
    backend.radio.plug(FAKE_BLUETOOTH_PORT, fakeRadio);
    await waitFor(() => expect(lineTexts(screen.getByTestId("radio-log-lines"))[0]).toBe("reconnected: the paired radio is back"));
    const now = lineTexts(screen.getByTestId("radio-log-lines"));
    expect(now.indexOf("link lost: the phone says the radio's Bluetooth link ended")).toBeGreaterThan(0);
    expect(now.indexOf("the paired radio's link dropped: reconnecting in 1s")).toBeGreaterThan(0);
  });

  it("copies the lines as they are shown", async () => {
    const written: string[] = [];
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: async (text: string) => void written.push(text) },
    });
    const backend = createFakeBackend({}, { phone: fakePhone({ system: "ios" }) });
    const list = await openLog(backend);
    const shown = within(list)
      .getAllByRole("listitem")
      .map((item) => `${item.querySelector("time")?.textContent} ${item.querySelector(".radio-log-text")?.textContent}`);
    fireEvent.click(screen.getByTestId("radio-log-copy"));
    await waitFor(() => expect(written).toEqual([shown.join("\n")]));
  });

  it("shares the lines through the system's share sheet", async () => {
    const backend = createFakeBackend({}, { phone: fakePhone({ system: "android" }) });
    await openLog(backend);
    const lines = await backend.commands.radioLog(backend.calls("radioLog")[0]?.[0] as string);
    fireEvent.click(screen.getByTestId("radio-log-share"));
    await waitFor(() => expect(backend.calls("shareOut").length).toBe(1));
    const request = backend.calls("shareOut")[0]?.[0];
    expect(lines.status === "ok" && request?.text?.split("\n")).toEqual(lines.status === "ok" && lines.data);
  });

  it("says so when nothing happened on the link yet, with nothing to copy or share", async () => {
    const backend = createFakeBackend({ radioLog: async () => ok([]) }, { phone: fakePhone({ system: "ios" }) });
    await openRadio(backend);
    await pair(fakeRadio.name);
    await openThisRadio();
    fireEvent.click(await screen.findByTestId("this-radio-log"));
    expect((await screen.findByTestId("radio-log-empty")).textContent).toBe(t("radio.log-empty"));
    expect(screen.getByTestId("radio-log-copy")).toHaveProperty("disabled", true);
    expect(screen.getByTestId("radio-log-share")).toHaveProperty("disabled", true);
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
    expect(text("radio-pair-changes")).toContain("only when you ask, and never its firmware");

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
    // Unpairing: forgotten after asking, on This radio (#1071).
    await openThisRadio();
    fireEvent.click(screen.getByTestId("radio-forget"));
    fireEvent.click(within(await screen.findByTestId("radio-forget-dialog")).getByTestId("confirm"));
    await screen.findByTestId("radio-settings");
    await screen.findByTestId("radio-intro");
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

// By USB cable on an Android phone (#1072): m-radio-pair's "Connect with a USB cable instead". Not on an iPhone.
describe("by USB cable on a phone", () => {
  const onAndroid = () => createFakeBackend({}, { phone: fakePhone({ system: "android" }) });

  it("on Android, Nearby offers the cable; the cable shows the USB port, and back", async () => {
    await openRadio(onAndroid());
    fireEvent.click(screen.getByTestId("radio-pair"));
    const page = await screen.findByTestId("radio-pair-page");
    expect(await screen.findAllByTestId("radio-port")).toHaveLength(2);
    expect(screen.queryByTestId("radio-ports-usb")).toBeNull();
    expect(text("radio-cable-instead")).toBe("Connect with a USB cable instead");
    expect(screen.queryByTestId("radio-no-cable-iphone")).toBeNull();
    expect(screen.queryByTestId("radio-usb-only")).toBeNull();

    fireEvent.click(screen.getByTestId("radio-cable-instead"));
    await screen.findByTestId("radio-ports-usb");
    expect(screen.queryByTestId("radio-ports-bluetooth")).toBeNull();
    const ports = await screen.findAllByTestId("radio-port");
    expect(ports.map((row) => row.textContent)).toEqual(["T1000-EUSB cablePair"]);
    expect(page.textContent).toContain(t("radio.pair-intro-cable"));
    expect(page.textContent).toContain("USB port");
    expect(page.textContent).not.toContain("Nearby");
    expect(text("radio-pair-usb-dialog")).toBe("Your phone then asks whether the app may use the radio. Allow it.");
    // Not the computers' sentence: an Android phone pairs by both.
    expect(screen.queryByTestId("radio-usb-only")).toBeNull();

    fireEvent.click(screen.getByTestId("radio-nearby-instead"));
    await screen.findByTestId("radio-ports-bluetooth");
    expect(screen.queryByTestId("radio-ports-usb")).toBeNull();
    expect(screen.getByTestId("radio-cable-instead")).toBeTruthy();
  });

  it("on Android, pairs the radio on the cable: Connected by USB, looking for it unplugged, back again", async () => {
    const backend = await openRadio(onAndroid());
    fireEvent.click(screen.getByTestId("radio-pair"));
    fireEvent.click(await screen.findByTestId("radio-cable-instead"));
    await screen.findByTestId("radio-ports-usb");
    await pair("T1000-E");
    await screen.findByTestId("radio-settings");
    await waitFor(() => expect(text("radio-name")).toBe(fakeRadio.name));
    expect(text("radio-connection")).toBe("Connected by USB");
    backend.radio.unplug(FAKE_PHONE_USB_PORT);
    await waitFor(() => expect(text("radio-connection")).not.toBe("Connected by USB"));
    backend.radio.plug(FAKE_PHONE_USB_PORT, fakeRadio);
    await waitFor(() => expect(text("radio-connection")).toBe("Connected by USB"));
  });

  it("on Android, says when the user didn't allow the app the radio on the cable", async () => {
    const backend = onAndroid();
    backend.radio.denyUsb(true);
    await openRadio(backend);
    fireEvent.click(screen.getByTestId("radio-pair"));
    fireEvent.click(await screen.findByTestId("radio-cable-instead"));
    await screen.findByTestId("radio-ports-usb");
    await pair("T1000-E");
    await waitFor(() =>
      expect(text("radio-pair-error")).toBe("The app may not use the radio on the cable. Tap Pair again, then allow it."),
    );
    // Going back to Nearby leaves the cable's error behind.
    fireEvent.click(screen.getByTestId("radio-nearby-instead"));
    await waitFor(() => expect(screen.queryByTestId("radio-pair-error")).toBeNull());
  });

  it("on an iPhone, says that a cable isn't possible, and offers none", async () => {
    await openRadio(createFakeBackend({}, { phone: fakePhone({ system: "ios" }) }));
    fireEvent.click(screen.getByTestId("radio-pair"));
    await screen.findAllByTestId("radio-port");
    expect(text("radio-no-cable-iphone")).toBe("An iPhone can’t connect to a radio by USB cable. Pair it over Bluetooth.");
    expect(screen.queryByTestId("radio-cable-instead")).toBeNull();
    expect(screen.queryByTestId("radio-ports-usb")).toBeNull();
  });

  it("on a Mac, both lists at once, with neither the cable row nor the iPhone's line", async () => {
    await openRadio(createFakeBackend({}, { computer: "macos" }));
    fireEvent.click(screen.getByTestId("radio-pair"));
    await screen.findByTestId("radio-ports-usb");
    await screen.findByTestId("radio-ports-bluetooth");
    expect(screen.queryByTestId("radio-cable-instead")).toBeNull();
    expect(screen.queryByTestId("radio-no-cable-iphone")).toBeNull();
  });

  it("the rules: a Mac shows both lists, an Android phone one with the cable instead", () => {
    expect(pairingLinks(["usb", "bluetooth"])).toEqual({ links: ["bluetooth", "usb"], mac: true, cableInstead: false });
    expect(pairingLinks(["usb", "bluetooth"], "android")).toEqual({
      links: ["bluetooth", "usb"],
      mac: false,
      cableInstead: true,
    });
    expect(pairingLinks(["bluetooth"], "ios")).toEqual({ links: ["bluetooth"], mac: false, cableInstead: false });
    expect(pairingLinks(["usb"])).toEqual({ links: ["usb"], mac: false, cableInstead: false });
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
    model: null,
    firmware: null,
    battery: null,
  };

  it("put This radio's battery and the hour's airtime in words (#1071)", () => {
    const battery = { millivolts: 3_861, percent: 92 };
    expect(batteryText({ ...radio, battery }, "en", t)).toBe("92% (3.86 V)");
    expect(batteryText({ ...radio, link: "usb", port: "/dev/x" }, "en", t)).toBe("Not read over USB");
    expect(batteryText({ ...radio, link: "bluetooth" }, "en", t)).toBe("Not known");
    expect(batteryText({ ...radio, link: "usb", connected: false, connection: "connecting" }, "en", t)).toBe("Not known");
    expect(airtimeSeconds(0, "en")).toBe("0");
    expect(airtimeSeconds(1_234, "en")).toBe("1.2");
    expect(airtimeSeconds(36_000, "en")).toBe("36");
    expect(airtimeSeconds(1_250, "da")).toBe("1,3");
    const none = airtimeRows({ usedMs: 0, capMs: 36_000, left: true, freesAtMs: null }, "en");
    expect(none).toEqual({ used: "0", cap: "36", percent: 0, freesAt: null });
    // A time for when nothing is used means nothing.
    expect(airtimeRows({ usedMs: 0, capMs: 36_000, left: true, freesAtMs: 1 }, "en").freesAt).toBeNull();
    const at = new Date(2026, 11, 6, 9, 5).getTime();
    const some = airtimeRows({ usedMs: 9_000, capMs: 36_000, left: true, freesAtMs: at }, "en");
    expect(some).toEqual({
      used: "9",
      cap: "36",
      percent: 25,
      freesAt: new Intl.DateTimeFormat("en", { hour: "numeric", minute: "2-digit" }).format(at),
    });
    expect(airtimeRows({ usedMs: 40_000, capMs: 36_000, left: false, freesAtMs: at }, "en").percent).toBe(100);
    expect(airtimeRows({ usedMs: 0, capMs: 0, left: false, freesAtMs: null }, "en").percent).toBe(100);
  });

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
