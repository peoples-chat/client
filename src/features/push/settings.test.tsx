// SPDX-License-Identifier: AGPL-3.0-only
// The notification settings in a build with push (#1089): Native Push on an iPhone (whitenoise-ios
// NotificationSettingsView.swift), Delivery on Android (whitenoise-android NotificationsScreen.kt), and nothing of either
// in a build without push.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { StrictMode } from "react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { App } from "../../app/App";
import { BackendProvider } from "../../backend/context";
import { createFakeBackend, type FakeBackend, fakeAccount, fakePeople, fakePhone, fakePush } from "../../backend/fake";
import type { FakePhone } from "../../backend/fake/areas/phone";
import { toasts } from "../../ui";
import { backendAccounts } from "../settings/account/rules";
import { setDeveloperMode } from "../settings/system/rules";

const [me, other] = fakePeople;
if (!me || !other) throw new Error("the fake knows too few people");

async function open(
  phone: FakePhone,
  { accounts = 1, prepare }: { accounts?: number; prepare?: (backend: FakeBackend) => Promise<unknown> } = {},
) {
  const backend = createFakeBackend({}, { phone });
  backend.setAccounts(
    [fakeAccount(me!.accountIdHex, me!.npub, "Emil Dahl"), fakeAccount(other!.accountIdHex, other!.npub, "Ana Berg")].slice(
      0,
      accounts,
    ),
  );
  await prepare?.(backend);
  render(
    <StrictMode>
      <BackendProvider backend={backend}>
        <App accounts={backendAccounts(backend)} />
      </BackendProvider>
    </StrictMode>,
  );
  fireEvent.click(await screen.findByTestId("rail-profile"));
  fireEvent.click(await screen.findByTestId("settings-more"));
  fireEvent.click(await screen.findByTestId("settings-notifications"));
  await screen.findByTestId("local-notifications");
  return backend;
}

const iphone = (push = fakePush(), changes: Partial<FakePhone> = {}) =>
  fakePhone({ system: "ios", notificationPermission: "granted", push, ...changes });
const android = (push = fakePush(), changes: Partial<FakePhone> = {}) =>
  fakePhone({ system: "android", biometry: "none", notificationPermission: "granted", push, ...changes });
const checked = (testId: string) => screen.getByTestId(testId).getAttribute("aria-checked");
const disabled = (testId: string) => (screen.getByTestId(testId) as HTMLButtonElement).disabled;
const ready = (testId: string) => waitFor(() => expect(disabled(testId)).toBe(false));

beforeEach(() => {
  localStorage.clear();
  window.innerWidth = 1280;
});

afterEach(() => {
  cleanup();
  act(() => toasts.dismiss());
});

describe("a build without push", () => {
  it.each(["ios", "android"] as const)("offers no push on %s, and asks nothing about it", async (system) => {
    const backend = await open(fakePhone({ system, notificationPermission: "granted" }));
    await waitFor(() => expect(backend.calls("pushStatus").length).toBeGreaterThan(0));
    expect(screen.queryByTestId("native-push")).toBeNull();
    expect(screen.queryByTestId("notification-delivery")).toBeNull();
    expect(screen.queryByTestId("push-developer")).toBeNull();
    // Android keeps its background connection's switch.
    if (system === "android") expect(await screen.findByTestId("keep-connected")).toBeTruthy();
    expect(backend.calls("pushRegistration")).toEqual([]);
    expect(backend.calls("requestPushToken")).toEqual([]);
  });

  it("offers none on a computer either", async () => {
    const backend = createFakeBackend();
    backend.setAccounts([fakeAccount(me.accountIdHex, me.npub, "Emil Dahl")]);
    render(
      <BackendProvider backend={backend}>
        <App accounts={backendAccounts(backend)} />
      </BackendProvider>,
    );
    fireEvent.click(await screen.findByTestId("rail-profile"));
    fireEvent.click(await screen.findByTestId("settings-more"));
    fireEvent.click(await screen.findByTestId("settings-notifications"));
    await waitFor(() => expect(backend.calls("pushStatus").length).toBeGreaterThan(0));
    expect(screen.queryByTestId("native-push")).toBeNull();
  });
});

describe("Native Push on an iPhone", () => {
  it("is the profile's switch under its notifications, in White Noise's words, off at first", async () => {
    await open(iphone());
    const row = await screen.findByTestId("native-push");
    expect(screen.getByText("Native Push")).toBeTruthy();
    expect(screen.getByText("Helps notifications arrive when peoples.chat is closed.")).toBeTruthy();
    expect(checked("native-push")).toBe("false");
    const order = [...screen.getByTestId("notifications").querySelectorAll("[data-testid=local-notifications], [data-testid=native-push]")];
    expect(order.map((element) => element.getAttribute("data-testid"))).toEqual(["local-notifications", "native-push"]);
    expect(row).toBeTruthy();
    expect(screen.queryByTestId("native-push-incomplete")).toBeNull();
    expect(screen.queryByTestId("notification-delivery")).toBeNull();
  });

  it("turns on with a token and a registration, and off again", async () => {
    const backend = await open(iphone());
    await ready("native-push");
    fireEvent.click(screen.getByTestId("native-push"));
    await waitFor(() => expect(checked("native-push")).toBe("true"));
    expect(backend.calls("setNativePushEnabled")).toEqual([[me.accountIdHex, true]]);
    expect(screen.queryByTestId("native-push-incomplete")).toBeNull();

    await ready("native-push");
    fireEvent.click(screen.getByTestId("native-push"));
    await waitFor(() => expect(checked("native-push")).toBe("false"));
    const registration = await backend.commands.pushRegistration(me.accountIdHex);
    expect(registration).toEqual({ status: "ok", data: null });
  });

  it("says setup is incomplete while no token came, and Try Again asks for one, then registers", async () => {
    const push = fakePush({ token: "never" });
    const backend = await open(iphone(push));
    await ready("native-push");
    fireEvent.click(screen.getByTestId("native-push"));
    await waitFor(() => expect(checked("native-push")).toBe("true"));
    const incomplete = await screen.findByTestId("native-push-incomplete");
    expect(incomplete.textContent).toContain("Native Push setup is incomplete.");
    expect(within(incomplete).getByTestId("native-push-try-again").textContent).toBe("Try Again");

    // No token yet: Try Again asks the system for one.
    push.token = "gives";
    await ready("native-push-try-again");
    fireEvent.click(screen.getByTestId("native-push-try-again"));
    await waitFor(() => expect(backend.calls("requestPushToken")).toHaveLength(1));
    // A token, still no registration: Try Again registers the profile.
    await ready("native-push-try-again");
    fireEvent.click(screen.getByTestId("native-push-try-again"));
    await waitFor(() => expect(screen.queryByTestId("native-push-incomplete")).toBeNull());
    expect(backend.calls("syncPushRegistration")).toEqual([[me.accountIdHex]]);
  });

  it("says nothing about setup until the registration is read", async () => {
    let release = () => {};
    let reached: Promise<void> = Promise.resolve();
    await open(iphone(), {
      prepare: async (backend) => {
        // On and registered, from before.
        await backend.commands.setNativePushEnabled(me.accountIdHex, true);
        const gate = backend.hold("pushRegistration");
        release = () => gate.release();
        reached = gate.reached;
      },
    });
    await reached;
    await waitFor(() => expect(checked("native-push")).toBe("true"));
    expect(screen.queryByTestId("native-push-incomplete")).toBeNull();
    await act(async () => release());
    await waitFor(() => expect(screen.getByTestId("native-push").getAttribute("aria-checked")).toBe("true"));
    expect(screen.queryByTestId("native-push-incomplete")).toBeNull();
  });

  it("says why Try Again failed, under it", async () => {
    const phone = iphone(fakePush({ token: "never" }));
    await open(phone);
    await ready("native-push");
    fireEvent.click(screen.getByTestId("native-push"));
    await ready("native-push-try-again");
    // The user took notifications back in the system's settings meanwhile.
    phone.notificationPermission = "denied";
    fireEvent.click(screen.getByTestId("native-push-try-again"));
    expect((await screen.findByTestId("push-error-setup")).textContent).toBe("Notifications are disabled in system settings.");
    expect(screen.getByTestId("native-push-incomplete")).toBeTruthy();
  });

  it("says when the system refused notifications, and stays off", async () => {
    await open(iphone(fakePush(), { notificationPermission: "notDetermined", notificationAnswer: "denied" }));
    await ready("native-push");
    fireEvent.click(screen.getByTestId("native-push"));
    expect((await screen.findByTestId("push-error-nativePush")).textContent).toBe(
      "Notifications are disabled in system settings.",
    );
    expect(checked("native-push")).toBe("false");
  });

  it("has developer rows only with developer tools on: the token, the server, the fingerprint and their actions", async () => {
    await open(iphone(fakePush({ token: "never" })));
    await screen.findByTestId("native-push");
    expect(screen.queryByTestId("push-developer")).toBeNull();
    cleanup();

    setDeveloperMode(me.accountIdHex, true);
    const push = fakePush({ token: "never" });
    const backend = await open(iphone(push));
    const rows = await screen.findByTestId("push-developer");
    expect(within(rows).getByText("Developer")).toBeTruthy();
    expect(screen.getByTestId("push-token-state").textContent).toBe("APNS tokenNot received");
    expect(screen.getByTestId("push-server-state").textContent).toBe("Push serverConfigured");
    expect(screen.queryByTestId("push-token-fingerprint")).toBeNull();
    expect(screen.getByTestId("push-request-token").textContent).toBe("Request APNS Token");
    expect(screen.queryByTestId("push-refresh-token")).toBeNull();

    push.token = "gives";
    await ready("push-request-token");
    fireEvent.click(screen.getByTestId("push-request-token"));
    await waitFor(() => expect(screen.getByTestId("push-token-state").textContent).toBe("APNS tokenReceived"));
    expect(backend.calls("requestPushToken")).toHaveLength(1);
    expect(screen.getByTestId("push-refresh-token").textContent).toBe("Refresh APNS Token");
    // Sync needs Native Push on.
    expect(disabled("push-sync-registration")).toBe(true);

    await ready("native-push");
    fireEvent.click(screen.getByTestId("native-push"));
    await waitFor(() => expect(screen.getByTestId("push-token-fingerprint").textContent).toContain("apns:"));
    await ready("push-sync-registration");
    fireEvent.click(screen.getByTestId("push-sync-registration"));
    await waitFor(() => expect(backend.calls("syncPushRegistration")).toHaveLength(1));
    await ready("push-refresh-token");
    fireEvent.click(screen.getByTestId("push-refresh-token"));
    await waitFor(() => expect(backend.calls("refreshPushToken")).toHaveLength(1));
    expect(screen.queryByTestId("push-error-developerSetup")).toBeNull();
  });

  it("tells a refresh whose token failed under the developer rows", async () => {
    setDeveloperMode(me.accountIdHex, true);
    const push = fakePush();
    await open(iphone(push));
    await ready("push-request-token");
    fireEvent.click(screen.getByTestId("push-request-token"));
    await ready("push-refresh-token");
    push.token = "fails";
    fireEvent.click(screen.getByTestId("push-refresh-token"));
    expect((await screen.findByTestId("push-error-developerSetup")).textContent).toBe("APNS registration failed.");
    await waitFor(() => expect(screen.getByTestId("push-token-state").textContent).toBe("APNS tokenNot received"));
    expect(screen.getByTestId("push-request-token")).toBeTruthy();
  });
});

describe("Delivery on Android", () => {
  const choices = () => within(screen.getByTestId("delivery-choices")).getAllByRole("radio");
  const choice = (name: RegExp) => within(screen.getByTestId("delivery-choices")).getByRole("radio", { name });

  it("offers Push and Local in White Noise's words, in place of the background switch, Local at first", async () => {
    await open(android());
    const delivery = await screen.findByTestId("notification-delivery");
    expect(within(delivery).getByText("Delivery")).toBeTruthy();
    await waitFor(() => expect(delivery.getAttribute("data-mode")).toBe("local"));
    expect(choices().map((radio) => radio.textContent)).toEqual([
      "Push notificationsUses Google servers (Firebase Cloud Messaging) to briefly wake peoples.chat, which then checks securely for messages.",
      "Local notificationsKeeps a persistent connection while notifications are on.",
    ]);
    expect(choice(/Local notifications/).getAttribute("aria-checked")).toBe("true");
    expect(screen.queryByTestId("keep-connected")).toBeNull();
    expect(screen.queryByTestId("native-push")).toBeNull();
  });

  it("switches to Push for every profile, the connection stopping only after, and back to Local", async () => {
    const backend = await open(android(), { accounts: 2 });
    await backend.commands.setLocalNotificationsEnabled(other.accountIdHex, false);
    const delivery = await screen.findByTestId("notification-delivery");
    await waitFor(() => expect(choice(/Push notifications/).hasAttribute("disabled")).toBe(false));
    const order: string[] = [];
    const native = backend.commands.setNativePushEnabled;
    backend.commands.setNativePushEnabled = (account, enabled) => {
      order.push(`native ${account === me.accountIdHex ? "me" : "other"} ${enabled}`);
      return native(account, enabled);
    };
    const connection = backend.commands.setBackgroundConnectionEnabled;
    backend.commands.setBackgroundConnectionEnabled = (account, enabled) => {
      order.push(`connection ${enabled}`);
      return connection(account, enabled);
    };

    fireEvent.click(choice(/Push notifications/));
    await waitFor(() => expect(delivery.getAttribute("data-mode")).toBe("fcm"));
    // The other profile's notifications are off: it needs no push.
    expect(order).toEqual(["native me true", "connection false"]);

    order.length = 0;
    await waitFor(() => expect(choice(/Local notifications/).hasAttribute("disabled")).toBe(false));
    fireEvent.click(choice(/Local notifications/));
    await waitFor(() => expect(delivery.getAttribute("data-mode")).toBe("local"));
    expect(order).toEqual(["connection true", "native me false", "native other false"]);
  });

  it("stays on Local when no token comes, and the connection stays on", async () => {
    const backend = await open(android(fakePush({ token: "fails" })));
    const delivery = await screen.findByTestId("notification-delivery");
    await waitFor(() => expect(choice(/Push notifications/).hasAttribute("disabled")).toBe(false));
    fireEvent.click(choice(/Push notifications/));
    await waitFor(() => expect(backend.calls("setNativePushEnabled").length).toBeGreaterThan(0));
    await waitFor(() => expect(choice(/Push notifications/).hasAttribute("disabled")).toBe(false));
    expect(delivery.getAttribute("data-mode")).toBe("local");
    expect(backend.calls("setBackgroundConnectionEnabled")).toEqual([]);
    const connection = await backend.commands.backgroundConnection();
    expect(connection.status === "ok" && connection.data.enabled).toBe(true);
  });

  it("hides Push without Google Play services, and says why", async () => {
    await open(android(fakePush({ playServices: false })));
    await screen.findByTestId("notification-delivery");
    await waitFor(() => expect(choices()).toHaveLength(1));
    expect(choices()[0]?.textContent).toContain("Local notifications");
    expect(screen.getByTestId("delivery-push-unusable").textContent).toBe("Requires compatible Google Play services.");
  });

  it("hides Push when Firebase did not start, and says why", async () => {
    await open(android(fakePush({ firebase: false })));
    await screen.findByTestId("notification-delivery");
    await waitFor(() => expect(choices()).toHaveLength(1));
    expect(screen.getByTestId("delivery-push-unusable").textContent).toBe(
      "Unavailable: Firebase isn’t configured or failed to start.",
    );
  });

  it("cannot be changed until Android allows notifications", async () => {
    await open(android(fakePush(), { notificationPermission: "denied" }));
    await screen.findByTestId("notification-delivery");
    await waitFor(() => expect(choices()).toHaveLength(2));
    for (const radio of choices()) expect(radio.hasAttribute("disabled")).toBe(true);
  });
});
