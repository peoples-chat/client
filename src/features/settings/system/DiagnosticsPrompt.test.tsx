// SPDX-License-Identifier: AGPL-3.0-only
// The diagnostics question at the start, over the fake back end. After whitenoise-ios DeviceDiagnosticsConsentTests
// (finishPrompt: closing is a "no", saved before the sheet goes) and DiagnosticsConsentSheet.swift (#947).
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { StrictMode } from "react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { App } from "../../../app/App";
import type { CommandError } from "../../../backend/backend";
import { BackendProvider } from "../../../backend/context";
import { createFakeBackend, type FakeBackend, fakeAccount, fakePeople } from "../../../backend/fake";
import { toasts } from "../../../ui";
import { SignUpProvider } from "../../onboarding/context";
import { createFakeIdentityService } from "../../onboarding/fakeService";
import { createSignUp } from "../../onboarding/signUp";
import { backendAccounts } from "../account/rules";

const busy = { code: "RuntimeBusy" } as CommandError;

function start({ asked = false, accounts = 1, backend = createFakeBackend() } = {}): FakeBackend {
  if (!asked) backend.setDiagnosticsConsent("acceptanceRequired");
  backend.setAccounts(
    fakePeople
      .slice(0, accounts)
      .map(({ accountIdHex, npub }, index) => fakeAccount(accountIdHex, npub, `Person ${index}`)),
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
  return backend;
}

const prompt = () => screen.findByTestId("diagnostics-prompt");
/** The sheet's title. */
const title = (sheet: HTMLElement) => within(sheet).getByRole("heading", { level: 2 }).textContent;
const press = (testId: string) => fireEvent.click(screen.getByTestId(testId));
const checked = (element: HTMLElement) => element.getAttribute("aria-checked");
const disabled = (element: HTMLElement) => (element as HTMLButtonElement).disabled;

/** The prompt's Done, once it can be pressed. */
async function done() {
  await waitFor(() => expect(disabled(screen.getByTestId("diagnostics-done"))).toBe(false));
  press("diagnostics-done");
}

beforeEach(() => {
  localStorage.clear();
  window.innerWidth = 1280;
});

afterEach(() => {
  cleanup();
  act(() => toasts.dismiss());
});

describe("the diagnostics question", () => {
  it("is asked over the chats of a device that never answered, with sharing off", async () => {
    start();
    const sheet = await prompt();
    expect(title(sheet)).toBe("Help improve peoples.chat");
    expect(sheet.textContent).toContain(
      "These choices apply to all accounts on this device. You can change them anytime in Settings → Diagnostics & Improvements.",
    );
    await waitFor(() => expect(disabled(within(sheet).getByTestId("share-usage"))).toBe(false));
    expect(checked(within(sheet).getByTestId("share-usage"))).toBe("false");
    expect(screen.getByTestId("chats")).toBeTruthy();
  });

  it("answers no with Done, saves it, and goes", async () => {
    const backend = start();
    await prompt();
    await done();
    await waitFor(() => expect(screen.queryByTestId("diagnostics-prompt")).toBeNull());
    expect(backend.calls("setUsageDiagnosticsConsent")).toEqual([[false]]);
  });

  it.each([
    ["Close", () => press("sheet-close")],
    ["Escape", () => fireEvent.keyDown(document, { key: "Escape" })],
  ])("answers no when closed with %s", async (_, close) => {
    const backend = start();
    const sheet = await prompt();
    await waitFor(() => expect(disabled(within(sheet).getByTestId("share-usage"))).toBe(false));
    close();
    await waitFor(() => expect(screen.queryByTestId("diagnostics-prompt")).toBeNull());
    expect(backend.calls("setUsageDiagnosticsConsent")).toEqual([[false]]);
  });

  it("keeps a yes, and Done does not undo it", async () => {
    const backend = start();
    const sheet = await prompt();
    const toggle = within(sheet).getByTestId("share-usage");
    await waitFor(() => expect(disabled(toggle)).toBe(false));
    fireEvent.click(toggle);
    await waitFor(() => expect(checked(toggle)).toBe("true"));
    expect(within(sheet).getByTestId("sharing-unavailable").textContent).toBe(
      "Usage and performance sharing isn’t available in this build. Your preference is saved.",
    );
    await done();
    await waitFor(() => expect(screen.queryByTestId("diagnostics-prompt")).toBeNull());
    expect(backend.calls("setUsageDiagnosticsConsent")).toEqual([[true]]);
  });

  it("stays when the no could not be saved, and closes once it is", async () => {
    const backend = start();
    await prompt();
    backend.fail("setUsageDiagnosticsConsent", busy);
    await done();
    expect(
      await screen.findByText("Couldn’t save sharing settings. Your change was not confirmed. Try again."),
    ).toBeTruthy();
    expect(screen.getByTestId("diagnostics-prompt")).toBeTruthy();
    expect(disabled(screen.getByTestId("diagnostics-done"))).toBe(true);
    // Closing it now does nothing: there is no answer to leave with.
    press("sheet-close");
    expect(screen.getByTestId("diagnostics-prompt")).toBeTruthy();

    fireEvent.click(within(screen.getByTestId("diagnostics-prompt")).getByText("Retry"));
    await done();
    await waitFor(() => expect(screen.queryByTestId("diagnostics-prompt")).toBeNull());
    expect(backend.calls("setUsageDiagnosticsConsent")).toEqual([[false], [false]]);
  });

  it("says what is shared in the same sheet, and goes back to the question", async () => {
    const backend = start();
    const sheet = await prompt();
    fireEvent.click(within(sheet).getByTestId("whats-shared"));
    await waitFor(() => expect(title(sheet)).toBe("What’s shared"));
    expect(sheet.textContent).toContain("Usage and telemetry");
    expect(screen.queryByTestId("diagnostics-done")).toBeNull();
    press("sheet-back");
    expect(title(sheet)).toBe("Help improve peoples.chat");
    expect(backend.calls("setUsageDiagnosticsConsent")).toEqual([]);
  });

  it("is not asked of a device that answered", async () => {
    const backend = start({ asked: true });
    await screen.findByTestId("chats");
    await waitFor(() => expect(backend.calls("usageDiagnosticsSettings").length).toBeGreaterThan(0));
    expect(screen.queryByTestId("diagnostics-prompt")).toBeNull();
    expect(backend.calls("setUsageDiagnosticsConsent")).toEqual([]);
  });

  it("is not asked during onboarding", async () => {
    const backend = start({ accounts: 0 });
    await screen.findByTestId("create-account");
    expect(screen.queryByTestId("diagnostics-prompt")).toBeNull();
    expect(backend.calls("usageDiagnosticsSettings")).toEqual([]);
  });
});
