// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-iosTests/OnboardingRecoveryPresentationTests.swift and
// OnboardingRecoveryRemovalTests.swift
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { StrictMode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "../../../app/App";
import { useSession } from "../../../app/context";
import { appScreens, type Screens } from "../../../app/screens";
import type { AccountItem, CommandError } from "../../../backend/backend";
import { BackendProvider } from "../../../backend/context";
import { createFakeBackend, type FakeBackend, fakeAccount, fakePeople } from "../../../backend/fake";
import { SignInProvider, SignUpProvider } from "../context";
import { createFakeIdentityService } from "../fakeService";
import { Onboarding, type OnboardingProps } from "../Onboarding";
import { backendAccounts, exampleNsec } from "../setup/fakeSource";
import { createSignIn, type SignIn } from "../setup/signIn";
import { createSignUp } from "../signUp";
import { createRecovery, profileAddress, readyProfiles } from "./recovery";

const [ava, bo] = fakePeople;
if (!ava || !bo) throw new Error("the fake knows nobody");
const first = fakeAccount(ava.accountIdHex, ava.npub, "first.label");
const second = fakeAccount(bo.accountIdHex, bo.npub, "second.label");
const refused = { code: "OnboardingActionUnavailable" } as CommandError;
const busy = { code: "StorageBusy", details: "" } as CommandError;

let backend: FakeBackend;
let signIn: SignIn;
let adding: OnboardingProps["addingProfile"];
let active: string | null = null;

function show() {
  const signUp = createSignUp({ service: createFakeIdentityService() });
  const screens: Screens = {
    ...appScreens,
    Onboarding: () => <Onboarding terms={null} />,
    sections: {
      ...appScreens.sections,
      chats: {
        List: function List() {
          active = useSession().activeAccountRef;
          return adding ? <Onboarding terms={null} addingProfile={adding} /> : <p>Signed in</p>;
        },
      },
    },
  };
  render(
    <StrictMode>
      <BackendProvider backend={backend}>
        <SignUpProvider signUp={signUp}>
          <SignInProvider signIn={signIn}>
            <App screens={screens} accounts={signIn.accounts(backendAccounts(backend))} />
          </SignInProvider>
        </SignUpProvider>
      </BackendProvider>
    </StrictMode>,
  );
}

const press = async (testId: string) => fireEvent.click(await screen.findByTestId(testId));
const card = (account: AccountItem, kind: "broken" | "ready" = "broken") => screen.findByTestId(`${kind}-${account.accountIdHex}`);
const pressIn = async (account: AccountItem, testId: string) => fireEvent.click(within(await card(account)).getByTestId(testId));
const answer = async (choice: "confirm" | "cancel") =>
  fireEvent.click(within(await screen.findByTestId("recovery-question")).getByTestId(choice));

async function open(broken: AccountItem[], others: AccountItem[] = []) {
  backend.setAccounts([...broken, ...others]);
  for (const { accountIdHex } of broken) backend.setOnboarding(accountIdHex, "recoveryRequired");
  show();
  await press("sign-in");
}

beforeEach(() => {
  localStorage.clear();
  adding = undefined;
  active = null;
  backend = createFakeBackend();
  signIn = createSignIn({ backend });
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("the profiles ready to sign in", () => {
  const out = (account: AccountItem, change: Partial<AccountItem> = {}) => ({ ...account, signedOut: true, ...change });
  const none = new Set<string>();

  it("are those that are signed out, with or without a reset in this session", () => {
    expect(readyProfiles([out(first)], [], none)).toEqual([out(first)]);
    expect(readyProfiles([out(first)], [out(first)], none)).toEqual([out(first)]);
  });

  it("are not those signed in since they were reset", () => {
    expect(readyProfiles([first], [out(first)], none)).toEqual([]);
  });

  it("include one that was reset and could not be listed again", () => {
    expect(readyProfiles([], [out(first)], none)).toEqual([out(first)]);
  });

  it("are not broken, unfinished or signed for elsewhere", () => {
    expect(readyProfiles([out(first)], [], new Set([first.accountIdHex]))).toEqual([]);
    expect(readyProfiles([out(second, { localSigning: false, externalSigning: true })], [], none)).toEqual([]);
  });
});

describe("a profile's address", () => {
  it("is shown only for what it is", () => {
    expect(profileAddress(" Ava@Example.com ")).toBe("ava@example.com");
    for (const wrong of [null, undefined, "", "example.com", "a@b@example.com", "a@localhost", "a\u{202e}@example.com", `${"a".repeat(250)}@example.com`]) {
      expect(profileAddress(wrong), String(wrong)).toBeNull();
    }
  });
});

describe("signing in with profiles that cannot be opened", () => {
  it("shows them first, by what their owner published", async () => {
    await open([first], [{ ...second, signedOut: true }]);
    await screen.findByTestId("recovery-screen");
    const heading = screen.getByRole("heading", { level: 1, name: "Sign-In Recovery" });
    // By an effect, after it is drawn.
    await waitFor(() => expect(document.activeElement).toBe(heading));
    expect(screen.getByRole("heading", { level: 2, name: "Reset setup to sign in again" })).toBeTruthy();
    expect(screen.getByTestId("recovery-broken").textContent).toContain("We couldn’t restore this profile’s saved sign-in setup.");
    expect(screen.getByTestId("recovery-ready").textContent).toContain("Sign in with this profile’s private key.");
    const text = (await card(first)).textContent ?? "";
    expect(text).toContain("Ava");
    expect(text).not.toContain("first.label");
    expect(text).toContain(`${ava.npub.slice(0, 14)}…${ava.npub.slice(-4)}`);
  });

  it("says when there are several, and names none without a name", async () => {
    vi.spyOn(backend.commands, "cachedIdentities").mockRejectedValue(new Error("no"));
    await open([first, second]);
    await screen.findByTestId("recovery-screen");
    expect(screen.getByTestId("recovery-broken").textContent).toContain("Choose Recover Setup for the profile you want to use");
    expect((await card(first)).textContent).toContain("Unnamed profile");
    expect(screen.queryByTestId("recovery-ready")).toBeNull();
  });

  it("shows that it loads, and the form when they cannot be read", async () => {
    const gate = backend.hold("cachedIdentities");
    await open([first]);
    expect(await screen.findByText("Loading profiles…")).toBeTruthy();
    gate.release();
    await screen.findByTestId("recovery-screen");
    await press("onboarding-back");
    backend.fail("listAccounts", busy, 9);
    await press("sign-in");
    expect(await screen.findByTestId("key")).toBeTruthy();
  });

  it("leads to the form for another account, and back", async () => {
    await open([first]);
    await press("sign-in-other");
    await screen.findByTestId("key");
    expect(screen.queryByTestId("recovery-identity")).toBeNull();
    await press("onboarding-back");
    await screen.findByTestId("recovery-screen");
    await press("onboarding-back");
    expect(await screen.findByTestId("welcome")).toBeTruthy();
  });

  it("asks for the key of the profile that was chosen", async () => {
    await open([], [{ ...first, signedOut: true }]);
    await press("ready-sign-in");
    expect((await screen.findByTestId<HTMLInputElement>("key")).placeholder).toBe("Enter this profile’s private key");
    expect(screen.getByTestId("recovery-identity").textContent).toContain("Ava");
  });

  it("shows a profile that a failed import left to recover", async () => {
    backend.setAccounts([]);
    show();
    await press("sign-in");
    await screen.findByTestId("key");
    backend.fail("beginOnboarding", refused);
    fireEvent.change(screen.getByTestId("key"), { target: { value: exampleNsec } });
    const gate = backend.hold("beginOnboarding");
    await press("submit-key");
    act(() => backend.setAccounts([first]));
    act(() => backend.setOnboarding(first.accountIdHex, "recoveryRequired"));
    // The form stays while it runs.
    expect(screen.getByTestId("key")).toBeTruthy();
    gate.release();
    expect(await screen.findByTestId("recovery-screen")).toBeTruthy();
  });

  it("is there when a profile is added, and leaves the other one open", async () => {
    adding = { onClose: () => {}, onDone: () => {} };
    await open([first], [second]);
    await pressIn(first, "recover");
    await answer("confirm");
    await card(first, "ready");
    expect(active).toBe(second.accountIdHex);
  });
});

describe("recovering a setup", () => {
  it("asks, resets it, and leaves the profile ready for its key", async () => {
    await open([first]);
    await pressIn(first, "recover");
    const question = await screen.findByTestId("recovery-question");
    expect(question.textContent).toContain("Recover Sign-In Setup?");
    expect(question.textContent).toContain("Only the latest recovery record is kept. Nothing on relays changes.");
    expect(document.activeElement).toBe(within(question).getByTestId("cancel"));
    await answer("cancel");
    expect(backend.calls("recoverOnboarding")).toEqual([]);

    await pressIn(first, "recover");
    const gate = backend.hold("recoverOnboarding");
    await answer("confirm");
    const buttons = within(await card(first));
    expect(buttons.getByTestId("recover").getAttribute("aria-busy")).toBe("true");
    expect(buttons.getByTestId<HTMLButtonElement>("remove").disabled).toBe(true);
    expect(screen.getByTestId<HTMLButtonElement>("sign-in-other").disabled).toBe(true);
    expect(screen.getByTestId<HTMLButtonElement>("onboarding-back").disabled).toBe(true);
    gate.release();
    await card(first, "ready");
    expect(backend.calls("recoverOnboarding")).toEqual([[first.accountIdHex, true]]);
    expect(screen.queryByTestId("recovery-broken")).toBeNull();
    expect(signIn.setup()).toBeNull();

    // Its key begins a new setup.
    await press("ready-sign-in");
    fireEvent.change(await screen.findByTestId("key"), { target: { value: exampleNsec } });
    await press("submit-key");
    await screen.findByTestId("account-setup");
    expect(signIn.setup()?.accountIdHex).toBe(first.accountIdHex);
  });

  it("is done even when the accounts cannot be read afterwards", async () => {
    await open([first]);
    await pressIn(first, "recover");
    const gate = backend.hold("recoverOnboarding");
    await answer("confirm");
    backend.fail("listOnboarding", busy, 20);
    gate.release();
    await card(first, "ready");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("says when it failed, and can be tried again", async () => {
    await open([first, second]);
    backend.fail("recoverOnboarding", busy);
    await pressIn(first, "recover");
    await answer("confirm");
    expect(await within(await card(first)).findByRole("alert")).toBeTruthy();
    expect((await card(first)).textContent).toContain("Couldn’t recover setup. Try again.");
    expect((await card(second)).textContent).not.toContain("Couldn’t");
    await pressIn(first, "recover");
    await answer("confirm");
    await card(first, "ready");
  });

  it("that was done elsewhere is no failure, and one that is refused is", async () => {
    await open([first]);
    await screen.findByTestId("recovery-screen");
    backend.fail("recoverOnboarding", refused);
    await pressIn(first, "recover");
    await answer("confirm");
    expect(await screen.findByText("Couldn’t recover setup. Try again.")).toBeTruthy();
    act(() => backend.setOnboarding(first.accountIdHex, null));
    await pressIn(first, "recover");
    await answer("confirm");
    // It is an account like any other again, and the user chooses it.
    expect(await screen.findByTestId("root-profileSelection")).toBeTruthy();
  });
});

describe("removing a profile", () => {
  it("asks, resets it so that nothing published changes, and removes only that one", async () => {
    await open([first, second]);
    await pressIn(first, "remove");
    const question = await screen.findByTestId("recovery-question");
    expect(question.textContent).toContain("Remove Profile from This Device?");
    expect(question.textContent).toContain("Published data stays on relays.");
    await answer("confirm");
    await waitFor(() => expect(screen.queryByTestId(`broken-${first.accountIdHex}`)).toBeNull());
    expect(await card(second)).toBeTruthy();
    expect(backend.calls("recoverOnboarding")).toEqual([[first.accountIdHex, true]]);
    expect(backend.calls("removeAccount")).toEqual([[first.accountIdHex]]);
    expect(screen.queryByTestId("recovery-ready")).toBeNull();
  });

  it("of the last one leads to the form, and says so", async () => {
    await open([{ ...first, signedOut: true }]);
    await pressIn(first, "remove");
    await answer("confirm");
    expect((await screen.findByTestId("sign-in-message")).textContent).toBe("Profile removed from this device.");
    // It was signed out already.
    expect(backend.calls("recoverOnboarding")).toEqual([]);
    await press("onboarding-back");
    expect(await screen.findByTestId("welcome")).toBeTruthy();
  });

  it("that failed half way can be tried again, or kept", async () => {
    await open([first]);
    backend.fail("removeAccount", busy);
    await pressIn(first, "remove");
    await answer("confirm");
    expect(await screen.findByText("Couldn’t remove this profile. Try again.")).toBeTruthy();
    // Reset, but still to be removed.
    expect(await card(first)).toBeTruthy();
    backend.fail("removeAccount", busy);
    await pressIn(first, "remove");
    await answer("confirm");
    expect(await screen.findByText("Couldn’t remove this profile. Try again.")).toBeTruthy();
    expect(backend.calls("recoverOnboarding")).toHaveLength(1);
    await pressIn(first, "recover");
    await answer("confirm");
    await card(first, "ready");
    expect(backend.calls("recoverOnboarding")).toHaveLength(1);
  });

  it("never removes one that was repaired meanwhile, that is open, or that signs elsewhere", async () => {
    backend.setAccounts([first]);
    backend.setOnboarding(first.accountIdHex, "recoveryRequired");
    const recovery = createRecovery({ backend, isActive: ({ accountIdHex }) => accountIdHex === second.accountIdHex });
    await recovery.load();
    backend.setOnboarding(first.accountIdHex, null);
    expect(await recovery.run("remove", first)).toBe(false);
    expect(recovery.state().failure).toBeNull();
    expect(await recovery.run("remove", second)).toBe(false);
    expect(await recovery.run("remove", { ...first, localSigning: false })).toBe(false);
    expect(backend.calls("removeAccount")).toEqual([]);
    expect(backend.calls("recoverOnboarding")).toEqual([]);
  });

  it("runs one at a time", async () => {
    backend.setAccounts([first, second]);
    for (const { accountIdHex } of [first, second]) backend.setOnboarding(accountIdHex, "recoveryRequired");
    const recovery = createRecovery({ backend });
    await recovery.load();
    const running = recovery.run("recover", first);
    expect(await recovery.run("remove", second)).toBe(false);
    expect(await running).toBe(true);
    expect(recovery.state().broken.map(({ account }) => account.accountIdHex)).toEqual([second.accountIdHex]);
  });
});
