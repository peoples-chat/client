// SPDX-License-Identifier: AGPL-3.0-only
// The page's side of the phone's notifications: a tap opens its chat, the back end hears which chat is on screen, and
// what went wrong is told. As whitenoise-ios/whitenoise-iosTests/NotificationActionRoutingTests.swift and
// AppNotificationsRefreshTests.swift (routes that wait for a ready app) have it.
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { App } from "../../app/App";
import type { NotificationRoute } from "../../backend/backend";
import { BackendProvider } from "../../backend/context";
import { createFakeBackend, fakePeople, fakePhone } from "../../backend/fake";
import { seedChats } from "../../backend/fake/chats";
import { toasts } from "../../ui";
import { enabledKey } from "../lock/appLock";
import { SignUpProvider } from "../onboarding/context";
import { createFakeIdentityService } from "../onboarding/fakeService";
import { createSignUp } from "../onboarding/signUp";
import { backendAccounts } from "../settings/account/rules";

const id = (index: number) => fakePeople[index]?.accountIdHex ?? "";
const chatOf = (accountIdHex: string) => seedChats(accountIdHex)[0]?.row.groupIdHex ?? "";
const route = (accountRef: string, groupIdHex = chatOf(accountRef)): NotificationRoute => ({
  accountRef,
  groupIdHex,
  notificationKey: `foreground-chat:${accountRef.length}:${accountRef}:${groupIdHex}`,
  messageIdHex: null,
});

function open(phone: ReturnType<typeof fakePhone> | null) {
  const backend = createFakeBackend({}, { phone });
  render(
    <BackendProvider backend={backend}>
      <SignUpProvider signUp={createSignUp({ service: createFakeIdentityService() })}>
        <App accounts={backendAccounts(backend)} />
      </SignUpProvider>
    </BackendProvider>,
  );
  return backend;
}

const openChat = () => document.querySelector('[aria-current="true"]');
const activeAccount = () => localStorage.getItem("marmot.activeAccountRef");

beforeEach(() => {
  localStorage.clear();
  window.innerWidth = 1280;
});

afterEach(() => {
  cleanup();
  act(() => toasts.dismiss());
  localStorage.clear();
});

describe("a tapped notification", () => {
  it("that started the app opens its chat once the app is ready", async () => {
    const phone = fakePhone({ notificationRoutes: [route(id(0))] });
    open(phone);
    await screen.findByTestId("shell");
    await waitFor(() => expect(openChat()).toBeTruthy());
    expect(phone.notificationRoutes).toEqual([]);
  });

  it("is heard of while the app runs, and opens the chat in its account", async () => {
    const phone = fakePhone();
    const backend = open(phone);
    await screen.findByTestId("shell");
    expect(openChat()).toBeNull();
    phone.notificationRoutes = [route(id(2))];
    act(() => backend.emit("notificationOpened", {}));
    await waitFor(() => expect(activeAccount()).toBe(id(2)));
    await waitFor(() => expect(openChat()).toBeTruthy());
  });

  it("of several waiting leaves the newest open", async () => {
    const phone = fakePhone({ notificationRoutes: [route(id(2)), route(id(0))] });
    open(phone);
    await screen.findByTestId("shell");
    await waitFor(() => expect(openChat()).toBeTruthy());
    expect(activeAccount()).toBe(id(0));
  });

  it("of an account that is not on this device opens nothing", async () => {
    const phone = fakePhone({ notificationRoutes: [route("someone-else", "ab".repeat(16))] });
    open(phone);
    await screen.findByTestId("shell");
    await act(async () => {});
    expect(openChat()).toBeNull();
    expect(activeAccount()).not.toBe("someone-else");
  });

  it("waits while the app is locked", async () => {
    localStorage.setItem(enabledKey, "true");
    const phone = fakePhone({ owner: "cancels", notificationRoutes: [route(id(0))] });
    open(phone);
    expect(await screen.findByTestId("lock-screen")).toBeTruthy();
    await act(async () => {});
    expect(phone.notificationRoutes).toEqual([]);
    expect(openChat()).toBeNull();
  });

  it("is nothing on a computer", async () => {
    open(null);
    await screen.findByTestId("shell");
    await act(async () => {});
    expect(openChat()).toBeNull();
  });
});

describe("the chat on screen", () => {
  it("is told to the back end, and the app's absence too", async () => {
    const phone = fakePhone({ notificationRoutes: [route(id(0))] });
    open(phone);
    await waitFor(() =>
      expect(phone.notificationFocus).toEqual({ appActive: true, accountRef: id(0), groupIdHex: chatOf(id(0)) }),
    );
    const visibility = Object.getOwnPropertyDescriptor(Document.prototype, "visibilityState");
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "hidden" });
    act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await waitFor(() => expect(phone.notificationFocus?.appActive).toBe(false));
    Reflect.deleteProperty(document, "visibilityState");
    if (visibility) Object.defineProperty(Document.prototype, "visibilityState", visibility);
    act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await waitFor(() => expect(phone.notificationFocus?.appActive).toBe(true));
  });

  it("is none before a chat is opened", async () => {
    const phone = fakePhone();
    open(phone);
    await screen.findByTestId("shell");
    await waitFor(() => expect(phone.notificationFocus).toEqual({ appActive: true, accountRef: null, groupIdHex: null }));
  });
});

describe("a problem with notifications", () => {
  it.each([
    ["unavailable", "Notifications unavailable", "We'll keep trying in the background."],
    ["failed", "Notification failed", "We'll keep trying in the background."],
    // A notification's action that failed while the app was in front (AppState+NotificationActions.swift).
    ["replyNotSent", "Reply not sent", "Open the chat to try again."],
    ["markReadFailed", "Couldn't mark as read", "Open the chat to try again."],
    ["replyTooLong", "Message too long", "Shorten your message, then send again."],
  ] as const)("%s is told in a toast, with White Noise's words", async (kind, title, message) => {
    const backend = open(fakePhone());
    await screen.findByTestId("shell");
    act(() => backend.emit("notificationProblem", { kind }));
    expect(toasts.active()?.title).toBe(title);
    expect(toasts.active()?.message).toBe(message);
  });
});
