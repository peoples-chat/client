// SPDX-License-Identifier: AGPL-3.0-only
// Settings > About's "App updates", the update dialog and the band (#381, docs/updates-plan.md card 5), over the fake
// updater (src/backend/fake/areas/updates.ts). After whitenoise-android: SettingsAppUpdateActionTest (a failed or unknown
// check checks again; an update leads to the download), SettingsUpdatePlacementTest ("a store-managed build has no row"),
// AppSelfUpdateContentTest (the dialog of each phase) and AppUpdateEntryTest (the entry while an update is there).
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { StrictMode } from "react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { App } from "../../app/App";
import { BackendProvider } from "../../backend/context";
import type { UpdatesOff } from "../../backend/backend";
import {
  createFakeBackend,
  FAKE_CURRENT_VERSION,
  type FakeBackend,
  type FakeUpdateAnswer,
  fakeAccount,
  fakePeople,
  fakePhone,
} from "../../backend/fake";
import { toasts } from "../../ui";
import { SignUpProvider } from "../onboarding/context";
import { createFakeIdentityService } from "../onboarding/fakeService";
import { createSignUp } from "../onboarding/signUp";
import { backendAccounts } from "../settings/account/rules";

const press = (testId: string) => fireEvent.click(screen.getByTestId(testId));
const text = (testId: string) => screen.getByTestId(testId).textContent ?? "";

function show(backend: FakeBackend) {
  const self = fakePeople[0];
  backend.setAccounts([fakeAccount(self?.accountIdHex ?? "", self?.npub ?? "", "Emil Dahl")]);
  render(
    <StrictMode>
      <BackendProvider backend={backend}>
        <SignUpProvider signUp={createSignUp({ service: createFakeIdentityService() })}>
          <App accounts={backendAccounts(backend)} />
        </SignUpProvider>
      </BackendProvider>
    </StrictMode>,
  );
}

async function openAbout(
  { answers = [], off = null, phone = false }: { answers?: FakeUpdateAnswer[]; off?: UpdatesOff | null; phone?: boolean } = {},
) {
  const backend = createFakeBackend({}, { updateAnswers: answers, updatesOff: off, ...(phone && { phone: fakePhone() }) });
  backend.updates.downloadStepMs = 5;
  show(backend);
  fireEvent.click(await screen.findByTestId("rail-profile"));
  fireEvent.click(await screen.findByTestId("settings-help"));
  fireEvent.click(await screen.findByTestId("help-about"));
  await screen.findByTestId("subpage-about");
  return backend;
}

beforeEach(() => {
  localStorage.clear();
  window.innerWidth = 1280;
});

afterEach(() => {
  cleanup();
  act(() => toasts.dismiss());
});

describe("About's App updates", () => {
  it("comes after the app's rows: the status, Check now, and the automatic checks on by default", async () => {
    await openAbout();
    const about = screen.getByTestId("subpage-about");
    const sections = [...about.querySelectorAll("section")].map((section) => section.getAttribute("aria-label"));
    expect(sections).toEqual(["App", "Updates", "Legal"]);
    expect(await screen.findByTestId("about-updates")).toHaveProperty("textContent", "App updatesCheck for updatesCheck now");
    const automatic = within(screen.getByTestId("subpage-about")).getByRole("switch");
    expect(automatic.getAttribute("aria-checked")).toBe("true");
    expect(text("subpage-about")).toContain("Automatically check for updates");
    expect(text("subpage-about")).toContain("At start and once a day, from GitHub");
    expect(screen.queryByTestId("update-band")).toBeNull();
  });

  it("is not there where a store updates the app: a phone, or a store build (notInBuild)", async () => {
    await openAbout({ phone: true });
    expect(screen.getByTestId("about-version")).toBeTruthy();
    expect(screen.queryByTestId("about-updates")).toBeNull();
    cleanup();
    await openAbout({ off: "notInBuild" });
    expect(screen.queryByTestId("about-updates")).toBeNull();
  });

  it("Check now: nothing newer says Up to date", async () => {
    await openAbout();
    await screen.findByTestId("about-update-check");
    press("about-update-check");
    await waitFor(() => expect(text("about-updates")).toContain("Up to date"));
  });

  it("a failed check says so and Check now checks again, as a failed row retries", async () => {
    const backend = await openAbout({ answers: ["fail", "0.2.0"] });
    await screen.findByTestId("about-update-check");
    press("about-update-check");
    await waitFor(() => expect(text("about-updates")).toContain("Couldn’t check for updates."));
    // A failed check is no reason for the band or the dialog.
    expect(screen.queryByTestId("update-band")).toBeNull();
    press("about-update-check");
    await waitFor(() => expect(text("about-updates")).toContain("Version 0.2.0 is available."));
    expect(backend.updates.answers).toEqual([]);
  });

  it("turning the automatic checks off keeps that choice", async () => {
    const backend = await openAbout();
    const automatic = await within(screen.getByTestId("subpage-about")).findByRole("switch");
    fireEvent.click(automatic);
    await waitFor(() => expect(automatic.getAttribute("aria-checked")).toBe("false"));
    expect((await backend.commands.updateStatus()).automaticChecks).toBe(false);
  });

  it("a choice that cannot be written says so, and the switch stays as it was", async () => {
    const backend = await openAbout();
    backend.commands.setAutomaticUpdateChecks = async () => ({ status: "error", error: { code: "preferencesUnwritable" } });
    const automatic = await within(screen.getByTestId("subpage-about")).findByRole("switch");
    fireEvent.click(automatic);
    await waitFor(() => expect(toasts.active()?.title).toBe("Couldn’t save this setting"));
    expect(automatic.getAttribute("aria-checked")).toBe("true");
  });

  it.each([
    ["proxy", "No checks while a proxy is set.", true],
    ["noKey", "This build can’t install updates.", true],
    ["packageManaged", "Your system’s package manager updates this app.", false],
  ] as const)("off for %s: says why, offers no button, and the switch only where it means something", async (off, why, choosable) => {
    await openAbout({ off });
    await waitFor(() => expect(text("about-updates")).toBe(`App updates${why}`));
    expect(screen.queryByTestId("about-update-check")).toBeNull();
    expect(screen.queryByTestId("about-update-automatic") !== null).toBe(choosable);
  });
});

describe("an update", () => {
  it("that an automatic check found shows the band over the chats, without a dialog", async () => {
    const backend = createFakeBackend();
    show(backend);
    await screen.findByTestId("rail-profile");
    act(() => backend.updates.setPhase({ type: "available", version: "0.3.0", notes: null }));
    const band = await screen.findByTestId("update-band");
    expect(band.textContent).toBe("Update availableVersion 0.3.0 is available.Update");
    expect(screen.queryByTestId("update-dialog")).toBeNull();
    press("update-band-open");
    // Without notes, none are shown.
    expect(screen.getByTestId("update-dialog").textContent).toContain("Version 0.3.0 will be downloaded");
    expect(screen.queryByTestId("update-notes")).toBeNull();
  });

  it("found: the band and About tell it; nothing downloads until the user agrees in the dialog", async () => {
    const backend = await openAbout({ answers: ["0.2.0"] });
    await screen.findByTestId("about-update-check");
    press("about-update-check");
    const band = await screen.findByTestId("update-band");
    expect(band.textContent).toContain("Update available");
    expect(band.textContent).toContain("Version 0.2.0 is available.");
    expect(text("about-updates")).toContain("Version 0.2.0 is available.");
    // No dialog by itself, and no download.
    expect(screen.queryByTestId("update-dialog")).toBeNull();
    expect((await backend.commands.updateStatus()).phase.type).toBe("available");

    press("update-band-open");
    const dialog = await screen.findByTestId("update-dialog");
    expect(within(dialog).getByRole("heading").textContent).toBe("Download update?");
    expect(dialog.textContent).toContain("Version 0.2.0 will be downloaded and verified before install.");
    expect(screen.getByTestId("update-notes").textContent).toBe("What’s newFaster start, and fixes.");
    press("update-cancel");
    expect(screen.queryByTestId("update-dialog")).toBeNull();
    expect((await backend.commands.updateStatus()).phase.type).toBe("available");
  });

  it("downloads with its progress, then Restart now installs it, from the band", async () => {
    const backend = await openAbout({ answers: ["0.2.0"] });
    backend.updates.downloadStepMs = 400;
    await screen.findByTestId("about-update-check");
    press("about-update-check");
    fireEvent.click(await screen.findByTestId("about-update-open"));
    press("update-download");
    // The size is unknown until the server says it, then "11 MB of 46 MB" (formatApkSize's two forms).
    await waitFor(() => expect(screen.getByTestId("update-dialog").textContent).toContain("Downloading update0 bytes downloaded"));
    expect(screen.getByTestId("update-progress").getAttribute("value")).toBeNull();
    await waitFor(() => expect(screen.getByTestId("update-dialog").textContent).toContain("11 MB of 46 MB"), {
      timeout: 3000,
    });
    expect(screen.getByTestId("update-progress").getAttribute("value")).not.toBeNull();
    expect(screen.getByTestId("update-band").textContent).toContain("Downloading version 0.2.0…");
    // The download goes on with the dialog hidden; the band shows it again.
    press("update-hide");
    expect(screen.queryByTestId("update-dialog")).toBeNull();

    const band = screen.getByTestId("update-band");
    await waitFor(() => expect(band.getAttribute("data-band")).toBe("ready"));
    expect(band.textContent).toContain("Ready to install");
    expect(band.textContent).toContain("Version 0.2.0 is downloaded and verified.");
    expect(text("about-updates")).toContain("Version 0.2.0 is ready to install.");
    press("update-band-restart");
    await waitFor(() => expect(screen.queryByTestId("update-band")).toBeNull());
    expect((await backend.commands.updateStatus()).currentVersion).toBe("0.2.0");
    expect(FAKE_CURRENT_VERSION).not.toBe("0.2.0");
  });

  it("the dialog left open turns into Ready to install, whose Restart now installs", async () => {
    const backend = await openAbout({ answers: ["0.2.0"] });
    await screen.findByTestId("about-update-check");
    press("about-update-check");
    fireEvent.click(await screen.findByTestId("update-band-open"));
    press("update-download");
    await waitFor(() => expect(within(screen.getByTestId("update-dialog")).getByRole("heading").textContent).toBe("Ready to install"));
    expect(screen.getByTestId("update-dialog").textContent).toContain(
      "Version 0.2.0 downloaded and verified. Restart now to install it.",
    );
    press("update-restart");
    await waitFor(() => expect(screen.queryByTestId("update-dialog")).toBeNull());
    expect((await backend.commands.updateStatus()).currentVersion).toBe("0.2.0");
  });

  it("a failed download says Update failed, and Retry downloads it again", async () => {
    const backend = await openAbout({ answers: ["0.2.0"] });
    backend.updates.failNextDownload();
    await screen.findByTestId("about-update-check");
    press("about-update-check");
    fireEvent.click(await screen.findByTestId("update-band-open"));
    press("update-download");
    await waitFor(() => expect(within(screen.getByTestId("update-dialog")).getByRole("heading").textContent).toBe("Update failed"));
    expect(screen.getByTestId("update-dialog").textContent).toContain("The update download failed.");
    expect(screen.getByTestId("update-band").textContent).toContain("Update failed");
    press("update-retry");
    await waitFor(() => expect(screen.getByTestId("update-band").getAttribute("data-band")).toBe("ready"));
  });

  it("an install that fails says so, and the band offers Retry", async () => {
    const backend = await openAbout({ answers: ["0.2.0"] });
    backend.updates.failNextInstall();
    await screen.findByTestId("about-update-check");
    press("about-update-check");
    fireEvent.click(await screen.findByTestId("update-band-open"));
    press("update-download");
    await waitFor(() => expect(screen.getByTestId("update-band").getAttribute("data-band")).toBe("ready"));
    press("update-cancel");
    // About's Restart now does what the band's does.
    press("about-update-restart");
    await waitFor(() => expect(screen.getByTestId("update-band").textContent).toContain("Couldn’t install the update."));
    press("update-band-retry");
    await waitFor(() => expect(screen.getByTestId("update-band").getAttribute("data-band")).toBe("ready"));
    expect((await backend.commands.updateStatus()).currentVersion).toBe(FAKE_CURRENT_VERSION);
  });
});
