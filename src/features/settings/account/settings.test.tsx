// SPDX-License-Identifier: AGPL-3.0-only
// After whitenoise-ios: AccountExitPresentationTests, SignOutAndWipeTests, IdentityViewModel, AppDataErasureState.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { StrictMode } from "react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { App } from "../../../app/App";
import { profileSelectionKey } from "../../../app/session";
import type { AccountItem, KeyFileOutcome } from "../../../backend/backend";
import { BackendProvider } from "../../../backend/context";
import { createFakeBackend, fakeAccount, fakePeople, fakePhone } from "../../../backend/fake";
import { setLanguage } from "../../../i18n";
import { toasts } from "../../../ui";
import { unwrap } from "../../../backend/call";
import { hiddenMessages, hideMessage } from "../../conversation/actions/hiddenMessages";
import { storedNickname, storeNickname } from "../../profile/nicknames";
import { developerMode, setDeveloperMode } from "../system/rules";
import { SignUpProvider } from "../../onboarding/context";
import { createFakeIdentityService } from "../../onboarding/fakeService";
import { createSignUp } from "../../onboarding/signUp";
import { chatColourKey, chatColourStore, textSizeKey, textSizeStore } from "../../../app/theme/appearance";
import { backupOf, markBackedUp, markRealChat } from "./backup";
import { erasurePendingKey } from "./exit";
import { forgetAccount } from "./forget";
import { settingsPages } from "./pages";
import { backendAccounts } from "./rules";

const names = ["Emil Dahl", "Astrid Holm", "Jonas Kjær", "Sofie Lund", "Mikkel Østergaard"];
const id = (index: number) => fakePeople[index]?.accountIdHex ?? "";
const account = (index: number, change: Partial<AccountItem> = {}): AccountItem => ({
  ...fakeAccount(id(index), fakePeople[index]?.npub ?? "", names[index] ?? null),
  ...change,
});

async function open(
  count: number,
  {
    backend = createFakeBackend(),
    first = {} as Partial<AccountItem>,
    /** The back end's accounts stay as they are. */
    keep = false,
    accounts = backendAccounts(backend),
  } = {},
) {
  if (!keep) backend.setAccounts(names.slice(0, count).map((_, index) => account(index, index === 0 ? first : {})));
  render(
    <StrictMode>
      <BackendProvider backend={backend}>
        <SignUpProvider signUp={createSignUp({ service: createFakeIdentityService() })}>
          <App accounts={accounts} />
        </SignUpProvider>
      </BackendProvider>
    </StrictMode>,
  );
  return backend;
}

async function openSettings(count: number, options?: Parameters<typeof open>[1]) {
  const backend = await open(count, options);
  fireEvent.click(await screen.findByTestId("rail-profile"));
  await screen.findByTestId("sign-out");
  return backend;
}

/** The profile's "Profile key" page (the revised m-profile). */
async function openKeys(count: number, options?: Parameters<typeof open>[1]) {
  const backend = await openSettings(count, options);
  press("profile-key");
  await screen.findByTestId("page-keys");
  return backend;
}

/** More settings, which holds Erase under "Advanced" (m-settings-more). */
async function openMore(count: number, options?: Parameters<typeof open>[1]) {
  const backend = await openSettings(count, options);
  press("settings-more");
  await screen.findByTestId("more-settings");
  return backend;
}

const press = (testId: string) => fireEvent.click(screen.getByTestId(testId));
/** Back on a phone: the pane's when a page is open, else the settings list's. */
const paneBack = () => {
  const main = screen.queryByTestId("main");
  fireEvent.click(main ? within(main).getByTestId("back") : within(screen.getByTestId("list")).getByTestId("back"));
};
const type = (testId: string, value: string) => fireEvent.change(screen.getByTestId(testId), { target: { value } });
const activeRef = () => localStorage.getItem("marmot.activeAccountRef");

let copied: string[];

beforeEach(() => {
  localStorage.clear();
  window.innerWidth = 1280;
  copied = [];
  const clipboard = { writeText: async (text: string) => void copied.push(text) };
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: clipboard });
});

afterEach(() => {
  cleanup();
  act(() => toasts.dismiss());
  act(() => setLanguage("system"));
  act(() => chatColourStore.reset());
  act(() => textSizeStore.reset());
  Reflect.deleteProperty(navigator, "clipboard");
  Reflect.deleteProperty(navigator, "share");
});

describe("the home", () => {
  it("shows the profile, its pages, and the profile beside them", async () => {
    await openSettings(1);
    const home = within(screen.getByTestId("settings-home"));
    expect(home.getByTestId("account-summary").textContent).toContain("Emil Dahl");
    // The profile row is the first page (the revised d-settings); the account's rows are on it.
    expect(screen.getByTestId("settings-profile").getAttribute("aria-current")).toBe("page");
    expect(within(screen.getByTestId("page-profile")).getByTestId("sign-out")).toBeTruthy();
    press("settings-appearance");
    expect(screen.getByTestId("page-appearance")).toBeTruthy();
    expect(screen.getByTestId("settings-appearance").getAttribute("aria-current")).toBe("true");
    expect(screen.getByTestId("settings-profile").getAttribute("aria-current")).toBeNull();
  });

  /** The ids of the home's rows, in order. */
  const homeRows = () =>
    within(screen.getByRole("navigation", { name: "Settings sections" }))
      .getAllByRole("button")
      .map((row) => row.dataset.testid);

  it("has the revised m-settings' rows, with the account's and the advanced ones elsewhere", async () => {
    await openSettings(1);
    // Recovery and Invite friends wait until they are built; This computer stays here. Chat folders went with #1079.
    // Blocked is Privacy's first row (#1005). Radio is where the device can pair one, as this computer (#1031).
    await screen.findByTestId("settings-radio");
    expect(homeRows()).toEqual([
      "settings-devices",
      "settings-radio",
      "settings-appearance",
      "settings-privacy",
      "settings-desktop",
      "settings-help",
      "settings-more",
    ]);
    expect(screen.getByTestId("settings-more").textContent).toBe("More settings");
    for (const gone of ["account", "notifications", "storage", "relays", "quarantined", "diagnostics", "developer"]) {
      expect(screen.queryByTestId(`settings-${gone}`)).toBeNull();
    }
    expect(screen.queryByTestId("erase-app-data")).toBeNull();
  });

  it("opens the profile from the profile row and the code from its QR icon", async () => {
    window.innerWidth = 390;
    await open(1);
    fireEvent.click(await screen.findByTestId("open-settings"));
    fireEvent.click(await screen.findByTestId("settings-profile"));
    expect(await screen.findByTestId("page-profile")).toBeTruthy();
    paneBack();
    expect(screen.getByTestId("settings-home")).toBeTruthy();
    press("open-share");
    expect(await screen.findByTestId("add-here")).toBeTruthy();
  });
});

describe("the profile page", () => {
  it("holds the profile key, sign out and delete profile (the revised m-profile)", async () => {
    await openSettings(1);
    const rows = within(screen.getByTestId("profile-account-rows"));
    expect(rows.getAllByRole("button").map((row) => row.dataset.testid)).toEqual([
      "profile-key",
      "sign-out",
      "delete-profile",
    ]);
    expect(rows.getByTestId("profile-key").textContent).toBe(
      "Back up your profileNot backed up yet. Your profile key is only on this device.",
    );
    press("delete-profile");
    expect(await screen.findByTestId("leave-sheet")).toBeTruthy();
  });

  // #410 (UI spec U8): the row shows the backup's state, kept per profile on this device.
  it("shows the backup's state: none, saved as a file, shown as a code", async () => {
    markBackedUp(id(1), "file", Date.UTC(2026, 11, 1, 12));
    await openSettings(2);
    const row = () => screen.getByTestId("profile-key").textContent;
    // Another profile's backup is not this one's.
    expect(row()).toBe("Back up your profileNot backed up yet. Your profile key is only on this device.");
    act(() => markBackedUp(id(0), "file", Date.UTC(2026, 11, 9, 12)));
    expect(row()).toBe("Back up your profileBacked up on December 9, 2026, saved as a file.");
    act(() => markBackedUp(id(0), "code", Date.UTC(2026, 11, 10, 12)));
    expect(row()).toBe("Back up your profileBacked up on December 10, 2026, shown as a QR code.");
  });

  it("records a backup when the file is saved or the code shown, and not when the panel is closed", async () => {
    let outcome: KeyFileOutcome = { type: "cancelled" };
    const backend = createFakeBackend({ saveAccountKey: async () => ({ status: "ok" as const, data: outcome }) });
    await openKeys(1, { backend });
    expect(screen.getByTestId("backup-state").textContent).toBe(
      "Not backed up yet. Your profile key is only on this device.",
    );
    type("password", "a long enough password");
    press("save-key-file");
    await waitFor(() => expect(backend.calls("saveAccountKey")).toHaveLength(1));
    await waitFor(() => expect(screen.getByTestId("save-key-file").getAttribute("aria-busy")).toBeNull());
    expect(backupOf(id(0)).backedUp).toBeUndefined();
    outcome = { type: "saved", fileName: "peoples.chat profile key.txt" };
    type("password", "a long enough password");
    press("save-key-file");
    await waitFor(() => expect(backupOf(id(0)).backedUp?.way).toBe("file"));
    expect(screen.getByTestId("backup-state").textContent).toMatch(/^Backed up on .*, saved as a file\.$/);
    type("password", "a long enough password");
    press("show-key-qr");
    await screen.findByTestId("exported");
    expect(backupOf(id(0)).backedUp?.way).toBe("code");
    expect(screen.getByTestId("backup-state").textContent).toMatch(/^Backed up on .*, shown as a QR code\.$/);
  });

  it("forgets the backup when the profile leaves the device", () => {
    markBackedUp(id(0), "file");
    markRealChat(id(0));
    forgetAccount({ label: "emil", accountIdHex: id(0) });
    expect(backupOf(id(0))).toEqual({});
  });

  it("keeps them when the profile itself cannot be read: it can still be signed out of", async () => {
    const backend = createFakeBackend();
    backend.fail("personProfile", { code: "StorageFull", details: "" }, 10);
    await openSettings(1, { backend });
    expect(await within(screen.getByTestId("page-profile")).findByTestId("error-state")).toBeTruthy();
    press("sign-out");
    expect(screen.getByTestId("leave-sheet")).toBeTruthy();
  });

  it("says the key is on this device only when it is", async () => {
    await openSettings(1, { first: { localSigning: false } });
    expect(screen.getByTestId("profile-key").textContent).toBe("Profile key");
  });

  it("opens the profile key, which is the export itself, and back leads to the profile, on a computer", async () => {
    await openKeys(1);
    // One tap from the profile to the export (5.1.l): why, and the password, are on the page; neutral, no warning (#410).
    expect(screen.getByTestId("backup-why").textContent).toContain("Why back up");
    expect(screen.getByTestId("backup-why").className).toContain("ui-card-info");
    expect(screen.getByTestId("key-export").querySelector(".ui-card-warning")).toBeNull();
    expect(screen.getByTestId("page-keys").textContent).toContain("Back up your profile");
    expect(screen.getByTestId("password")).toBeTruthy();
    expect(screen.queryByTestId("public-key")).toBeNull();
    // Its row on the home is the profile's.
    expect(screen.getByTestId("settings-profile").getAttribute("aria-current")).toBe("page");
    press("page-back");
    expect(await screen.findByTestId("page-profile")).toBeTruthy();
    expect(screen.queryByTestId("page-back")).toBeNull();
  });

  it("opens the profile key, and back leads to the profile, on a phone", async () => {
    window.innerWidth = 390;
    await open(1);
    fireEvent.click(await screen.findByTestId("open-settings"));
    fireEvent.click(await screen.findByTestId("settings-profile"));
    await screen.findByTestId("own-profile");
    fireEvent.click(screen.getByTestId("profile-key"));
    expect(await screen.findByTestId("page-keys")).toBeTruthy();
    paneBack();
    expect(await screen.findByTestId("page-profile")).toBeTruthy();
    paneBack();
    expect(await screen.findByTestId("settings-home")).toBeTruthy();
  });
});

// #1005: m-privacy and d-settings (2.1.8) start Privacy with "Blocked" and its count, which leaves the home.
describe("the privacy page", () => {
  const privacyRows = () =>
    [...screen.getByTestId("privacy").querySelectorAll<HTMLElement>("[data-testid]")]
      .map((row) => row.dataset.testid)
      .filter((testId) => testId?.startsWith("settings-") || testId === "link-previews");

  it("has Blocked with its count as its first row, on a computer", async () => {
    const backend = await openSettings(1);
    act(() => backend.setBlockedUsers([id(1), id(2)]));
    expect(screen.queryByTestId("settings-blocked")).toBeNull();
    press("settings-privacy");
    await screen.findByTestId("privacy");
    expect(privacyRows()[0]).toBe("settings-blocked");
    const blocked = screen.getByTestId("settings-blocked");
    await waitFor(() => expect(blocked.textContent).toBe("Blocked2"));
    // A computer has the rows that apply there: Blocked and the default timer, then App security (d-settings) without
    // the phone's app switcher. Link previews are in Chats and storage (m-storage).
    expect(privacyRows()).toEqual(["settings-blocked"]);
    expect(screen.getByTestId("default-timer")).toBeTruthy();
    expect(await screen.findByTestId("app-lock")).toBeTruthy();
    expect(screen.getByTestId("hide-message-text")).toBeTruthy();
    expect(screen.queryByTestId("hide-content")).toBeNull();
  });

  it("counts again when somebody is blocked or unblocked, each person once", async () => {
    const backend = await openSettings(1);
    press("settings-privacy");
    const blocked = await screen.findByTestId("settings-blocked");
    await waitFor(() => expect(blocked.textContent).toBe("Blocked0"));
    act(() => backend.setBlockedUsers([id(1), id(1).toUpperCase(), id(3)]));
    await waitFor(() => expect(blocked.textContent).toBe("Blocked2"));
    act(() => backend.setBlockedUsers([]));
    await waitFor(() => expect(blocked.textContent).toBe("Blocked0"));
  });

  it("opens Blocked, and back leads to Privacy, on a computer", async () => {
    await openSettings(1);
    press("settings-privacy");
    fireEvent.click(await screen.findByTestId("settings-blocked"));
    expect(await screen.findByTestId("page-blocked")).toBeTruthy();
    // Its row on the home is Privacy's.
    expect(screen.getByTestId("settings-privacy").getAttribute("aria-current")).toBe("true");
    press("page-back");
    expect(await screen.findByTestId("page-privacy")).toBeTruthy();
    expect(screen.queryByTestId("page-back")).toBeNull();
  });

  it("opens Blocked, and back leads to Privacy, on a phone", async () => {
    window.innerWidth = 390;
    await open(1);
    fireEvent.click(await screen.findByTestId("open-settings"));
    expect(screen.queryByTestId("settings-blocked")).toBeNull();
    fireEvent.click(await screen.findByTestId("settings-privacy"));
    fireEvent.click(await screen.findByTestId("settings-blocked"));
    expect(await screen.findByTestId("page-blocked")).toBeTruthy();
    paneBack();
    expect(await screen.findByTestId("page-privacy")).toBeTruthy();
    paneBack();
    expect(await screen.findByTestId("settings-home")).toBeTruthy();
  });
});

describe("more settings", () => {
  it("holds Notifications and storage, then the advanced pages and Erase (m-settings-more)", async () => {
    await openMore(1);
    const page = within(screen.getByTestId("more-settings"));
    expect(page.getByRole("heading", { name: "Advanced" })).toBeTruthy();
    expect(page.getByText("Most people never need to change these.")).toBeTruthy();
    expect(page.getAllByRole("button").map((row) => row.dataset.testid)).toEqual([
      "settings-notifications",
      "settings-storage",
      "settings-relays",
      "settings-quarantined",
      "settings-developer",
      "erase-app-data",
    ]);
    expect(page.getByTestId("settings-relays").textContent).toContain("The servers that carry your messages");
    expect(screen.getByTestId("settings-more").getAttribute("aria-current")).toBe("true");
  });

  it("opens its pages with back to it, and keeps its row chosen, on a computer", async () => {
    await openMore(1);
    press("settings-relays");
    expect(await screen.findByTestId("page-relays")).toBeTruthy();
    expect(screen.getByTestId("settings-more").getAttribute("aria-current")).toBe("true");
    press("page-back");
    expect(await screen.findByTestId("more-settings")).toBeTruthy();
  });

  it("opens its pages with back to it on a phone", async () => {
    window.innerWidth = 390;
    await open(1);
    fireEvent.click(await screen.findByTestId("open-settings"));
    press("settings-more");
    press("settings-notifications");
    expect(await screen.findByTestId("page-notifications")).toBeTruthy();
    paneBack();
    expect(await screen.findByTestId("more-settings")).toBeTruthy();
    paneBack();
    expect(await screen.findByTestId("settings-home")).toBeTruthy();
  });
});

describe("the home's profile switcher", () => {

  it("offers to add a profile when there is one, else to switch", async () => {
    await openSettings(1);
    expect(screen.getByTestId("add-profile").textContent).toBe("Add profile");
    press("add-profile");
    expect(within(screen.getByTestId("add-profile-sheet")).getByTestId("create-account")).toBeTruthy();
    fireEvent.click(screen.getByTestId("onboarding-back"));
    expect(screen.queryByTestId("add-profile-sheet")).toBeNull();
  });

  it.each([
    [2, "Astrid Holm"],
    [3, "Switch profile"],
    [5, "+1Switch profile"],
  ])("for %i accounts says %s", async (count, text) => {
    await openSettings(count);
    expect(screen.getByTestId("switch-profile").textContent?.endsWith(text.replace("+1", ""))).toBe(true);
    if (count === 5) expect(screen.getByTestId("switch-profile").textContent).toContain("+1");
  });

  it("says once that the accounts could not be read, and tries again", async () => {
    const backend = createFakeBackend();
    await open(2, { backend });
    await screen.findByTestId("shell");
    // The list and the pane read them, each twice in strict mode.
    backend.fail("listAccounts", { code: "StorageFull", details: "/Users/secret" }, 4);
    fireEvent.click(screen.getByTestId("rail-profile"));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("out of storage");
    expect(alert.textContent).not.toContain("secret");
    press("retry");
    expect(await screen.findByTestId("sign-out")).toBeTruthy();
  });
});

describe("switching", () => {
  /**
   * The accounts switched to, each once. Without the first account's, and without the calls that follow a switch: the
   * chat list, the pictures of the profiles and the group notices ask for the scope of the account that is active, the
   * back end keeps it.
   */
  const switches = (backend: Awaited<ReturnType<typeof open>>) => [
    ...new Set(
      backend
        .calls("activateAccountScope")
        .map(([ref]) => ref)
        .filter((ref) => ref !== id(0)),
    ),
  ].map((ref) => [ref]);

  it("activates the account in the back end, and keeps the order while it closes", async () => {
    const backend = await openSettings(3);
    press("switch-profile");
    const sheet = within(screen.getByTestId("switcher"));
    const rows = () => sheet.getAllByTestId(/^profile-/).map((row) => row.getAttribute("data-testid"));
    expect(rows()).toEqual([0, 1, 2].map((index) => `profile-${id(index)}`));
    expect(within(screen.getByTestId(`profile-${id(0)}`)).getByRole("img", { name: "Current profile" })).toBeTruthy();
    press(`profile-${id(1)}`);
    await waitFor(() => expect(screen.queryByTestId("switcher")).toBeNull());
    expect(switches(backend)).toEqual([[id(1)]]);
    expect(activeRef()).toBe(id(1));
  });

  it("stays, and says why, when the back end refuses", async () => {
    const backend = await openSettings(3);
    backend.fail("activateAccountScope", { code: "AccountUnlinked", accountRef: id(1) });
    press("switch-profile");
    press(`profile-${id(1)}`);
    expect((await screen.findByTestId("toast")).textContent).toContain("Couldn’t switch profile");
    expect(activeRef()).toBe(id(0));
    expect(screen.getByTestId("switcher")).toBeTruthy();
  });

  it("does one at a time", async () => {
    const backend = await openSettings(3);
    const gate = backend.hold("activateAccountScope");
    press("switch-profile");
    press(`profile-${id(1)}`);
    expect(screen.getByTestId(`profile-${id(2)}`)).toHaveProperty("disabled", true);
    gate.release();
    await waitFor(() => expect(activeRef()).toBe(id(1)));
    expect(switches(backend)).toHaveLength(1);
  });

  const section = () => screen.getByTestId("shell").getAttribute("data-section");

  /** The Chats section of the profile, its list in view and no chat open (#518). */
  async function expectChatsOf(index: number) {
    await waitFor(() => expect(section()).toBe("chats"));
    expect(activeRef()).toBe(id(index));
    expect(screen.queryByTestId("switcher")).toBeNull();
    expect(screen.getByTestId("list").hidden).toBe(false);
    expect(within(screen.getByTestId("list")).getByTestId("chats")).toBeTruthy();
    expect(screen.queryByTestId("composer")).toBeNull();
    // A phone shows the list alone; a desktop its empty pane beside it.
    if (window.innerWidth < 600) expect(screen.queryByTestId("main")).toBeNull();
  }

  describe.each([
    ["desktop", 1280],
    ["phone", 390],
  ])("opens the chosen profile's chats (#518), on a %s", (_, width) => {
    beforeEach(() => {
      window.innerWidth = width;
    });
    const settings = async (count: number) => {
      const backend = await open(count);
      fireEvent.click(await screen.findByTestId(width < 600 ? "open-settings" : "rail-profile"));
      await screen.findByTestId("switch-profile");
      return backend;
    };

    it("with one other profile", async () => {
      await settings(2);
      press("switch-profile");
      press(`profile-${id(1)}`);
      await expectChatsOf(1);
    });

    it("with several", async () => {
      await settings(4);
      press("switch-profile");
      press(`profile-${id(2)}`);
      await expectChatsOf(2);
    });

    it("stays in the settings when the switch is cancelled", async () => {
      await settings(3);
      press("switch-profile");
      press("sheet-close");
      await waitFor(() => expect(screen.queryByTestId("switcher")).toBeNull());
      expect(section()).toBe("settings");
      expect(screen.getByTestId("settings-home")).toBeTruthy();
      expect(activeRef()).toBe(id(0));
    });

    it("stays in the settings when the switch fails", async () => {
      const backend = await settings(3);
      backend.fail("activateAccountScope", { code: "AccountUnlinked", accountRef: id(1) });
      press("switch-profile");
      press(`profile-${id(1)}`);
      await screen.findByTestId("toast");
      expect(section()).toBe("settings");
      expect(screen.getByTestId("switcher")).toBeTruthy();
    });

    it("stays in the settings when the current profile is chosen", async () => {
      await settings(3);
      press("switch-profile");
      press(`profile-${id(0)}`);
      await waitFor(() => expect(screen.queryByTestId("switcher")).toBeNull());
      expect(section()).toBe("settings");
    });
  });

  it("leads to adding another", async () => {
    await openSettings(2);
    press("switch-profile");
    press("switcher-add");
    expect(screen.queryByTestId("switcher")).toBeNull();
    expect(screen.getByTestId("add-profile-sheet")).toBeTruthy();
  });
});

describe("a profile whose private key is not on this device", () => {
  // As the back end lists an account the start signed out for its missing key (src-tauri/src/runtime/host.rs).
  const missing = { signedOut: true, running: false, keyMissing: true } satisfies Partial<AccountItem>;

  async function withMissing(count: number) {
    const backend = createFakeBackend();
    backend.setAccounts(names.slice(0, count).map((_, index) => account(index, index === count - 1 ? missing : {})));
    return backend;
  }

  it("is in the switcher after the others, to be signed in again", async () => {
    const backend = await withMissing(3);
    await openSettings(0, { backend, keep: true });
    press("switch-profile");
    const sheet = within(screen.getByTestId("switcher"));
    expect(sheet.getAllByTestId(/^profile-/).map((row) => row.getAttribute("data-testid"))).toEqual([
      `profile-${id(0)}`,
      `profile-${id(1)}`,
    ]);
    const row = sheet.getByTestId(`key-missing-${id(2)}`);
    expect(row.textContent).toContain("Jonas Kjær");
    expect(row.textContent).toContain("Sign in again");
    expect(row.textContent).toContain("Its profile key isn’t stored on this device.");
    fireEvent.click(row);
    expect(screen.queryByTestId("switcher")).toBeNull();
    expect(screen.getByTestId("add-profile-sheet")).toBeTruthy();
    expect(backend.calls("activateAccountScope").filter(([ref]) => ref === id(2))).toEqual([]);
  });

  it("is in the choice of a profile too", async () => {
    const backend = await withMissing(3);
    localStorage.setItem(profileSelectionKey, "true");
    await open(0, { backend, keep: true });
    await screen.findByTestId("profile-selection");
    const row = await screen.findByTestId(`key-missing-${id(2)}`);
    expect(row.textContent).toContain("Sign in again");
    fireEvent.click(row);
    expect(await screen.findByTestId("welcome")).toBeTruthy();
  });

  it("is named on the welcome when no other profile is signed in", async () => {
    const backend = await withMissing(1);
    await open(0, { backend, keep: true });
    const notice = await screen.findByTestId("key-missing-notice");
    expect(notice.textContent).toBe(
      "The profile key of Emil Dahl isn’t stored on this device. Sign in with it again to use it here.",
    );
  });

  it("is reached from the settings when it is the only other profile", async () => {
    const backend = await withMissing(2);
    await openSettings(0, { backend, keep: true });
    expect(screen.getByTestId("switch-profile").textContent).toContain("Astrid Holm");
    press("switch-profile");
    expect(within(screen.getByTestId("switcher")).getByTestId(`key-missing-${id(1)}`)).toBeTruthy();
  });

  it("is not shown when it was signed out with its key", async () => {
    const backend = createFakeBackend();
    backend.setAccounts([account(0), account(1), account(2, { signedOut: true, running: false })]);
    await openSettings(0, { backend, keep: true });
    press("switch-profile");
    expect(screen.queryByTestId(`key-missing-${id(2)}`)).toBeNull();
    expect(screen.queryByTestId(`profile-${id(2)}`)).toBeNull();
  });
});

describe("the keys", () => {
  const secret = "nsec1thisisnotakeyitisonlyshownbythefake";

  it("read the private key only with consent", async () => {
    const backend = await openKeys(1);
    press("key-more-options");
    expect(screen.getByTestId("public-key").textContent).toBe(fakePeople[0]?.npub);
    press("show-private-key");
    expect(screen.getByTestId("key-consent").textContent).toContain("Show your profile key?");
    press("cancel");
    expect(backend.calls("revealNsec")).toEqual([]);

    press("show-private-key");
    press("confirm");
    await waitFor(() => expect(screen.getByTestId("private-key").textContent).toBe(secret));
    // A screen reader never reads it aloud, shown or not: whitenoise-ios IdentityView.swift (privateKeyValue,
    // `.accessibilityHidden(true)`). Review finding F17 asked otherwise; White Noise wins (#947).
    expect(screen.getByTestId("private-key").getAttribute("aria-hidden")).toBe("true");
    press("show-private-key");
    expect(screen.getByTestId("private-key").textContent).not.toContain("nsec");
    expect(backend.calls("revealNsec")).toEqual([[id(0)]]);
  });

  it("copy it, without showing it", async () => {
    await openKeys(1);
    press("key-more-options");
    press("copy-private-key");
    expect(screen.getByTestId("key-consent").textContent).toContain("Copy your profile key?");
    press("confirm");
    // Waited for first: it is only said for two seconds.
    await waitFor(() => expect(screen.getByTestId("copy-private-key").getAttribute("aria-label")).toBe("Copied"));
    expect(copied).toEqual([secret]);
    expect(screen.getByTestId("private-key").textContent).not.toContain("nsec");
  });

  it("drop a key that comes when the page is gone", async () => {
    const backend = await openKeys(1);
    const gate = backend.hold("revealNsec");
    press("key-more-options");
    press("copy-private-key");
    press("confirm");
    press("settings-appearance");
    gate.release();
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve));
    });
    expect(copied).toEqual([]);
    fireEvent.click(await screen.findByTestId("settings-profile"));
    fireEvent.click(await screen.findByTestId("profile-key"));
    fireEvent.click(await screen.findByTestId("key-more-options"));
    expect((await screen.findByTestId("private-key")).textContent).not.toContain("nsec");
  });

  it("say why it failed", async () => {
    const backend = await openKeys(1);
    backend.fail("revealNsec", { code: "SecretNotFound", details: "nsec1x" });
    press("key-more-options");
    press("show-private-key");
    press("confirm");
    expect((await screen.findByTestId("key-error")).textContent).toBe("This profile can’t give out its profile key.");
  });

  it("are not there for an account without one", async () => {
    await openKeys(1, { first: { localSigning: false } });
    expect(screen.getByTestId("cannot-export")).toBeTruthy();
    expect(screen.queryByTestId("show-private-key")).toBeNull();
    expect(screen.queryByTestId("key-export")).toBeNull();
    expect(screen.queryByTestId("key-more-options")).toBeNull();
    // Nothing to export: the public key is on the page itself.
    expect(screen.getByTestId("public-key").textContent).toBe(fakePeople[0]?.npub);
  });

  it("copy through the back end, which takes the key off the clipboard after two minutes", async () => {
    const backend = await openKeys(1);
    press("key-more-options");
    press("copy-private-key");
    press("confirm");
    await waitFor(() => expect(backend.calls("copySecretText")).toEqual([[secret]]));
    expect(screen.getByTestId("private-key-hint").textContent).toBe("Copied. It leaves the clipboard in two minutes.");
  });

  it("say when the clipboard could not take the key", async () => {
    await openKeys(1, { backend: createFakeBackend({ copySecretText: async () => ({ type: "failed" as const }) }) });
    press("key-more-options");
    press("copy-private-key");
    press("confirm");
    expect((await screen.findByTestId("key-error")).textContent).toBe("Couldn’t copy the key. Try again.");
    expect(screen.getByTestId("copy-private-key").getAttribute("aria-label")).toBe("Copy profile key");
  });

  it("ask for a password of at least 12 characters, typed once", async () => {
    await openKeys(1);
    expect(screen.queryByTestId("confirm-password")).toBeNull();
    const password = screen.getByTestId("password");
    expect(password.getAttribute("placeholder")).toBe("At least 12 characters");
    expect(screen.getByText("You need it to open the copy. Nobody can reset it.")).toBeTruthy();
    for (const button of ["save-key-file", "show-key-qr"]) expect(screen.getByTestId(button)).toHaveProperty("disabled", true);
    type("password", "elevenchars");
    expect(screen.getByText("Use at least 12 characters. You need it to open the copy.")).toBeTruthy();
    for (const button of ["save-key-file", "show-key-qr"]) expect(screen.getByTestId(button)).toHaveProperty("disabled", true);
    // Characters as the user sees them: an emoji is one.
    type("password", "elevenchars👍🏽");
    for (const button of ["save-key-file", "show-key-qr"]) expect(screen.getByTestId(button)).toHaveProperty("disabled", false);
    expect(screen.getByTestId("save-key-file").textContent).toBe("Save as a file");
    expect(screen.getByTestId("show-key-qr").textContent).toBe("Show as a QR code");
  });

  it("save the protected copy as a file through the back end, which names no path", async () => {
    const backend = await openKeys(1);
    // "Profile key", not "account key", in the export's name and the file's name (#1051).
    expect(screen.getByRole("region", { name: "Back up your profile" })).toBeTruthy();
    type("password", "correct horse battery");
    press("save-key-file");
    await waitFor(() => expect(backend.calls("saveAccountKey")).toHaveLength(1));
    expect(await screen.findByText("Saved as “peoples.chat profile key.txt”.")).toBeTruthy();
    expect(backend.calls("saveAccountKey")).toEqual([
      [id(0), "correct horse battery", "peoples.chat profile key", "Share"],
    ]);
    expect(backend.calls("exportEncryptedSecretKey")).toEqual([]);
    expect(backend.calls("revealNsec")).toEqual([]);
    expect(screen.getByTestId("password")).toHaveProperty("value", "");
    expect(screen.queryByText(/account key/i)).toBeNull();
  });

  it.each([
    [{ type: "cancelled" as const }, null],
    [{ type: "shared" as const, completed: false }, null],
    [{ type: "noTarget" as const }, "No share target available"],
    [{ type: "failed" as const }, "Couldn’t save the file. Try again."],
  ])("say why the file was not saved, with the field emptied: %o", async (outcome, message) => {
    const backend = await openKeys(1, {
      backend: createFakeBackend({ saveAccountKey: async () => ({ status: "ok" as const, data: outcome }) }),
    });
    type("password", "correct horse battery");
    press("save-key-file");
    await waitFor(() => expect(backend.calls("saveAccountKey")).toHaveLength(1));
    await waitFor(() => expect(screen.getByTestId("save-key-file").getAttribute("aria-busy")).toBeNull());
    expect(screen.queryByTestId("export-error")?.textContent ?? null).toBe(message);
    expect(screen.getByTestId("password")).toHaveProperty("value", "");
    // No backup either (#410).
    expect(backupOf(id(0)).backedUp).toBeUndefined();
  });

  it("say nothing more once a phone's share sheet took the file", async () => {
    const shared = { status: "ok" as const, data: { type: "shared" as const, completed: true } };
    await openKeys(1, { backend: createFakeBackend({ saveAccountKey: async () => shared }) });
    type("password", "correct horse battery");
    press("save-key-file");
    await waitFor(() => expect(screen.getByTestId("password")).toHaveProperty("value", ""));
    expect(screen.queryByTestId("export-error")).toBeNull();
    // A share target took it: that is a backup (#410).
    expect(backupOf(id(0)).backedUp?.way).toBe("file");
  });

  it("show the protected copy as a QR code a scanner reads", async () => {
    const backend = await openKeys(1);
    type("password", "correct horse battery");
    press("show-key-qr");
    const tile = await screen.findByTestId("key-qr");
    const code = within(tile).getByRole("img", { name: "QR code of the protected copy" });
    expect(code).toBeTruthy();
    const key = screen.getByTestId("exported-key").textContent ?? "";
    expect(key).toMatch(/^ncryptsec1/);
    expect(key).toHaveLength(162);
    expect(backend.calls("exportEncryptedSecretKey")).toEqual([[id(0), "correct horse battery"]]);
    expect(backend.calls("revealNsec")).toEqual([]);
    expect(screen.getByText("Scan it with your other device. It opens there with the password.")).toBeTruthy();
    press("copy-exported-key");
    await waitFor(() => expect(backend.calls("copySecretText")).toEqual([[key]]));
    await waitFor(() =>
      expect(screen.getByTestId("exported-copied").textContent).toBe("Copied. It leaves the clipboard in two minutes."),
    );
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByText(/ncryptsec1/)).toBeNull();
  });

  it("say why the protected copy failed, with the field emptied", async () => {
    const backend = await openKeys(1);
    backend.fail("exportEncryptedSecretKey", { code: "KeystoreUnavailable", details: "x" });
    type("password", "long password");
    press("show-key-qr");
    expect((await screen.findByTestId("export-error")).textContent).toContain("key store is unavailable");
    expect(screen.getByTestId("password")).toHaveProperty("value", "");
  });

  it("keep the public key and the plain private key behind More options (5.1.n)", async () => {
    const backend = await openKeys(1);
    const more = screen.getByTestId("key-more-options");
    expect(more.getAttribute("aria-expanded")).toBe("false");
    expect(more.textContent).toBe("More optionsPublic key and unprotected profile key");
    expect(screen.queryByTestId("public-key")).toBeNull();
    expect(screen.queryByTestId("private-key")).toBeNull();
    press("key-more-options");
    expect(more.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByTestId("public-key").textContent).toBe(fakePeople[0]?.npub);
    expect(screen.getByTestId("private-key").textContent).not.toContain("nsec");
    press("key-more-options");
    expect(screen.queryByTestId("private-key")).toBeNull();
    expect(backend.calls("revealNsec")).toEqual([]);
  });

  it("offer only the protected copy in the export, with no plain copy and no share (5.1.l)", async () => {
    await openKeys(1);
    const page = within(screen.getByTestId("key-export"));
    expect(page.queryByRole("radio")).toBeNull();
    expect(page.getAllByRole("button").map((button) => button.dataset.testid)).toEqual(["save-key-file", "show-key-qr"]);
    expect(screen.queryByTestId("show-plain-key")).toBeNull();
    expect(screen.queryByTestId("share-key")).toBeNull();
  });
});

describe("signing out", () => {
  it("keeps the data, and lets the user choose the next profile, even of one", async () => {
    const backend = await openSettings(2);
    press("sign-out");
    expect(screen.getByTestId("leave-sheet").textContent).toContain("Your profile and chats will stay on this device.");
    press("leave-confirm");
    expect(await screen.findByTestId("profile-selection")).toBeTruthy();
    await waitFor(() => expect(screen.queryByTestId("leave-sheet")).toBeNull());
    expect(backend.calls("signOut")).toEqual([[id(0)]]);
    expect(backend.calls("removeAccount")).toEqual([]);
    expect(activeRef()).toBeNull();
    expect(localStorage.getItem(profileSelectionKey)).toBe("true");
    expect(screen.queryByTestId(`profile-${id(0)}`)).toBeNull();

    press(`profile-${id(1)}`);
    // Back where the user was.
    expect(await screen.findByTestId("settings-home")).toBeTruthy();
    expect(activeRef()).toBe(id(1));
  });

  it("asks again after a restart, and the choice then opens the chats", async () => {
    const backend = await openSettings(3);
    press("sign-out");
    press("leave-confirm");
    await screen.findByTestId("profile-selection");
    cleanup();

    await open(0, { backend, keep: true });
    expect(await screen.findByTestId("profile-selection")).toBeTruthy();
    fireEvent.click(await screen.findByTestId(`profile-${id(1)}`));
    expect(await screen.findByTestId("shell")).toBeTruthy();
    expect(screen.queryByTestId("settings-home")).toBeNull();
    expect(activeRef()).toBe(id(1));
  });

  it("of the last profile leads to the welcome", async () => {
    await openSettings(1);
    press("sign-out");
    press("leave-confirm");
    expect(await screen.findByTestId("welcome")).toBeTruthy();
    expect(screen.queryByTestId("leave-sheet")).toBeNull();
  });

  it("stays, with the reason in the sheet, when it fails", async () => {
    const backend = await openSettings(2);
    backend.fail("signOut", { code: "StorageBusy", details: "secret" });
    press("sign-out");
    press("leave-confirm");
    const error = await screen.findByTestId("leave-error");
    expect(error.textContent).toContain("Couldn’t sign out");
    expect(error.textContent).not.toContain("secret");
    expect(activeRef()).toBe(id(0));
    expect(toasts.active()).toBeNull();
  });

  it("cannot be closed or repeated while it runs", async () => {
    const backend = await openSettings(2);
    const gate = backend.hold("signOut");
    press("sign-out");
    press("leave-confirm");
    press("leave-confirm");
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.getByTestId("leave-sheet")).toBeTruthy();
    expect(screen.getByTestId("leave-confirm").getAttribute("aria-busy")).toBe("true");
    gate.release();
    await screen.findByTestId("profile-selection");
    expect(backend.calls("signOut")).toHaveLength(1);
  });

  it("stays when MDK says that the account is still signed in", async () => {
    const backend = createFakeBackend({
      signOut: async () => ({
        status: "ok",
        data: {
          outcome: { keyPackagesDeleted: 0, keyPackageFailures: [], localCleanup: { completed: false, reason: "secret" } },
          next: { type: "stay" },
        },
      }),
    });
    await openSettings(2, { backend });
    press("sign-out");
    press("leave-confirm");
    const error = await screen.findByTestId("leave-error");
    expect(error.textContent).toContain("Cleaning up this profile on this device didn’t finish.");
    expect(error.textContent).not.toContain("secret");
    expect(activeRef()).toBe(id(0));
  });

  it("is finished when only the list could not be read, and says so", async () => {
    const backend = await openSettings(3);
    press("sign-out");
    // The session's tries, and the device store's reminder of unlinked profiles on `accountsChanged` (#945).
    backend.refuse("listAccounts", 4);
    press("leave-confirm");
    const report = await screen.findByTestId("wipe-report");
    expect(report.textContent).toContain("Couldn’t refresh profiles");
    expect(report.textContent).toContain("Local data kept on this device");
    expect(activeRef()).toBeNull();
  });
});

describe("wiping", () => {
  async function fill(name: string) {
    press("sign-out");
    press("wipe-data");
    type("confirm-name", name);
  }

  it("asks for the profile's exact name", async () => {
    const backend = await openSettings(2);
    await fill("Emil Dahl ");
    expect(screen.getByTestId("leave-sheet").textContent).toContain("You’ll lose all chats");
    expect(screen.getByText("Remove extra spaces before or after the profile name.")).toBeTruthy();
    expect(screen.getByTestId("leave-confirm")).toHaveProperty("disabled", true);
    type("confirm-name", "Emil Dahl");
    press("leave-confirm");
    await screen.findByTestId("profile-selection");
    expect(backend.calls("removeAccount")).toEqual([[id(0)]]);
    expect(backend.calls("signOut")).toEqual([]);
    await waitFor(() => expect(screen.queryByTestId("leave-sheet")).toBeNull());
    expect(screen.queryByTestId("wipe-report")).toBeNull();
  });

  it("forgets what the app kept of the profile, and nothing of another profile", async () => {
    const group = "ab".repeat(16);
    const contact = "cd".repeat(32);
    for (const index of [0, 1]) {
      hideMessage(id(index), group, "11".repeat(32));
      storeNickname(`Name ${index}`, id(index), contact);
      setDeveloperMode(id(index), true);
    }
    await openSettings(2);
    await fill("Emil Dahl");
    press("leave-confirm");
    await screen.findByTestId("profile-selection");
    expect([0, 1].map((index) => hiddenMessages(id(index), group).size)).toEqual([0, 1]);
    expect([0, 1].map((index) => storedNickname(id(index), contact))).toEqual([null, "Name 1"]);
    expect([0, 1].map((index) => developerMode(id(index)))).toEqual([false, true]);
  });

  it("forgets the typed name when it is turned off", async () => {
    await openSettings(2);
    await fill("Emil Dahl");
    press("wipe-data");
    press("wipe-data");
    expect(screen.getByTestId("confirm-name")).toHaveProperty("value", "");
  });

  it("is what deleting the profile does, with everything it means", async () => {
    const backend = await openSettings(2);
    press("delete-profile");
    const sheet = screen.getByTestId("leave-sheet");
    for (const heading of ["Chats and media", "Profile key", "Groups", "Profile settings", "Copies elsewhere"]) {
      expect(within(sheet).getByRole("heading", { name: heading })).toBeTruthy();
    }
    expect(screen.queryByTestId("wipe-data")).toBeNull();
    const gate = backend.hold("removeAccount");
    type("confirm-name", "Emil Dahl");
    press("leave-confirm");
    expect(within(sheet).getByText(/This can take up to a minute/)).toBeTruthy();
    gate.release();
    await screen.findByTestId("profile-selection");
  });

  it("stays when the data is still here", async () => {
    const backend = createFakeBackend({
      removeAccount: async () => ({ status: "ok", data: { removed: false, outcome: null, next: { type: "stay" } } }),
    });
    await openSettings(2, { backend });
    await fill("Emil Dahl");
    press("leave-confirm");
    expect((await screen.findByTestId("leave-error")).textContent).toContain(
      "This profile’s data is still on this device. Keep peoples.chat open and try again.",
    );
    expect(activeRef()).toBe(id(0));
  });

  it("reports what is left, three of each, and the choice of a profile waits behind it", async () => {
    const backend = createFakeBackend();
    const remove = backend.commands.removeAccount;
    backend.commands.removeAccount = async (accountRef) => {
      const answer = await remove(accountRef);
      if (answer.status === "error") return answer;
      const outcome = {
        groupsLeft: 1,
        groupLeaveFailures: ["a1", "b2", "c3", "d4", "e5"].map((byte) => ({ groupIdHex: byte.repeat(16), reason: "relay secret" })),
        keyPackagesDeleted: 2,
        keyPackageFailures: [],
        localCleanup: { completed: false, reason: "secret" },
        groupsLeftToSiblings: 2,
        siblingsNotReached: true,
      };
      return { status: "ok", data: { ...answer.data, outcome } };
    };
    await openSettings(1, { backend });
    await fill("Emil Dahl");
    press("leave-confirm");
    const report = await screen.findByTestId("wipe-report");
    // Also when the last profile is gone.
    expect(screen.getByTestId("welcome")).toBeTruthy();
    for (const text of [
      "Some cleanup couldn’t finish", "1 group left", "2 links to this device removed", "Local data cleanup incomplete",
      "2 chats were left to your other devices to finish.", "No additional details are available.",
    ]) {
      expect(report.textContent).toContain(text);
    }
    expect(report.textContent).not.toContain("secret");
    expect(within(screen.getByTestId("report-leavingGroups")).getAllByRole("listitem")).toHaveLength(3);
    expect(screen.getByTestId("report-more").textContent).toBe("Show 2 more");
    press("report-more");
    expect(within(screen.getByTestId("report-leavingGroups")).getAllByRole("listitem")).toHaveLength(5);
    // Nobody is left to choose: it closes like any sheet.
    expect(screen.queryByTestId("report-close")).toBeNull();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByTestId("wipe-report")).toBeNull();
  });

  it("keeps the report until it is closed on purpose while a profile is still to be chosen", async () => {
    const backend = createFakeBackend();
    const remove = backend.commands.removeAccount;
    backend.commands.removeAccount = async (accountRef) => {
      const answer = await remove(accountRef);
      if (answer.status === "error" || !answer.data.outcome) return answer;
      const outcome = { ...answer.data.outcome, siblingsNotReached: true };
      return { status: "ok", data: { ...answer.data, outcome } };
    };
    await openSettings(2, { backend });
    await fill("Emil Dahl");
    press("leave-confirm");
    const report = await screen.findByTestId("wipe-report");
    fireEvent.keyDown(document, { key: "Escape" });
    const scrim = screen.getByTestId("wipe-report-scrim");
    fireEvent.pointerDown(scrim);
    fireEvent.click(scrim);
    for (const close of within(report).getAllByRole("button", { name: "Close" })) {
      if (close.getAttribute("data-testid") !== "report-close") expect(close).toHaveProperty("disabled", true);
    }
    expect(screen.getByTestId("wipe-report")).toBeTruthy();
    press("report-close");
    expect(screen.queryByTestId("wipe-report")).toBeNull();
    expect(screen.getByTestId("profile-selection")).toBeTruthy();
  });
});

describe("erasing everything", () => {
  it("asks for three words, erases on this device only, and leads to the welcome", async () => {
    const backend = createFakeBackend();
    await openMore(2, { backend });
    backend.setAccounts([account(0), account(1, { signedOut: true, running: false })]);
    localStorage.setItem("onboarding.acceptedTerms", "true");
    act(() => chatColourStore.set("plum"));
    act(() => textSizeStore.set(5));
    press("erase-app-data");
    expect(screen.getByTestId("erase")).toHaveProperty("disabled", true);
    type("erase-input", screen.getByTestId("erase-phrase").textContent ?? "");
    press("erase");
    expect(await screen.findByTestId("welcome")).toBeTruthy();
    await waitFor(() => expect(screen.queryByTestId("erase-sheet")).toBeNull());
    // One command removes every account here and empties the storage folder. Nothing goes to the relays.
    expect(backend.calls("eraseAppData")).toEqual([[]]);
    expect(backend.calls("signOut")).toEqual([]);
    expect(backend.calls("removeAccount")).toEqual([]);
    expect(Object.keys(localStorage)).toEqual([]);
    // The chat colour and the text size are back to the design's, on the page too.
    expect(chatColourStore.get()).toBe("moss");
    expect(textSizeStore.get()).toBe(3);
    expect(document.documentElement.hasAttribute("data-chat-colour")).toBe(false);
    expect(document.documentElement.style.getPropertyValue("--text-scale")).toBe("");
  });

  it("is tried again until it is finished, also after a restart", async () => {
    const backend = createFakeBackend();
    await openMore(2, { backend });
    backend.fail("eraseAppData", { code: "StorageBusy", details: "x" });
    press("erase-app-data");
    type("erase-input", screen.getByTestId("erase-phrase").textContent ?? "");
    press("erase");
    expect((await screen.findByTestId("erase-failed")).textContent).toBe(
      "Erasure didn’t finish. Some data may remain. Try again.",
    );
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.getByTestId("erase-sheet")).toBeTruthy();
    expect(localStorage.getItem(erasurePendingKey)).toBe("true");

    cleanup();
    const restarted = await open(2);
    expect(await screen.findByTestId("erase-failed")).toBeTruthy();
    expect(screen.queryByTestId("erase-input")).toBeNull();
    press("erase");
    expect(await screen.findByTestId("welcome")).toBeTruthy();
    expect(restarted.calls("eraseAppData")).toHaveLength(1);
    await waitFor(() => expect(localStorage.getItem(erasurePendingKey)).toBeNull());
  });

  it("is offered with a read-only profile here too, and erases it", async () => {
    const backend = createFakeBackend();
    await openMore(2, { backend, first: { localSigning: false } });
    const row = screen.getByTestId("erase-app-data");
    expect(row).toHaveProperty("disabled", false);
    expect(row.textContent).toContain("Signs out every profile and permanently removes all peoples.chat data");
    press("erase-app-data");
    type("erase-input", screen.getByTestId("erase-phrase").textContent ?? "");
    press("erase");
    expect(await screen.findByTestId("welcome")).toBeTruthy();
    expect((await unwrap(backend.commands.listAccounts())).accounts).toEqual([]);
  });

  it("is not finished when the failure comes after the preferences are gone", async () => {
    const backend = createFakeBackend();
    const source = backendAccounts(backend);
    let broken = false;
    const accounts = {
      load: async () => {
        if (broken) throw new Error("unreadable");
        return source.load();
      },
    };
    await openMore(2, { backend, accounts });
    localStorage.setItem(chatColourKey, "plum");
    press("erase-app-data");
    type("erase-input", screen.getByTestId("erase-phrase").textContent ?? "");
    broken = true;
    press("erase");
    expect(await screen.findByTestId("erase-failed")).toBeTruthy();
    expect(localStorage.getItem(chatColourKey)).toBeNull();
    expect(localStorage.getItem(erasurePendingKey)).toBe("true");

    cleanup();
    broken = false;
    await open(0, { backend });
    expect(await screen.findByTestId("erase-failed")).toBeTruthy();
    expect(screen.getByTestId("erase").textContent).toBe("Retry");
    press("erase");
    expect(await screen.findByTestId("welcome")).toBeTruthy();
    await waitFor(() => expect(localStorage.getItem(erasurePendingKey)).toBeNull());
  });

  it("can be thought better of", async () => {
    const backend = await openMore(1);
    press("erase-app-data");
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByTestId("erase-sheet")).toBeNull();
    expect(backend.calls("eraseAppData")).toEqual([]);
    expect(localStorage.getItem(erasurePendingKey)).toBeNull();
  });
});

describe("the appearance", () => {
  it("has the theme, the chat colour and the text size, remembered, and no density", async () => {
    await openSettings(1);
    press("settings-appearance");
    fireEvent.click(screen.getByRole("radio", { name: "Dark" }));
    expect(document.documentElement.getAttribute("data-theme")).toBe("dark");
    expect(localStorage.getItem("appearance.theme")).toBe("dark");
    fireEvent.click(screen.getByRole("radio", { name: "Same as the computer" }));
    expect(screen.queryByText("Density")).toBeNull();

    press("chat-colour-graphite");
    expect(screen.getByTestId("chat-colour-graphite").getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByTestId("chat-colour-moss").getAttribute("aria-pressed")).toBe("false");
    expect(document.documentElement.getAttribute("data-chat-colour")).toBe("graphite");
    expect(localStorage.getItem(chatColourKey)).toBe("graphite");
    press("chat-colour-moss");
    expect(document.documentElement.hasAttribute("data-chat-colour")).toBe(false);

    fireEvent.change(screen.getByTestId("text-size"), { target: { value: "4" } });
    expect(screen.getByTestId("text-size").getAttribute("aria-valuetext")).toBe("Large");
    expect(document.documentElement.style.getPropertyValue("--text-scale")).toBe("1.15");
    expect(localStorage.getItem(textSizeKey)).toBe("4");
  });

  it("names the system theme after the phone on a phone", async () => {
    const backend = createFakeBackend({}, { phone: fakePhone() });
    await openSettings(1, { backend });
    press("settings-appearance");
    expect(await screen.findByRole("radio", { name: "Same as the phone" })).toBeTruthy();
  });

  it("has the language, and changes the screen at once", async () => {
    await openSettings(1);
    press("settings-appearance");
    press("language");
    expect(within(screen.getByTestId("languages")).getAllByRole("radio").map((radio) => radio.textContent)).toEqual([
      "System", "English", "Dansk", "Deutsch", "Español", "Suomi", "Français", "Italiano", "Português", "Русский", "Türkçe",
      "简体中文", "繁體中文",
    ]);
    fireEvent.click(screen.getByRole("radio", { name: "Deutsch" }));
    expect(screen.getByText("Design")).toBeTruthy();
    expect(localStorage.getItem("appearance.language")).toBe("de");
  });
});

describe("the pages", () => {
  const icon = (id: string) => settingsPages.find((page) => page.id === id)?.icon;

  it("use the design's icons where it draws the row (m-settings, m-privacy)", () => {
    expect(["devices", "storage", "privacy", "relays"].map(icon)).toEqual(["computer", "message", "lock", "globe"]);
  });

  it("each have their own icon", () => {
    const icons = settingsPages.map((page) => page.icon);
    expect(new Set(icons).size).toBe(icons.length);
  });
});
