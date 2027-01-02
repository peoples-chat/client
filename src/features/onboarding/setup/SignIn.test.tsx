// SPDX-License-Identifier: AGPL-3.0-only
// Partly translated from White Noise: whitenoise-ios/whitenoise-iosTests/AccountSetupTests.swift
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { StrictMode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "../../../app/App";
import { useSession } from "../../../app/context";
import { appScreens, type Screens } from "../../../app/screens";
import type { CommandError, OnboardingFinding, OnboardingSnapshot, OnboardingStep } from "../../../backend/backend";
import { unwrap } from "../../../backend/call";
import { BackendProvider } from "../../../backend/context";
import {
  createFakeBackend,
  type FakeBackend,
  type FakeSetup,
  fakeAccount,
  fakeCostlyKey,
  fakeKeyPassword,
  fakeOnboarding,
  fakeOnboardingProposal,
  fakeOnboardingStep,
  fakeOpenedKey,
  fakePeople,
  fakePhone,
  fakeProtectedKey,
  ok,
} from "../../../backend/fake";
import { toasts } from "../../../ui";
import { SignInProvider, SignUpProvider } from "../context";
import { Onboarding, type OnboardingProps } from "../Onboarding";
import { createSignUp } from "../signUp";
import { exampleNsec } from "./fakeSource";
import { createSignIn, type SignIn } from "./signIn";

const person = fakePeople[0];
const other = fakePeople[1];
if (!person || !other) throw new Error("the fake knows nobody");
const id = person.accountIdHex;
const account = fakeAccount(id, person.npub, "Ava Lind");

let backend: FakeBackend;
let signIn: SignIn;
let active: string | null = null;
let adding: OnboardingProps["addingProfile"];

function show() {
  const signUp = createSignUp({ backend });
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
            <App screens={screens} />
          </SignInProvider>
        </SignUpProvider>
      </BackendProvider>
    </StrictMode>,
  );
}

const press = async (testId: string) => fireEvent.click(await screen.findByTestId(testId));
/** The button can be pressed once the core said what the field holds. */
const submitKey = async () => {
  await waitFor(() => expect(screen.getByTestId<HTMLButtonElement>("submit-key").disabled).toBe(false));
  fireEvent.click(screen.getByTestId("submit-key"));
};
const field = () => screen.getByTestId<HTMLInputElement>("key");
const type = (value: string) => fireEvent.change(field(), { target: { value } });
const button = (testId: string) => screen.getByTestId<HTMLButtonElement>(testId);
const callout = async () => (await screen.findByTestId("setup-callout")).textContent;
const title = () => screen.getByRole("heading", { level: 1 }).textContent;

/** `beside`: there are profiles to choose from first. */
async function openForm(beside = false) {
  show();
  await press("sign-in");
  if (beside) await press("sign-in-other");
  await screen.findByTestId("key");
}

async function submit(value = exampleNsec) {
  type(value);
  await submitKey();
}

/** The app starts with this setup under way. */
async function resume(setup: OnboardingSnapshot) {
  backend.setAccounts([account]);
  backend.setOnboarding(id, setup);
  show();
  await screen.findByTestId("account-setup");
}

const passed = (...steps: OnboardingStep[]) => Object.fromEntries(steps.map((step) => [step, "passed" as const]));

function waitingFor(
  step: OnboardingStep,
  change: Parameters<typeof fakeOnboardingStep>[2] = {},
  more: Partial<FakeSetup> = {},
) {
  const order: OnboardingStep[] = ["profile", "follows", "relays", "inboxRelays", "singleDevice", "keyPackage"];
  const before = order.slice(0, order.indexOf(step));
  const setup = fakeOnboarding(id, passed(...before), more);
  const steps = setup.steps.map((it) => (it.step === step ? fakeOnboardingStep(step, change.status ?? "needsInput", change) : it));
  // Through the fake again, which plans the relay steps as the core does.
  return fakeOnboarding(id, {}, { ...setup, steps });
}

const clipboard = (readText: () => Promise<string>) =>
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { readText } });
const review = () => press("review");
const answer = async (testId: string, choice: "confirm" | "cancel") => {
  const dialog = within(await screen.findByTestId(testId));
  fireEvent.click(dialog.getByTestId(choice));
};

beforeEach(() => {
  localStorage.clear();
  toasts.dismiss();
  active = null;
  adding = undefined;
  backend = createFakeBackend();
  backend.setAccounts([]);
  signIn = createSignIn({ backend });
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("the key's field", () => {
  it("takes a private key only, and hides it", async () => {
    await openForm();
    expect(document.activeElement).toBe(field());
    expect(field().type).toBe("password");
    // "Profile key", with the hint of board 5.1.2 (#1051); the error keeps White Noise's "private key".
    expect(screen.getByLabelText("Profile key")).toBe(field());
    expect(field().placeholder).toBe("Your profile key");
    expect(
      screen.getByText(
        "The long code you saved. On your other phone you find it in Settings, your profile, Back up your profile.",
      ),
    ).toBeTruthy();
    expect(screen.queryByText(/Private Key|It starts with nsec/)).toBeNull();
    expect(button("submit-key").disabled).toBe(true);
    // What the field holds is the core's to say: nothing is called wrong before it answered.
    for (const wrong of ["nsec1wrong", person.npub, id]) {
      type(wrong);
      expect(button("submit-key").disabled).toBe(true);
      await waitFor(() => expect(backend.calls("classifyKeyInput").at(-1)).toEqual([wrong, "field"]));
      expect((await screen.findByRole("alert")).textContent).toBe("That profile key isn't valid. Check it and try again.");
      expect(button("submit-key").disabled).toBe(true);
    }
    fireEvent.keyDown(field(), { key: "Enter" });
    await act(async () => {});
    expect(backend.calls("beginOnboarding")).toEqual([]);
    type(exampleNsec);
    await waitFor(() => expect(button("submit-key").disabled).toBe(false));
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("shows the key on request, and hides the next one", async () => {
    await openForm();
    expect(screen.queryByTestId("key-reveal")).toBeNull();
    type(exampleNsec);
    fireEvent.click(screen.getByRole("button", { name: "Show profile key" }));
    expect(field().type).toBe("text");
    expect(screen.getByRole("button", { name: "Hide profile key" })).toBeTruthy();
    await press("key-clear");
    expect(field().value).toBe("");
    expect(field().type).toBe("password");
    expect(document.activeElement).toBe(field());
  });

  it("takes a pasted key that was wrapped, and leaves typed spaces", async () => {
    const readText = vi.fn(async () => ` ${exampleNsec.slice(0, 20)}\n  ${exampleNsec.slice(20)}`);
    clipboard(readText);
    await openForm();
    await press("key-paste");
    await waitFor(() => expect(field().value).toBe(exampleNsec));
    type("");
    type("n");
    type("n ");
    expect(field().value).toBe("n ");
    type(`n  ${exampleNsec}`);
    expect(field().value).toBe(`n${exampleNsec}`);
  });

  it("stays as it is when the clipboard is refused", async () => {
    clipboard(() => Promise.reject(new Error("no")));
    await openForm();
    await press("key-paste");
    await act(async () => {});
    expect(field().value).toBe("");
  });

  it("is empty before anything is waited for, and one import runs at a time", async () => {
    await openForm();
    const gate = backend.hold("beginOnboarding");
    type(exampleNsec);
    await waitFor(() => expect(button("submit-key").disabled).toBe(false));
    const form = field().closest("form") as HTMLFormElement;
    fireEvent.submit(form);
    fireEvent.submit(form);
    expect(field().value).toBe("");
    expect(field().disabled).toBe(true);
    expect(button("submit-key").getAttribute("aria-busy")).toBe("true");
    expect(button("onboarding-back").disabled).toBe(true);
    expect(screen.getByRole("status").textContent).toBe("Signing in");
    gate.release();
    await screen.findByTestId("account-setup");
    expect(backend.calls("beginOnboarding")).toEqual([[exampleNsec]]);
    expect(document.body.innerHTML).not.toContain(exampleNsec);
  });

  describe("pasted, goes from the clipboard (SensitiveClipboard)", () => {
    /** The user copied the key in another app. */
    const copied = (text = exampleNsec) => {
      backend.clipboard.copy(text);
      clipboard(async () => text);
    };

    it("after the sign-in, pasted with the button", async () => {
      copied();
      await openForm();
      await press("key-paste");
      await waitFor(() => expect(field().value).toBe(exampleNsec));
      await submitKey();
      await screen.findByTestId("account-setup");
      await waitFor(() => expect(backend.clipboard.text).toBeNull());
      // The core was told of the paste before the sign-in began, and cleared by it: the page did not ask for it.
      expect(backend.calls("keyPasteMade")).toEqual([[exampleNsec]]);
    });

    // That it goes when the sign-in failed too is the core's
    // (the_sign_in_that_used_a_pasted_key_takes_it_off_the_clipboard_however_it_ended).
    it("after the sign-in, pasted with the keyboard", async () => {
      copied();
      await openForm();
      fireEvent.paste(field());
      type(exampleNsec);
      await submitKey();
      await screen.findByTestId("account-setup");
      await waitFor(() => expect(backend.clipboard.text).toBeNull());
    });

    it("when the form is left without signing in", async () => {
      copied();
      await openForm();
      fireEvent.paste(field());
      type(exampleNsec);
      await press("onboarding-back");
      await screen.findByTestId("welcome");
      await waitFor(() => expect(backend.clipboard.text).toBeNull());
    });

    it("but not what was copied after the paste, a key that was typed, or something else that was pasted", async () => {
      copied();
      await openForm();
      await press("key-paste");
      await waitFor(() => expect(field().value).toBe(exampleNsec));
      await act(async () => {});
      backend.clipboard.copy("https://example.com/some-link");
      await submitKey();
      await screen.findByTestId("account-setup");
      await act(async () => {});
      expect(backend.clipboard.text).toBe("https://example.com/some-link");
      cleanup();

      backend = createFakeBackend();
      backend.setAccounts([]);
      signIn = createSignIn({ backend });
      backend.clipboard.copy(exampleNsec);
      await openForm();
      type(exampleNsec);
      await submitKey();
      await screen.findByTestId("account-setup");
      await act(async () => {});
      expect(backend.clipboard.text).toBe(exampleNsec);
      expect(backend.calls("keyPasteMade")).toEqual([]);
      cleanup();

      backend = createFakeBackend();
      backend.setAccounts([]);
      signIn = createSignIn({ backend });
      copied("not a key");
      await openForm();
      fireEvent.paste(field());
      type("not a key");
      type(exampleNsec);
      await submitKey();
      await screen.findByTestId("account-setup");
      await act(async () => {});
      expect(backend.clipboard.text).toBe("not a key");
    });
  });

  it("leads back to the welcome", async () => {
    await openForm();
    await press("onboarding-back");
    expect(await screen.findByTestId("welcome")).toBeTruthy();
  });
});

describe("an import", () => {
  const failures: [CommandError, string][] = [
    [{ code: "InvalidIdentity", details: "secret" }, "That profile key isn't valid. Check it and try again."],
    [{ code: "Publish", details: "secret" } as CommandError, "Profile setup can be resumed. Try signing in again."],
    [{ code: "DuplicateIdentity" } as CommandError, "Profile already signed in on this device"],
  ];
  it.each(failures)("that fails says why: %o", async (error, text) => {
    await openForm();
    backend.fail("beginOnboarding", error);
    await submit();
    await waitFor(() => expect(toasts.active()).toMatchObject({ style: "error", title: "Import failed", message: text }));
    await waitFor(() => expect(document.activeElement).toBe(field()));
    expect(field().value).toBe("");
    await submit();
    expect(await screen.findByTestId("account-setup")).toBeTruthy();
  });

  it("without a setup opens the chats", async () => {
    const scope = { scopeId: "9", accountIdHex: id };
    backend = createFakeBackend({
      beginOnboarding: async () => {
        backend.setAccounts([account]);
        return ok({ account, scope, snapshot: null });
      },
    });
    backend.setAccounts([]);
    signIn = createSignIn({ backend });
    await openForm();
    await submit();
    expect(await screen.findByText("Signed in")).toBeTruthy();
    expect(active).toBe(id);
    // After the chats are there.
    await waitFor(() =>
      expect(toasts.active()).toMatchObject({ style: "success", title: "Welcome back", message: "You’re signed in." }),
    );
  });

  it("of an unfinished one asks before it is recovered", async () => {
    await openForm();
    // Each sign-in begins with the key again: the answer is the third.
    backend.fail("beginOnboarding", { code: "AccountSetupRecoveryRequired" }, 3);
    await submit();
    expect((await screen.findByTestId("import-question")).textContent).toContain("Recover incomplete setup?");
    await answer("import-question", "cancel");
    await waitFor(() => expect(field().disabled).toBe(false));
    expect(backend.calls("loginRecoveringIncompleteSetup")).toEqual([]);
    expect(toasts.active()).toBeNull();
    await submit();
    await answer("import-question", "confirm");
    expect(await screen.findByText("Signed in")).toBeTruthy();
    expect(backend.calls("loginRecoveringIncompleteSetup")).toEqual([[exampleNsec, true]]);
  });

  it("of one that was unlinked removes it first, with the user's consent", async () => {
    backend.setAccounts([{ ...account, signedOut: true, running: false, unlinked: true }]);
    await openForm(true);
    backend.fail("beginOnboarding", { code: "AccountUnlinked", accountRef: id }, 3);
    await submit();
    expect((await screen.findByTestId("import-question")).textContent).toContain("Remove unlinked profile?");
    await answer("import-question", "cancel");
    await waitFor(() => expect(field().disabled).toBe(false));
    expect(backend.calls("removeAccount")).toEqual([]);
    await submit();
    await answer("import-question", "confirm");
    expect(await screen.findByTestId("account-setup")).toBeTruthy();
    expect(backend.calls("removeAccount")).toEqual([[id]]);
  });

  it("never removes one that was signed in again meanwhile", async () => {
    backend.setAccounts([{ ...account, signedOut: true, running: false }]);
    await openForm(true);
    backend.fail("beginOnboarding", { code: "AccountUnlinked", accountRef: id }, 2);
    await submit();
    await answer("import-question", "confirm");
    await waitFor(() => expect(toasts.active()).toMatchObject({ style: "error" }));
    expect(backend.calls("removeAccount")).toEqual([]);
  });

  it("does not start twice when the form is left while it asks", async () => {
    await openForm();
    backend.fail("beginOnboarding", { code: "AccountSetupRecoveryRequired" });
    await submit();
    await screen.findByTestId("import-question");
    cleanup();
    await act(async () => {});
    expect(backend.calls("loginRecoveringIncompleteSetup")).toEqual([]);
  });
});

describe("the checklist", () => {
  it("goes from the key to the chats", async () => {
    await openForm();
    const gate = backend.hold("advanceOnboarding");
    await submit();
    await screen.findByTestId("account-setup");
    expect(title()).toBe("Getting ready to chat");
    // By an effect, after it is drawn.
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("heading", { level: 1 })));
    expect(button("setup-working").getAttribute("aria-busy")).toBe("true");
    expect(within(screen.getByRole("list", { name: "Sign-in checks" })).getAllByRole("listitem")).toHaveLength(6);
    gate.release();
    await screen.findByTestId("review");
    expect(title()).toBe("A little more to do");
    expect(screen.getByRole("status").textContent).toContain("Review the item below to continue.");
    expect(screen.getByTestId("check-profile").textContent).toBe("Your profileDone");
    expect(screen.getByTestId("check-keyPackage").textContent).toBe("Secure messagingWaiting");
    const row = screen.getByTestId("check-singleDevice");
    expect(row.tagName).toBe("BUTTON");
    expect(screen.getByRole("button", { name: /^Chats on this device ?Review to continue$/ })).toBe(row);

    fireEvent.click(row);
    expect(await callout()).toContain("We didn’t find messaging keys from another app or device.");
    expect(title()).toBe("Chats on this device");
    expect(document.activeElement).toBe(screen.getByRole("heading", { level: 1 }));
    expect(button("acknowledge").textContent).toBe("Continue");
    await press("acknowledge");
    await waitFor(() => expect(title()).toBe("You’re ready to chat"));
    expect(screen.queryByText("Signed in")).toBeNull();
    await press("open-chats");
    expect(await screen.findByText("Signed in")).toBeTruthy();
    expect(active).not.toBeNull();
    expect(signIn.setup()).toBeNull();
  });

  it("holds the account back until the chats are opened, and goes on after a restart", async () => {
    await resume(waitingFor("singleDevice"));
    expect(active).toBeNull();
    await screen.findByTestId("review");
    expect(backend.calls("beginOnboarding")).toEqual([]);
  });

  it("holds back what cannot be read, and opens the others", async () => {
    backend.setAccounts([account, fakeAccount(other.accountIdHex, other.npub, "Bo")]);
    backend.setOnboarding(id, "recoveryRequired");
    show();
    expect(await screen.findByText("Signed in")).toBeTruthy();
    expect(active).toBe(other.accountIdHex);
    expect(signIn.setup()).toBeNull();
  });

  it("keeps the setup under way when the accounts are read again, unless it is gone", async () => {
    await resume(waitingFor("singleDevice"));
    await screen.findByTestId("review");
    // As the core reads them again after something changed them.
    const refresh = () => act(() => unwrap(backend.commands.sendRoot({ type: "refresh" })));
    const setup = signIn.setup();
    backend.fail("onboardingSnapshot", { code: "StorageBusy", details: "" });
    expect((await refresh()).view.accounts).toEqual([]);
    expect(signIn.setup()).toBe(setup);
    act(() => backend.setOnboarding(id, { ...waitingFor("keyPackage"), revision: "70" }));
    await refresh();
    expect(signIn.setup()?.state().snapshot.revision).toBe("70");
    act(() => backend.setOnboarding(id, "recoveryRequired"));
    await refresh();
    expect(signIn.setup()).toBeNull();
  });

  it("does not go on with one that is signed out", async () => {
    backend.setAccounts([{ ...account, signedOut: true }]);
    backend.setOnboarding(id, waitingFor("singleDevice"));
    show();
    expect(await screen.findByTestId("welcome")).toBeTruthy();
  });

  it("offers to check again when the checks stopped", async () => {
    backend = createFakeBackend({ advanceOnboarding: async () => ok(fakeOnboarding(id, { profile: "checking" })) });
    signIn = createSignIn({ backend });
    await resume(fakeOnboarding(id, { profile: "checking" }));
    await screen.findByTestId("check-again");
    expect(title()).toBe("Checks didn’t finish");
    const before = backend.calls("advanceOnboarding").length;
    await press("check-again");
    await waitFor(() => expect(backend.calls("advanceOnboarding").length).toBe(before + 1));
  });

  it("says when it could not be loaded, and tries again", async () => {
    backend.fail("activateAccountScope", { code: "StorageBusy", details: "" });
    await resume(waitingFor("singleDevice"));
    await screen.findByTestId("setup-retry");
    expect(title()).toBe("Couldn’t continue signing in");
    expect(screen.getByText("Couldn’t load sign-in checks. Please try again.")).toBeTruthy();
    await press("setup-retry");
    expect(await screen.findByTestId("review")).toBeTruthy();
  });

  it("connects again when the runtime is back", async () => {
    await resume(waitingFor("singleDevice"));
    await screen.findByTestId("review");
    act(() => backend.setRuntimePhase("suspended" as never));
    expect(screen.queryByTestId("review")).toBeNull();
    act(() => backend.setRuntimePhase("running"));
    expect(await screen.findByTestId("review")).toBeTruthy();
  });

  it("is left by cancelling the sign-in", async () => {
    await resume(waitingFor("singleDevice"));
    await screen.findByTestId("review");
    await press("setup-close");
    expect(await screen.findByTestId("welcome")).toBeTruthy();
    expect(backend.calls("cancelOnboarding")).toEqual([[id]]);
    expect(signIn.setup()).toBeNull();
    // The same key begins anew.
    await press("sign-in");
    await press("ready-sign-in");
    await screen.findByTestId("key");
    await submit();
    expect(await screen.findByTestId("account-setup")).toBeTruthy();
  });

  it("says when the sign-in could not be closed, and tries again", async () => {
    await resume(waitingFor("singleDevice"));
    await screen.findByTestId("review");
    backend.fail("cancelOnboarding", { code: "StorageBusy", details: "" });
    await press("setup-close");
    await screen.findByTestId("setup-retry");
    expect(title()).toBe("Couldn’t close sign-in");
    await press("setup-retry");
    expect(await screen.findByTestId("welcome")).toBeTruthy();
  });

  it("finishes a cancellation that was interrupted", async () => {
    await resume(waitingFor("singleDevice", {}, { cancellationPending: true }));
    await screen.findByTestId("setup-done");
    expect(title()).toBe("Sign-in cancelled");
    expect(backend.calls("advanceOnboarding")).toEqual([]);
    await press("setup-done");
    expect(await screen.findByTestId("welcome")).toBeTruthy();
  });

  it("stays when the chats could not be opened", async () => {
    const gate = backend.hold("advanceOnboarding");
    await resume(waitingFor("keyPackage", { status: "pending" }));
    backend.fail("listOnboarding", { code: "StorageBusy", details: "" });
    gate.release();
    // They were opened without a press, and that failed: now it waits for one.
    expect(await screen.findByText("Couldn’t refresh your profiles. Try again.")).toBeTruthy();
    expect(signIn.setup()?.accountIdHex).toBe(id);
    await press("setup-retry");
    await waitFor(() => expect(title()).toBe("You’re ready to chat"));
    await press("open-chats");
    expect(await screen.findByText("Signed in")).toBeTruthy();
    expect(active).toBe(id);
  });

  it("hides the notice about this device where devices are linked afterwards", async () => {
    signIn = createSignIn({ backend, linksDevices: true });
    const gate = backend.hold("advanceOnboarding");
    await resume(fakeOnboarding(id));
    expect(screen.getByTestId("check-keyPackage")).toBeTruthy();
    expect(screen.queryByTestId("check-singleDevice")).toBeNull();
    gate.release();
    expect(await screen.findByText("Signed in")).toBeTruthy();
  });

  // whitenoise-ios AppState.finishAccountSetup: deviceLinks.noteSetupFinished once the new identity is active.
  it("says the setup finished here once its chats are open, and not before", async () => {
    const onSetupFinished = vi.fn();
    signIn = createSignIn({ backend, linksDevices: true, onSetupFinished });
    const gate = backend.hold("advanceOnboarding");
    await resume(waitingFor("keyPackage", { status: "pending" }));
    expect(onSetupFinished).not.toHaveBeenCalled();
    gate.release();
    expect(await screen.findByText("Signed in")).toBeTruthy();
    expect(onSetupFinished.mock.calls).toEqual([[id]]);
  });
});

// UI spec U28: after the key, straight to the chats unless the app needs an answer.
describe("the checklist when nothing needs the person (#433)", () => {
  it("shows its progress and opens the chats without a press when every check passes", async () => {
    signIn = createSignIn({ backend, linksDevices: true });
    await openForm();
    const gate = backend.hold("advanceOnboarding");
    await submit();
    await screen.findByTestId("account-setup");
    expect(title()).toBe("Getting ready to chat");
    expect(button("setup-working").getAttribute("aria-busy")).toBe("true");
    // The rows' words don't say "relays" (U9).
    expect(screen.getByTestId("check-relays").textContent).toBe("Your connectionWaiting");
    expect(screen.getByTestId("check-inboxRelays").textContent).toBe("Message inboxWaiting");
    expect(screen.getByTestId("check-keyPackage").textContent).toBe("Secure messagingWaiting");
    expect(screen.getByTestId("account-setup").textContent).not.toMatch(/relay/i);
    gate.release();
    expect(await screen.findByText("Signed in")).toBeTruthy();
    expect(active).not.toBeNull();
    expect(signIn.setup()).toBeNull();
    expect(screen.queryByTestId("open-chats")).toBeNull();
  });

  it("shows the progress, not a button, while the chats open", async () => {
    signIn = createSignIn({ backend, linksDevices: true });
    const checks = backend.hold("advanceOnboarding");
    await resume(waitingFor("keyPackage", { status: "pending" }));
    const entering = backend.hold("listOnboarding");
    checks.release();
    await waitFor(() => expect(screen.getByRole("status").textContent).toContain("Opening your chats…"));
    expect(title()).toBe("You’re ready to chat");
    expect(button("open-chats").getAttribute("aria-busy")).toBe("true");
    entering.release();
    expect(await screen.findByText("Signed in")).toBeTruthy();
  });

  it("shows the step when MDK reports a list to fix, and the chats wait for a press after it", async () => {
    signIn = createSignIn({ backend, linksDevices: true });
    await resume(waitingFor("relays"));
    await screen.findByTestId("review");
    expect(title()).toBe("A little more to do");
    const row = screen.getByTestId("check-relays");
    expect(row.tagName).toBe("BUTTON");
    expect(row.textContent).toBe("Your connectionFix to continue");
    expect(screen.queryByText("Signed in")).toBeNull();
    expect(active).toBeNull();
    // Once the list is fixed elsewhere, the person who was asked opens the chats.
    act(() => backend.setOnboarding(id, { ...fakeOnboarding(id, passed("profile", "follows", "relays", "inboxRelays", "singleDevice", "keyPackage"), { ready: true }), revision: "90" }));
    await waitFor(() => expect(title()).toBe("You’re ready to chat"));
    expect(screen.queryByText("Signed in")).toBeNull();
    await press("open-chats");
    expect(await screen.findByText("Signed in")).toBeTruthy();
  });

  it("shows the step when a check has no clear result", async () => {
    signIn = createSignIn({ backend, linksDevices: true });
    await resume(waitingFor("keyPackage", { status: "retryableFailure", actions: ["retry"] }));
    await screen.findByTestId("review");
    expect(screen.getByTestId("check-keyPackage").textContent).toContain("Fix to continue");
    expect(screen.queryByText("Signed in")).toBeNull();
  });
});

describe("adding a profile", () => {
  it("starts at the welcome, opens the setup when asked to sign in, and gives the other account back", async () => {
    const bo = fakeAccount(other.accountIdHex, other.npub, "Bo");
    const third = fakePeople[2];
    if (!third) throw new Error("the fake knows too few");
    const cleo = fakeAccount(third.accountIdHex, third.npub, "Cleo");
    adding = { onClose: () => {}, onDone: () => {} };
    backend.setAccounts([bo, cleo, account]);
    backend.setOnboarding(id, waitingFor("singleDevice"));
    show();
    await press("sign-in");
    await screen.findByTestId("review");
    await press("setup-close");
    await screen.findByTestId("welcome");
    await waitFor(() => expect(backend.calls("activateAccountScope").at(-1)).toEqual([bo.accountIdHex]));
    expect(active).toBe(bo.accountIdHex);
  });

  it("is done with the new account open", async () => {
    const onDone = vi.fn();
    adding = { onClose: () => {}, onDone };
    backend.setAccounts([fakeAccount(other.accountIdHex, other.npub, "Bo"), account]);
    backend.setOnboarding(id, waitingFor("keyPackage", { status: "pending" }));
    show();
    await press("sign-in");
    // Nothing needs the person: no press.
    await waitFor(() => expect(onDone).toHaveBeenCalledOnce());
    expect(active).toBe(id);
  });
});

describe("a step", () => {
  it("leads back to the checklist", async () => {
    await resume(waitingFor("singleDevice"));
    await review();
    await press("onboarding-back");
    expect(await screen.findByTestId("account-setup")).toBeTruthy();
  });

  it("about this device says what other apps were found, and takes the consent to what was shown", async () => {
    const day = Date.UTC(2026, 10, 4, 12) / 1000;
    await resume(
      waitingFor(
        "singleDevice",
        {},
        {
          revision: "7",
          recoveryEpoch: "e",
          singleDeviceNotice: {
            discovery: "otherInstallationPossible",
            discoveryComplete: true,
            acknowledgedAt: null,
            otherPackages: [
              { slotId: "s", keyPackageRefHex: null, eventIdHex: "0".repeat(64), publishedAt: day, expiresAt: null, usable: true, client: "x" },
            ],
          },
        },
      ),
    );
    await review();
    const text = await callout();
    expect(text).toContain("most recently on November 4, 2026.");
    expect(text).toContain("Chats in the other app stay there and won’t appear here.");
    expect(text).not.toContain("you can link this device");
    expect(button("acknowledge").textContent).toBe("Continue anyway");
    await press("acknowledge");
    await screen.findByTestId("open-chats");
    expect(backend.calls("acknowledgeOnboardingSingleDevice")).toEqual([[id, "7", "e"]]);
  });

  it("about this device that failed is tried again", async () => {
    await resume(waitingFor("singleDevice", { status: "retryableFailure", actions: ["retry"] }));
    await waitFor(() => expect(screen.getByTestId("check-singleDevice").textContent).toContain("Fix to continue"));
    await review();
    expect(await callout()).toContain("Couldn’t check for other devices");
    await press("step-retry");
    expect(await screen.findByTestId("acknowledge")).toBeTruthy();
  });

  it("that offers nothing leads out of the sign-in, after a question", async () => {
    await resume(waitingFor("keyPackage", { status: "retryableFailure", actions: ["cancelOnboarding"] }));
    await review();
    expect(await callout()).toContain("This sign-in can’t continue from here.");
    await press("cancel-sign-in");
    await answer("cancel-question", "cancel");
    expect(backend.calls("cancelOnboarding")).toEqual([]);
    await press("cancel-sign-in");
    await answer("cancel-question", "confirm");
    expect(await screen.findByTestId("welcome")).toBeTruthy();
  });

  it("for secure messaging shows its progress and its failure", async () => {
    await resume(waitingFor("keyPackage", { status: "retryableFailure", actions: ["retry"] }));
    await review();
    expect(await callout()).toContain("Couldn’t prepare secure messaging");
    const gate = backend.hold("retryOnboardingStep");
    await press("step-retry");
    expect(await callout()).toContain("Preparing secure messaging…");
    expect(button("onboarding-back").disabled).toBe(true);
    gate.release();
    expect(await screen.findByTestId("open-chats")).toBeTruthy();
  });

  it("that was refused says so and stays, with what was too large in its own words", async () => {
    await resume(waitingFor("keyPackage", { status: "retryableFailure", actions: ["retry"] }));
    await review();
    backend.fail("retryOnboardingStep", { code: "EventTooLarge", artifact: "other", sizeClass: "over4Mib" } as CommandError);
    await press("step-retry");
    await waitFor(async () => expect(await callout()).toContain("Your servers refused this update because it's too large."));
    backend.fail("retryOnboardingStep", { code: "OnboardingActionUnavailable" });
    await press("step-retry");
    await waitFor(async () => expect(await callout()).toContain("Setup changed. Try again to review the latest options."));
  });

  it("that hears nothing any more keeps what it shows, and connects again", async () => {
    await resume(waitingFor("profile", {}, { revision: "3" }));
    await review();
    fireEvent.change(screen.getByTestId("name"), { target: { value: "Alex" } });
    // The setup's, the newest: the sign-up's is open from the start.
    const subscription = backend.openSubscriptions().at(-1);
    act(() => backend.failSubscription(subscription?.subId ?? "", { code: "StorageBusy", details: "" }));
    expect(await callout()).toContain("Setup updates stopped. Try again to continue.");
    expect(screen.getByTestId<HTMLInputElement>("name").value).toBe("Alex");
    expect(screen.queryByTestId("save-profile")).toBeNull();
    await press("setup-retry");
    expect(await screen.findByTestId("save-profile")).toBeTruthy();
  });

  it("closes when it was done elsewhere", async () => {
    await resume(waitingFor("singleDevice"));
    await review();
    await screen.findByTestId("setup-callout");
    act(() => backend.setOnboarding(id, { ...waitingFor("keyPackage", { status: "retryableFailure" }), revision: "90" }));
    expect(await screen.findByTestId("account-setup")).toBeTruthy();
  });

  it("about the people the user follows is never shown while it can be skipped", async () => {
    await resume(waitingFor("follows"));
    await screen.findByTestId("review");
    expect(screen.getByTestId("check-follows").textContent).toContain("Skipped");
  });

  it("about the people the user follows can be left when nothing is offered", async () => {
    await resume(waitingFor("follows", { status: "waitingForSigner", actions: ["reconnectSigner", "cancelOnboarding"] }));
    await review();
    expect(await callout()).toContain("This sign-in can’t continue from here.");
    expect(screen.getByTestId("cancel-sign-in")).toBeTruthy();
  });
});

describe("the profile step", () => {
  it("saves a name and a text, then goes on", async () => {
    await resume(waitingFor("profile"));
    await waitFor(() => expect(screen.getByTestId("check-profile").textContent).toContain("Review or skip"));
    await review();
    expect(await callout()).toContain("Add your profile");
    expect(button("save-profile").disabled).toBe(true);
    fireEvent.change(screen.getByTestId("name"), { target: { value: " Alex " } });
    fireEvent.change(screen.getByTestId("about"), { target: { value: "Hello" } });
    await press("save-profile");
    await screen.findByTestId("account-setup");
    const [call] = backend.calls("saveOnboardingProfile");
    expect(call?.[1]).toEqual({
      name: "Alex",
      displayName: "Alex",
      about: "Hello",
      picture: null,
      banner: null,
      nip05: null,
      lud16: null,
    });
  });

  it("can be put off, with a question when something was entered", async () => {
    await resume(waitingFor("profile"));
    await review();
    fireEvent.change(screen.getByTestId("name"), { target: { value: "Alex" } });
    await press("step-skip");
    await answer("discard-question", "cancel");
    expect(backend.calls("continueOnboardingWithout")).toEqual([]);
    await press("onboarding-back");
    await answer("discard-question", "cancel");
    expect(screen.getByTestId<HTMLInputElement>("name").value).toBe("Alex");
    await press("step-skip");
    await answer("discard-question", "confirm");
    await waitFor(() => expect(screen.getByTestId("check-profile").textContent).toContain("Skipped"));
  });

  it("says when it could not be saved, and saves again after an edit", async () => {
    await resume(waitingFor("profile"));
    await review();
    fireEvent.change(screen.getByTestId("name"), { target: { value: "Alex" } });
    backend.fail("saveOnboardingProfile", { code: "Publish", details: "" } as CommandError);
    await press("save-profile");
    await waitFor(async () => expect(await callout()).toContain("Couldn’t save your profile"));
    expect(button("save-profile").textContent).toBe("Try again");
    fireEvent.change(screen.getByTestId("name"), { target: { value: "Alexa" } });
    expect(button("save-profile").textContent).toBe("Save");
  });

  const profile = { name: "alex", displayName: "Alex", about: "Hi", picture: null, banner: null, nip05: null, lud16: null };

  it("reviews a proposal, which can be discarded", async () => {
    await resume(
      waitingFor("profile", { actions: ["approveRepair", "cancelRepair"] }, { proposal: fakeOnboardingProposal("profile", "1", { profile }) }),
    );
    await review();
    expect(await callout()).toContain("Review your profile");
    expect(screen.getByTestId<HTMLInputElement>("name").value).toBe("Alex");
    await press("step-discard");
    await answer("discard-question", "confirm");
    await screen.findByTestId("account-setup");
    expect(backend.calls("cancelOnboardingRepair")).toEqual([[id]]);
  });

  it("finishes a publication that was begun, without editing it", async () => {
    await resume(waitingFor("profile", { status: "retryableFailure", actions: ["retry"] }, { proposal: fakeOnboardingProposal("profile", "1", { profile }) }));
    await review();
    expect(await callout()).toContain("Your profile update didn’t finish");
    expect(screen.queryByTestId("name")).toBeNull();
    expect(screen.getByTestId("setup-profile").textContent).toBe("NameAlexAboutHi");
    const gate = backend.hold("retryOnboardingStep");
    await press("step-retry");
    expect(await callout()).toContain("Saving…");
    gate.release();
    await screen.findByTestId("account-setup");
  });

  it.each([
    ["without what could disguise it", "  Gar\u{202e}den\u{2066}er\n\n\n\nin Aarhus\u{200b} ", "NameAlexAboutGardener\n\nin Aarhus"],
    ["not at all when nothing is left of it", "\u{202e}\u{200b} \n\u{2069}", "NameAlex"],
  ])("shows a profile's text %s", async (_, about, shown) => {
    const proposal = fakeOnboardingProposal("profile", "1", { profile: { ...profile, about } });
    await resume(waitingFor("profile", { status: "retryableFailure", actions: ["retry"] }, { proposal }));
    await review();
    expect((await screen.findByTestId("setup-profile")).textContent).toBe(shown);
  });
});

describe("a relay step", () => {
  it("adds the defaults only after they were shown", async () => {
    await resume(waitingFor("relays"));
    expect(backend.calls("useOnboardingRecommendedRelays")).toEqual([]);
    await review();
    expect(await callout()).toContain("Using defaults adds any missing addresses below to your public server list.");
    const relays = within(screen.getByTestId("relay-list")).getAllByRole("listitem").map((item) => item.textContent);
    expect(relays).toContain("wss://relay.peoples.chatRead and write");
    expect(relays).toHaveLength(6);
    await press("relay-defaults");
    await screen.findByTestId("account-setup");
    expect(backend.calls("useOnboardingRecommendedRelays")).toEqual([[id, "relays"]]);
  });

  it("offers to try again when the defaults were not added", async () => {
    await resume(waitingFor("relays"));
    await review();
    expect(button("relay-defaults").textContent).toBe("Use default servers");
    backend.fail("useOnboardingRecommendedRelays", { code: "Publish", details: "" } as CommandError);
    await press("relay-defaults");
    await waitFor(async () => expect(await callout()).toContain("Couldn’t save your servers"));
    expect(button("relay-defaults").textContent).toBe("Try again");
    // It keeps that title while it runs.
    const gate = backend.hold("useOnboardingRecommendedRelays");
    await press("relay-defaults");
    expect(await callout()).toContain("Saving…");
    expect(button("relay-defaults").textContent).toContain("Try again");
    gate.release();
    await screen.findByTestId("account-setup");
  });

  it("keeps its own title while the defaults are first added", async () => {
    await resume(waitingFor("relays"));
    await review();
    const gate = backend.hold("useOnboardingRecommendedRelays");
    await press("relay-defaults");
    expect(await callout()).toContain("Saving…");
    expect(button("relay-defaults").textContent).toContain("Use default servers");
    gate.release();
    await screen.findByTestId("account-setup");
  });

  it("offers to try again when a proposal was not saved, and not after another action failed", async () => {
    const proposal = fakeOnboardingProposal("relays", "5", { writeRelays: ["wss://a.example"] });
    await resume(waitingFor("relays", { actions: ["approveRepair", "cancelRepair"] }, { revision: "5", proposal }));
    await review();
    backend.fail("cancelOnboardingRepair", { code: "Publish", details: "" } as CommandError);
    await press("relay-discard");
    await answer("relay-question", "confirm");
    await waitFor(async () => expect(await callout()).toContain("Couldn’t discard your server changes"));
    expect(button("relay-approve").textContent).toBe("Save server changes");
    backend.fail("approveOnboardingRepair", { code: "Publish", details: "" } as CommandError);
    await press("relay-approve");
    await waitFor(async () => expect(await callout()).toContain("Couldn’t save your servers"));
    expect(button("relay-approve").textContent).toBe("Try again");
    expect(button("relay-discard").textContent).toBe("Discard changes");
  });

  it("with an invalid proposal offers to correct or discard it, rather than to cancel the sign-in", async () => {
    const proposal = fakeOnboardingProposal("relays", "1", { readRelays: ["ws://a.example"], writeRelays: ["wss://b.example"] });
    await resume(waitingFor("relays", { actions: ["approveRepair", "cancelRepair"] }, { proposal }));
    await review();
    const text = await callout();
    expect(text).toContain("Check your server addresses");
    expect(text).toContain("Edit the servers below to continue.");
    expect(text).not.toContain("can’t continue");
    expect(screen.queryByTestId("cancel-sign-in")).toBeNull();
    expect(screen.queryByTestId("relay-approve")).toBeNull();
    await press("relay-discard");
    await answer("relay-question", "confirm");
    expect(await screen.findByTestId("relay-defaults")).toBeTruthy();
  });

  it("with a manual review offers to discard it without a question, rather than to cancel the sign-in", async () => {
    const proposal = fakeOnboardingProposal("relays", "1", {
      writeRelays: ["wss://a.example"],
      relayRepair: {
        mode: "manualReview",
        originalEventId: "e",
        originalContent: "",
        proposedContent: "",
        beforeTags: [],
        afterTags: [],
        changes: [],
      },
    });
    await resume(waitingFor("relays", { actions: ["cancelRepair"] }, { proposal }));
    await review();
    const text = await callout();
    expect(text).toContain("Choose a server change");
    expect(text).toContain("There’s no change ready to save. Edit your current servers");
    expect(text).not.toContain("can’t continue");
    expect(screen.queryByTestId("cancel-sign-in")).toBeNull();
    await press("relay-discard");
    expect(screen.queryByTestId("relay-question")).toBeNull();
    expect(await screen.findByTestId("relay-defaults")).toBeTruthy();
    expect(backend.calls("cancelOnboardingRepair")).toEqual([[id]]);
  });

  it("asks before it saves what rests on an inconclusive check", async () => {
    const proposal = fakeOnboardingProposal("inboxRelays", "5", { readRelays: ["wss://a.example"], inconclusive: true });
    await resume(waitingFor("inboxRelays", { actions: ["approveRepair", "cancelRepair"] }, { revision: "5", proposal }));
    await review();
    expect(screen.getByTestId("relay-list").textContent).toBe("wss://a.example");
    await press("relay-approve");
    expect((await screen.findByTestId("relay-question")).textContent).toContain("Save without a full check?");
    await answer("relay-question", "cancel");
    expect(backend.calls("approveOnboardingRepair")).toEqual([]);
    await press("relay-approve");
    await answer("relay-question", "confirm");
    await screen.findByTestId("account-setup");
    expect(backend.calls("approveOnboardingRepair")).toEqual([[id, "5", null, true]]);
  });

  it("closes the question when the proposal it was about is replaced", async () => {
    const proposal = fakeOnboardingProposal("inboxRelays", "5", { readRelays: ["wss://a.example"], inconclusive: true });
    const first = waitingFor("inboxRelays", { actions: ["approveRepair", "cancelRepair"] }, { revision: "5", proposal });
    await resume(first);
    await review();
    await press("relay-approve");
    await screen.findByTestId("relay-question");
    act(() => backend.setOnboarding(id, { ...first, revision: "6", proposal: { ...proposal, revision: "6", readRelays: ["wss://b.example"] } }));
    await waitFor(() => expect(screen.queryByTestId("relay-question")).toBeNull());
    expect(backend.calls("approveOnboardingRepair")).toEqual([]);
  });

  it("discards a proposal after a question", async () => {
    const proposal = fakeOnboardingProposal("inboxRelays", "1", { readRelays: ["wss://a.example"] });
    await resume(waitingFor("inboxRelays", { actions: ["approveRepair", "cancelRepair"] }, { proposal }));
    await review();
    await press("relay-discard");
    expect((await screen.findByTestId("relay-question")).textContent).toContain("Discard server changes?");
    await answer("relay-question", "confirm");
    expect(await screen.findByTestId("relay-defaults")).toBeTruthy();
    expect(backend.calls("cancelOnboardingRepair")).toEqual([[id]]);
  });

  it("searches the defaults, or everywhere again, when the list was not found", async () => {
    await resume(waitingFor("relays", { status: "retryableFailure", actions: ["retry", "editDiscoveryRelays"] }));
    await review();
    expect(await callout()).toContain("Couldn’t find your server settings");
    expect(button("relay-retry").textContent).toBe("Try again");
    backend.fail("searchOnboardingDefaultRelays", { code: "Publish", details: "" } as CommandError);
    await press("relay-searchDefaults");
    await waitFor(async () => expect(await callout()).toContain("Couldn’t find your settings. Try another server."));
    const gate = backend.hold("searchOnboardingDefaultRelays");
    await press("relay-searchDefaults");
    expect(await callout()).toContain("Searching…");
    gate.release();
    await screen.findByTestId("account-setup");
  });

  it("names the relays that are the trouble", async () => {
    const finding: OnboardingFinding = {
      issue: "paymentRequired",
      endpoint: "wss://paid.example/x",
      context: "declaredRoute",
      purpose: "unknown",
      outcome: "failure",
      declaredCapability: "write",
      actions: [],
      observedRevision: null,
    };
    await resume(waitingFor("relays", { findings: [finding] }));
    await review();
    const text = await callout();
    expect(text).toContain("paid.example requires payment.");
    expect(text).toContain("Add peoples.chat’s default servers to your server list to continue.");
  });
});

describe("the password-protected copy of a key (#1010)", () => {
  const passwordField = () => screen.getByTestId<HTMLInputElement>("key-password");
  const typePassword = (value: string) => fireEvent.change(passwordField(), { target: { value } });
  const keyFile = (text: string, name = "peoples.chat profile key.txt") => {
    const file = new File([text], name, { type: "text/plain" });
    fireEvent.change(screen.getByTestId("key-file-input"), { target: { files: [file] } });
  };
  const asPhone = (camera: "denied" | "notDetermined" = "notDetermined") => {
    backend = createFakeBackend({}, { phone: fakePhone({ system: "android", camera }) });
    backend.setAccounts([]);
    signIn = createSignIn({ backend });
  };

  it("is taken in the key's field, and asks for its password before anything is opened", async () => {
    await openForm();
    type(` ${fakeProtectedKey.slice(0, 80)}\n${fakeProtectedKey.slice(80)} `);
    expect(field().value).toBe(fakeProtectedKey);
    expect(await screen.findByText("Protected with a password. You enter it next.")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
    await submitKey();
    await screen.findByTestId("key-password-step");
    expect(title()).toBe("Enter the password");
    // A profile key, not an account key (#1002).
    expect(
      screen.getByText(
        "Your profile key is protected with a password. Enter the password you chose when you saved it.",
      ),
    ).toBeTruthy();
    expect(document.activeElement).toBe(passwordField());
    expect(passwordField().type).toBe("password");
    expect(button("submit-password").disabled).toBe(true);
    expect(backend.calls("openProtectedKey")).toEqual([]);
    expect(backend.calls("beginOnboarding")).toEqual([]);
  });

  it("stays at the password when it is wrong, and signs in with the right one", async () => {
    await openForm();
    type(fakeProtectedKey);
    await submitKey();
    await screen.findByTestId("key-password-step");
    typePassword("not the password");
    fireEvent.click(screen.getByRole("button", { name: "Show password" }));
    expect(passwordField().type).toBe("text");
    await press("submit-password");
    expect((await screen.findByRole("alert")).textContent).toBe("That password doesn’t open this key. Check it and try again.");
    // The password is let go of: the field is empty, hidden again, and nothing went to the key's import.
    expect(passwordField().value).toBe("");
    expect(passwordField().type).toBe("password");
    expect(backend.calls("beginOnboarding")).toEqual([]);
    typePassword("x");
    expect(screen.queryByRole("alert")).toBeNull();
    typePassword(fakeKeyPassword);
    await press("submit-password");
    await screen.findByTestId("account-setup");
    expect(backend.calls("openProtectedKey")).toEqual([
      [fakeProtectedKey, "not the password"],
      [fakeProtectedKey, fakeKeyPassword],
    ]);
    expect(backend.calls("beginOnboarding")).toEqual([[fakeOpenedKey]]);
    // Neither the key nor the password went to a toast.
    expect(document.body.textContent).not.toContain(fakeKeyPassword);
    expect(document.body.textContent).not.toContain(fakeOpenedKey);
  });

  it("is busy once while it opens", async () => {
    await openForm();
    type(fakeProtectedKey);
    await submitKey();
    await screen.findByTestId("key-password-step");
    const gate = backend.hold("openProtectedKey");
    typePassword(fakeKeyPassword);
    const form = passwordField().closest("form") as HTMLFormElement;
    fireEvent.submit(form);
    fireEvent.submit(form);
    expect(passwordField().disabled).toBe(true);
    expect(button("onboarding-back").disabled).toBe(true);
    expect(screen.getByRole("status").textContent).toBe("Opening key");
    gate.release();
    await screen.findByTestId("account-setup");
    expect(backend.calls("openProtectedKey")).toHaveLength(1);
  });

  it("goes back to the key from the password", async () => {
    await openForm();
    type(fakeProtectedKey);
    await submitKey();
    await screen.findByTestId("key-password-step");
    await press("onboarding-back");
    expect(await screen.findByTestId("sign-in-screen")).toBeTruthy();
    expect(title()).toBe("Welcome back");
  });

  it("goes back to the key when the back end finds no key in it, or one it cannot open here", async () => {
    for (const [answer, message] of [
      [{ type: "notAKey" }, "That profile key isn't valid. Check it and try again."],
      [{ type: "unsupported" }, "This protected key can’t be opened on this device. Use the unprotected profile key."],
    ] as const) {
      cleanup();
      backend = createFakeBackend({ openProtectedKey: async () => answer });
      backend.setAccounts([]);
      signIn = createSignIn({ backend });
      await openForm();
      type(fakeProtectedKey);
      await submitKey();
      await screen.findByTestId("key-password-step");
      typePassword("a password");
      await press("submit-password");
      await screen.findByTestId("sign-in-screen");
      expect(screen.getByRole("alert").textContent).toBe(message);
      expect(field().value).toBe(fakeProtectedKey);
      expect(backend.calls("beginOnboarding")).toEqual([]);
      // The next change leaves the message.
      type(exampleNsec);
      expect(screen.queryByRole("alert")).toBeNull();
    }
  });

  it("the fake's copy that asks too much of the device is not opened", async () => {
    await openForm();
    type(fakeCostlyKey);
    await submitKey();
    await screen.findByTestId("key-password-step");
    typePassword(fakeKeyPassword);
    await press("submit-password");
    await screen.findByTestId("sign-in-screen");
    expect(screen.getByRole("alert").textContent).toBe("This protected key can’t be opened on this device. Use the unprotected profile key.");
  });

  it("is opened as a file: a protected copy asks for its password, a key fills the field, anything else says so", async () => {
    await openForm();
    expect(screen.getByTestId("key-file").textContent).toBe("Open a file");
    keyFile("hello\n");
    expect((await screen.findByRole("alert")).textContent).toBe("This file doesn't contain a profile key.");
    keyFile("x".repeat(5000));
    await screen.findByRole("alert");
    keyFile(`${exampleNsec}\n`);
    await waitFor(() => expect(field().value).toBe(exampleNsec));
    expect(screen.queryByRole("alert")).toBeNull();
    expect(backend.calls("beginOnboarding")).toEqual([]);
    type("");
    keyFile(`${fakeProtectedKey}\n`);
    await screen.findByTestId("key-password-step");
    typePassword(fakeKeyPassword);
    await press("submit-password");
    await screen.findByTestId("account-setup");
    expect(backend.calls("openProtectedKey")).toEqual([[fakeProtectedKey, fakeKeyPassword]]);
  });

  it("says so when a file cannot be read", async () => {
    await openForm();
    const file = new File(["x"], "key.txt", { type: "text/plain" });
    Object.defineProperty(file, "text", { value: () => Promise.reject(new Error("gone")) });
    fireEvent.change(screen.getByTestId("key-file-input"), { target: { files: [file] } });
    expect((await screen.findByRole("alert")).textContent).toBe("Couldn’t open the file. Try again.");
  });

  it("is scanned on a phone, and a computer pastes or opens a file", async () => {
    await openForm();
    await screen.findByTestId("key-file");
    await act(async () => {});
    expect(screen.queryByTestId("key-scan")).toBeNull();
    expect(screen.getByTestId("key-paste")).toBeTruthy();

    cleanup();
    asPhone();
    await openForm();
    expect((await screen.findByTestId("key-scan")).textContent).toBe("Scan a QR code");
    expect(screen.getByTestId("key-paste")).toBeTruthy();
    expect(screen.getByTestId("key-file")).toBeTruthy();
  });

  it("tells why the camera cannot scan when it was refused, and closes again", async () => {
    asPhone("denied");
    await openForm();
    await press("key-scan");
    const sheet = await screen.findByTestId("key-scanner");
    expect(within(sheet).getByTestId("scanner-denied").textContent).toContain(
      "Camera access denied. Enable it in Settings to scan QR codes.",
    );
    fireEvent.keyDown(sheet, { key: "Escape" });
    await waitFor(() => expect(screen.queryByTestId("key-scanner")).toBeNull());
    expect(screen.getByTestId("sign-in-screen")).toBeTruthy();
  });
});
