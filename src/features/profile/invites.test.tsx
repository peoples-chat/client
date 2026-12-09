// SPDX-License-Identifier: AGPL-3.0-only
// Sharing a one-time invite link (#393): the share sheet on a phone, "Invite people" on a computer.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { StrictMode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "../../app/App";
import { appScreens } from "../../app/screens";
import type { Invite } from "../../backend/backend";
import { BackendProvider } from "../../backend/context";
import { createFakeBackend, type FakeBackend, fakePeople } from "../../backend/fake";
import { toasts } from "../../ui";
import { shortLink } from "./InviteDialog";
import { inviteText } from "./share";

const self = fakePeople[0];
if (!self) throw new Error("the fake knows nobody");

let backend: FakeBackend;

/** The app as it is, for a new account: no chats, so the list shows its first steps. */
function show(options: { before?: () => void } = {}) {
  backend = createFakeBackend({}, { seedChats: () => [] });
  options.before?.();
  render(
    <StrictMode>
      <BackendProvider backend={backend}>
        <App
          screens={appScreens}
          accounts={{
            load: async () => [
              { accountRef: self?.accountIdHex ?? "", accountIdHex: self?.accountIdHex ?? "", displayName: "Emil Dahl", signedOut: false },
            ],
          }}
        />
      </BackendProvider>
    </StrictMode>,
  );
}

const press = (id: string) => fireEvent.click(screen.getByTestId(id));
const pressed = async (id: string) => fireEvent.click(await screen.findByTestId(id));
const LINK = /https:\/\/on\.peoples\.chat\/npub1\w+#[\w-]{22}/;

/** The account's invites, as the back end keeps them, the newest first. */
async function invites(): Promise<Invite[]> {
  const scopeId = backend.calls("makeInvite")[0]?.[0];
  if (scopeId === undefined) return [];
  const answer = await backend.commands.invites(scopeId);
  if (answer.status !== "ok") throw new Error("no invites");
  return answer.data;
}

beforeEach(() => {
  localStorage.clear();
});

afterEach(() => {
  cleanup();
  act(() => toasts.dismiss());
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("the words", () => {
  it("say what the link does, with the name when the invite is for somebody", () => {
    const link = "https://on.peoples.chat/npub1abc#AAAAAAAAAAAAAAAAAAAAAA";
    expect(inviteText(link)).toBe(`I am on peoples.chat now. Tap to chat with me: ${link}`);
    expect(inviteText(link, " Mikkel ")).toBe(`Hi Mikkel, I am on peoples.chat now. Tap to chat with me: ${link}`);
    expect(inviteText(link, "  ")).toBe(`I am on peoples.chat now. Tap to chat with me: ${link}`);
  });

  it("shorten a long link in the middle, without its scheme", () => {
    const link = `https://on.peoples.chat/npub1${"q".repeat(58)}#k7QmAAAAAAAAAAAAAAk7Qm`;
    const shown = shortLink(link);
    expect(shown.startsWith("on.peoples.chat/npub")).toBe(true);
    expect(shown.endsWith("AAk7Qm")).toBe(true);
    expect(shown).toContain("…");
    expect(shown.length).toBeLessThan(link.length);
    expect(shortLink("https://on.peoples.chat/x")).toBe("on.peoples.chat/x");
  });
});

describe("on a phone", () => {
  beforeEach(() => {
    window.innerWidth = 390;
  });

  it("the first-run card sends a new invite to the share sheet, and then that one again (#396)", async () => {
    const share = vi.fn(async (_: ShareData) => {});
    vi.stubGlobal("navigator", { share });
    show();
    await pressed("first-invite-action");
    await waitFor(() => expect(share).toHaveBeenCalledTimes(1));
    expect(share.mock.calls[0]?.[0].text).toMatch(new RegExp(`^I am on peoples\\.chat now\\. Tap to chat with me: ${LINK.source}$`));
    // The card says the invite is out, and "Share again" hands on the same link.
    await waitFor(() => expect(screen.getByTestId("first-invite-action").textContent).toBe("Share again"));
    press("first-invite-action");
    await waitFor(() => expect(share).toHaveBeenCalledTimes(2));
    const shared = share.mock.calls.map(([data]) => data.text?.match(LINK)?.[0]);
    expect(shared[1]).toBe(shared[0]);
    const made = await invites();
    expect(made.map(({ link }) => link)).toEqual([shared[0]]);
    expect(made.every(({ state, forName }) => state === "open" && forName === null)).toBe(true);
    // No screen of its own: one tap, and the sheet is the system's.
    expect(screen.queryByTestId("invite-dialog")).toBeNull();
    expect(screen.queryByTestId("share-profile")).toBeNull();
  });

  it("New chat's \"Share my invite link\" makes a new invite each time", async () => {
    const share = vi.fn(async (_: ShareData) => {});
    vi.stubGlobal("navigator", { share });
    show();
    await pressed("new-chat");
    await pressed("new-chat-share-link");
    await waitFor(() => expect(share).toHaveBeenCalledTimes(1));
    press("new-chat-share-link");
    await waitFor(() => expect(share).toHaveBeenCalledTimes(2));
    const [first, second] = share.mock.calls.map(([data]) => data.text?.match(LINK)?.[0]);
    expect(first).toBeDefined();
    expect(first).not.toBe(second);
    expect(backend.calls("makeInvite")).toHaveLength(2);
  });

  it("copies the words and the link where there is no share sheet, and says when no link could be made", async () => {
    const writeText = vi.fn(async (_: string) => {});
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    show({ before: () => backend.fail("makeInvite", { code: "invitesUnwritable" } as never, 1) });
    await pressed("first-invite-action");
    await waitFor(() => expect(toasts.active()?.title).toBe("Couldn't make an invite link"));
    expect(writeText).not.toHaveBeenCalled();
    press("first-invite-action");
    await waitFor(() => expect(toasts.active()?.title).toBe("Invite copied"));
    expect(writeText.mock.calls[0]?.[0]).toMatch(new RegExp(`^I am on peoples\\.chat now\\. Tap to chat with me: ${LINK.source}$`));
  });
});

describe("on a computer", () => {
  beforeEach(() => {
    window.innerWidth = 1280;
  });

  it("the first-run card opens \"Invite people\" with a new link, its code, and the words of a link for one person", async () => {
    show();
    await pressed("first-invite-action");
    const dialog = await screen.findByTestId("invite-dialog");
    expect(within(dialog).getByRole("heading").textContent).toBe("Invite people");
    expect(dialog.textContent).toContain("Send this link to someone you talk to. They land in a chat with you.");
    expect(dialog.textContent).toContain("Works for one person, for 7 days. You can turn it off at any time.");
    const link = await within(dialog).findByTestId("invite-link");
    const [made] = await invites();
    expect(made?.state).toBe("open");
    expect(link.getAttribute("title")).toBe(made?.link);
    expect(link.textContent).toBe(shortLink(made?.link ?? ""));
    expect(link.textContent).toContain("…");
    expect(within(within(dialog).getByTestId("invite-code")).getByRole("img", { name: "QR code of your invite link" })).toBeTruthy();
    expect(within(dialog).getByTestId("invite-turn-off").textContent).toBe("Turn off link");
    expect(within(dialog).getByTestId("invite-done").textContent).toBe("Done");
  });

  it("Copy copies the whole link", async () => {
    const writeText = vi.fn(async (_: string) => {});
    vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
    show();
    await pressed("first-invite-action");
    await pressed("invite-copy");
    const [made] = await invites();
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(made?.link));
    await waitFor(() => expect(screen.getByTestId("invite-copy").textContent).toBe("Copied"));
  });

  it("\"Turn off link\" turns that invite off, and no other", async () => {
    show();
    await pressed("new-chat");
    await pressed("new-chat-copy-link");
    await screen.findByTestId("invite-link");
    press("invite-done");
    await waitFor(() => expect(screen.queryByTestId("invite-dialog")).toBeNull());
    await pressed("new-chat-copy-link");
    await waitFor(() => expect(backend.calls("makeInvite")).toHaveLength(2));
    const link = await screen.findByTestId("invite-link");
    const [second, first] = await invites();
    await waitFor(() => expect(link.getAttribute("title")).toBe(second?.link));
    press("invite-turn-off");
    await waitFor(() => expect(screen.queryByTestId("invite-dialog")).toBeNull());
    expect(toasts.active()?.title).toBe("Link turned off");
    const after = await invites();
    expect(after.find(({ token }) => token === second?.token)?.state).toBe("off");
    expect(after.find(({ token }) => token === first?.token)?.state).toBe("open");
    expect(backend.calls("turnOffInvite").map(([, token]) => token)).toEqual([second?.token]);
  });

  it("the card's \"Share again\" shows the invite that is out, with its own link (#396)", async () => {
    show();
    await pressed("first-invite-action");
    await screen.findByTestId("invite-link");
    press("invite-done");
    await waitFor(() => expect(screen.getByTestId("first-invite-action").textContent).toBe("Share again"));
    press("first-invite-action");
    const link = await screen.findByTestId("invite-link");
    const [made] = await invites();
    expect(link.getAttribute("title")).toBe(made?.link);
    expect(backend.calls("makeInvite")).toHaveLength(1);
    // Turned off, it is out no more: the card offers a new link.
    press("invite-turn-off");
    await waitFor(() => expect(screen.getByTestId("first-invite-title").textContent).toBe("Bring your people"));
  });

  it("says when somebody joined already, and stays open", async () => {
    show();
    await pressed("first-invite-action");
    await screen.findByTestId("invite-link");
    // Somebody joined with it meanwhile: the back end refuses as it does for a used one.
    backend.fail("turnOffInvite", { code: "inviteSpent" } as never, 1);
    press("invite-turn-off");
    await waitFor(() => expect(toasts.active()?.title).toBe("Someone has joined with this link already"));
    expect(screen.getByTestId("invite-dialog")).toBeTruthy();
  });

  it("says when no link could be made, and tries again", async () => {
    show({ before: () => backend.fail("makeInvite", { code: "invitesUnwritable" } as never, 1) });
    await pressed("first-invite-action");
    const failed = await screen.findByTestId("invite-failed");
    expect(failed.textContent).toContain("Couldn't make an invite link");
    expect(screen.queryByTestId("invite-turn-off")).toBeNull();
    fireEvent.click(within(failed).getByRole("button"));
    await screen.findByTestId("invite-link");
    expect(backend.calls("makeInvite")).toHaveLength(2);
  });

  it("New chat's \"Copy my invite link\" copies a new link and shows it in \"Invite people\"", async () => {
    const writeText = vi.fn(async (_: string) => {});
    vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
    show();
    await pressed("new-chat");
    await pressed("new-chat-copy-link");
    const link = await screen.findByTestId("invite-link");
    const [made] = await invites();
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(made?.link));
    expect(link.getAttribute("title")).toBe(made?.link);
    await waitFor(() => expect(toasts.active()?.title).toBe("Invite link copied"));
    press("invite-done");
    await waitFor(() => expect(screen.queryByTestId("invite-dialog")).toBeNull());
    press("new-chat-copy-link");
    await waitFor(() => expect(backend.calls("makeInvite")).toHaveLength(2));
    const [newer] = await invites();
    expect(newer?.token).not.toBe(made?.token);
  });
});
