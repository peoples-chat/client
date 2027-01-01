// SPDX-License-Identifier: AGPL-3.0-only
// Partly translated from White Noise: whitenoise-ios/whitenoise-iosTests/AccountSetupRelayStepPresentationTests.swift and
// AccountSetupRelayRepairTests.swift
// The relay step's screens on the fake back end.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "../../../app/App";
import { appScreens, type Screens } from "../../../app/screens";
import type { CommandError, OnboardingRepairProposal, OnboardingSnapshot, OnboardingStep } from "../../../backend/backend";
import { BackendProvider } from "../../../backend/context";
import {
  createFakeBackend,
  type FakeBackend,
  fakeAccount,
  fakeOnboarding,
  fakeOnboardingProposal,
  fakeOnboardingStep,
  fakePeople,
  ok,
} from "../../../backend/fake";
import { SignInProvider, SignUpProvider } from "../context";
import { createFakeIdentityService } from "../fakeService";
import { Onboarding } from "../Onboarding";
import { accountRelays, inboxRelays } from "../../../backend/fake/relays";
import { backendAccounts } from "../setup/fakeSource";
import { createSignIn } from "../setup/signIn";
import { createSignUp } from "../signUp";

const person = fakePeople[0];
if (!person) throw new Error("the fake knows nobody");
const id = person.accountIdHex;
const refused = { code: "Publish", details: "" } as CommandError;

let backend: FakeBackend;

/** What a press asks the core comes back before the next line. */
const press = async (testId: string) => {
  fireEvent.click(await screen.findByTestId(testId));
  await act(() => new Promise((settled) => setTimeout(settled, 0)));
};
const button = (testId: string) => screen.getByTestId<HTMLButtonElement>(testId);
const callout = () => screen.getByTestId("setup-callout").textContent ?? "";
const title = () => screen.getByRole("heading", { level: 1 }).textContent;
const saysSoon = (text: string) => waitFor(() => expect(callout()).toContain(text));
const answer = async (choice: "confirm" | "cancel") =>
  fireEvent.click(within(await screen.findByTestId("relay-question")).getByTestId(choice));
const enter = (testId: string, value: string) => fireEvent.change(screen.getByTestId(testId), { target: { value } });
const rows = () => screen.queryAllByTestId("draft-relay").map((row) => row.textContent);

function waitingFor(
  step: "relays" | "inboxRelays",
  change: Parameters<typeof fakeOnboardingStep>[2] = {},
  more: Partial<OnboardingSnapshot> = {},
): OnboardingSnapshot {
  const order: OnboardingStep[] = ["profile", "follows", "relays", "inboxRelays", "singleDevice", "keyPackage"];
  const before = order.slice(0, order.indexOf(step));
  const setup = fakeOnboarding(id, Object.fromEntries(before.map((it) => [it, "passed" as const])), more);
  const steps = setup.steps.map((it) => (it.step === step ? fakeOnboardingStep(step, change.status ?? "needsInput", change) : it));
  // Through the fake again, which plans the relay steps as the core does.
  return fakeOnboarding(id, {}, { ...setup, steps });
}

/** The app starts with this setup under way, and its step is open. */
async function review(setup: OnboardingSnapshot) {
  backend.setAccounts([fakeAccount(id, person?.npub ?? "", "Ava Lind")]);
  backend.setOnboarding(id, setup);
  const signIn = createSignIn({ backend });
  const signUp = createSignUp({ service: createFakeIdentityService() });
  const screens: Screens = { ...appScreens, Onboarding: () => <Onboarding terms={null} /> };
  render(
    <BackendProvider backend={backend}>
      <SignUpProvider signUp={signUp}>
        <SignInProvider signIn={signIn}>
          <App screens={screens} accounts={signIn.accounts(backendAccounts(backend))} />
        </SignInProvider>
      </SignUpProvider>
    </BackendProvider>,
  );
  await press("review");
}

/** What MDK shows for an edit that changes nothing, and for a suggestion it does not have. */
function manualReview(addresses: string[], step: "relays" | "inboxRelays" = "relays", revision = "1"): OnboardingRepairProposal {
  const inbox = step === "inboxRelays";
  const tags = addresses.map((endpoint) => ({
    fields: [inbox ? "relay" : "r", endpoint],
    endpoint,
    role: inbox ? ("inbox" as const) : ("unmarked" as const),
  }));
  return fakeOnboardingProposal(step, revision, {
    relayRepair: {
      mode: "manualReview",
      originalEventId: "event",
      originalContent: "",
      proposedContent: "",
      beforeTags: tags,
      afterTags: tags,
      changes: tags.map((tag, index) => ({
        ...tag,
        disposition: "retained" as const,
        beforeIndex: index,
        afterIndex: index,
        restores: "none" as const,
        removalReason: "none" as const,
      })),
    },
  });
}

const editable = { actions: ["editRelays", "cancelOnboarding"] as OnboardingSnapshot["steps"][number]["actions"] };

async function addRelay(address: string) {
  await press("add-relay");
  enter("relay-url", address);
  await press("relay-save");
}

beforeEach(() => {
  localStorage.clear();
  backend = createFakeBackend();
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("a suggestion", () => {
  it("is asked for, reviewed entry by entry, and saved", async () => {
    await review(waitingFor("relays", editable));
    expect(backend.calls("proposeOnboardingRelayRepair")).toEqual([]);
    const gate = backend.hold("proposeOnboardingRelayRepair");
    await press("relay-suggest");
    expect(callout()).toContain("Preparing changes…");
    expect(button("relay-edit").disabled).toBe(true);
    gate.release();
    await saysSoon("Review your server changes");
    expect(callout()).toContain("Saving publishes only the changes below.");
    const added = screen.getByRole("region", { name: "Will be added" });
    expect(added.textContent).toContain("relay.one.example");
    expect(added.textContent).toContain("Lets your profile find and publish public information.");
    expect(screen.queryByRole("region", { name: "Unchanged" })).toBeNull();
    await press("relay-approve");
    await screen.findByTestId("account-setup");
    expect(backend.calls("approveOnboardingRepair")).toEqual([[id, "2", null, false]]);
  });

  it("of a relay that cannot be used says why it goes", async () => {
    const kept = { fields: ["relay", "wss://kept.example"], endpoint: "wss://kept.example", role: "inbox" as const };
    const gone = { fields: ["relay", "wss://paid.example"], endpoint: "wss://paid.example", role: "inbox" as const };
    const change = { beforeIndex: 0, restores: "none" as const };
    await review(
      waitingFor(
        "inboxRelays",
        { actions: ["approveRepair", "cancelRepair"] },
        {
          proposal: fakeOnboardingProposal("inboxRelays", "1", {
            relayRepair: {
              mode: "removalOnly",
              originalEventId: "event",
              originalContent: "",
              proposedContent: "",
              beforeTags: [gone, kept],
              afterTags: [kept],
              changes: [
                { ...gone, ...change, disposition: "removed", afterIndex: null, removalReason: "paymentRequired" },
                { ...kept, ...change, beforeIndex: 1, disposition: "retained", afterIndex: 0, removalReason: "none" },
              ],
            },
          }),
        },
      ),
    );
    const removed = screen.getByRole("region", { name: "Will be removed" });
    expect(removed.textContent).toContain("This server requires payment.");
    expect(removed.querySelector("del")?.textContent).toBe("paid.example");
    // Inbox relays have no uses to tell of.
    expect(screen.getByRole("region", { name: "Unchanged" }).textContent).toBe("Unchanged=kept.examplewss://kept.example");
    expect(button("relay-approve").textContent).toBe("Use these servers");
  });

  it("that failed is asked for again", async () => {
    await review(waitingFor("relays", editable));
    backend.fail("proposeOnboardingRelayRepair", refused);
    await press("relay-suggest");
    await saysSoon("Couldn’t prepare your server changes");
    expect(button("relay-suggest").textContent).toBe("Suggest a fix");
    await press("relay-suggest");
    await saysSoon("Review your server changes");
  });
});

describe("the editor", () => {
  it("collects relays with their uses, proposes them, and publishes nothing before the review", async () => {
    await review(waitingFor("relays", editable));
    await press("relay-edit");
    expect(title()).toBe("Edit servers");
    expect(document.activeElement).toBe(screen.getByRole("heading", { level: 1 }));
    expect(callout()).toContain("Keep at least one write server");
    expect(button("review-changes").disabled).toBe(true);

    await press("add-relay");
    const sheet = within(screen.getByRole("dialog", { name: "Add server" }));
    expect(document.activeElement).toBe(sheet.getByLabelText("Server address"));
    expect(button("relay-save").disabled).toBe(true);
    enter("relay-url", "ws://relay.example.com");
    expect(sheet.queryByRole("alert")).toBeNull();
    await press("relay-save");
    expect(sheet.getByRole("alert").textContent).toBe("Enter a valid server address, like wss://relay.example.com.");
    enter("relay-url", "  WSS://Relay.Example.com ");
    await press("relay-reads");
    await press("relay-writes");
    await press("relay-save");
    expect(sheet.getByRole("alert").textContent).toBe("Choose Read, Write, or both.");
    await press("relay-writes");
    await press("relay-save");
    expect(rows()).toEqual(["relay.example.comwss://relay.example.comWrite only"]);

    await addRelay("wss://other.example");
    await press("review-changes");
    await saysSoon("Review your server changes");
    expect(backend.calls("proposeOnboardingRelays")).toEqual([
      [id, "relays", ["wss://other.example"], ["wss://relay.example.com", "wss://other.example"]],
    ]);
    expect(backend.calls("approveOnboardingRepair")).toEqual([]);
    expect(screen.getByTestId("repair-added").textContent).toContain("Write only");
  });

  it("changes and removes a relay, and keeps the focus", async () => {
    await review(waitingFor("inboxRelays", editable));
    expect(button("relay-edit").textContent).toBe("Choose inbox servers");
    await press("relay-edit");
    expect(title()).toBe("Edit inbox servers");
    await addRelay("wss://a.example");
    // Inbox relays have no uses.
    fireEvent.click(screen.getByTestId("draft-relay"));
    expect(screen.queryByTestId("relay-reads")).toBeNull();
    expect(screen.getByRole("dialog", { name: "Edit inbox server" })).toBeTruthy();
    enter("relay-url", "wss://b.example");
    await press("relay-cancel");
    expect(rows()).toEqual(["a.examplewss://a.example"]);
    fireEvent.click(screen.getByTestId("draft-relay"));
    enter("relay-url", "wss://b.example");
    fireEvent.keyDown(screen.getByTestId("relay-url"), { key: "Enter" });
    await waitFor(() => expect(rows()).toEqual(["b.examplewss://b.example"]));
    screen.getByTestId("draft-relay").focus();
    fireEvent.click(screen.getByTestId("draft-relay"));
    await press("relay-remove");
    expect(rows()).toEqual([]);
    expect(document.activeElement).toBe(button("add-relay"));
  });

  it("keeps its list while the step is open", async () => {
    await review(waitingFor("relays", editable));
    await press("relay-edit");
    await addRelay("wss://a.example");
    await press("onboarding-back");
    expect(title()).toBe("Your servers");
    await press("relay-edit");
    expect(rows()).toHaveLength(1);
  });

  it("says what is wrong with the list, and where", async () => {
    await review(waitingFor("relays", { actions: ["editRelays", "cancelRepair"] }, { proposal: manualReview(["ws://onion.example.onion", "wss://a.example"]) }));
    expect(callout()).toContain("Choose a server change");
    expect(screen.getByRole("region", { name: "Current servers" }).textContent).toContain("a.example");
    await press("relay-edit");
    // Nothing was withdrawn for it.
    expect(backend.calls("cancelOnboardingRepair")).toEqual([]);
    expect(rows()).toHaveLength(2);
    expect(rows()[0]).toContain("Invalid server address");
    await press("review-changes");
    expect(callout()).toContain("Check the highlighted server before continuing.");
    expect(rows()[0]).toContain("Edit this server to check its address and uses.");
    expect(backend.calls("proposeOnboardingRelays")).toEqual([]);
    fireEvent.click(screen.getAllByTestId("draft-relay")[0] as HTMLElement);
    await press("relay-remove");
    expect(callout()).toContain("Choose your server list");
    fireEvent.click(screen.getByTestId("draft-relay"));
    await press("relay-writes");
    await press("relay-save");
    await press("review-changes");
    expect(callout()).toContain("Choose at least one write server so your profile can publish information.");
  });

  it("takes sixteen relays", async () => {
    const many = Array.from({ length: 16 }, (_, index) => `wss://relay${index}.example`);
    await review(waitingFor("relays", { actions: ["editRelays", "cancelRepair"] }, { proposal: manualReview(many) }));
    await press("relay-edit");
    expect(rows()).toHaveLength(16);
    expect(button("add-relay").disabled).toBe(true);
  });

  it("stays open when nothing changed", async () => {
    const proposal = manualReview(["wss://a.example"]);
    const setup = waitingFor("relays", { actions: ["editRelays", "cancelRepair"] }, { proposal });
    backend = createFakeBackend({ proposeOnboardingRelays: async () => ok(setup) });
    await review(setup);
    await press("relay-edit");
    await press("review-changes");
    await saysSoon("This matches your current server list. Change at least one server to continue.");
    expect(title()).toBe("Edit servers");
    expect(button("review-changes").textContent).toBe("Review changes");
  });

  it("keeps the list when it could not be proposed, also on the step's own screen", async () => {
    await review(waitingFor("relays", editable));
    await press("relay-edit");
    await addRelay("wss://a.example");
    const gate = backend.hold("proposeOnboardingRelays");
    await press("review-changes");
    expect(callout()).toContain("Preparing changes…");
    expect(button("add-relay").disabled).toBe(true);
    expect(button("onboarding-back").disabled).toBe(true);
    backend.fail("proposeOnboardingRelays", refused);
    gate.release();
    await saysSoon("Couldn’t finish this step. Try again.");
    expect(button("review-changes").textContent).toBe("Try again");
    expect(rows()).toHaveLength(1);
    await press("onboarding-back");
    expect(callout()).toContain("Your server draft is still available. Review the changes and try again.");
    expect(button("relay-edit").textContent).toBe("Edit servers");
    await press("relay-edit");
    await press("review-changes");
    await saysSoon("Review your server changes");
  });
});

describe("a proposal", () => {
  const proposal = fakeOnboardingProposal("inboxRelays", "5", { readRelays: ["wss://a.example", "ws://b.example"] });
  const withProposal = waitingFor("inboxRelays", { actions: ["approveRepair", "cancelRepair"] }, { revision: "5", proposal });

  it("is withdrawn to edit it, after a question, and keeps its addresses", async () => {
    await review(withProposal);
    expect(screen.getByTestId("relay-list").textContent).toContain("ws://b.exampleInvalid server address");
    expect(screen.queryByTestId("relay-approve")).toBeNull();
    await press("relay-edit");
    expect((await screen.findByTestId("relay-question")).textContent).toContain("Editing withdraws this proposal");
    await answer("cancel");
    expect(backend.calls("cancelOnboardingRepair")).toEqual([]);
    await press("relay-edit");
    await answer("confirm");
    await screen.findByTestId("relay-editor");
    expect(backend.calls("cancelOnboardingRepair")).toEqual([[id]]);
    expect(rows()).toEqual(["a.examplewss://a.example", "Serverws://b.exampleInvalid server address"]);
  });

  it("that could not be withdrawn is edited on another try", async () => {
    await review(withProposal);
    backend.fail("cancelOnboardingRepair", refused);
    await press("relay-edit");
    await answer("confirm");
    await saysSoon("Couldn’t prepare your server changes");
    expect(button("relay-edit").textContent).toBe("Try again");
    expect(screen.queryByTestId("relay-editor")).toBeNull();
  });

  it("that was discarded leaves an empty list to edit", async () => {
    await review(withProposal);
    await press("relay-discard");
    await answer("confirm");
    await screen.findByTestId("relay-defaults");
    await press("relay-edit");
    expect(rows()).toEqual([]);
  });
});

describe("the default relays", () => {
  it("replace a list that was reviewed, as a proposal", async () => {
    await review(waitingFor("relays", { actions: ["editRelays", "cancelRepair"] }, { proposal: manualReview(["wss://a.example"]) }));
    await press("relay-replaceWithDefaults");
    await saysSoon("Review your server changes");
    expect(screen.queryByTestId("relay-question")).toBeNull();
    expect(backend.calls("proposeOnboardingRelays")).toEqual([[id, "relays", accountRelays, accountRelays]]);
    expect(backend.calls("approveOnboardingRepair")).toEqual([]);
  });

  it("replace an inbox list nobody could check only after a warning", async () => {
    await review(waitingFor("inboxRelays", { status: "retryableFailure", actions: ["retry", "editRelays"] }));
    await press("relay-replaceWithDefaults");
    expect((await screen.findByTestId("relay-question")).textContent).toContain("servers left out will stop receiving your requests");
    await answer("confirm");
    await saysSoon("Review your server changes");
    expect(backend.calls("proposeOnboardingRelays")).toEqual([[id, "inboxRelays", inboxRelays, []]]);
  });
});

describe("a search on another relay", () => {
  const notFound = waitingFor("relays", { status: "retryableFailure", actions: ["retry", "editDiscoveryRelays"] });

  it("looks on that relay only, and goes on", async () => {
    await review(notFound);
    expect(button("relay-discovery").textContent).toBe("Find existing server settings");
    await press("relay-discovery");
    expect(title()).toBe("Find server settings");
    expect(callout()).toContain("Searching won’t publish changes to your profile or replace your server list.");
    expect(button("search-relay").disabled).toBe(true);
    for (const wrong of ["relay.example", "wss://a.example wss://b.example", "wss://localhost"]) {
      enter("discovery-url", wrong);
      await press("search-relay");
      expect(screen.getByRole("alert").textContent).toBe("Enter a valid server address, like wss://relay.example.com.");
    }
    enter("discovery-url", " WSS://Mine.example ");
    expect(screen.queryByRole("alert")).toBeNull();
    const gate = backend.hold("setOnboardingDiscoveryRelays");
    fireEvent.keyDown(screen.getByTestId("discovery-url"), { key: "Enter" });
    await saysSoon("Searching…");
    gate.release();
    await screen.findByTestId("account-setup");
    expect(backend.calls("setOnboardingDiscoveryRelays")).toEqual([[id, ["wss://mine.example"]]]);
  });

  it("that found nothing comes back to the step", async () => {
    backend = createFakeBackend({ setOnboardingDiscoveryRelays: async () => ok({ ...notFound, revision: "9" }) });
    await review({ ...notFound, revision: "8" });
    await press("relay-discovery");
    enter("discovery-url", "wss://mine.example");
    await press("search-relay");
    await screen.findByTestId("relay-searchDefaults");
    expect(callout()).toContain("We couldn’t finish checking your server settings. Try again, or search a server");
  });

  it("that failed is tried again, or left for the step's own screen", async () => {
    await review(notFound);
    await press("relay-discovery");
    enter("discovery-url", "wss://mine.example");
    backend.fail("setOnboardingDiscoveryRelays", refused);
    await press("search-relay");
    await saysSoon("Couldn’t find your settings. Try another server.");
    expect(button("search-relay").textContent).toBe("Try again");
    await press("onboarding-back");
    expect(callout()).toContain("Couldn’t find your server settings");
    expect(callout()).toContain("Couldn’t find your settings. Try another server.");
    expect(button("relay-searchDefaults")).toBeTruthy();
    await press("relay-discovery");
    enter("discovery-url", "wss://mine.example");
    await press("search-relay");
    await screen.findByTestId("account-setup");
  });

  it("is named for an inbox", async () => {
    await review(waitingFor("inboxRelays", { status: "retryableFailure", actions: ["retry", "editDiscoveryRelays"] }));
    expect(button("relay-discovery").textContent).toBe("Look on another server");
    await press("relay-discovery");
    expect(title()).toBe("Find your settings");
  });

  it("keeps what was typed when nothing is heard of the setup any more, and connects again", async () => {
    await review(notFound);
    await press("relay-discovery");
    enter("discovery-url", "wss://mine.example");
    const [subscription] = backend.openSubscriptions();
    act(() => backend.failSubscription(subscription?.subId ?? "", { code: "StorageBusy", details: "" }));
    expect(screen.queryByTestId("search-relay")).toBeNull();
    await press("setup-retry");
    expect((await screen.findByTestId<HTMLButtonElement>("search-relay")).disabled).toBe(false);
    expect(screen.getByTestId<HTMLInputElement>("discovery-url").value).toBe("wss://mine.example");
  });
});
