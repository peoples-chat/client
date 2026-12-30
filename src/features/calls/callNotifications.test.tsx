// SPDX-License-Identifier: AGPL-3.0-only
// "Notify me about calls" and the notifications of calls (design audit P3; boards 1.8.8, 1.7.2, 2.1.6), over the fake
// back end: the switch on the Notifications page, the words of a call that rings while the computer's window is behind
// others, the app's own ringing when the switch is off on a phone, and the words of a missed call. Which calls are
// missed, when a ringing call is told and how it names the caller, the gates and the phone's call screen are tested in
// Rust (core/crates/calls/src/missed.rs, notify/calls.rs, tests/calls.rs, calls/system_tests.rs,
// notify/presenter_tests.rs). White Noise has no calls.
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "../../app/App";
import type { Commands, NotificationPresentation, NotificationText } from "../../backend/backend";
import { BackendProvider } from "../../backend/context";
import { createFakeBackend, type FakeBackend, fakePeople, fakePhone } from "../../backend/fake";
import { setLanguage, t } from "../../i18n";
import { toasts } from "../../ui";
import { wordNotification } from "../desktop/words";
import { notificationText } from "../notifications/text";
import { SignUpProvider } from "../onboarding/context";
import { createFakeIdentityService } from "../onboarding/fakeService";
import { createSignUp } from "../onboarding/signUp";
import { backendAccounts } from "../settings/account/rules";

const me = fakePeople[0]?.accountIdHex ?? "";
const alice = "a".repeat(64);

function open(overrides: Partial<Commands> = {}, phone: ReturnType<typeof fakePhone> | null = null) {
  const backend = createFakeBackend(overrides, { phone });
  render(
    <BackendProvider backend={backend}>
      <SignUpProvider signUp={createSignUp({ service: createFakeIdentityService() })}>
        <App accounts={backendAccounts(backend)} />
      </SignUpProvider>
    </BackendProvider>,
  );
  return backend;
}

async function openNotifications(backend: FakeBackend) {
  await screen.findByTestId("shell");
  // On a phone the settings are under the chat list's picture, with the profiles (#529).
  fireEvent.click(await screen.findByTestId(window.innerWidth < 700 ? "chat-list-profile" : "rail-profile"));
  if (window.innerWidth < 700) fireEvent.click(await screen.findByTestId("switcher-settings"));
  fireEvent.click(await screen.findByTestId("settings-notifications"));
  await screen.findByTestId("notifications");
  return backend;
}

const checked = (element: HTMLElement) => element.getAttribute("aria-checked");

/** Whether the window has the focus, as the page asks it. */
let focused = true;

beforeEach(() => {
  localStorage.clear();
  setLanguage("en");
  window.innerWidth = 1280;
  focused = true;
  vi.spyOn(document, "hasFocus").mockImplementation(() => focused);
});

afterEach(() => {
  cleanup();
  act(() => toasts.dismiss());
  vi.restoreAllMocks();
  localStorage.clear();
});

describe("Notify me about calls (Notifications, board 1.8.8)", () => {
  it("is under Calls, on until turned off, and kept for the account", async () => {
    const backend = await openNotifications(open());
    const row = await screen.findByTestId("call-notifications");
    await waitFor(() => expect(row.hasAttribute("disabled") || row.getAttribute("aria-disabled") === "true").toBe(false));
    expect(checked(row)).toBe("true");
    expect(screen.getByText(t("calls.notify-setting"))).toBeTruthy();
    expect(screen.getAllByRole("heading").map((heading) => heading.textContent)).toContain(t("calls.title"));

    fireEvent.click(row);
    await waitFor(() => expect(checked(screen.getByTestId("call-notifications"))).toBe("false"));
    expect(backend.calls("setCallNotifications").at(-1)?.[1]).toBe(false);
    const scopeId = String(backend.calls("setCallNotifications").at(-1)?.[0]);
    expect(await backend.commands.callNotifications(scopeId)).toEqual({ status: "ok", data: false });

    // Shown again, the page shows what the back end kept.
    fireEvent.click(screen.getByTestId("settings-appearance"));
    await screen.findByTestId("page-appearance");
    fireEvent.click(await screen.findByTestId("settings-notifications"));
    await waitFor(() => expect(checked(screen.getByTestId("call-notifications"))).toBe("false"));
  });

  it("keeps the choice in force and says so when it can't be saved", async () => {
    await openNotifications(
      open({ setCallNotifications: async () => ({ status: "error", error: { code: "preferencesUnwritable" } }) }),
    );
    const row = await screen.findByTestId("call-notifications");
    await waitFor(() => expect(row.getAttribute("aria-disabled") === "true" || row.hasAttribute("disabled")).toBe(false));
    fireEvent.click(row);
    expect((await screen.findByTestId("call-notifications-error")).textContent).toContain(t("calls.notify-failed"));
    expect(checked(screen.getByTestId("call-notifications"))).toBe("true");
  });

  it("is not offered by a build that cannot make calls", async () => {
    const backend = open();
    backend.calling.setAvailable(false);
    await openNotifications(backend);
    await screen.findByTestId("local-notifications");
    expect(screen.queryByTestId("call-notifications")).toBeNull();
  });
});

// When it is told, and by which name, is the core's (core/crates/domain/src/notify/calls.rs, tests/calls.rs `computer`).
describe("the notice of a call that rings while the window is behind others", () => {
  const ringing = (title: NotificationText, body: NotificationText) => ({ identifier: "call:me:c1", title, body });

  it("has board 1.7.2's words for what the core chose", () => {
    const alice = { key: "person", name: { kind: "name", text: "Alice" } } as const;
    expect(wordNotification(ringing(alice, { key: "appVoiceCall" }), t)).toEqual({
      identifier: "call:me:c1",
      title: "Alice",
      body: "peoples.chat voice call",
    });
    const someone = { key: "person", name: { kind: "someone" } } as const;
    expect(wordNotification(ringing(someone, { key: "appVideoCall" }), t)).toMatchObject({
      title: "Someone",
      body: "peoples.chat video call",
    });
    expect(wordNotification(ringing({ key: "appName" }, { key: "incomingCall" }), t)).toMatchObject({
      title: "peoples.chat",
      body: "Incoming call",
    });
    setLanguage("da");
    expect(wordNotification(ringing({ key: "appName" }, { key: "incomingCall" }), t).body).toBe(t("calls.incoming-call"));
  });

  it("is shown as the core gives it, and the page asks the system for none of its own", async () => {
    const backend = open();
    await screen.findByTestId("shell");
    await waitFor(() => expect(backend.calls("openCallChanges").length).toBeGreaterThan(0));
    // A call rings behind the window: the page rings it, and decides nothing about the system's notification.
    focused = false;
    act(() => void window.dispatchEvent(new Event("blur")));
    act(() => void backend.calling.ring());
    await screen.findByTestId("call-incoming");
    await act(async () => {});
    expect(backend.calls("showDesktopNotification")).toHaveLength(0);

    act(() => backend.emit("desktopNotificationDue", ringing({ key: "appName" }, { key: "incomingCall" })));
    await waitFor(() => expect(backend.calls("showDesktopNotification")).toHaveLength(1));
    expect(backend.calls("showDesktopNotification")[0]).toEqual([
      { identifier: "call:me:c1", title: "peoples.chat", body: "Incoming call" },
    ]);
  });

  it("rings in the app also when the account turned Notify me about calls off", async () => {
    const backend = open();
    await screen.findByTestId("shell");
    await waitFor(() => expect(backend.calls("openCallChanges").length).toBeGreaterThan(0));
    const scopeId = String(backend.calls("openCallChanges").at(-1)?.[0]);
    await backend.commands.setCallNotifications(scopeId, false);
    focused = false;
    act(() => void backend.calling.ring());
    const screenOf = await screen.findByTestId("call-incoming");
    expect(screenOf.getAttribute("data-tone")).toBe("ringtone");
  });

  it("is never shown on a phone, whose system rings the call", async () => {
    const backend = open({}, fakePhone());
    await screen.findByTestId("shell");
    await waitFor(() => expect(backend.calls("openCallChanges").length).toBeGreaterThan(0));
    focused = false;
    act(() => void backend.calling.ring());
    const ringing = await screen.findByTestId("call-incoming");
    await act(async () => {});
    expect(ringing.getAttribute("data-tone")).toBeNull();
    expect(backend.calls("showDesktopNotification")).toHaveLength(0);
  });
});

describe("on a phone with Notify me about calls off", () => {
  it("the system does not ring the call, so the app plays its own ringtone", async () => {
    const backend = open({}, fakePhone());
    await screen.findByTestId("shell");
    await waitFor(() => expect(backend.calls("openCallChanges").length).toBeGreaterThan(0));
    const scopeId = String(backend.calls("openCallChanges").at(-1)?.[0]);
    await backend.commands.setCallNotifications(scopeId, false);
    act(() => void backend.calling.ring());
    const ringing = await screen.findByTestId("call-incoming");
    await waitFor(() => expect(ringing.getAttribute("data-tone")).toBe("ringtone"));
  });
});

describe("the words of a missed call (Missed call from {name})", () => {
  const missed = (changes: Partial<NotificationPresentation> = {}): NotificationPresentation => ({
    identifier: "call:me:c1",
    threadIdentifier: "me:g1",
    title: { key: "missedCallFrom", name: { kind: "name", text: "Alice" } },
    body: { key: "voiceCall" },
    route: { accountRef: "me", groupIdHex: "g1", notificationKey: "call:me:c1", messageIdHex: null },
    timestamp: 1,
    isMention: false,
    accountIdHex: me,
    category: null,
    senderName: { kind: "name", text: "Alice" },
    senderAccountIdHex: alice,
    senderPictureUrl: null,
    isGroupConversation: false,
    ...changes,
  });

  // The caller is named by the core, by the account's nickname for them first (core/crates/domain/src/calls/notice.rs).
  it("are the language's, with the name the core chose for the caller", () => {
    expect(wordNotification(missed(), t)).toEqual({ identifier: "call:me:c1", title: "Missed call from Alice", body: "Voice call" });
    const named = missed({ title: { key: "missedCallFrom", name: { kind: "name", text: "Mum" } } });
    expect(wordNotification(named, t).title).toBe("Missed call from Mum");
    expect(notificationText({ key: "videoCall" }, t)).toBe("Video call");
    expect(notificationText({ key: "missedCall" }, t)).toBe("Missed call");
    expect(notificationText({ key: "missedCallFrom", name: { kind: "someone" } }, t)).toBe("Missed call from Someone");
  });

  it("are Danish in Danish", () => {
    setLanguage("da");
    expect(wordNotification(missed({ body: { key: "videoCall" } }), t)).toMatchObject({
      title: "Ubesvaret opkald fra Alice",
      body: "Videoopkald",
    });
    expect(t("calls.notify-setting")).toBe("Giv mig besked om opkald");
  });
});
