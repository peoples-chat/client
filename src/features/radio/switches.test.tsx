// SPDX-License-Identifier: AGPL-3.0-only
// The two radio switches of the settings (#1046, design audit P22: boards 1.8.8 and 1.8.9) and the notice that a contact
// came within radio range, over the fake back end's radio. The rules themselves are tested in Rust
// (core/crates/domain/src/radio/path_tests.rs); the fake follows them. White Noise has no radio.
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { StrictMode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "../../app/App";
import type { AccountItem, RadioContactInRange } from "../../backend/backend";
import { BackendProvider } from "../../backend/context";
import { createFakeBackend, type FakeBackend, fakeAccount, fakePeople, ok } from "../../backend/fake";
import { OUT_OF_RANGE_AFTER_MS } from "../../backend/fake/areas/radio";
import { setLanguage, t } from "../../i18n";
import { SignUpProvider } from "../onboarding/context";
import { createFakeIdentityService } from "../onboarding/fakeService";
import { createSignUp } from "../onboarding/signUp";
import { backendAccounts } from "../settings/account/rules";
import { inRangeIdentifier, showInRange, wordInRange } from "./inRangeNotice";

const me = fakePeople[0]?.accountIdHex ?? "";
const account = (): AccountItem => fakeAccount(me, fakePeople[0]?.npub ?? "", "Emil Dahl");
/** A contact the fake's radio never heard. */
const bea = fakePeople[3]?.accountIdHex ?? "";

beforeEach(() => {
  localStorage.clear();
  setLanguage("en");
});
afterEach(cleanup);

function renderApp(backend: FakeBackend) {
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
}

async function openSettings() {
  // On a phone the settings are under the chat list's picture, with the profiles (#529).
  fireEvent.click(await screen.findByTestId(window.innerWidth < 700 ? "chat-list-profile" : "rail-profile"));
  if (window.innerWidth < 700) fireEvent.click(await screen.findByTestId("switcher-settings"));
  await screen.findByTestId("sign-out");
}

async function openNotifications(backend: FakeBackend) {
  renderApp(backend);
  await openSettings();
  fireEvent.click(await screen.findByTestId("settings-notifications"));
  await screen.findByTestId("notifications");
}

async function openPrivacy(backend: FakeBackend) {
  renderApp(backend);
  await openSettings();
  fireEvent.click(await screen.findByTestId("settings-privacy"));
  await screen.findByTestId("privacy");
}

const checked = (element: HTMLElement) => element.getAttribute("aria-checked");
/** Away from Notifications, a row of the home (U13), to another page. */
const back = () => fireEvent.click(screen.getByTestId("settings-appearance"));

describe("A contact comes within radio range (Notifications)", () => {
  it("is under Radio, off until turned on, and kept", async () => {
    const backend = createFakeBackend();
    await openNotifications(backend);
    const row = await screen.findByTestId("radio-in-range");
    expect(checked(row)).toBe("false");
    expect(screen.getByText(t("radio.in-range-setting"))).toBeTruthy();
    expect(screen.getByText(t("radio.in-range-hint"))).toBeTruthy();
    expect(screen.getAllByRole("heading").map((heading) => heading.textContent)).toContain(t("radio.title"));

    fireEvent.click(row);
    await waitFor(() => expect(checked(screen.getByTestId("radio-in-range"))).toBe("true"));
    expect(backend.calls("setRadioInRangeNotices").at(-1)?.slice(1, 2)).toEqual([true]);

    // Opened again, it is still on: the back end keeps it.
    back();
    fireEvent.click(await screen.findByTestId("settings-notifications"));
    await waitFor(() => expect(checked(screen.getByTestId("radio-in-range"))).toBe("true"));
  });

  it("says when it could not be changed, and shows what is kept", async () => {
    const backend = createFakeBackend();
    backend.fail("setRadioInRangeNotices", { code: "Runtime", details: "disk full" });
    await openNotifications(backend);
    fireEvent.click(await screen.findByTestId("radio-in-range"));
    expect((await screen.findByTestId("radio-in-range-error")).textContent).toContain(t("radio.switch-failed"));
    expect(checked(screen.getByTestId("radio-in-range"))).toBe("false");
  });

  it("is not there where the device can't pair a radio, as on a phone", async () => {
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
    await openNotifications(backend);
    await waitFor(() => expect(backend.calls("radioState").length).toBeGreaterThan(0));
    expect(screen.queryByTestId("radio-in-range")).toBeNull();
  });
});

describe("Share my radio address (Privacy)", () => {
  it("is under Radio, on until turned off, and kept; on again", async () => {
    const backend = createFakeBackend();
    await openPrivacy(backend);
    const row = await screen.findByTestId("radio-sharing");
    expect(checked(row)).toBe("true");
    expect(screen.getByText(t("radio.share-address"))).toBeTruthy();
    expect(screen.getByText(t("radio.share-address-hint"))).toBeTruthy();

    fireEvent.click(row);
    await waitFor(() => expect(checked(screen.getByTestId("radio-sharing"))).toBe("false"));
    expect(backend.calls("setRadioSharing").at(-1)?.slice(1, 2)).toEqual([false]);

    // Another page, then Privacy again.
    fireEvent.click(screen.getByTestId("settings-appearance"));
    await waitFor(() => expect(screen.queryByTestId("privacy")).toBeNull());
    fireEvent.click(await screen.findByTestId("settings-privacy"));
    await waitFor(() => expect(checked(screen.getByTestId("radio-sharing"))).toBe("false"));

    fireEvent.click(screen.getByTestId("radio-sharing"));
    await waitFor(() => expect(checked(screen.getByTestId("radio-sharing"))).toBe("true"));
    expect(backend.calls("setRadioSharing").at(-1)?.slice(1, 2)).toEqual([true]);
  });
});

describe("the notice that a contact came within radio range", () => {
  /** The fake, signed in, with a radio paired, and what it tells. */
  async function bench(inRangeNotices: boolean) {
    const backend = createFakeBackend();
    renderApp(backend);
    await screen.findByTestId(window.innerWidth < 700 ? "chat-list-profile" : "rail-profile");
    // The account's scope, as the chat list's subscriptions have it.
    const scopeId = await waitFor(() => {
      const scope = backend.openSubscriptions().find((open) => open.scopeId !== null)?.scopeId;
      if (!scope) throw new Error("no scope yet");
      return scope;
    });
    backend.radio.pairNow();
    if (inRangeNotices) await backend.commands.setRadioInRangeNotices(scopeId, true);
    const told: RadioContactInRange[] = [];
    backend.listen("radioContactInRange", (notice) => told.push(notice));
    return { backend, told };
  }

  it("is told once per arrival, only while the internet is down, and shown with the contact's name", async () => {
    const { backend, told } = await bench(true);
    const longAgo = OUT_OF_RANGE_AFTER_MS + 10_000;
    // Bea comes within range while the internet is up: no notice.
    act(() => backend.radio.hear(bea, longAgo));
    expect(told).toEqual([]);

    // The internet goes while Bea stays in range (heard again 5 seconds later): still none.
    act(() => backend.radio.setInternet(false));
    act(() => backend.radio.hear(bea, longAgo - 5_000));
    expect(told).toEqual([]);

    // Bea was out of range for longer than OUT_OF_RANGE_AFTER_MS, and is heard again now: once.
    act(() => backend.radio.hear(bea, 0));
    expect(told).toEqual([{ accountIdHex: me, contactIdHex: bea.toLowerCase(), groupIdHex: null }]);
    // Heard again while in range: not again.
    act(() => backend.radio.hear(bea, 0));
    expect(told).toHaveLength(1);

    // The page shows it as a notification.
    await waitFor(() => expect(backend.calls("showDesktopNotification").length).toBe(1));
    const [shown] = backend.calls("showDesktopNotification").at(-1) ?? [];
    expect(shown?.identifier).toBe(inRangeIdentifier(told[0]!));
    expect(shown?.body).toBe(t("radio.in-range-body"));
    expect(shown?.title).toMatch(/ is within radio range$/);
  });

  it("is not told with the switch off", async () => {
    const { backend, told } = await bench(false);
    act(() => backend.radio.setInternet(false));
    act(() => backend.radio.hear(bea, 0));
    expect(told).toEqual([]);
  });

  it("is worded with the account's nickname, and not shown while the account's notifications are off", async () => {
    const notice = { accountIdHex: me, contactIdHex: bea, groupIdHex: null };
    expect(wordInRange(notice, "Bea", t)).toEqual({
      identifier: `radio-in-range:${me}:${bea}`,
      title: "Bea is within radio range",
      body: "You can send them short texts by radio while the internet is down.",
    });
    expect(wordInRange(notice, null, t).title).toBe("A contact is within radio range");

    const backend = createFakeBackend();
    const show = vi.spyOn(backend.commands, "showDesktopNotification");
    expect(await showInRange(backend, notice, null, t)).toBe(false);
    vi.spyOn(backend.commands, "notificationSettings").mockResolvedValue(
      ok({ localNotificationsEnabled: false }) as never,
    );
    expect(await showInRange(backend, notice, "label", t)).toBe(false);
    expect(show).not.toHaveBeenCalled();
  });
});
