// SPDX-License-Identifier: AGPL-3.0-only
// The system settings over the fake back end. After whitenoise-ios: RelaysViewModelTests, KeyPackagesViewModelTests,
// NotificationSettingsViewModelTests, DeviceDiagnosticsConsentTests.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { StrictMode } from "react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { App } from "../../../app/App";
import type { AccountRelayLists, CommandError } from "../../../backend/backend";
import { BackendProvider } from "../../../backend/context";
import { createFakeBackend, fakeAccount, fakePeople, fakePhone } from "../../../backend/fake";
import { setLanguage } from "../../../i18n";
import { translations } from "../../../i18n/language";
import { toasts } from "../../../ui";
import { SignUpProvider } from "../../onboarding/context";
import { createFakeIdentityService } from "../../onboarding/fakeService";
import { createSignUp } from "../../onboarding/signUp";
import { backendAccounts } from "../account/rules";

const names = ["Emil Dahl", "Astrid Holm"];
const busy = { code: "RuntimeBusy" } as CommandError;

async function open(page: string, { backend = createFakeBackend(), accounts = 1 } = {}) {
  backend.setAccounts(
    names
      .slice(0, accounts)
      .map((name, index) => fakeAccount(fakePeople[index]?.accountIdHex ?? "", fakePeople[index]?.npub ?? "", name)),
  );
  render(
    <StrictMode>
      <BackendProvider backend={backend}>
        <SignUpProvider signUp={createSignUp({ service: createFakeIdentityService() })}>
          <App accounts={backendAccounts(backend)} />
        </SignUpProvider>
      </BackendProvider>
    </StrictMode>,
  );
  // On a phone the settings are under the chat list's picture, with the profiles (#529).
  fireEvent.click(await screen.findByTestId(window.innerWidth < 700 ? "chat-list-profile" : "rail-profile"));
  if (window.innerWidth < 700) fireEvent.click(await screen.findByTestId("switcher-settings"));
  // Notifications and Chats and storage are on the home; the others under Privacy → Advanced (U13).
  if (!["notifications", "storage"].includes(page)) {
    fireEvent.click(await screen.findByTestId("settings-privacy"));
    fireEvent.click(await screen.findByTestId("settings-advanced"));
  }
  fireEvent.click(await screen.findByTestId(`settings-${page}`));
  return backend;
}

const press = (testId: string) => fireEvent.click(screen.getByTestId(testId));
/** Leaves the relays for Advanced and opens them again, so they are read afresh. */
async function reopenRelays() {
  press("page-back");
  fireEvent.click(await screen.findByTestId("settings-relays"));
}
const toastText = async () => (await screen.findByTestId("toast")).textContent;
const disabled = (element: HTMLElement) => (element as HTMLButtonElement).disabled;
const checked = (element: HTMLElement) => element.getAttribute("aria-checked");

beforeEach(() => {
  localStorage.clear();
  window.innerWidth = 1280;
});

afterEach(() => {
  cleanup();
  act(() => toasts.dismiss());
  act(() => setLanguage("system"));
  delete translations.de;
});

/** Opens the lists to change, as Edit in the header does (s-m-relays-edit). */
async function edit() {
  fireEvent.click(await screen.findByTestId("relays-edit-button"));
  await screen.findByTestId("relays-edit");
}

const rows = (target: "nip65" | "inbox") => within(screen.getByTestId(`relays-${target}`)).queryAllByTestId("relay-row");
const rowText = (target: "nip65" | "inbox") => rows(target).map((row) => row.textContent);

/** The fake as an account whose lists say this, besides what it has. */
function withLists(change: (lists: AccountRelayLists) => AccountRelayLists) {
  const backend = createFakeBackend();
  const read = backend.commands.accountRelayLists;
  backend.commands.accountRelayLists = async (scopeId) => {
    const answer = await read(scopeId);
    return answer.status === "ok" ? { status: "ok", data: change(answer.data) } : answer;
  };
  return backend;
}

describe("relays: what the page shows (s-m-relays)", () => {
  it("is titled Relays and servers, and reads both lists by host, under the board's names", async () => {
    await open("relays");
    await screen.findByTestId("relays");
    expect(screen.getByTestId("page-relays").querySelector(".settings-pane-title")?.textContent).toBe(
      "Relays and servers",
    );
    expect(screen.getByText(/carry your messages\. None of them can read what you send\./)).toBeTruthy();
    const nip65 = within(screen.getByTestId("relays-nip65"));
    expect(nip65.getByRole("heading").textContent).toBe("Profile relays");
    expect(nip65.getByText("Where other people's apps find your profile.")).toBeTruthy();
    const inbox = within(screen.getByTestId("relays-inbox"));
    expect(inbox.getByRole("heading").textContent).toBe("Inbox relays");
    expect(inbox.getByText("Where invitations to new chats and groups arrive.")).toBeTruthy();
    expect(rowText("nip65")).toEqual([
      "relay.one.exampleConnected",
      "relay.two.exampleConnected",
      "relay.three.exampleConnected",
    ]);
    expect(rowText("inbox")).toEqual(["relay.one.exampleConnected", "relay.two.exampleConnected"]);
    // Its row on Advanced has the page's name (#1057).
    press("page-back");
    expect((await screen.findByTestId("settings-relays")).textContent).toMatch(/^Relays and servers/);
  });

  it("only reads: changing is behind Edit, and Published relay lists and Run by are gone", async () => {
    await open("relays");
    await screen.findByTestId("relays");
    expect(screen.queryAllByTestId("remove-relay")).toEqual([]);
    expect(screen.queryByTestId("add-relay-nip65")).toBeNull();
    expect(screen.queryByTestId("relays-unpublished")).toBeNull();
    const page = screen.getByTestId("page-relays").textContent ?? "";
    for (const gone of ["Published relay lists", "NIP-65", "Run by", "All relay lists are published."]) {
      expect(page).not.toContain(gone);
    }
  });
});

describe("relays and servers: Other servers (m-relays, #1057)", () => {
  const otherRows = (testId: string) =>
    within(screen.getByTestId("other-servers"))
      .queryAllByTestId(testId)
      .map((row) => ({
        label: row.querySelector(".ui-row-label")?.textContent,
        subtitle: row.querySelector(".ui-row-subtitle")?.textContent,
        host: row.querySelector(".ui-row-value")?.textContent,
        control: row.tagName === "BUTTON",
      }));

  it("lists the build's media servers by host with what each is for, after the relays, read only", async () => {
    await open("relays");
    const section = await screen.findByTestId("other-servers");
    expect(within(section).getByRole("heading").textContent).toBe("Other servers");
    expect(within(section).getByText("These come with the app and can't be changed.")).toBeTruthy();
    expect(otherRows("media-server")).toEqual([
      {
        label: "Media",
        subtitle: "Photos and files in new chats · Group pictures",
        host: "blossom.divine.video",
        control: false,
      },
      { label: "Media", subtitle: "Photos and files in new chats", host: "blossom.ditto.pub", control: false },
      { label: "Media", subtitle: "Profile pictures", host: "blossom.primal.net", control: false },
    ]);
    // The relay lists come first, as on the board.
    const page = screen.getByTestId("relays");
    const order = [...page.querySelectorAll("section")].map((one) => one.getAttribute("data-testid"));
    expect(order).toEqual(["relays-nip65", "relays-inbox", "other-servers"]);
    // Edit changes relays only.
    await edit();
    expect(screen.queryByTestId("other-servers")).toBeNull();
  });

  it("has no Notifications row while the build names no push server", async () => {
    await open("relays");
    await screen.findByTestId("other-servers");
    expect(screen.queryByTestId("push-server")).toBeNull();
    expect(screen.getByTestId("other-servers").textContent).not.toContain("Notifications");
  });

  it("has a Notifications row with the push server's relay once the build names one", async () => {
    const backend = createFakeBackend();
    backend.setPushServer("wss://relay.us.whitenoise.chat");
    await open("relays", { backend });
    await screen.findByTestId("other-servers");
    expect(otherRows("push-server")).toEqual([
      {
        label: "Notifications",
        subtitle: "Wakes the app when a message arrives",
        host: "relay.us.whitenoise.chat",
        control: false,
      },
    ]);
  });

  it("is left out when the servers cannot be read, and the relays still show", async () => {
    const backend = createFakeBackend();
    backend.commands.otherServers = () => Promise.reject(new Error("gone"));
    await open("relays", { backend });
    await screen.findByTestId("relays");
    expect(rows("nip65")).toHaveLength(3);
    expect(screen.queryByTestId("other-servers")).toBeNull();
  });

  it("is in Danish", async () => {
    setLanguage("da");
    await open("relays");
    const section = await screen.findByTestId("other-servers");
    expect(within(section).getByRole("heading").textContent).toBe("Andre servere");
    expect(otherRows("media-server")[2]).toMatchObject({ label: "Medier", subtitle: "Profilbilleder" });
    press("page-back");
    expect((await screen.findByTestId("settings-relays")).textContent).toMatch(/^Relays og servere/);
  });

  it("says Connected or Not reachable per relay as MDK follows them, and changes when they do", async () => {
    const backend = await open("relays");
    await screen.findByTestId("relays");
    await waitFor(() => expect(within(screen.getByTestId("relays-nip65")).getAllByTestId("relay-connected")).toHaveLength(3));
    expect(backend.calls("openRelayLiveness").length).toBeGreaterThan(0);

    act(() => backend.setRelayStatus("wss://relay.three.example", "offline"));
    await waitFor(() => expect(rowText("nip65")[2]).toBe("relay.three.exampleNot reachable"));
    expect(within(rows("nip65")[2] as HTMLElement).getByTestId("relay-unreachable").className).toContain("danger");

    act(() => backend.setRelayStatus("wss://relay.two.example", "connecting"));
    await waitFor(() => expect(rowText("inbox")[1]).toBe("relay.two.exampleConnecting…"));
    // A relay the app has not tried in this run says nothing yet.
    act(() => backend.setRelayStatus("wss://relay.one.example", "unknown"));
    await waitFor(() => expect(rowText("inbox")[0]).toBe("relay.one.example"));
  });

  it("stops following the connections when the page closes", async () => {
    const backend = await open("relays");
    await screen.findByTestId("relays");
    await waitFor(() => expect(backend.openSubscriptions().length).toBeGreaterThan(0));
    const before = backend.openSubscriptions().length;
    // Back to Advanced.
    press("page-back");
    await waitFor(() => expect(backend.openSubscriptions().length).toBe(before - 1));
  });

  it("keeps the scheme of an address that is not wss, so it does not pass for an ordinary one", async () => {
    const backend = withLists((lists) => ({
      ...lists,
      inbox: { ...lists.inbox, relays: [...lists.inbox.relays, "ws://plain.example"] },
    }));
    await open("relays", { backend });
    await screen.findByTestId("relays");
    expect(rowText("inbox")[2]).toBe("ws://plain.example");
  });

  it("has Edit in the header on a phone too", async () => {
    window.innerWidth = 390;
    await open("relays");
    await screen.findByTestId("relays");
    const header = screen.getByTestId("pane-actions");
    expect(within(header).getByTestId("relays-edit-button").textContent).toBe("Edit");
  });
});

describe("relays: a list that is not published (s-m-relays-warning)", () => {
  it("shows one card for the inbox list, with None published under it, and publishes it again", async () => {
    const backend = createFakeBackend();
    await open("relays", { backend });
    await screen.findByTestId("relays");
    act(() => backend.unpublishRelayList("inbox"));
    await reopenRelays();
    const card = await screen.findByTestId("relays-unpublished");
    expect(card.textContent).toContain("Your inbox relays aren't published");
    expect(card.textContent).toContain("Until they are, invitations to new chats and groups can't reach you.");
    expect(within(screen.getByTestId("relays-inbox")).getByTestId("relays-none").textContent).toBe("None published");
    expect(screen.getAllByTestId("relays-unpublished")).toHaveLength(1);

    press("relays-publish-again");
    expect(await toastText()).toContain("Relay lists updated");
    // It had none: the recommended ones, as sign-in proposes them.
    expect(backend.calls("defaultRelayLists")).toHaveLength(1);
    expect(backend.calls("setAccountInboxRelays")[0]?.[1]).toEqual(["wss://relay.one.example", "wss://relay.two.example"]);
    expect(backend.calls("setAccountNip65Relays")).toEqual([]);
    await waitFor(() => expect(screen.queryByTestId("relays-unpublished")).toBeNull());
    expect(rows("inbox")).toHaveLength(2);
  });

  it("names the profile list when that one is missing", async () => {
    const backend = withLists((lists) => ({
      ...lists,
      complete: false,
      missing: ["nip65"],
      nip65: { ...lists.nip65, relays: [] },
    }));
    await open("relays", { backend });
    const card = await screen.findByTestId("relays-unpublished");
    expect(card.textContent).toContain("Your profile relays aren't published");
    expect(card.textContent).toContain("Until they are, other people's apps can't find your profile.");
  });

  it("is one card for both lists, and publishes both, the profile list first", async () => {
    const backend = createFakeBackend();
    await open("relays", { backend });
    await screen.findByTestId("relays");
    act(() => {
      backend.unpublishRelayList("nip65");
      backend.unpublishRelayList("inbox");
    });
    await reopenRelays();
    const card = await screen.findByTestId("relays-unpublished");
    expect(card.textContent).toContain("Your relay lists aren't published");
    press("relays-publish-again");
    expect(await toastText()).toContain("Relay lists updated");
    expect(backend.calls("defaultRelayLists")).toHaveLength(1);
    expect(backend.calls("setAccountNip65Relays")[0]?.[1]).toHaveLength(3);
    expect(backend.calls("setAccountInboxRelays")[0]?.[1]).toHaveLength(2);
    await waitFor(() => expect(screen.queryByTestId("relays-unpublished")).toBeNull());
  });

  it("publishes again what a missing list still has here, without asking for the recommended ones", async () => {
    const backend = withLists((lists) => ({ ...lists, complete: false, missing: ["inbox"] }));
    await open("relays", { backend });
    await screen.findByTestId("relays-publish-again");
    press("relays-publish-again");
    expect(await toastText()).toContain("Relay lists updated");
    expect(backend.calls("setAccountInboxRelays")[0]?.[1]).toEqual(["wss://relay.one.example", "wss://relay.two.example"]);
    expect(backend.calls("defaultRelayLists")).toEqual([]);
  });

  it("says why publishing again failed, and keeps the card", async () => {
    const backend = withLists((lists) => ({ ...lists, complete: false, missing: ["inbox"] }));
    await open("relays", { backend });
    await screen.findByTestId("relays-publish-again");
    backend.fail("setAccountInboxRelays", busy);
    press("relays-publish-again");
    expect(await toastText()).toContain("Relay update failed");
    expect(screen.getByTestId("relays-unpublished")).toBeTruthy();
  });
});

describe("relays: Edit (s-m-relays-edit)", () => {
  it("opens Edit relays with Done, keeps the two lists apart, and Done and Back return to reading", async () => {
    await open("relays");
    await edit();
    const page = screen.getByTestId("relays-edit");
    expect(within(page).getByRole("heading", { level: 2 }).textContent).toBe("Edit relays");
    expect(screen.getByTestId("relays-done").textContent).toBe("Done");
    expect(rowText("nip65")).toEqual(["relay.one.example", "relay.two.example", "relay.three.example"]);
    expect(within(screen.getByTestId("relays-nip65")).getAllByTestId("remove-relay")).toHaveLength(3);
    expect(within(screen.getByTestId("relays-inbox")).getAllByTestId("remove-relay")).toHaveLength(2);
    expect(screen.getByTestId("add-relay-nip65").textContent).toBe("Add a relay");
    expect(screen.getByTestId("add-relay-inbox").textContent).toBe("Add a relay");
    expect(page.textContent).toContain("Keep at least one relay in each list.");
    expect(within(rows("nip65")[0] as HTMLElement).getByTestId("remove-relay").getAttribute("aria-label")).toBe(
      "Remove relay.one.example",
    );

    press("relays-done");
    await screen.findByTestId("relays");
    expect(screen.queryByTestId("relays-edit")).toBeNull();
    await edit();
    press("subpage-back");
    await screen.findByTestId("relays");
  });

  it("publishes one list with the back end's spelling, and says so", async () => {
    const backend = await open("relays");
    await edit();
    press("add-relay-inbox");
    fireEvent.change(screen.getByTestId("relay-url"), { target: { value: " wss://Relay.Four.example/ " } });
    press("add-relay");
    expect(await toastText()).toContain("Relay lists updated");
    expect(backend.calls("setAccountInboxRelays")[0]?.[1]).toEqual([
      "wss://relay.one.example",
      "wss://relay.two.example",
      "wss://relay.four.example",
    ]);
    expect(backend.calls("setAccountNip65Relays")).toEqual([]);
    expect(within(screen.getByTestId("relays-inbox")).getAllByTestId("relay-row")).toHaveLength(3);
  });

  it("says why a publication failed, and keeps the list", async () => {
    const backend = await open("relays");
    await edit();
    backend.fail("setAccountNip65Relays", busy);
    const reads = backend.calls("accountRelayLists").length;
    const [first] = within(screen.getByTestId("relays-nip65")).getAllByTestId("remove-relay");
    if (first) fireEvent.click(first);
    expect(await toastText()).toContain("Relay update failed");
    expect(within(screen.getByTestId("relays-nip65")).getAllByTestId("relay-row")).toHaveLength(3);
    // A relay may have the change: the lists are read again.
    await waitFor(() => expect(backend.calls("accountRelayLists").length).toBeGreaterThan(reads));
  });

  it("refuses a second change while one is published", async () => {
    const backend = await open("relays");
    await edit();
    const gate = backend.hold("setAccountNip65Relays");
    const [first] = within(screen.getByTestId("relays-nip65")).getAllByTestId("remove-relay");
    if (first) fireEvent.click(first);
    await waitFor(() => expect(disabled(screen.getByTestId("add-relay-inbox"))).toBe(true));
    for (const button of screen.getAllByTestId("remove-relay")) expect(disabled(button)).toBe(true);
    gate.release();
    await waitFor(() => expect(within(screen.getByTestId("relays-nip65")).getAllByTestId("relay-row")).toHaveLength(2));
    expect(backend.calls("setAccountNip65Relays")).toHaveLength(1);
  });

  it("offers Add only for an address iOS takes, and leaves out a listed one it would not (#947)", async () => {
    const backend = createFakeBackend();
    const read = backend.commands.accountRelayLists;
    // Another client published an insecure and a private address in the inbox list.
    backend.commands.accountRelayLists = async (scopeId) => {
      const answer = await read(scopeId);
      if (answer.status !== "ok") return answer;
      const relays = [...answer.data.inbox.relays, "ws://plain.example", "wss://192.168.1.20"];
      return { status: "ok", data: { ...answer.data, inbox: { ...answer.data.inbox, relays } } };
    };
    await open("relays", { backend });
    await edit();
    press("add-relay-inbox");
    for (const refused of ["ws://relay.five.example", "wss://localhost", "wss://10.0.0.1", "wss://[::1]"]) {
      fireEvent.change(screen.getByTestId("relay-url"), { target: { value: refused } });
      expect(disabled(screen.getByTestId("add-relay"))).toBe(true);
    }
    fireEvent.change(screen.getByTestId("relay-url"), { target: { value: "wss://relay.five.example" } });
    expect(disabled(screen.getByTestId("add-relay"))).toBe(false);
    press("add-relay");
    expect(await toastText()).toContain("Relay lists updated");
    expect(backend.calls("classifyRelayEndpoints")[0]?.[0]).toEqual([
      "wss://relay.one.example",
      "wss://relay.two.example",
      "wss://relay.five.example",
    ]);
  });

  it("keeps the last relay of a list, and says so", async () => {
    const backend = await open("relays");
    await edit();
    const inbox = () => within(screen.getByTestId("relays-inbox"));
    const [first] = inbox().getAllByTestId("remove-relay");
    if (first) fireEvent.click(first);
    await waitFor(() => expect(rows("inbox")).toHaveLength(1));
    fireEvent.click(inbox().getByTestId("remove-relay"));
    expect((await inbox().findByTestId("keep-one")).textContent).toBe("Keep at least one relay.");
    expect(rows("inbox")).toHaveLength(1);
    expect(backend.calls("setAccountInboxRelays")).toHaveLength(1);
  });

  it("shows the edited lists when it returns to reading", async () => {
    await open("relays");
    await edit();
    const [first] = within(screen.getByTestId("relays-nip65")).getAllByTestId("remove-relay");
    if (first) fireEvent.click(first);
    expect(await toastText()).toContain("Relay lists updated");
    press("relays-done");
    await screen.findByTestId("relays");
    expect(rowText("nip65")).toEqual(["relay.two.exampleConnected", "relay.three.exampleConnected"]);
  });
});

describe("key packages", () => {
  async function openKeyPackages(backend = createFakeBackend()) {
    await open("developer", { backend });
    press("developer-mode");
    fireEvent.click(await screen.findByTestId("open-key-packages"));
    await screen.findByTestId("key-packages");
    return backend;
  }

  it("keeps the current one when the history cannot be read, and says why", async () => {
    const backend = createFakeBackend();
    backend.fail("accountKeyPackageRelayEvents", busy);
    await openKeyPackages(backend);
    expect(await screen.findByTestId("current-key-package")).toBeTruthy();
    expect((await screen.findByTestId("history-error")).textContent).toMatch(/\S/);
  });

  it("asks the relays again on Refresh", async () => {
    const backend = await openKeyPackages();
    await screen.findByTestId("current-key-package");
    expect(backend.calls("refreshAccountKeyPackages")).toEqual([]);
    await waitFor(() => expect(screen.queryByTestId("refresh-key-packages")).not.toBeNull());
    press("refresh-key-packages");
    await waitFor(() => expect(backend.calls("refreshAccountKeyPackages")).toHaveLength(1));
  });

  it("says when publishing failed, and offers it again", async () => {
    const backend = await openKeyPackages();
    await screen.findByTestId("current-key-package");
    backend.fail("rotateKeyPackage", busy);
    press("publish-key-package");
    expect(await toastText()).toContain("Publish failed");
    await waitFor(() => expect(disabled(screen.getByTestId("publish-key-package"))).toBe(false));
  });
});

describe("notifications", () => {
  it("says why the switch could not change", async () => {
    const backend = createFakeBackend({
      setLocalNotificationsEnabled: async () => ({ status: "error", error: { code: "permissionDenied" } }),
    });
    await open("notifications", { backend });
    const toggle = await screen.findByTestId("local-notifications");
    await waitFor(() => expect(disabled(toggle)).toBe(false));
    fireEvent.click(toggle);
    expect((await screen.findByTestId("local-notifications-error")).textContent).toContain(
      "Notifications are disabled in system settings.",
    );
    expect(checked(toggle)).toBe("true");
  });

  const headings = () =>
    [...screen.getByTestId("notifications").querySelectorAll(".ui-section-heading")].map((heading) => heading.textContent);
  const label = (testId: string) =>
    screen.getByTestId(testId).closest(".ui-row")?.querySelector(".ui-row-label")?.textContent;
  /** Opens the choices of "Show in notifications", which the row keeps closed (m-notifications). */
  const openPreview = async () => {
    const row = await screen.findByTestId("show-in-notifications");
    if (row.getAttribute("aria-expanded") !== "true") fireEvent.click(row);
    return screen.findByTestId("preview-mode");
  };

  // #1054 (a): board 1.8.8's words.
  it("uses the board's words, and shows the choice in force on Show in notifications", async () => {
    const backend = createFakeBackend();
    await backend.commands.setNotificationPreviewMode("senderAndMessage");
    await open("notifications", { backend });
    await screen.findByTestId("local-notifications");
    expect(label("local-notifications")).toBe("Notify me about messages");
    expect(label("show-in-notifications")).toBe("Show in notifications");
    await waitFor(() =>
      expect(screen.getByTestId("show-in-notifications").querySelector(".ui-row-value")?.textContent).toBe(
        "Name and message",
      ),
    );
    expect(label("mentions-in-muted")).toBe("Mentions in muted chats");
  });

  it("keeps the preview choices closed under their row until it is pressed", async () => {
    await open("notifications");
    const row = await screen.findByTestId("show-in-notifications");
    expect(row.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByTestId("preview-mode")).toBeNull();
    fireEvent.click(row);
    expect(row.getAttribute("aria-expanded")).toBe("true");
    const choices = within(await screen.findByTestId("preview-mode")).getAllByRole("radio");
    expect(choices.map((choice) => choice.textContent)).toEqual(["Name and message", "Name only", "Generic"]);
    expect(screen.getByTestId("preview-example")).toBeTruthy();
    fireEvent.click(row);
    expect(screen.queryByTestId("preview-mode")).toBeNull();
  });

  // #1054 (a): profile headings only with two or more profiles.
  it("has one Messages heading with one profile", async () => {
    await open("notifications");
    await screen.findByTestId("local-notifications");
    expect(headings()[0]).toBe("Messages");
    expect(headings()).not.toContain("Current profile");
    expect(headings()).not.toContain("All profiles on this device");
  });

  it("says which choices are the profile's and which every profile's, with two profiles", async () => {
    await open("notifications", { accounts: 2 });
    await screen.findByTestId("local-notifications");
    expect(headings().slice(0, 2)).toEqual(["Current profile", "All profiles on this device"]);
    expect(headings()).not.toContain("Messages");
    // The device's heading comes after the profile's switch and before the device's choices.
    const page = screen.getByTestId("notifications");
    const order = [
      ...page.querySelectorAll(".ui-section-heading, [data-testid=local-notifications], [data-testid=show-in-notifications]"),
    ].map((element) => element.getAttribute("data-testid") ?? element.textContent);
    expect(order.slice(0, 4)).toEqual([
      "Current profile",
      "local-notifications",
      "All profiles on this device",
      "show-in-notifications",
    ]);
  });

  it("offers Android's background connection for the current profile", async () => {
    const backend = await open("notifications", { backend: createFakeBackend({}, { phone: fakePhone({ system: "android" }) }) });
    const keep = await screen.findByTestId("keep-connected");
    await openPreview();
    // Under the profile's own switch, before the choices of every profile.
    const page = screen.getByTestId("notifications");
    const order = [...page.querySelectorAll("[data-testid=local-notifications], [data-testid=keep-connected], [data-testid=preview-mode]")];
    expect(order.map((element) => element.getAttribute("data-testid"))).toEqual([
      "local-notifications",
      "keep-connected",
      "preview-mode",
    ]);
    expect(checked(keep)).toBe("true");
    fireEvent.click(keep);
    await waitFor(() => expect(checked(screen.getByTestId("keep-connected"))).toBe("false"));
    const [[accountRef, enabled]] = backend.calls("setBackgroundConnectionEnabled") as [[string | null, boolean]];
    expect([accountRef, enabled]).toEqual([expect.any(String), false]);
  });

  it.each(["ios", null] as const)("has no background connection on %s", async (system) => {
    const backend = createFakeBackend({}, { phone: system ? fakePhone({ system }) : null });
    await open("notifications", { backend });
    await screen.findByTestId("local-notifications");
    await waitFor(() => expect(backend.calls("backgroundConnection").length).toBeGreaterThan(0));
    expect(screen.queryByTestId("keep-connected")).toBeNull();
  });

  const radio = (name: string) => within(screen.getByTestId("preview-mode")).getByRole("radio", { name });

  it("shows the device's choices the back end keeps, which is what the notifications read", async () => {
    const backend = createFakeBackend();
    await backend.commands.setNotificationPreviewMode("senderOnly");
    await backend.commands.setMentionsBreakThroughMute(false);
    await open("notifications", { backend });
    await openPreview();
    await waitFor(() => expect(radio("Name only").getAttribute("aria-checked")).toBe("true"));
    expect(checked(screen.getByTestId("mentions-in-muted"))).toBe("false");
    expect(screen.getByTestId("preview-example").textContent).toBe("Mom sent a message");
  });

  it("writes the preview mode and the mentions switch through the back end, not the page's storage", async () => {
    const backend = await open("notifications");
    await openPreview();
    await waitFor(() => expect(disabled(radio("Name and message"))).toBe(false));
    fireEvent.click(radio("Name and message"));
    await waitFor(() => expect(radio("Name and message").getAttribute("aria-checked")).toBe("true"));
    expect(backend.calls("setNotificationPreviewMode")).toEqual([["senderAndMessage"]]);
    await waitFor(() => expect(disabled(screen.getByTestId("mentions-in-muted"))).toBe(false));
    press("mentions-in-muted");
    await waitFor(() => expect(checked(screen.getByTestId("mentions-in-muted"))).toBe("false"));
    expect(backend.calls("setMentionsBreakThroughMute")).toEqual([[false]]);
    expect(await backend.commands.notificationPreferences()).toEqual({
      status: "ok",
      data: { previewMode: "senderAndMessage", mentionsBreakThroughMute: false },
    });
    expect(Object.keys(localStorage).filter((key) => key.startsWith("notifications."))).toEqual([]);
  });

  it("keeps the choice in force when it could not be saved, and says why", async () => {
    const backend = createFakeBackend();
    backend.fail("setNotificationPreviewMode", { code: "preferencesUnwritable" } as unknown as CommandError);
    await open("notifications", { backend });
    await openPreview();
    await waitFor(() => expect(disabled(radio("Name only"))).toBe(false));
    fireEvent.click(radio("Name only"));
    expect((await screen.findByTestId("device-notifications-error")).textContent).toContain(
      "notification settings",
    );
    expect(radio("Generic").getAttribute("aria-checked")).toBe("true");
  });

  it("is the active profile's", async () => {
    const backend = await open("notifications", { accounts: 2 });
    const toggle = await screen.findByTestId("local-notifications");
    await waitFor(() => expect(disabled(toggle)).toBe(false));
    fireEvent.click(toggle);
    await waitFor(() => expect(checked(toggle)).toBe("false"));
    const [[accountRef] = []] = backend.calls("setLocalNotificationsEnabled");
    expect(accountRef).toBe(backend.calls("notificationSettings")[0]?.[0]);
  });

  describe("the system's permission", () => {
    const permission = () => screen.queryByTestId("notification-permission")?.getAttribute("data-permission") ?? null;

    it("is asked for on a phone that was never asked, and lets the choices work once given", async () => {
      const phone = fakePhone();
      const backend = await open("notifications", { backend: createFakeBackend({}, { phone }) });
      await waitFor(() => expect(permission()).toBe("notDetermined"));
      expect(screen.getByTestId("notification-permission").textContent).toContain(
        "Allow notifications to use these options.",
      );
      // Nothing this device shows can be chosen yet.
      expect(disabled(screen.getByTestId("mentions-in-muted"))).toBe(true);

      press("allow-notifications");
      await waitFor(() => expect(permission()).toBeNull());
      expect(backend.calls("setLocalNotificationsEnabled")).toEqual([[backend.calls("notificationSettings")[0]?.[0], true]]);
      expect(phone.notificationPermission).toBe("granted");
      expect(checked(screen.getByTestId("local-notifications"))).toBe("true");
      expect(disabled(screen.getByTestId("mentions-in-muted"))).toBe(false);
    });

    it("remembers a refusal as the system has it, and offers the system's settings", async () => {
      const phone = fakePhone({ notificationAnswer: "denied" });
      const backend = await open("notifications", { backend: createFakeBackend({}, { phone }) });
      const toggle = await screen.findByTestId("local-notifications");
      await waitFor(() => expect(disabled(toggle)).toBe(false));
      fireEvent.click(toggle);
      await waitFor(() => expect(checked(toggle)).toBe("false"));
      expect(backend.calls("notificationPermission").length).toBeGreaterThan(0);

      // Turning them on asks; the user refuses.
      fireEvent.click(toggle);
      expect((await screen.findByTestId("local-notifications-error")).textContent).toContain(
        "Notifications are disabled in system settings.",
      );
      await waitFor(() => expect(permission()).toBe("denied"));
      expect(checked(toggle)).toBe("false");
      const shown = screen.getByTestId("notification-permission").textContent;
      expect(shown).toContain("Notifications are off");
      expect(shown).toContain("Turn them on in iOS Settings to use these options.");
      expect(phone.notificationPermission).toBe("denied");

      press("open-notification-settings");
      await waitFor(() => expect(backend.calls("openNotificationSettings")).toHaveLength(1));

      // The user allows them there and comes back: the refusal is no longer shown.
      phone.notificationPermission = "granted";
      act(() => document.dispatchEvent(new Event("visibilitychange")));
      await waitFor(() => expect(permission()).toBeNull());
      expect(screen.queryByTestId("local-notifications-error")).toBeNull();
    });

    it("names Android's settings on an Android phone", async () => {
      const phone = fakePhone({ system: "android", notificationPermission: "denied" });
      await open("notifications", { backend: createFakeBackend({}, { phone }) });
      await waitFor(() => expect(permission()).toBe("denied"));
      expect(screen.getByTestId("notification-permission").textContent).toContain(
        "Turn them on in Android Settings to use these options.",
      );
    });

    it("is not shown or asked for on a computer", async () => {
      const backend = await open("notifications");
      const toggle = await screen.findByTestId("local-notifications");
      await waitFor(() => expect(disabled(toggle)).toBe(false));
      await waitFor(() => expect(backend.calls("notificationPermission").length).toBeGreaterThan(0));
      expect(permission()).toBeNull();
      expect(disabled(screen.getByTestId("mentions-in-muted"))).toBe(false);
      fireEvent.click(toggle);
      await waitFor(() => expect(checked(toggle)).toBe("false"));
      fireEvent.click(toggle);
      await waitFor(() => expect(checked(toggle)).toBe("true"));
      expect(permission()).toBeNull();
    });
  });
});

// #1021: there is nowhere to send usage data, so neither the page nor the question at the start is offered.
describe("diagnostics", () => {
  for (const [name, width] of [
    ["phone", 390],
    ["computer", 1280],
  ] as const) {
    it(`is neither a page nor a question on a ${name}`, async () => {
      window.innerWidth = width;
      const backend = createFakeBackend();
      // A device that never answered: the one White Noise asks.
      backend.setDiagnosticsConsent("acceptanceRequired");
      backend.setAccounts([fakeAccount(fakePeople[0]?.accountIdHex ?? "", fakePeople[0]?.npub ?? "", names[0] ?? "")]);
      render(
        <StrictMode>
          <BackendProvider backend={backend}>
            <SignUpProvider signUp={createSignUp({ service: createFakeIdentityService() })}>
              <App accounts={backendAccounts(backend)} />
            </SignUpProvider>
          </BackendProvider>
        </StrictMode>,
      );
      await screen.findByTestId("shell");
      // Over the chats, where the question was asked.
      await screen.findByTestId("chats");
      await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
      expect(screen.queryByTestId("diagnostics-prompt")).toBeNull();

      fireEvent.click(await screen.findByTestId(width === 390 ? "chat-list-profile" : "rail-profile"));
      if (width === 390) fireEvent.click(await screen.findByTestId("switcher-settings"));
      expect(screen.queryByTestId("settings-diagnostics")).toBeNull();
      // Nor on Advanced, behind Privacy (U13).
      fireEvent.click(await screen.findByTestId("settings-privacy"));
      fireEvent.click(await screen.findByTestId("settings-advanced"));
      await screen.findByTestId("settings-developer");
      expect(screen.queryByTestId("settings-diagnostics")).toBeNull();
      expect(screen.queryByText(/Diagnostics & improvements/i)).toBeNull();

      // Developer tools say what the exporters do, and offer no way to share.
      fireEvent.click(screen.getByTestId("settings-developer"));
      fireEvent.click(await screen.findByTestId("developer-mode"));
      expect(await screen.findByTestId("exporter-summary")).toBeTruthy();
      expect(screen.queryByTestId("share-usage")).toBeNull();

      expect(backend.calls("usageDiagnosticsSettings")).toEqual([]);
      expect(backend.calls("setUsageDiagnosticsConsent")).toEqual([]);
      expect(screen.queryByTestId("diagnostics-prompt")).toBeNull();
    });
  }
});

describe("developer tools", () => {
  it("are each profile's own", async () => {
    await open("developer", { accounts: 2 });
    press("developer-mode");
    expect(checked(screen.getByTestId("developer-mode"))).toBe("true");
    expect(Object.keys(localStorage).filter((key) => key.startsWith("developer.enabled."))).toHaveLength(1);
  });
});

describe("text", () => {
  it("comes from the translation layer", async () => {
    translations.de = { "systemSettings.notifications": "Mitteilungen", "systemSettings.local-notifications": "Lokal" };
    act(() => setLanguage("de"));
    await open("notifications");
    expect(await screen.findByText("Lokal")).toBeTruthy();
    expect(screen.getAllByText("Mitteilungen").length).toBeGreaterThan(0);
  });
});
