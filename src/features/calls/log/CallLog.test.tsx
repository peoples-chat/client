// SPDX-License-Identifier: AGPL-3.0-only
// The Calls section over the fake back end (boards 1.7.1 and 2.1.6): the rows and what they say, All and Missed, calling
// back, the log following new calls, the pane on a computer and the page on a phone, and New call.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { App } from "../../../app/App";
import { appScreens } from "../../../app/screens";
import type { Account } from "../../../app/session";
import type { CallLogEntry, Commands } from "../../../backend/backend";
import { BackendProvider } from "../../../backend/context";
import { createFakeBackend, type FakeBackend, fakePeople } from "../../../backend/fake";
import { toasts } from "../../../ui";
import { setDefaultTimerSeconds } from "../../chats/preferences";
import { callsEnabled, setCallsEnabled } from "../enabled";

const [alice, ana] = fakePeople;
if (!alice || !ana) throw new Error("the fake knows nobody");
const account: Account = { accountRef: alice.accountIdHex, accountIdHex: alice.accountIdHex, displayName: "Alice", signedOut: false };
/** The fake's first chat is the group "Weekend trip", its second the direct chat with Ana. */
const GROUP = (1).toString(16).padStart(32, "0");
const DIRECT = (2).toString(16).padStart(32, "0");
const HOUR = 3_600_000;

const entry = (callId: string, agoMs: number, change: Partial<CallLogEntry> = {}): CallLogEntry => ({
  callId,
  groupIdHex: DIRECT,
  direction: "outgoing",
  video: false,
  outcome: "answered",
  startedAtMs: Date.now() - agoMs,
  durationSecs: 12 * 60,
  peerAccountIdHex: ana.accountIdHex,
  ...change,
});

function log() {
  return [
    entry("out", 1 * HOUR),
    entry("missed", 2 * HOUR, { direction: "incoming", outcome: "missed", durationSecs: null }),
    entry("video-in", 3 * HOUR, { direction: "incoming", video: true, durationSecs: 41 * 60 }),
    entry("group", 4 * HOUR, { groupIdHex: GROUP, direction: "incoming", peerAccountIdHex: null }),
  ];
}

async function show(width: number, entries: CallLogEntry[] = log(), overrides: Partial<Commands> = {}): Promise<FakeBackend> {
  window.innerWidth = width;
  const backend = createFakeBackend(overrides);
  backend.calling.log(entries);
  render(
    <BackendProvider backend={backend}>
      <App screens={appScreens} accounts={{ load: async () => [account] }} />
    </BackendProvider>,
  );
  await screen.findByTestId("shell");
  fireEvent.click(screen.getByTestId(width < 700 ? "tab-calls" : "rail-calls"));
  return backend;
}

const rows = () => screen.queryAllByTestId(/^call-log-row-/).map((row) => row.getAttribute("data-testid")?.slice(13));

beforeEach(() => {
  localStorage.clear();
  // Calls are off on a device until turned on in Developer tools (#508); "while calls are off" below has them off.
  setCallsEnabled(true);
});

afterEach(() => {
  cleanup();
  act(() => toasts.dismiss());
});

describe("while calls are off on this device (#508)", () => {
  beforeEach(() => setCallsEnabled(false));

  it("are off until turned on", () => {
    expect(callsEnabled()).toBe(false);
    setCallsEnabled(true);
    expect(callsEnabled()).toBe(true);
    setCallsEnabled(false);
    expect(callsEnabled()).toBe(false);
  });

  it("the section says so in place of the log, without New call, on a phone and a computer", async () => {
    for (const width of [390, 1280]) {
      await show(width);
      const off = await screen.findByTestId("calls-off");
      expect(within(off).getByRole("heading").textContent).toBe("Calls are off for now");
      expect(off.textContent).toContain("Calls are still being tested. You can turn them on in Developer tools.");
      expect(screen.queryByTestId("call-log")).toBeNull();
      expect(screen.queryByTestId("new-call")).toBeNull();
      // A computer's pane does not show the newest call either.
      expect(screen.queryByTestId("call-details")).toBeNull();
      cleanup();
    }
  });

  it("its button opens Developer tools, where turning calls on brings back the log and New call", async () => {
    await show(1280);
    fireEvent.click(await screen.findByTestId("calls-off-open-developer"));
    const toggle = await screen.findByTestId("calls-experimental");
    expect(toggle.getAttribute("aria-checked")).toBe("false");
    fireEvent.click(toggle);
    await waitFor(() => expect(toggle.getAttribute("aria-checked")).toBe("true"));
    expect(callsEnabled()).toBe(true);
    fireEvent.click(screen.getByTestId("rail-calls"));
    await waitFor(() => expect(rows()).toEqual(["out", "missed", "video-in", "group"]));
    expect(screen.queryByTestId("calls-off")).toBeNull();
    expect(await screen.findByTestId("new-call")).toBeTruthy();
    expect(screen.getByTestId("call-back-out")).toBeTruthy();
  });

  it("an incoming call still rings and can be answered", async () => {
    const backend = await show(390);
    await screen.findByTestId("calls-off");
    await waitFor(() => expect(backend.calls("openCallChanges").length).toBeGreaterThan(0));
    let callId: string | null = null;
    act(() => void (callId = backend.calling.ring()));
    expect(callId).not.toBeNull();
    await screen.findByTestId("call-incoming");
    fireEvent.click(await screen.findByTestId("call-accept"));
    await waitFor(() => expect(backend.calls("acceptCall")).toHaveLength(1));
  });
});

describe("the call log (1.7.1)", () => {
  it("has a row per call, newest first, with who, which way, when and a call-back button", async () => {
    await show(390);
    await waitFor(() => expect(rows()).toEqual(["out", "missed", "video-in", "group"]));
    const row = (id: string) => within(screen.getByTestId(`call-log-row-${id}`));
    // The names come with the chats' rows.
    await waitFor(() => expect(row("out").getByTestId("call-log-name").textContent).toBe("Ana"));
    expect(row("out").getByTestId("call-log-kind").textContent).toBe("Outgoing");
    expect(row("missed").getByTestId("call-log-kind").textContent).toBe("Missed");
    expect(screen.getByTestId("call-log-row-missed").getAttribute("data-outcome")).toBe("missed");
    expect(row("video-in").getByTestId("call-log-kind").textContent).toBe("Incoming");
    expect(row("group").getByTestId("call-log-name").textContent).toBe("Weekend trip");
    expect(row("group").getByTestId("call-log-kind").textContent).toBe("Incoming group call");
    // Calls back in kind: a voice call with the handset, a video call with the camera; a group too, since the mesh (#1013).
    // They follow the back end's answer that the build can call, which can come after the rows (#534).
    expect((await screen.findByTestId("call-back-out")).getAttribute("aria-label")).toBe("Call Ana");
    expect(screen.getByTestId("call-back-video-in").getAttribute("aria-label")).toBe("Call Ana");
    expect(screen.getByTestId("call-back-group").getAttribute("aria-label")).toBe("Call Weekend trip");
    expect(screen.getByRole("button", { name: "New call" })).toBeTruthy();
  });

  it("shows only the missed calls under Missed, and all again under All", async () => {
    await show(390);
    await waitFor(() => expect(rows()).toHaveLength(4));
    expect(screen.getByTestId("call-log-all").getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(screen.getByTestId("call-log-missed"));
    expect(screen.getByTestId("call-log-missed").getAttribute("aria-pressed")).toBe("true");
    await waitFor(() => expect(rows()).toEqual(["missed"]));
    fireEvent.click(screen.getByTestId("call-log-all"));
    await waitFor(() => expect(rows()).toHaveLength(4));
  });

  it("says when there are no calls, and when none was missed", async () => {
    await show(390, [entry("out", HOUR)]);
    await waitFor(() => expect(rows()).toEqual(["out"]));
    fireEvent.click(screen.getByTestId("call-log-missed"));
    expect(await screen.findByText("No missed calls")).toBeTruthy();
    cleanup();
    await show(390, []);
    expect(await screen.findByText("No calls yet")).toBeTruthy();
  });

  it("calls back in the call's chat, voice or video as it was", async () => {
    const backend = await show(390);
    fireEvent.click(await screen.findByTestId("call-back-video-in"));
    await waitFor(() => expect(backend.calls("startCall")).toHaveLength(1));
    expect(backend.calls("startCall")[0]?.slice(1)).toEqual([DIRECT, true]);
    // The call screen follows the call, as it follows one that rings here.
    expect(await screen.findByTestId("call-voice")).toBeTruthy();
  });

  it("says why a call back was refused", async () => {
    const backend = await show(390);
    backend.fail("startCall", { code: "Call", problem: "busy" });
    fireEvent.click(await screen.findByTestId("call-back-out"));
    expect(await screen.findByText("You’re already in a call.")).toBeTruthy();
  });

  it("offers a call only where the chat itself would (#997): none in a build without calls, none with someone blocked", async () => {
    window.innerWidth = 1280;
    const without = createFakeBackend();
    without.calling.setAvailable(false);
    without.calling.log(log());
    render(
      <BackendProvider backend={without}>
        <App screens={appScreens} accounts={{ load: async () => [account] }} />
      </BackendProvider>,
    );
    fireEvent.click(await screen.findByTestId("rail-calls"));
    await waitFor(() => expect(rows()).toHaveLength(4));
    expect(await screen.findByTestId("call-details-message")).toBeTruthy();
    expect(screen.queryAllByTestId(/^call-back-/)).toEqual([]);
    expect(screen.queryByTestId("new-call")).toBeNull();
    expect(screen.queryByTestId("call-details-voice")).toBeNull();
    expect(screen.queryByTestId("call-details-video")).toBeNull();
    cleanup();

    const backend = await show(1280);
    expect(await screen.findByTestId("call-back-out")).toBeTruthy();
    expect(await screen.findByTestId("call-details-voice")).toBeTruthy();
    act(() => backend.setBlockedUsers([ana.accountIdHex]));
    // Ana's calls offer none; the group's still does (#1013), as its chat would.
    await waitFor(() =>
      expect(screen.queryAllByTestId(/^call-back-/).map((button) => button.getAttribute("data-testid"))).toEqual([
        "call-back-group",
      ]),
    );
    expect(screen.queryByTestId("call-details-voice")).toBeNull();
    expect(screen.queryByTestId("call-details-video")).toBeNull();
    // New call stays: it picks someone else.
    expect(screen.getByTestId("new-call")).toBeTruthy();
  });

  it("follows the calls: one that rang out here comes in at the top, under Missed too", async () => {
    const backend = await show(390);
    await waitFor(() => expect(rows()).toHaveLength(4));
    fireEvent.click(screen.getByTestId("call-log-missed"));
    await waitFor(() => expect(rows()).toEqual(["missed"]));
    let callId: string | null = null;
    act(() => void (callId = backend.calling.ring()));
    expect(callId).not.toBeNull();
    act(() => backend.calling.hangUp(callId ?? ""));
    await waitFor(() => expect(rows()).toEqual([callId, "missed"]));
  });
});

describe("a call's page and the pane (2.1.6)", () => {
  it("shows the newest call's person beside the list on a computer, with the Recent calls in that chat", async () => {
    await show(1280);
    const details = await screen.findByTestId("call-details");
    expect(details.getAttribute("data-group")).toBe(DIRECT);
    expect(within(details).getByTestId("call-details-name").textContent).toBe("Ana");
    // Voice and Video follow the back end's answer that the build can call, which can come after the pane (#534).
    for (const id of ["call-details-voice", "call-details-video", "call-details-message"])
      expect(await within(details).findByTestId(id)).toBeTruthy();
    const recent = within(details).getByTestId("call-recent");
    await waitFor(() => expect(within(recent).getAllByRole("listitem")).toHaveLength(3));
    expect(within(recent).getByTestId("call-recent-out").textContent).toContain("Outgoing voice call");
    expect(within(recent).getByTestId("call-recent-out").textContent).toContain("12 min");
    expect(within(recent).getByTestId("call-recent-video-in").textContent).toContain("Incoming video call");
    expect(within(recent).getByTestId("call-recent-video-in").textContent).toContain("41 min");
    expect(within(recent).getByTestId("call-recent-missed").textContent).toContain("Missed voice call");
    expect(within(recent).queryByTestId("call-recent-group")).toBeNull();
  });

  it("adds Voice and Video to the pane once the back end says the build can call (#534)", async () => {
    // A slow runner, or a slow back end: the pane and its Message are there before the answer.
    let answer: (available: boolean) => void = () => undefined;
    const later = new Promise<boolean>((resolve) => (answer = resolve));
    await show(1280, log(), { callsAvailable: () => later });
    const details = await screen.findByTestId("call-details");
    expect(within(details).getByTestId("call-details-message")).toBeTruthy();
    expect(within(details).queryByTestId("call-details-voice")).toBeNull();
    await act(async () => answer(true));
    expect(await within(details).findByTestId("call-details-voice")).toBeTruthy();
    expect(within(details).getByTestId("call-details-video")).toBeTruthy();
  });

  it("opens a row's chat in the pane; a group's has Voice, Video and Message, a group call since the mesh (#1013)", async () => {
    const backend = await show(1280);
    fireEvent.click(await screen.findByTestId("call-log-open-group"));
    await waitFor(() => expect(screen.getByTestId("call-details").getAttribute("data-group")).toBe(GROUP));
    expect(screen.getByTestId("call-log-row-group").getAttribute("data-selected")).toBe("true");
    expect(screen.getByTestId("call-details-message")).toBeTruthy();
    fireEvent.click(await screen.findByTestId("call-details-video"));
    await waitFor(() => expect(backend.calls("startCall")[0]?.slice(1)).toEqual([GROUP, true]));
  });

  it("places a voice or a video call, and Message opens the chat", async () => {
    const backend = await show(1280);
    fireEvent.click(await screen.findByTestId("call-details-video"));
    await waitFor(() => expect(backend.calls("startCall")[0]?.slice(1)).toEqual([DIRECT, true]));
    fireEvent.click(screen.getByTestId("call-details-voice"));
    // One call at a time: the second is refused, and says so.
    expect(await screen.findByText("You’re already in a call.")).toBeTruthy();
    fireEvent.click(screen.getByTestId("call-details-message"));
    await waitFor(() => expect(screen.getByTestId("shell").getAttribute("data-section")).toBe("chats"));
  });

  it("is a page of its own on a phone, with back", async () => {
    await show(390);
    fireEvent.click(await screen.findByTestId("call-log-open-out"));
    expect(await screen.findByTestId("call-details")).toBeTruthy();
    expect(screen.getByTestId("list").hidden).toBe(true);
    fireEvent.click(screen.getByTestId("back"));
    await waitFor(() => expect(screen.getByTestId("list").hidden).toBe(false));
    expect(screen.queryByTestId("call-details")).toBeNull();
  });
});

describe("New call", () => {
  it("rings whoever is picked, in the direct chat with them", async () => {
    const backend = await show(390);
    fireEvent.click(await screen.findByTestId("new-call"));
    const sheet = await screen.findByTestId("new-call-sheet");
    fireEvent.click(await within(sheet).findByTestId(`person-${ana.accountIdHex}`));
    await waitFor(() => expect(backend.calls("startCall")).toHaveLength(1));
    expect(backend.calls("startDirectConversation")).toHaveLength(1);
    // A chat this creates begins with the device's default timer, which is off at first (#1055).
    expect(backend.calls("startDirectConversation")[0]?.[2]).toBe(0);
    expect(backend.calls("startCall")[0]?.slice(1)).toEqual([DIRECT, false]);
    await waitFor(() => expect(screen.queryByTestId("new-call-sheet")).toBeNull());
    expect(await screen.findByTestId("call-voice")).toBeTruthy();
  });

  it("says Search by name, and a link or an address still finds the person, who is rung (#414, U12)", async () => {
    const backend = await show(390);
    fireEvent.click(await screen.findByTestId("new-call"));
    const sheet = await screen.findByTestId("new-call-sheet");
    const field = (await within(sheet).findByTestId("new-call-search")) as HTMLInputElement;
    expect(field.placeholder).toBe("Search by name");
    fireEvent.change(field, { target: { value: "bo@example.com" } });
    await waitFor(() => expect(backend.calls("resolveRecipient")).toEqual([["bo@example.com"]]));
    fireEvent.change(field, { target: { value: `https://on.peoples.chat/${ana.npub}` } });
    await waitFor(() => expect(backend.calls("resolveRecipient").at(-1)).toEqual([`https://on.peoples.chat/${ana.npub}`]));
    await waitFor(() => expect(within(sheet).queryByRole("list", { name: "Contacts" })).toBeNull());
    fireEvent.click(await within(sheet).findByTestId(`person-${ana.accountIdHex}`));
    await waitFor(() => expect(backend.calls("startCall")).toHaveLength(1));
    expect(backend.calls("openUserSearch")).toEqual([]);
  });

  it("gives a chat it creates the device's default timer (m-privacy, #1055)", async () => {
    setDefaultTimerSeconds(3600);
    const backend = await show(390);
    fireEvent.click(await screen.findByTestId("new-call"));
    const sheet = await screen.findByTestId("new-call-sheet");
    fireEvent.click(await within(sheet).findByTestId(`person-${ana.accountIdHex}`));
    await waitFor(() => expect(backend.calls("startDirectConversation")).toHaveLength(1));
    expect(backend.calls("startDirectConversation")[0]?.[2]).toBe(3600);
  });

  it("stays open when the call is refused, and says why", async () => {
    const backend = await show(390);
    backend.fail("startCall", { code: "Call", problem: "busy" });
    fireEvent.click(await screen.findByTestId("new-call"));
    const sheet = await screen.findByTestId("new-call-sheet");
    fireEvent.click(await within(sheet).findByTestId(`person-${ana.accountIdHex}`));
    expect(await screen.findByText("You’re already in a call.")).toBeTruthy();
    expect(screen.getByTestId("new-call-sheet")).toBeTruthy();
  });
});
