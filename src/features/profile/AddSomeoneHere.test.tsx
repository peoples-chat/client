// SPDX-License-Identifier: AGPL-3.0-only
// "Add someone who is here" in the app over the fake back end: the code with a one-time invite link, its renewal, turning
// it off, and the scanner beside it (docs/invite-protocol.md). White Noise has no invite links.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "../../app/App";
import type { Commands } from "../../backend/backend";
import { BackendProvider } from "../../backend/context";
import { createFakeBackend, fakePeople, fakePhone } from "../../backend/fake";
import { toasts } from "../../ui";
import { SignUpProvider } from "../onboarding/context";
import { createFakeIdentityService } from "../onboarding/fakeService";
import { createSignUp } from "../onboarding/signUp";
import { backendAccounts } from "../settings/account/rules";

/** What the camera reads: a test hands it the codes in front of it. */
const frames = vi.hoisted(() => ({ show: (_: string[]) => {} }));
vi.mock("../lock/scanner/frames", async (original) => ({
  ...(await original<typeof import("../lock/scanner/frames")>()),
  readFrames: (_: HTMLVideoElement, onFrame: (payloads: string[]) => void) => {
    frames.show = onFrame;
    return () => {
      frames.show = () => {};
    };
  },
}));

const self = fakePeople[0];
const other = fakePeople[1];
const token = "AbCdEfGhIjKlMnOpQrSt-_";
/** Somebody the account has no chat with: a token of theirs makes one. */
const stranger = "5a".repeat(32);
const shared: string[] = [];

function open(phone: ReturnType<typeof fakePhone> | null, overrides: Partial<Commands> = {}, chats = true) {
  const backend = createFakeBackend(overrides, { phone, computer: "macos", ...(!chats && { seedChats: () => [] }) });
  render(
    <BackendProvider backend={backend}>
      <SignUpProvider signUp={createSignUp({ service: createFakeIdentityService() })}>
        <App accounts={backendAccounts(backend)} />
      </SignUpProvider>
    </BackendProvider>,
  );
  return backend;
}

const press = async (testId: string) => fireEvent.click(await screen.findByTestId(testId));

/** From New chat, as the user does. */
async function addHere(phone: ReturnType<typeof fakePhone> | null = null, overrides: Partial<Commands> = {}) {
  const backend = open(phone, overrides);
  await press("new-chat");
  await press("new-chat-add-here");
  await screen.findByTestId("add-here");
  return backend;
}

/** The link the code holds, as "Share my invite link" sends it. */
/** What "Share my invite link" gave the share sheet: the words of #393 and the link. */
async function sharedText() {
  await waitFor(() => expect(screen.getByTestId("invite-code").dataset.state).toBe("ready"));
  await press("share-invite-link");
  await waitFor(() => expect(shared.length).toBeGreaterThan(0));
  return shared.pop() ?? "";
}

async function sharedLink() {
  const text = await sharedText();
  return text.slice(text.indexOf("https://"));
}

beforeEach(() => {
  localStorage.clear();
  window.innerWidth = 1280;
  shared.length = 0;
  Object.defineProperty(navigator, "share", {
    configurable: true,
    value: async ({ text }: { text: string }) => void shared.push(text),
  });
});

afterEach(() => {
  cleanup();
  act(() => toasts.dismiss());
  localStorage.clear();
  Reflect.deleteProperty(navigator, "share");
  Reflect.deleteProperty(navigator, "mediaDevices");
  vi.restoreAllMocks();
});

describe("Add someone who is here", () => {
  it("holds a one-time invite link, with its line, Turn off link under it, and the link to share", async () => {
    const backend = await addHere();
    const sheet = screen.getByTestId("add-here");
    expect(within(sheet).getByRole("heading", { name: "Add someone" })).toBeTruthy();
    const text = await sharedText();
    expect(text).toMatch(
      new RegExp(`^I am on peoples\\.chat now\\. Tap to chat with me: https://on\\.peoples\\.chat/${self?.npub}#[A-Za-z0-9_-]{22}$`),
    );
    expect(within(sheet).getByRole("img", { name: "Invite QR code" })).toBeTruthy();
    expect(sheet.textContent).toContain("Ava Lind wants to be on your wavelength");
    // The picture is in the letter, and the address is not on it: it goes to whoever is shown the code.
    expect(within(screen.getByTestId("letter")).getByRole("img", { name: "Invite QR code" })).toBeTruthy();
    expect(sheet.textContent).not.toContain("ava@example.com");
    expect(screen.getByTestId("turn-off-link").textContent).toBe("Turn off link");
    expect(screen.getByTestId("share-invite-link").textContent).toBe("Copy my invite link");
    // Nobody's in particular: "Invite one person" names whom its links are for.
    expect(backend.calls("makeInvite")).toEqual([[expect.any(String), null]]);
    // A computer has no camera: no Scan tab.
    expect(screen.queryByTestId("add-here-scan")).toBeNull();
  });

  it("renews the code as soon as somebody joined with it, and leaves telling who to the app's toast", async () => {
    const backend = await addHere();
    const first = await sharedLink();
    act(() => expect(backend.inviting.join(first.split("#")[1] ?? "", stranger)).toBe(true));
    await waitFor(() => expect(backend.calls("makeInvite")).toHaveLength(2));
    const second = await sharedLink();
    expect(second).not.toBe(first);
    expect(second.split("#")[0]).toBe(first.split("#")[0]);
    // "… joined from your invite" is InviteJoinedNotices' (#394): the screen adds no second toast.
    expect(toasts.active()?.title).toBe("Someone joined from your invite");
  });

  it("keeps the code when somebody joined with another link", async () => {
    const backend = await addHere();
    const first = await sharedLink();
    const { data: elsewhere } = (await backend.commands.makeInvite(
      backend.calls("makeInvite")[0]?.[0] as string,
      "Sofie",
    )) as { data: { token: string } };
    act(() => expect(backend.inviting.join(elsewhere.token, stranger)).toBe(true));
    await act(async () => {});
    expect(backend.calls("makeInvite")).toHaveLength(2);
    expect(await sharedLink()).toBe(first);
  });

  it("shows the same open link again when it is opened again", async () => {
    const backend = await addHere();
    const first = await sharedLink();
    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() => expect(screen.queryByTestId("add-here")).toBeNull());
    await press("new-chat-add-here");
    expect(await sharedLink()).toBe(first);
    expect(backend.calls("makeInvite")).toHaveLength(1);
  });

  it("turns the link off, and makes a new one only when asked", async () => {
    const backend = await addHere();
    const first = await sharedLink();
    await press("turn-off-link");
    expect(await screen.findByTestId("invite-off")).toBeTruthy();
    expect(screen.getByText("Link turned off")).toBeTruthy();
    expect(screen.queryByTestId("share-invite-link")).toBeNull();
    expect(backend.calls("turnOffInvite")).toEqual([[expect.any(String), first.split("#")[1]]]);
    // Its token leads to a request now.
    expect(backend.inviting.join(first.split("#")[1] ?? "", stranger)).toBe(false);
    await press("new-invite-code");
    const second = await sharedLink();
    expect(second).not.toBe(first);
  });

  it("says when no link could be made, and tries again", async () => {
    const backend = await addHere(null, {
      makeInvite: async () => ({ status: "error", error: { code: "scopeClosed" } }),
    });
    expect(await screen.findByTestId("invite-failed")).toBeTruthy();
    expect(screen.queryByTestId("turn-off-link")).toBeNull();
    await press("new-invite-code");
    await waitFor(() => expect(backend.calls("makeInvite")).toHaveLength(2));
  });

  it("opens with an invite from the first steps that sign-up ends on, in the chat list", async () => {
    const backend = open(null, {}, false);
    await press("first-add");
    expect(within(await screen.findByTestId("add-here")).getByTestId("invite-code")).toBeTruthy();
    await waitFor(() => expect(backend.calls("makeInvite")).toHaveLength(1));
  });
});

describe("its Scan tab", () => {
  const stream = { getTracks: () => [], getVideoTracks: () => [] } as unknown as MediaStream;

  async function scanning(overrides: Partial<Commands> = {}) {
    window.innerWidth = 390;
    Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: { getUserMedia: async () => stream } });
    vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue();
    const backend = await addHere(fakePhone({ camera: "granted" }), overrides);
    await press("add-here-scan");
    await screen.findByTestId("scanner-hint");
    return backend;
  }

  const scan = (payload: string) => act(() => frames.show([payload]));

  it("starts the chat of a code with an invite, sends its token there, and opens it", async () => {
    const backend = await scanning();
    scan(`https://on.peoples.chat/${other?.npub}#${token}`);
    await waitFor(() => expect(backend.calls("sendInviteToken")).toHaveLength(1));
    const [[scopeId, memberRef]] = backend.calls("startDirectConversation") as [[string, string, number]];
    expect(memberRef).toBe(other?.npub);
    const groupIdHex = (await backend.commands.startDirectConversation(scopeId, memberRef, 0)) as { data: string };
    expect(backend.calls("sendInviteToken")[0]).toEqual([scopeId, groupIdHex.data, token]);
    await waitFor(() => expect(screen.queryByTestId("add-here")).toBeNull());
    expect(screen.queryByTestId("profile-sheet")).toBeNull();
    await waitFor(() => expect(document.querySelector('[aria-current="true"]')).toBeTruthy());
  });

  it("opens the profile of a code without one, over the camera", async () => {
    const backend = await scanning();
    scan(`https://on.peoples.chat/${other?.npub}`);
    expect(await screen.findByTestId("profile-sheet")).toBeTruthy();
    expect(screen.getByTestId("add-here")).toBeTruthy();
    expect(backend.calls("startDirectConversation")).toEqual([]);
    expect(backend.calls("sendInviteToken")).toEqual([]);
  });

  it("opens the profile when the chat cannot be started, and says why", async () => {
    const backend = await scanning({
      startDirectConversation: async () => ({ status: "error", error: { code: "StorageBusy" } }) as never,
    });
    scan(`https://on.peoples.chat/${other?.npub}#${token}`);
    expect(await screen.findByTestId("profile-sheet")).toBeTruthy();
    expect(toasts.active()?.style).toBe("error");
    expect(backend.calls("sendInviteToken")).toEqual([]);
  });

  it("is where New chat's Scan their code leads, opened on the scanner (#401)", async () => {
    window.innerWidth = 390;
    Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: { getUserMedia: async () => stream } });
    vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue();
    open(fakePhone({ camera: "granted" }));
    await press("new-chat");
    fireEvent.change(await screen.findByTestId("people-search"), { target: { value: "Mikkel" } });
    await press("scan-their-code");
    const sheet = await screen.findByTestId("add-here");
    expect(await within(sheet).findByTestId("add-here-scanner")).toBeTruthy();
    expect(within(sheet).queryByTestId("invite-code")).toBeNull();
    // Its code is a tab away.
    await press("add-here-my-code");
    expect(await within(sheet).findByTestId("invite-code")).toBeTruthy();
  });

  it("opens the own profile for the own invite, and starts nothing", async () => {
    const backend = await scanning();
    scan(`https://on.peoples.chat/${self?.npub}#${token}`);
    expect(await screen.findByTestId("profile-sheet")).toBeTruthy();
    expect(backend.calls("startDirectConversation")).toEqual([]);
  });
});
