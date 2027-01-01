// SPDX-License-Identifier: AGPL-3.0-only
// "Bring your people", step 2 of a sign-up on a phone, and the notifications question that moved behind it (#397).
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { StrictMode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "../../app/App";
import { useSession } from "../../app/context";
import { appScreens, type Screens } from "../../app/screens";
import type { Account } from "../../app/session";
import { BackendProvider } from "../../backend/context";
import { unwrap } from "../../backend/call";
import { createFakeBackend, type FakeBackend, fakeAccount, fakePeople, fakePhone } from "../../backend/fake";
import type { FakePhone } from "../../backend/fake/areas/phone";
import { fakeShare } from "../../backend/fake/areas/share";
import { twoColumnsFrom } from "../../shell/layout";
import { inviteSentOwedKey, questionOwedKey, sharedOrSent } from "../notifications/question";
import { SignUpProvider } from "./context";
import { Onboarding, type OnboardingProps } from "./Onboarding";
import { createSignUp } from "./signUp";
import { bringPeopleKey, createBringPeopleStep } from "./bringPeopleStep";
import { backendAccounts } from "./setup/fakeSource";

// jsdom loads no pictures, so no stamp can be drawn; who signs up goes on without one. The browser tests draw them.
vi.mock("./stampPhoto", () => ({
  suggestedStamp: () => ({ pattern: "weave", ink: "leaf" }),
  stampPhoto: vi.fn(async () => Promise.reject(new Error("no pictures here"))),
}));

const [ava] = fakePeople;
if (!ava) throw new Error("the fake knows nobody");
const self: Account = { accountRef: ava.accountIdHex, accountIdHex: ava.accountIdHex, displayName: "Ava", signedOut: false };

let backend: FakeBackend;

/** The account the sign-up made: the last of the back end's. */
const made = async () => (await unwrap(backend.commands.listAccounts())).accounts.at(-1);

function resize(width: number) {
  Object.defineProperty(window, "innerWidth", { configurable: true, value: width });
  window.dispatchEvent(new Event("resize"));
}

const press = (id: string) => fireEvent.click(screen.getByTestId(id));
const owedQuestion = () => JSON.parse(localStorage.getItem(questionOwedKey) ?? "[]") as string[];

/** The sign-up on the fake back end, its list a line that says who is signed in. */
function signUpApp(props: OnboardingProps = {}) {
  const signUp = createSignUp({ backend, photos: { open: vi.fn(), crop: vi.fn() } });
  const screens: Screens = {
    ...appScreens,
    Onboarding: () => <Onboarding {...props} />,
    sections: {
      ...appScreens.sections,
      chats: {
        List: function List() {
          return <p data-testid="signed-in">Signed in as {useSession().activeAccountRef}</p>;
        },
      },
    },
  };
  render(
    <StrictMode>
      <BackendProvider backend={backend}>
        <SignUpProvider signUp={signUp}>
          <App screens={screens} accounts={signUp.accounts(backendAccounts(backend))} />
        </SignUpProvider>
      </BackendProvider>
    </StrictMode>,
  );
}

async function signUpAs(name: string) {
  fireEvent.click(await screen.findByTestId("create-account"));
  await screen.findByTestId("continue");
  fireEvent.change(screen.getByTestId("name"), { target: { value: name } });
}

/** The whole app on a phone, signed in as Ava, as a start of the app finds it. */
function appOnPhone(phone: FakePhone = fakePhone()) {
  backend = createFakeBackend({}, { phone, seedChats: () => [] });
  const signUp = createSignUp({ backend, bringPeople: createBringPeopleStep() });
  render(
    <StrictMode>
      <BackendProvider backend={backend}>
        <SignUpProvider signUp={signUp}>
          <App accounts={{ load: async () => [self] }} />
        </SignUpProvider>
      </BackendProvider>
    </StrictMode>,
  );
}

/** What an earlier run left: Ava owes the step, the question, and "Invite sent" (#409). */
function leftByASignUp() {
  localStorage.setItem(bringPeopleKey, JSON.stringify({ accountIdHex: self.accountIdHex, returned: false }));
  localStorage.setItem(questionOwedKey, JSON.stringify([self.accountIdHex]));
  localStorage.setItem(inviteSentOwedKey, JSON.stringify([self.accountIdHex]));
}
const owedInviteSent = () => JSON.parse(localStorage.getItem(inviteSentOwedKey) ?? "[]") as string[];

beforeEach(() => {
  localStorage.clear();
  backend = createFakeBackend();
  backend.setAccounts([]);
  resize(390);
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  resize(1024);
});

describe("after Create profile on a phone", () => {
  it("is step 2 of 2, with the card's wording, and Create profile is step 1 of 2", async () => {
    signUpApp();
    await signUpAs("Ada");
    expect(screen.getByTestId("create-profile-step").textContent).toBe("Step 1 of 2");
    press("continue");
    const step = within(await screen.findByTestId("bring-people"));
    expect(step.getByRole("heading", { level: 1 }).textContent).toBe("Hi Ada!");
    expect(step.getByTestId("bring-people-step").textContent).toBe("Step 2 of 2");
    expect(step.getByText("It’s better with your people. Send them your link, and they’ll find you here.")).toBeTruthy();
    expect(step.getByTestId("bring-people-share").textContent).toBe("Send my link");
    expect(step.getByTestId("bring-people-here").textContent).toBe("Add someone");
    expect(step.getByTestId("bring-people-later").textContent).toBe("Do this later");
    // No groups until group links exist, and no way back to the profile that is made.
    expect(step.queryByText(/group/i)).toBeNull();
    expect(screen.queryByTestId("onboarding-back")).toBeNull();
    expect(screen.queryByTestId("signed-in")).toBeNull();
  });

  it("Do this later lands on the chat list, for good", async () => {
    signUpApp();
    await signUpAs("Ada");
    press("continue");
    await screen.findByTestId("bring-people");
    press("bring-people-later");
    expect((await screen.findByTestId("signed-in")).textContent).toBe(`Signed in as ${(await made())?.label}`);
    expect(screen.queryByTestId("bring-people")).toBeNull();
    expect(localStorage.getItem(bringPeopleKey)).toBeNull();
  });

  it("does not ask to notify: the new account owes the question until it shares or sends", async () => {
    signUpApp();
    await signUpAs("Ada");
    press("continue");
    await screen.findByTestId("bring-people");
    press("bring-people-later");
    await screen.findByTestId("signed-in");
    const account = await made();
    expect(owedQuestion()).toEqual([account?.accountIdHex]);
    // And its first invite ends on "Invite sent" (#409).
    expect(owedInviteSent()).toEqual([account?.accountIdHex]);
    expect(backend.calls("askToNotify")).toEqual([]);
  });
});

describe("no step", () => {
  it("when a profile is added beside another, nor its Step 1 of 2", async () => {
    const other = "1".repeat(64);
    backend.setAccounts([fakeAccount(other, "npub1other", "Other")]);
    const onDone = vi.fn();
    const signUp = createSignUp({ backend, photos: { open: vi.fn(), crop: vi.fn() } });
    render(
      <BackendProvider backend={backend}>
        <SignUpProvider signUp={signUp}>
          <App
            accounts={signUp.accounts(backendAccounts(backend))}
            screens={{
              ...appScreens,
              sections: {
                ...appScreens.sections,
                chats: { List: () => <Onboarding addingProfile={{ onClose: () => {}, onDone }} /> },
              },
            }}
          />
        </SignUpProvider>
      </BackendProvider>,
    );
    await signUpAs("Alma");
    expect(screen.queryByTestId("create-profile-step")).toBeNull();
    press("continue");
    await waitFor(() => expect(onDone).toHaveBeenCalledOnce());
    expect(screen.queryByTestId("bring-people")).toBeNull();
    expect(localStorage.getItem(bringPeopleKey)).toBeNull();
    // It is new here all the same, and is asked once it shares or sends.
    const account = await made();
    expect(account?.accountIdHex).not.toBe(other);
    expect(owedQuestion()).toEqual([account?.accountIdHex]);
  });

  it("after a profile made from an invite (#398), nor its Step 1 of 2", async () => {
    const invite = { npub: fakePeople[1]?.npub ?? "", token: "Ab-_0123456789abcdefgh" };
    await backend.commands.sendSignUp({ type: "holdInvite", invite });
    signUpApp();
    await screen.findByTestId("invited-welcome");
    expect(screen.queryByTestId("create-profile-step")).toBeNull();
    fireEvent.change(screen.getByTestId("name"), { target: { value: "Nora" } });
    press("continue");
    await screen.findByTestId("signed-in");
    expect(screen.queryByTestId("bring-people")).toBeNull();
    expect(localStorage.getItem(bringPeopleKey)).toBeNull();
  });

  it("on a computer: the list opens, and Create profile has no step", async () => {
    resize(twoColumnsFrom + 380);
    signUpApp();
    await signUpAs("Ada");
    expect(screen.queryByTestId("create-profile-step")).toBeNull();
    press("continue");
    await screen.findByTestId("signed-in");
    expect(screen.queryByTestId("bring-people")).toBeNull();
    expect(localStorage.getItem(bringPeopleKey)).toBeNull();
  });
});

describe("a restart during the step", () => {
  it("returns to it once, and not again", async () => {
    leftByASignUp();
    appOnPhone();
    await screen.findByTestId("bring-people");
    cleanup();

    appOnPhone();
    await screen.findByTestId("chats");
    expect(screen.queryByTestId("bring-people")).toBeNull();
    expect(localStorage.getItem(bringPeopleKey)).toBeNull();
  });

  it("is only for the account that owes it", async () => {
    localStorage.setItem(bringPeopleKey, JSON.stringify({ accountIdHex: "ab".repeat(32), returned: false }));
    appOnPhone();
    await screen.findByTestId("chats");
    expect(screen.queryByTestId("bring-people")).toBeNull();
  });
});

describe("Send my link", () => {
  it("opens the share sheet with a new invite in one tap, then Invite sent, whose Go to my chats asks to notify (#409)", async () => {
    leftByASignUp();
    const phone = fakePhone();
    appOnPhone(phone);
    await waitFor(() => expect(screen.getByTestId<HTMLButtonElement>("bring-people-share").disabled).toBe(false));
    expect(backend.calls("askToNotify")).toEqual([]);
    press("bring-people-share");
    const sent = within(await screen.findByTestId("invite-sent"));
    expect(backend.calls("makeInvite")).toHaveLength(1);
    expect(phone.share.shared.at(-1)).toMatchObject({ text: expect.stringMatching(/^I am on peoples\.chat now\. Tap to chat with me: https:\/\/on\.peoples\.chat\//) });
    expect(sent.getByRole("heading", { level: 1 }).textContent).toBe("Invite sent");
    expect(sent.getByTestId("invite-sent-reason").textContent).toBe(
      "To hear when they join, allow notifications. Your phone asks you next.",
    );
    // The reason first: the system asks after Go to my chats.
    expect(backend.calls("askToNotify")).toEqual([]);
    expect(sent.getByTestId("invite-sent-done").textContent).toBe("Go to my chats");
    press("invite-sent-done");
    await waitFor(() => expect(backend.calls("askToNotify")).toEqual([[self.accountRef]]));
    expect(screen.queryByTestId("invite-sent")).toBeNull();
    expect(screen.getByTestId("chats")).toBeTruthy();
    expect(localStorage.getItem(bringPeopleKey)).toBeNull();
    expect(owedQuestion()).toEqual([]);
    expect(owedInviteSent()).toEqual([]);
  });

  it("stays on the step when the share sheet is closed, and asks nothing", async () => {
    leftByASignUp();
    appOnPhone(fakePhone({ share: fakeShare({ answer: { type: "shared", completed: false } }) }));
    await waitFor(() => expect(screen.getByTestId<HTMLButtonElement>("bring-people-share").disabled).toBe(false));
    press("bring-people-share");
    await waitFor(() => expect(backend.calls("makeInvite")).toHaveLength(1));
    await waitFor(() => expect(screen.getByTestId<HTMLButtonElement>("bring-people-share").disabled).toBe(false));
    expect(screen.getByTestId("bring-people")).toBeTruthy();
    expect(backend.calls("askToNotify")).toEqual([]);
    expect(owedQuestion()).toEqual([self.accountIdHex]);
    expect(screen.queryByTestId("invite-sent")).toBeNull();
    expect(owedInviteSent()).toEqual([self.accountIdHex]);
  });
});

describe("Add someone who is here", () => {
  it("opens that screen over the chat list", async () => {
    leftByASignUp();
    appOnPhone();
    fireEvent.click(await screen.findByTestId("bring-people-here"));
    await screen.findByTestId("add-here");
    expect(screen.getByTestId("chats")).toBeTruthy();
    expect(screen.queryByTestId("bring-people")).toBeNull();
  });
});

describe("the notifications question", () => {
  it("is asked once, at the first share or message, and never for an account that does not owe it", async () => {
    localStorage.setItem(questionOwedKey, JSON.stringify([self.accountIdHex]));
    appOnPhone(fakePhone({ notificationPermission: "notDetermined", notificationAnswer: "granted" }));
    await screen.findByTestId("chats");
    expect(backend.calls("askToNotify")).toEqual([]);
    act(() => sharedOrSent());
    await waitFor(() => expect(backend.calls("askToNotify")).toEqual([[self.accountRef]]));
    act(() => sharedOrSent());
    await act(() => Promise.resolve());
    expect(backend.calls("askToNotify")).toHaveLength(1);
    const settings = await backend.commands.notificationSettings(self.accountRef);
    expect(settings).toMatchObject({ status: "ok", data: { localNotificationsEnabled: true } });
    expect((await backend.commands.pushStatus()).status === "ok").toBe(true);
  });

  it("is not asked for an account that was there before", async () => {
    appOnPhone();
    await screen.findByTestId("chats");
    act(() => sharedOrSent());
    act(() => sharedOrSent("invite"));
    await act(() => Promise.resolve());
    expect(backend.calls("askToNotify")).toEqual([]);
    // Nor does its invite end on "Invite sent": that is a new account's first.
    expect(screen.queryByTestId("invite-sent")).toBeNull();
  });
});

describe("Invite sent (#409, board 7.1.6)", () => {
  it("ends only the first invite, and a second share asks nothing more", async () => {
    localStorage.setItem(questionOwedKey, JSON.stringify([self.accountIdHex]));
    localStorage.setItem(inviteSentOwedKey, JSON.stringify([self.accountIdHex]));
    appOnPhone();
    await screen.findByTestId("chats");
    act(() => sharedOrSent("invite"));
    await screen.findByTestId("invite-sent");
    // Shown once, over a restart too.
    expect(owedInviteSent()).toEqual([]);
    press("invite-sent-done");
    await waitFor(() => expect(backend.calls("askToNotify")).toHaveLength(1));
    act(() => sharedOrSent("invite"));
    await act(() => Promise.resolve());
    expect(screen.queryByTestId("invite-sent")).toBeNull();
    expect(backend.calls("askToNotify")).toHaveLength(1);
  });

  it("after a first message, which asked already, has no reason and asks nothing", async () => {
    localStorage.setItem(questionOwedKey, JSON.stringify([self.accountIdHex]));
    localStorage.setItem(inviteSentOwedKey, JSON.stringify([self.accountIdHex]));
    appOnPhone();
    await screen.findByTestId("chats");
    act(() => sharedOrSent("message"));
    await waitFor(() => expect(backend.calls("askToNotify")).toHaveLength(1));
    act(() => sharedOrSent("invite"));
    const sent = within(await screen.findByTestId("invite-sent"));
    expect(sent.getByTestId("invite-sent-text").textContent).toBe("Whoever opens your link lands in a chat with you.");
    expect(sent.queryByTestId("invite-sent-reason")).toBeNull();
    press("invite-sent-done");
    await waitFor(() => expect(screen.queryByTestId("invite-sent")).toBeNull());
    expect(backend.calls("askToNotify")).toHaveLength(1);
  });

  it("Go to my chats leads to the chats from another section", async () => {
    localStorage.setItem(inviteSentOwedKey, JSON.stringify([self.accountIdHex]));
    appOnPhone();
    await screen.findByTestId("chats");
    press("tab-calls");
    await waitFor(() => expect(screen.queryByTestId("chats")).toBeNull());
    act(() => sharedOrSent("invite"));
    await screen.findByTestId("invite-sent");
    press("invite-sent-done");
    await screen.findByTestId("chats");
  });
});
