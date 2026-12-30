// SPDX-License-Identifier: AGPL-3.0-only
// After whitenoise-ios/whitenoise-iosTests/NewChatFlowViewModelTests.swift and DirectChatStarterTests.swift
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { StrictMode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "../../app/App";
import { useApp } from "../../app/context";
import { appScreens } from "../../app/screens";
import type { Session } from "../../app/session";
import { BackendProvider } from "../../backend/context";
import { createFakeBackend, type FakeBackend, fakePeople, ok } from "../../backend/fake";
import type { Commands, KnownPerson, MemberRef, UserSearchState } from "../../backend/backend";
import { toasts } from "../../ui";
import { setDefaultTimerSeconds } from "../chats/preferences";
import { NewChatButton, type NewChatActions } from "./NewChat";

const [self, bo, cleo, dani, eli] = fakePeople as [MemberRef, MemberRef, MemberRef, MemberRef, MemberRef];

let backend: FakeBackend;
let session: Session;

function show(options: { overrides?: Partial<Commands>; before?: () => void; actions?: NewChatActions } = {}) {
  backend = createFakeBackend(options.overrides);
  options.before?.();
  const chats = {
    ...appScreens.sections.chats,
    ListActions: function Actions() {
      session = useApp().session;
      return <NewChatButton actions={options.actions} />;
    },
  };
  render(
    <StrictMode>
      <BackendProvider backend={backend}>
        <App
          screens={{ sections: { ...appScreens.sections, chats } }}
          accounts={{
            load: async () =>
              [self, eli].map(({ accountIdHex }) => ({
                accountRef: accountIdHex,
                accountIdHex,
                displayName: "Emil Dahl",
                signedOut: false,
              })),
          }}
        />
      </BackendProvider>
    </StrictMode>,
  );
}

const open = async () => fireEvent.click(await screen.findByTestId("new-chat"));
const person = ({ accountIdHex }: { accountIdHex: string }) => screen.findByTestId(`person-${accountIdHex}`);
const choose = async (who: { accountIdHex: string }) => fireEvent.click(await person(who));
const type = async (text: string) =>
  fireEvent.change(await screen.findByTestId("people-search"), { target: { value: text } });
const press = (id: string) => fireEvent.click(screen.getByTestId(id));
const pressed = async (id: string) => fireEvent.click(await screen.findByTestId(id));
const closed = () => waitFor(() => expect(screen.queryByTestId("new-chat-sheet")).toBeNull());
const people = () =>
  within(screen.getByRole("list", { name: "Contacts" }))
    .getAllByRole("button")
    .map((row) => row.dataset.testid);

/** An answer to a search, and no more. */
const searchAnswer = (state: Partial<UserSearchState>): Partial<Commands> => ({
  openUserSearch: async (scopeId, _query, channel) =>
    backend.openSubscription(scopeId, channel, {
      results: [],
      isSearching: false,
      isIncomplete: false,
      didFail: false,
      ...state,
    }) as never,
});

beforeEach(() => {
  localStorage.clear();
  window.innerWidth = 1280;
});

afterEach(() => {
  cleanup();
  act(() => toasts.dismiss());
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("the people", () => {
  it("are those of the chats, the latest first, without oneself", async () => {
    show();
    await open();
    await person(bo);
    expect(people()).toEqual([bo, cleo, dani].map(({ accountIdHex }) => `person-${accountIdHex}`));
    expect(screen.getByRole("heading", { name: "Contacts" })).toBeTruthy();
    const row = await person(bo);
    expect(row.textContent).toContain("Bo Marsh");
    // By name only (1.4.3, 2.1.4): no key, and no second line while every name is different.
    for (const who of [bo, cleo, dani]) {
      expect((await person(who)).textContent).not.toContain("npub1");
      expect(within(await person(who)).queryByTestId("person-second-line")).toBeNull();
    }
    expect(row.querySelector("img")).not.toBeNull();
    expect(backend.calls("openUserSearch")).toEqual([]);
  });

  it("say that they load, that they could not be loaded, and load again", async () => {
    let gate = { release: () => {} };
    show({
      before: () => {
        gate = backend.hold("knownPeople");
        // Strict mode loads twice.
        backend.fail("knownPeople", { code: "StorageBusy" } as never, 2);
      },
    });
    await open();
    const sheet = await screen.findByTestId("new-chat-sheet");
    await within(sheet).findByTestId("loading-state");
    gate.release();
    await screen.findByTestId("people-load-failed");
    press("people-retry");
    await person(bo);
  });

  it("say that there is nobody yet, and how to find somebody", async () => {
    show({ overrides: { knownPeople: async () => ok([]) } });
    await open();
    expect((await screen.findByTestId("people-empty")).textContent).toBe(
      "Paste someone’s code or a name@domain address to start chatting.",
    );
  });

  it("are one line in place of the list before anyone is a contact, under the rows (5.2.5)", async () => {
    const actions = { newGroup: vi.fn(), addHere: vi.fn(), shareLink: vi.fn(), copyLink: vi.fn() };
    show({ overrides: { knownPeople: async () => ok([]) }, actions });
    await open();
    const line = await screen.findByTestId("people-empty");
    expect(line.textContent).toBe("Find people by name, scan their code, or send them your link.");
    expect(screen.queryByText("No people yet")).toBeNull();
    expect(screen.queryByRole("heading", { name: "Contacts" })).toBeNull();
    const list = screen.getByTestId("new-chat-list");
    // The rows that lead to somebody stay above it.
    expect(screen.getByTestId("new-chat-new-group").compareDocumentPosition(line) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(list.contains(line)).toBe(true);
  });

  it("end in an invite under an empty New chat, and the scanner on a phone (#401)", async () => {
    const share = vi.fn(async (_: ShareData) => {});
    vi.stubGlobal("navigator", { share });
    window.innerWidth = 390;
    const actions = { scan: vi.fn(), shareLink: vi.fn() };
    show({ overrides: { knownPeople: async () => ok([]) }, actions });
    await open();
    const line = await screen.findByTestId("people-empty");
    const invite = screen.getByTestId("share-invite");
    expect(line.compareDocumentPosition(invite) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // Nobody is named: the text is the plain one.
    expect(invite.textContent).toBe("Invite");
    press("share-invite");
    await waitFor(() => expect(share).toHaveBeenCalledTimes(1));
    expect(share.mock.calls[0]?.[0].text).toMatch(/^I am on peoples\.chat now\. Tap to chat with me: https:\/\//);
    expect(backend.calls("makeInvite").map(([, forName]) => forName)).toEqual([null]);
    press("scan-their-code");
    expect(actions.scan).toHaveBeenCalledTimes(1);
  });

  it("are those followed first, also without a chat, then the others of the chats", async () => {
    show({
      overrides: {
        cachedIdentities: async (ids) =>
          ok(
            ids.map((requestedId) => ({
              requestedId,
              accountIdHex: requestedId,
              profile: null,
              localLabel: null,
              resolvedName: "Eli Moss",
              pictureUrl: null,
            })),
          ),
      },
    });
    await open();
    await person(bo);
    const [scopeId = ""] = backend.calls("knownPeople")[0] ?? [];
    // Dani has a chat; Eli, another account of this device, has none.
    await backend.commands.followUser(scopeId, dani.npub);
    await backend.commands.followUser(scopeId, eli.npub);
    fireEvent.click(screen.getByTestId("sheet-close"));
    await closed();
    await open();
    await waitFor(() =>
      expect(people()).toEqual([dani, eli, bo, cleo].map(({ accountIdHex }) => `person-${accountIdHex}`)),
    );
    expect((await person(eli)).textContent).toContain("Eli Moss");
    expect(backend.calls("cachedIdentities").at(-1)?.[0]).toEqual([eli.accountIdHex]);
    // A search keeps them first.
    await type("a");
    await waitFor(() => expect(people()[0]).toBe(`person-${dani.accountIdHex}`));
  });

  it("are those of the chats when the follows cannot be read", async () => {
    show({ before: () => backend.fail("accountFollows", { code: "StorageBusy" } as never, 99) });
    await open();
    await waitFor(() => expect(people()).toEqual([bo, cleo, dani].map(({ accountIdHex }) => `person-${accountIdHex}`)));
  });

  it("of one name get a second line: the address, else how many chats they share with you (5.2.6)", async () => {
    const twin = (person: KnownPerson): KnownPerson => {
      if (person.accountIdHex === bo.accountIdHex) return { ...person, displayName: "Lars Bak" };
      if (person.accountIdHex === cleo.accountIdHex) {
        return { ...person, displayName: "Lars Bak", sharedChatCount: 2, profile: person.profile && { ...person.profile, nip05: null } };
      }
      return person;
    };
    show({
      before: () => {
        const real = backend.commands.knownPeople;
        backend.commands.knownPeople = async (scopeId) => {
          const answer = await real(scopeId);
          return answer.status === "ok" ? ok(answer.data.map(twin)) : answer;
        };
      },
    });
    await open();
    const second = async (who: MemberRef) =>
      within(await person(who)).queryByTestId("person-second-line")?.textContent ?? null;
    await waitFor(async () => expect(await second(bo)).toBe("bo@example.com"));
    expect(await second(cleo)).toBe("In 2 chats with you");
    expect(await second(dani)).toBeNull();
    expect(screen.getByTestId("new-chat-list").textContent).not.toContain("npub1");
  });

  it("get a missing profile fetched, at most 24 of them", async () => {
    const many = Array.from(
      { length: 30 },
      (_, index): KnownPerson => ({
        accountIdHex: (index + 1).toString(16).padStart(64, "0"),
        npub: `npub1${index}`,
        lastActivityAt: 0,
        directChatGroupIdHex: null,
        sharedChatCount: 1,
        displayName: null,
        profile: null,
        pictureUrl: null,
      }),
    );
    show({ overrides: { knownPeople: async () => ok(many) } });
    await open();
    await waitFor(() => expect(new Set(backend.calls("refreshProfile").map(([npub]) => npub)).size).toBe(24));
  });
});

describe("a search", () => {
  it("finds by name, shown by name only, and forgets it when the field is empty", async () => {
    show();
    await open();
    await person(bo);
    const before = backend.openSubscriptions().length;
    await type("cle");
    const row = await person(cleo);
    // White Noise adds "Search result" or "You follow"; the design (5.2.6) has a second line only for two of one name.
    expect(row.textContent).toBe("Cleo Hart");
    expect(people()).toHaveLength(1);
    expect(screen.queryByRole("heading", { name: "Contacts" })).toBeNull();
    await waitFor(() => expect(screen.queryByTestId("people-searching")).toBeNull());
    expect(new Set(backend.calls("openUserSearch").map(([, query]) => query))).toEqual(new Set(["cle"]));
    await type("");
    await waitFor(() => expect(people()).toHaveLength(3));
    await waitFor(() => expect(backend.openSubscriptions()).toHaveLength(before));
  });

  it("shows those followed first", async () => {
    show();
    await open();
    await person(bo);
    const [scopeId = ""] = backend.calls("knownPeople")[0] ?? [];
    await backend.commands.followUser(scopeId, dani.npub);
    await type("example.com");
    await waitFor(() => expect(people()[0]).toBe(`person-${dani.accountIdHex}`));
    expect((await person(dani)).textContent).not.toContain("You follow");
  });

  it("asks once the typing stopped, for the last text", async () => {
    show();
    await open();
    for (const text of ["d", "da", "dan"]) await type(text);
    await person(dani);
    await waitFor(() => expect(backend.calls("openUserSearch").length).toBeGreaterThan(0));
    expect(backend.calls("openUserSearch").every(([, query]) => query === "dan")).toBe(true);
  });

  it("of a name that finds nobody ends in an invite for them, once the search is over (7.6.2, #401)", async () => {
    show();
    await open();
    await type(" Mikkel ");
    await screen.findByTestId("people-searching");
    expect(screen.queryByTestId("people-not-here")).toBeNull();
    const block = await screen.findByTestId("people-not-here");
    expect(within(block).getByRole("heading").textContent).toBe("Mikkel is not here yet");
    expect(block.textContent).toContain("Send Mikkel your invite link. The moment they join, you land in a chat together.");
    expect(within(block).getByTestId("share-invite").textContent).toBe("Invite Mikkel");
    expect(screen.queryByText(/No Results|couldn't find anyone/)).toBeNull();
    // A computer shows its own code; it does not scan.
    expect(within(block).queryByTestId("scan-their-code")).toBeNull();
  });

  it("of a name shares a new invite for that name, with the name in the text (#401)", async () => {
    const share = vi.fn(async (_: ShareData) => {});
    vi.stubGlobal("navigator", { share });
    show();
    await open();
    await type("Mikkel");
    await pressed("share-invite");
    await waitFor(() => expect(share).toHaveBeenCalledTimes(1));
    expect(share.mock.calls[0]?.[0].text).toMatch(
      /^Hi Mikkel, I am on peoples\.chat now\. Tap to chat with me: https:\/\/on\.peoples\.chat\/npub1\w+#[\w-]{22}$/,
    );
    expect(backend.calls("makeInvite").map(([, forName]) => forName)).toEqual(["Mikkel"]);
  });

  it("of a name on a phone also offers to scan their code (#401)", async () => {
    window.innerWidth = 390;
    const actions = { scan: vi.fn() };
    show({ actions });
    await open();
    await type("Mikkel");
    const block = await screen.findByTestId("people-not-here");
    expect(within(block).getByTestId("scan-their-code").textContent).toBe("Scan their code");
    press("scan-their-code");
    expect(actions.scan).toHaveBeenCalledTimes(1);
  });

  it("that failed knows of nobody missing, and offers no invite", async () => {
    show({ overrides: searchAnswer({ didFail: true }) });
    await open();
    await type("Mikkel");
    await screen.findByTestId("people-search-failed");
    await screen.findByText("No results for “Mikkel”");
    expect(screen.queryByTestId("people-not-here")).toBeNull();
  });

  it("says that it failed, and tries again", async () => {
    show({ before: () => backend.fail("openUserSearch", { code: "AccountSessionBusy" } as never, 1) });
    await open();
    await type("dani");
    await screen.findByTestId("people-search-failed");
    await person(dani);
    press("people-retry");
    await waitFor(() => expect(screen.queryByTestId("people-search-failed")).toBeNull());
    await waitFor(() => expect(backend.calls("openUserSearch")).toHaveLength(2));
  });

  it("says that results may be missing", async () => {
    show({ overrides: searchAnswer({ isIncomplete: true }) });
    await open();
    await type("bo");
    await screen.findByTestId("people-incomplete");
  });
});

describe("an identifier", () => {
  it("names one person, and is not searched for", async () => {
    show();
    await open();
    await type(`nostr:${bo.npub}`);
    await waitFor(async () => expect((await person(bo)).textContent).toContain("Bo Marsh"));
    expect(screen.queryByRole("list", { name: "Contacts" })).toBeNull();
    expect(backend.calls("openUserSearch")).toEqual([]);
    // The pictures, and not the mark, as it was no address.
    expect(screen.queryByRole("img", { name: "Verified address" })).toBeNull();
  });

  it("that is the shared web link names that person, and Rust reads the link (#1114)", async () => {
    show();
    await open();
    await type(`https://on.peoples.chat/${bo.npub}`);
    await waitFor(async () => expect((await person(bo)).textContent).toContain("Bo Marsh"));
    expect(backend.calls("resolveRecipient")).toEqual([[`https://on.peoples.chat/${bo.npub}`]]);
    expect(backend.calls("openUserSearch")).toEqual([]);
  });

  it("that is an address is verified when the profile declares it", async () => {
    show();
    await open();
    await type("bo@example.com");
    await screen.findByTestId("people-resolving");
    await screen.findByRole("img", { name: "Verified address" });
  });

  it("that is an address of another profile is not", async () => {
    show({
      overrides: { resolveRecipient: async () => ok({ type: "resolved", member: bo, queriedNip05: "else@example.com" }) },
    });
    await open();
    await type("else@example.com");
    await waitFor(async () => expect((await person(bo)).textContent).toContain("Bo Marsh"));
    expect(screen.queryByRole("img", { name: "Verified address" })).toBeNull();
  });

  it("of oneself is refused", async () => {
    show();
    await open();
    await type(self.npub);
    await screen.findByText("You can't add yourself to a chat.");
  });

  it("that nobody has, that is invalid, or that could not be checked", async () => {
    // 5.2.7: one plain sentence for whatever names nobody, without npub or key words.
    const notFound = "We couldn't find anyone with that. Check the name or link.";
    show({ before: () => backend.refuse("resolveRecipient", 1) });
    await open();
    await type("nobody@example.com");
    await screen.findByText("Couldn't check that address.");
    press("people-retry");
    expect((await screen.findByTestId("people-no-profile")).textContent).toBe(notFound);
    cleanup();
    show({ overrides: { resolveRecipient: async () => ok({ type: "invalid" }) } });
    await open();
    await type("npub1invalid");
    expect((await screen.findByTestId("people-invalid")).textContent).toBe(notFound);
  });

  it("that is none after all is searched for", async () => {
    show();
    await open();
    await type("npub1zzz");
    await screen.findByText("No results for “npub1zzz”");
    expect(backend.calls("openUserSearch").at(-1)?.[1]).toBe("npub1zzz");
    // A key carries no name to invite by: it keeps its line (#401).
    expect(screen.queryByTestId("people-not-here")).toBeNull();
    expect(screen.queryByTestId("share-invite")).toBeNull();
  });

  it("that is a link or an address with no result keeps its line, without an invite (#401)", async () => {
    show();
    await open();
    await type("mikkel@example.com");
    expect((await screen.findByTestId("people-no-profile")).textContent).toBe(
      "We couldn't find anyone with that. Check the name or link.",
    );
    expect(screen.queryByTestId("share-invite")).toBeNull();
    cleanup();
    show();
    await open();
    await type("https://example.com/mikkel");
    await screen.findByText("No results for “https://example.com/mikkel”");
    expect(screen.queryByTestId("people-not-here")).toBeNull();
    expect(screen.queryByTestId("share-invite")).toBeNull();
  });

  it("is still found under a field that says Search by name: a pasted link and a pasted address (#414, U12)", async () => {
    const clipboard = { text: "" };
    vi.stubGlobal("navigator", { clipboard: { readText: async () => clipboard.text } });
    show();
    await open();
    const field = (await screen.findByTestId("people-search")) as HTMLInputElement;
    expect(field.placeholder).toBe("Search by name");
    expect(screen.getByLabelText("Search by name")).toBe(field);

    clipboard.text = `https://on.peoples.chat/${bo.npub}`;
    fireEvent.click(screen.getByRole("button", { name: "Paste" }));
    await waitFor(() => expect(field.value).toBe(`https://on.peoples.chat/${bo.npub}`));
    await waitFor(async () => expect((await person(bo)).textContent).toBe("Bo Marsh"));
    expect(backend.calls("resolveRecipient")).toEqual([[`https://on.peoples.chat/${bo.npub}`]]);

    // Paste is offered on an empty field.
    await type("");
    clipboard.text = "bo@example.com";
    fireEvent.click(await screen.findByRole("button", { name: "Paste" }));
    await waitFor(() => expect(field.value).toBe("bo@example.com"));
    await screen.findByRole("img", { name: "Verified address" });
    expect((await person(bo)).textContent).toContain("Bo Marsh");
    expect(backend.calls("resolveRecipient").at(-1)).toEqual(["bo@example.com"]);
    expect(backend.calls("openUserSearch")).toEqual([]);
  });

  it("is pasted", async () => {
    vi.stubGlobal("navigator", { clipboard: { readText: async () => ` ${bo.npub}\n` } });
    show();
    await open();
    fireEvent.click(await screen.findByRole("button", { name: "Paste" }));
    await waitFor(() => expect((screen.getByTestId("people-search") as HTMLInputElement).value).toBe(bo.npub));
    // The pasted key still finds the person, who is shown by name.
    await waitFor(async () => expect((await person(bo)).textContent).toBe("Bo Marsh"));
    await choose(bo);
    await waitFor(() => expect(backend.calls("startDirectConversation").length + backend.calls("groupsWithPerson").length).toBeGreaterThan(0));
  });
});

describe("starting a chat", () => {
  it("opens the new chat with somebody who has none", async () => {
    show();
    await open();
    await choose(dani);
    await closed();
    expect(backend.calls("startDirectConversation")).toEqual([[expect.any(String), dani.npub, 0]]);
    expect((await screen.findByTestId("chat-title")).textContent).toBe("Dani Roe");
  });

  // m-privacy (1.8.9, #1055): "Default timer for new chats" is the time a chat started here begins with.
  it("starts it with the device's default timer", async () => {
    setDefaultTimerSeconds(86_400);
    show();
    await open();
    await choose(dani);
    await closed();
    expect(backend.calls("startDirectConversation")).toEqual([[expect.any(String), dani.npub, 86_400]]);
  });

  it("is done once, however often it is asked for, and cannot be left meanwhile", async () => {
    let gate = { release: () => {} };
    show({
      before: () => {
        gate = backend.hold("startDirectConversation");
      },
    });
    await open();
    await choose(dani);
    await choose(dani);
    await choose(bo);
    expect(within(await person(dani)).getByRole("img", { name: "Starting chat…" })).toBeTruthy();
    expect(within(await person(bo)).queryByRole("img", { name: "Starting chat…" })).toBeNull();
    await waitFor(() => expect(backend.calls("startDirectConversation")).toHaveLength(1));
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.getByTestId("new-chat-sheet")).toBeTruthy();
    gate.release();
    await closed();
    expect(backend.calls("startDirectConversation")).toHaveLength(1);
    expect(backend.calls("groupsWithPerson")).toHaveLength(1);
  });

  it("offers the chats there are, and opens one", async () => {
    show();
    await open();
    await choose(bo);
    const chooser = await screen.findByTestId("conversation-chooser");
    expect(within(chooser).getByRole("heading", { name: "Chats with Bo Marsh" })).toBeTruthy();
    fireEvent.click(within(chooser).getByText("Chat"));
    await closed();
    expect((await screen.findByTestId("chat-title")).textContent).toBe("Ana");
    expect(backend.calls("startDirectConversation")).toEqual([]);
    expect(backend.calls("createGroup")).toEqual([]);
  });

  it("names and marks the chats, and those put away", async () => {
    const choice = { avatarUrl: null, imageHashHex: null, lastActivityAt: 0, pendingConfirmation: false };
    show({
      overrides: {
        groupsWithPerson: async () =>
          ok({
            shared: [],
            addable: [],
            directChatGroupIdHex: null,
            conversations: [
              { ...choice, groupIdHex: "aa", name: "Boat", isArchived: false, lastActivityAt: 1_600_000_000 },
              { ...choice, groupIdHex: "bb", name: null, isArchived: true },
            ],
          }),
      },
    });
    await open();
    await choose(bo);
    expect((await screen.findByTestId("choice-aa")).textContent).toMatch(/Boat.*2020/);
    expect(screen.getByTestId("choice-bb").textContent).toContain("ChatArchived");
  });

  it("starts a separate chat when asked to", async () => {
    show();
    await open();
    await choose(bo);
    await pressed("start-new");
    await closed();
    expect(backend.calls("createGroup").map(([, name, members]) => [name, members])).toEqual([["", [bo.npub]]]);
    expect(backend.calls("startDirectConversation")).toEqual([]);
  });

  it("goes back to the people from the choice", async () => {
    show();
    await open();
    const row = await person(bo);
    row.focus();
    fireEvent.click(row);
    await screen.findByTestId("conversation-chooser");
    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() => expect(screen.queryByTestId("conversation-chooser")).toBeNull());
    expect(screen.getByTestId("new-chat-sheet")).toBeTruthy();
    expect(document.activeElement).toBe(row);
  });

  it("opens a chat that was made although its row could not be read", async () => {
    const groupIdHex = "0".repeat(31) + "2";
    show({ before: () => backend.fail("createGroup", { code: "CreatedGroupProjectionUnavailable", groupIdHex }) });
    await open();
    await choose(bo);
    await pressed("start-new");
    await closed();
    expect((await screen.findByTestId("chat-title")).textContent).toBe("Ana");
  });

  it("opens nothing in another account", async () => {
    let gate = { release: () => {} };
    show({
      before: () => {
        gate = backend.hold("startDirectConversation");
      },
    });
    await open();
    await choose(dani);
    await waitFor(() => expect(backend.calls("startDirectConversation")).toHaveLength(1));
    act(() => session.setActiveAccount(eli.accountIdHex));
    await closed();
    await act(async () => gate.release());
    await act(() => new Promise((done) => setTimeout(done, 100)));
    expect(session.state().activeAccountRef).toBe(eli.accountIdHex);
    expect(screen.queryByTestId("chat-title")).toBeNull();
    expect(screen.queryByTestId("new-chat-sheet")).toBeNull();
  });
});

describe("a chat that could not be started", () => {
  it("leads to an invitation when the person cannot be reached, and can be tried again", async () => {
    show();
    await open();
    await type(eli.npub);
    await choose(eli);
    const card = await screen.findByTestId("start-prompt-invite");
    expect(card.textContent).toContain("Invite to peoples.chat");
    // 5.2.8, in place of the key package error.
    expect(within(card).getByText("This person can't get messages in peoples.chat yet. Ask them to open the app, or invite them.")).toBeTruthy();
    expect(within(card).getByTestId("share-invite").textContent).toBe("Invite");
    expect(card.textContent).not.toMatch(/relay|key package|npub/i);
    expect(document.activeElement).toBe(card);
    backend.setMemberStatus(eli.accountIdHex, "selected");
    press("retry-start");
    await closed();
    // The attempt is the same one: nothing is looked up again.
    expect(backend.calls("groupsWithPerson")).toHaveLength(1);
    expect(backend.calls("startDirectConversation")).toHaveLength(2);
  });

  it("names the person, and shares a new invite link for them with their name in the text (#393)", async () => {
    const share = vi.fn(async (_: ShareData) => {});
    vi.stubGlobal("navigator", { share });
    show({ before: () => backend.setMemberStatus(dani.accountIdHex, "missingKeyPackage") });
    await open();
    await choose(dani);
    await screen.findByText("Dani Roe can't get messages in peoples.chat yet. Ask them to open the app, or invite them.");
    expect(screen.getByTestId("share-invite").textContent).toBe("Invite Dani Roe");
    press("share-invite");
    await waitFor(() => expect(share).toHaveBeenCalledTimes(1));
    const link = /^Hi Dani Roe, I am on peoples\.chat now\. Tap to chat with me: (https:\/\/on\.peoples\.chat\/npub1\w+#[\w-]{22})$/;
    const first = share.mock.calls[0]?.[0].text?.match(link)?.[1];
    expect(first).toBeDefined();
    // The invite is noted as Dani's, and another press makes another.
    expect(backend.calls("makeInvite").map(([, forName]) => forName)).toEqual(["Dani Roe"]);
    press("share-invite");
    await waitFor(() => expect(share).toHaveBeenCalledTimes(2));
    const second = share.mock.calls[1]?.[0].text?.match(link)?.[1];
    expect(second).toBeDefined();
    expect(second).not.toBe(first);
    expect(toasts.active()).toBeNull();
  });

  it("offers to scan their code beside the invite, on a phone (5.2.8, #401)", async () => {
    window.innerWidth = 390;
    const actions = { scan: vi.fn() };
    show({ actions, before: () => backend.setMemberStatus(dani.accountIdHex, "missingKeyPackage") });
    await open();
    await choose(dani);
    const card = await screen.findByTestId("start-prompt-invite");
    expect(within(card).getByTestId("share-invite").textContent).toBe("Invite Dani Roe");
    within(card).getByTestId("scan-their-code").click();
    expect(actions.scan).toHaveBeenCalledTimes(1);
  });

  it("copies the invitation where nothing can be shared, and says when that fails", async () => {
    const writeText = vi.fn(async () => {});
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    show({ before: () => backend.setMemberStatus(dani.accountIdHex, "invalidKeyPackage") });
    await open();
    await choose(dani);
    await pressed("share-invite");
    await waitFor(() => expect(toasts.active()?.title).toBe("Invite copied"));
    writeText.mockRejectedValueOnce(new Error("no"));
    press("share-invite");
    await waitFor(() => expect(toasts.active()?.title).toBe("Couldn't share the invite"));
  });

  it("does not copy what the user decided not to share", async () => {
    const writeText = vi.fn(async () => {});
    const share = vi.fn(async () => Promise.reject(new DOMException("", "AbortError")));
    vi.stubGlobal("navigator", { share, clipboard: { writeText } });
    show({ before: () => backend.setMemberStatus(dani.accountIdHex, "missingKeyPackage") });
    await open();
    await choose(dani);
    await pressed("share-invite");
    await waitFor(() => expect(share).toHaveBeenCalled());
    expect(writeText).not.toHaveBeenCalled();
  });

  it("says that an app is outdated, and can be dismissed", async () => {
    show({ before: () => backend.setMemberStatus(dani.accountIdHex, "obsoleteKeyPackage") });
    await open();
    await choose(dani);
    const card = await screen.findByTestId("start-prompt-error");
    expect(card.textContent).toContain("Couldn't start chat");
    expect(card.textContent).toContain("Dani Roe needs to update their app before they can be invited.");
    expect(within(card).queryByTestId("share-invite")).toBeNull();
    press("dismiss-prompt");
    expect(screen.queryByTestId("start-prompt-error")).toBeNull();
  });

  it("tries a separate chat again as a separate chat", async () => {
    show({ before: () => backend.setMemberStatus(bo.accountIdHex, "missingInboxRoute") });
    await open();
    await choose(bo);
    await pressed("start-new");
    // An inbox without a usable relay is the 5.2.8 card too, not a relay error.
    const card = await screen.findByTestId("start-prompt-invite");
    expect(card.textContent).toContain("Bo Marsh can't get messages in peoples.chat yet. Ask them to open the app, or invite them.");
    backend.setMemberStatus(bo.accountIdHex, "selected");
    press("retry-start");
    await closed();
    expect(backend.calls("createGroup")).toHaveLength(2);
    expect(backend.calls("startDirectConversation")).toEqual([]);
  });

  it("looks for the chats again when that failed", async () => {
    show({ before: () => backend.fail("groupsWithPerson", { code: "StorageBusy" } as never) });
    await open();
    await choose(bo);
    await screen.findByTestId("start-prompt-error");
    expect(backend.calls("startDirectConversation")).toEqual([]);
    press("retry-start");
    await screen.findByTestId("conversation-chooser");
  });
});

describe("the sheet", () => {
  it("closes with its button and gives the focus back", async () => {
    show();
    const button = await screen.findByTestId("new-chat");
    expect(button.getAttribute("aria-label")).toBe("New chat");
    button.focus();
    fireEvent.click(button);
    const sheet = await screen.findByRole("dialog", { name: "New chat" });
    await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId("people-search")));
    fireEvent.click(within(sheet).getAllByRole("button", { name: "Close" }).at(-1) as HTMLElement);
    await closed();
    expect(document.activeElement).toBe(button);
  });

  it("does not bring up the keyboard of a phone", async () => {
    window.innerWidth = 390;
    show();
    await open();
    await person(bo);
    expect(document.activeElement).not.toBe(screen.getByTestId("people-search"));
  });

  it("shows only the actions that lead somewhere, and a phone's or a computer's", async () => {
    show();
    await open();
    await person(bo);
    for (const id of ["new-group", "add-here", "share-link", "copy-link"]) {
      expect(screen.queryByTestId(`new-chat-${id}`)).toBeNull();
    }
    cleanup();
    const actions = { newGroup: vi.fn(), addHere: vi.fn(), shareLink: vi.fn(), copyLink: vi.fn() };
    show({ actions });
    await open();
    // A computer copies its link (d-new-chat); it does not share it.
    for (const id of ["new-group", "add-here", "copy-link"]) await pressed(`new-chat-${id}`);
    expect(screen.getByTestId("new-chat-add-here").textContent).toContain("Add someone");
    expect(screen.getByTestId("new-chat-copy-link").textContent).toContain("Copy my invite link");
    expect(screen.queryByTestId("new-chat-share-link")).toBeNull();
    cleanup();
    window.innerWidth = 390;
    show({ actions });
    await open();
    await pressed("new-chat-add-here");
    // A phone shares its link from "Add someone", where the code is.
    expect(screen.queryByTestId("new-chat-share-link")).toBeNull();
    expect(screen.queryByTestId("new-chat-copy-link")).toBeNull();
    expect(actions.newGroup).toHaveBeenCalledTimes(1);
    expect(actions.addHere).toHaveBeenCalledTimes(2);
    expect(actions.shareLink).not.toHaveBeenCalled();
    expect(actions.copyLink).toHaveBeenCalledTimes(1);
  });

  it("says that the account could not be opened", async () => {
    show({ before: () => backend.fail("activateAccountScope", { code: "StorageBusy" } as never, 99) });
    await open();
    const sheet = await screen.findByTestId("new-chat-sheet");
    await within(sheet).findByTestId("error-state");
  });
});
