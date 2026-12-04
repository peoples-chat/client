// SPDX-License-Identifier: AGPL-3.0-only
// The system settings over the fake back end. After whitenoise-ios: RelaysViewModelTests, KeyPackagesViewModelTests,
// NotificationSettingsViewModelTests, DeviceDiagnosticsConsentTests.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { StrictMode } from "react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { App } from "../../../app/App";
import type { CommandError } from "../../../backend/backend";
import { BackendProvider } from "../../../backend/context";
import { createFakeBackend, fakeAccount, fakePeople, fakePhone } from "../../../backend/fake";
import { setLanguage } from "../../../i18n";
import { translations } from "../../../i18n/language";
import { toasts } from "../../../ui";
import { SignUpProvider } from "../../onboarding/context";
import { createFakeIdentityService } from "../../onboarding/fakeService";
import { createSignUp } from "../../onboarding/signUp";
import { backendAccounts } from "../account/rules";

const names = ["Emil Dahl", "Astrid Holm"];
const busy = { code: "RuntimeBusy" } as CommandError;

async function open(page: string, { backend = createFakeBackend(), accounts = 1 } = {}) {
  backend.setAccounts(
    names
      .slice(0, accounts)
      .map((name, index) => fakeAccount(fakePeople[index]?.accountIdHex ?? "", fakePeople[index]?.npub ?? "", name)),
  );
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
  // Every page here is under More settings (m-settings-more).
  fireEvent.click(await screen.findByTestId("settings-more"));
  fireEvent.click(await screen.findByTestId(`settings-${page}`));
  return backend;
}

const press = (testId: string) => fireEvent.click(screen.getByTestId(testId));
const toastText = async () => (await screen.findByTestId("toast")).textContent;
const disabled = (element: HTMLElement) => (element as HTMLButtonElement).disabled;
const checked = (element: HTMLElement) => element.getAttribute("aria-checked");

beforeEach(() => {
  localStorage.clear();
  window.innerWidth = 1280;
});

afterEach(() => {
  cleanup();
  act(() => toasts.dismiss());
  act(() => setLanguage("system"));
  delete translations.de;
});

describe("relays", () => {
  it("publishes one list with the back end's spelling, and says so", async () => {
    const backend = await open("relays");
    await screen.findByTestId("relays");
    press("add-relay-inbox");
    fireEvent.change(screen.getByTestId("relay-url"), { target: { value: " wss://Relay.Four.example/ " } });
    press("add-relay");
    expect(await toastText()).toContain("Relay lists updated");
    expect(backend.calls("setAccountInboxRelays")[0]?.[1]).toEqual([
      "wss://relay.one.example",
      "wss://relay.two.example",
      "wss://relay.four.example",
    ]);
    expect(backend.calls("setAccountNip65Relays")).toEqual([]);
    expect(within(screen.getByTestId("relays-inbox")).getAllByTestId("relay-row")).toHaveLength(3);
  });

  it("says why a publication failed, and keeps the list", async () => {
    const backend = await open("relays");
    await screen.findByTestId("relays");
    backend.fail("setAccountNip65Relays", busy);
    const reads = backend.calls("accountRelayLists").length;
    const [first] = within(screen.getByTestId("relays-nip65")).getAllByTestId("remove-relay");
    if (first) fireEvent.click(first);
    expect(await toastText()).toContain("Relay update failed");
    expect(within(screen.getByTestId("relays-nip65")).getAllByTestId("relay-row")).toHaveLength(3);
    // A relay may have the change: the lists are read again.
    await waitFor(() => expect(backend.calls("accountRelayLists").length).toBeGreaterThan(reads));
  });

  it("refuses a second change while one is published", async () => {
    const backend = await open("relays");
    await screen.findByTestId("relays");
    const gate = backend.hold("setAccountNip65Relays");
    const [first] = within(screen.getByTestId("relays-nip65")).getAllByTestId("remove-relay");
    if (first) fireEvent.click(first);
    await waitFor(() => expect(disabled(screen.getByTestId("add-relay-inbox"))).toBe(true));
    for (const button of screen.getAllByTestId("remove-relay")) expect(disabled(button)).toBe(true);
    gate.release();
    await waitFor(() => expect(within(screen.getByTestId("relays-nip65")).getAllByTestId("relay-row")).toHaveLength(2));
    expect(backend.calls("setAccountNip65Relays")).toHaveLength(1);
  });

  it("offers Add only for an address iOS takes, and leaves out a listed one it would not (#947)", async () => {
    const backend = createFakeBackend();
    const read = backend.commands.accountRelayLists;
    // Another client published an insecure and a private address in the inbox list.
    backend.commands.accountRelayLists = async (scopeId) => {
      const answer = await read(scopeId);
      if (answer.status !== "ok") return answer;
      const relays = [...answer.data.inbox.relays, "ws://plain.example", "wss://192.168.1.20"];
      return { status: "ok", data: { ...answer.data, inbox: { ...answer.data.inbox, relays } } };
    };
    await open("relays", { backend });
    await screen.findByTestId("relays");
    press("add-relay-inbox");
    for (const refused of ["ws://relay.five.example", "wss://localhost", "wss://10.0.0.1", "wss://[::1]"]) {
      fireEvent.change(screen.getByTestId("relay-url"), { target: { value: refused } });
      expect(disabled(screen.getByTestId("add-relay"))).toBe(true);
    }
    fireEvent.change(screen.getByTestId("relay-url"), { target: { value: "wss://relay.five.example" } });
    expect(disabled(screen.getByTestId("add-relay"))).toBe(false);
    press("add-relay");
    expect(await toastText()).toContain("Relay lists updated");
    expect(backend.calls("classifyRelayEndpoints")[0]?.[0]).toEqual([
      "wss://relay.one.example",
      "wss://relay.two.example",
      "wss://relay.five.example",
    ]);
  });

  it("says which lists are missing", async () => {
    const backend = createFakeBackend();
    const read = backend.commands.accountRelayLists;
    backend.commands.accountRelayLists = async (scopeId) => {
      const answer = await read(scopeId);
      if (answer.status !== "ok") return answer;
      const inbox = { kind: 10050, relays: [] };
      return { status: "ok", data: { ...answer.data, complete: false, missing: ["inbox"], inbox } };
    };
    await open("relays", { backend });
    expect(await screen.findByText("Missing: Inbox. Add a relay to publish them.")).toBeTruthy();
    expect(within(screen.getByTestId("relays-inbox")).getByText("No relays published")).toBeTruthy();
    expect(within(screen.getByTestId("published-inbox")).getByText("Not published")).toBeTruthy();
  });
});

describe("key packages", () => {
  async function openKeyPackages(backend = createFakeBackend()) {
    await open("developer", { backend });
    press("developer-mode");
    fireEvent.click(await screen.findByTestId("open-key-packages"));
    await screen.findByTestId("key-packages");
    return backend;
  }

  it("keeps the current one when the history cannot be read, and says why", async () => {
    const backend = createFakeBackend();
    backend.fail("accountKeyPackageRelayEvents", busy);
    await openKeyPackages(backend);
    expect(await screen.findByTestId("current-key-package")).toBeTruthy();
    expect((await screen.findByTestId("history-error")).textContent).toMatch(/\S/);
  });

  it("asks the relays again on Refresh", async () => {
    const backend = await openKeyPackages();
    await screen.findByTestId("current-key-package");
    expect(backend.calls("refreshAccountKeyPackages")).toEqual([]);
    await waitFor(() => expect(screen.queryByTestId("refresh-key-packages")).not.toBeNull());
    press("refresh-key-packages");
    await waitFor(() => expect(backend.calls("refreshAccountKeyPackages")).toHaveLength(1));
  });

  it("says when publishing failed, and offers it again", async () => {
    const backend = await openKeyPackages();
    await screen.findByTestId("current-key-package");
    backend.fail("rotateKeyPackage", busy);
    press("publish-key-package");
    expect(await toastText()).toContain("Publish failed");
    await waitFor(() => expect(disabled(screen.getByTestId("publish-key-package"))).toBe(false));
  });
});

describe("notifications", () => {
  it("says why the switch could not change", async () => {
    const backend = createFakeBackend({
      setLocalNotificationsEnabled: async () => ({ status: "error", error: { code: "permissionDenied" } }),
    });
    await open("notifications", { backend });
    const toggle = await screen.findByTestId("local-notifications");
    await waitFor(() => expect(disabled(toggle)).toBe(false));
    fireEvent.click(toggle);
    expect((await screen.findByTestId("local-notifications-error")).textContent).toContain(
      "Notifications are disabled in system settings.",
    );
    expect(checked(toggle)).toBe("true");
  });

  it("offers Android's background connection for the current profile", async () => {
    const backend = await open("notifications", { backend: createFakeBackend({}, { phone: fakePhone({ system: "android" }) }) });
    const keep = await screen.findByTestId("keep-connected");
    // Under the profile's own switch, before the choices of every profile.
    const page = screen.getByTestId("notifications");
    const order = [...page.querySelectorAll("[data-testid=local-notifications], [data-testid=keep-connected], [data-testid=preview-mode]")];
    expect(order.map((element) => element.getAttribute("data-testid"))).toEqual([
      "local-notifications",
      "keep-connected",
      "preview-mode",
    ]);
    expect(checked(keep)).toBe("true");
    fireEvent.click(keep);
    await waitFor(() => expect(checked(screen.getByTestId("keep-connected"))).toBe("false"));
    const [[accountRef, enabled]] = backend.calls("setBackgroundConnectionEnabled") as [[string | null, boolean]];
    expect([accountRef, enabled]).toEqual([expect.any(String), false]);
  });

  it.each(["ios", null] as const)("has no background connection on %s", async (system) => {
    const backend = createFakeBackend({}, { phone: system ? fakePhone({ system }) : null });
    await open("notifications", { backend });
    await screen.findByTestId("local-notifications");
    await waitFor(() => expect(backend.calls("backgroundConnection").length).toBeGreaterThan(0));
    expect(screen.queryByTestId("keep-connected")).toBeNull();
  });

  const radio = (name: string) => within(screen.getByTestId("preview-mode")).getByRole("radio", { name });

  it("shows the device's choices the back end keeps, which is what the notifications read", async () => {
    const backend = createFakeBackend();
    await backend.commands.setNotificationPreviewMode("senderOnly");
    await backend.commands.setMentionsBreakThroughMute(false);
    await open("notifications", { backend });
    await waitFor(() => expect(radio("Sender only").getAttribute("aria-checked")).toBe("true"));
    expect(checked(screen.getByTestId("mentions-in-muted"))).toBe("false");
    expect(screen.getByTestId("preview-example").textContent).toBe("Mom sent a message");
  });

  it("writes the preview mode and the mentions switch through the back end, not the page's storage", async () => {
    const backend = await open("notifications");
    await waitFor(() => expect(disabled(radio("Sender and message"))).toBe(false));
    fireEvent.click(radio("Sender and message"));
    await waitFor(() => expect(radio("Sender and message").getAttribute("aria-checked")).toBe("true"));
    expect(backend.calls("setNotificationPreviewMode")).toEqual([["senderAndMessage"]]);
    await waitFor(() => expect(disabled(screen.getByTestId("mentions-in-muted"))).toBe(false));
    press("mentions-in-muted");
    await waitFor(() => expect(checked(screen.getByTestId("mentions-in-muted"))).toBe("false"));
    expect(backend.calls("setMentionsBreakThroughMute")).toEqual([[false]]);
    expect(await backend.commands.notificationPreferences()).toEqual({
      status: "ok",
      data: { previewMode: "senderAndMessage", mentionsBreakThroughMute: false },
    });
    expect(Object.keys(localStorage).filter((key) => key.startsWith("notifications."))).toEqual([]);
  });

  it("keeps the choice in force when it could not be saved, and says why", async () => {
    const backend = createFakeBackend();
    backend.fail("setNotificationPreviewMode", { code: "preferencesUnwritable" } as unknown as CommandError);
    await open("notifications", { backend });
    await waitFor(() => expect(disabled(radio("Sender only"))).toBe(false));
    fireEvent.click(radio("Sender only"));
    expect((await screen.findByTestId("device-notifications-error")).textContent).toContain(
      "notification settings",
    );
    expect(radio("Generic").getAttribute("aria-checked")).toBe("true");
  });

  it("is the active profile's", async () => {
    const backend = await open("notifications", { accounts: 2 });
    const toggle = await screen.findByTestId("local-notifications");
    await waitFor(() => expect(disabled(toggle)).toBe(false));
    fireEvent.click(toggle);
    await waitFor(() => expect(checked(toggle)).toBe("false"));
    const [[accountRef] = []] = backend.calls("setLocalNotificationsEnabled");
    expect(accountRef).toBe(backend.calls("notificationSettings")[0]?.[0]);
  });

  describe("the system's permission", () => {
    const permission = () => screen.queryByTestId("notification-permission")?.getAttribute("data-permission") ?? null;

    it("is asked for on a phone that was never asked, and lets the choices work once given", async () => {
      const phone = fakePhone();
      const backend = await open("notifications", { backend: createFakeBackend({}, { phone }) });
      await waitFor(() => expect(permission()).toBe("notDetermined"));
      expect(screen.getByTestId("notification-permission").textContent).toContain(
        "Allow notifications to use these options.",
      );
      // Nothing this device shows can be chosen yet.
      expect(disabled(screen.getByTestId("mentions-in-muted"))).toBe(true);

      press("allow-notifications");
      await waitFor(() => expect(permission()).toBeNull());
      expect(backend.calls("setLocalNotificationsEnabled")).toEqual([[backend.calls("notificationSettings")[0]?.[0], true]]);
      expect(phone.notificationPermission).toBe("granted");
      expect(checked(screen.getByTestId("local-notifications"))).toBe("true");
      expect(disabled(screen.getByTestId("mentions-in-muted"))).toBe(false);
    });

    it("remembers a refusal as the system has it, and offers the system's settings", async () => {
      const phone = fakePhone({ notificationAnswer: "denied" });
      const backend = await open("notifications", { backend: createFakeBackend({}, { phone }) });
      const toggle = await screen.findByTestId("local-notifications");
      await waitFor(() => expect(disabled(toggle)).toBe(false));
      fireEvent.click(toggle);
      await waitFor(() => expect(checked(toggle)).toBe("false"));
      expect(backend.calls("notificationPermission").length).toBeGreaterThan(0);

      // Turning them on asks; the user refuses.
      fireEvent.click(toggle);
      expect((await screen.findByTestId("local-notifications-error")).textContent).toContain(
        "Notifications are disabled in system settings.",
      );
      await waitFor(() => expect(permission()).toBe("denied"));
      expect(checked(toggle)).toBe("false");
      const shown = screen.getByTestId("notification-permission").textContent;
      expect(shown).toContain("Notifications are off");
      expect(shown).toContain("Turn them on in iOS Settings to use these options.");
      expect(phone.notificationPermission).toBe("denied");

      press("open-notification-settings");
      await waitFor(() => expect(backend.calls("openNotificationSettings")).toHaveLength(1));

      // The user allows them there and comes back: the refusal is no longer shown.
      phone.notificationPermission = "granted";
      act(() => document.dispatchEvent(new Event("visibilitychange")));
      await waitFor(() => expect(permission()).toBeNull());
      expect(screen.queryByTestId("local-notifications-error")).toBeNull();
    });

    it("names Android's settings on an Android phone", async () => {
      const phone = fakePhone({ system: "android", notificationPermission: "denied" });
      await open("notifications", { backend: createFakeBackend({}, { phone }) });
      await waitFor(() => expect(permission()).toBe("denied"));
      expect(screen.getByTestId("notification-permission").textContent).toContain(
        "Turn them on in Android Settings to use these options.",
      );
    });

    it("is not shown or asked for on a computer", async () => {
      const backend = await open("notifications");
      const toggle = await screen.findByTestId("local-notifications");
      await waitFor(() => expect(disabled(toggle)).toBe(false));
      await waitFor(() => expect(backend.calls("notificationPermission").length).toBeGreaterThan(0));
      expect(permission()).toBeNull();
      expect(disabled(screen.getByTestId("mentions-in-muted"))).toBe(false);
      fireEvent.click(toggle);
      await waitFor(() => expect(checked(toggle)).toBe("false"));
      fireEvent.click(toggle);
      await waitFor(() => expect(checked(toggle)).toBe("true"));
      expect(permission()).toBeNull();
    });
  });
});

// #1021: there is nowhere to send usage data, so neither the page nor the question at the start is offered.
describe("diagnostics", () => {
  for (const [name, width] of [
    ["phone", 390],
    ["computer", 1280],
  ] as const) {
    it(`is neither a page nor a question on a ${name}`, async () => {
      window.innerWidth = width;
      const backend = createFakeBackend();
      // A device that never answered: the one White Noise asks.
      backend.setDiagnosticsConsent("acceptanceRequired");
      backend.setAccounts([fakeAccount(fakePeople[0]?.accountIdHex ?? "", fakePeople[0]?.npub ?? "", names[0] ?? "")]);
      render(
        <StrictMode>
          <BackendProvider backend={backend}>
            <SignUpProvider signUp={createSignUp({ service: createFakeIdentityService() })}>
              <App accounts={backendAccounts(backend)} />
            </SignUpProvider>
          </BackendProvider>
        </StrictMode>,
      );
      await screen.findByTestId("shell");
      // Over the chats, where the question was asked.
      await screen.findByTestId("chats");
      await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
      expect(screen.queryByTestId("diagnostics-prompt")).toBeNull();

      fireEvent.click(await screen.findByTestId(width === 390 ? "open-settings" : "rail-profile"));
      expect(screen.queryByTestId("settings-diagnostics")).toBeNull();
      // Nor under More settings, where the advanced pages are (#1001).
      fireEvent.click(await screen.findByTestId("settings-more"));
      await screen.findByTestId("settings-developer");
      expect(screen.queryByTestId("settings-diagnostics")).toBeNull();
      expect(screen.queryByText(/Diagnostics & improvements/i)).toBeNull();

      // Developer tools say what the exporters do, and offer no way to share.
      fireEvent.click(screen.getByTestId("settings-developer"));
      fireEvent.click(await screen.findByTestId("developer-mode"));
      expect(await screen.findByTestId("exporter-summary")).toBeTruthy();
      expect(screen.queryByTestId("share-usage")).toBeNull();

      expect(backend.calls("usageDiagnosticsSettings")).toEqual([]);
      expect(backend.calls("setUsageDiagnosticsConsent")).toEqual([]);
      expect(screen.queryByTestId("diagnostics-prompt")).toBeNull();
    });
  }
});

describe("developer tools", () => {
  it("are each profile's own", async () => {
    await open("developer", { accounts: 2 });
    press("developer-mode");
    expect(checked(screen.getByTestId("developer-mode"))).toBe("true");
    expect(Object.keys(localStorage).filter((key) => key.startsWith("developer.enabled."))).toHaveLength(1);
  });
});

describe("text", () => {
  it("comes from the translation layer", async () => {
    translations.de = { "systemSettings.notifications": "Mitteilungen", "systemSettings.local-notifications": "Lokal" };
    act(() => setLanguage("de"));
    await open("notifications");
    expect(await screen.findByText("Lokal")).toBeTruthy();
    expect(screen.getAllByText("Mitteilungen").length).toBeGreaterThan(0);
  });
});
