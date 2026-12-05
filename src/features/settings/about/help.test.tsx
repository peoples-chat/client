// SPDX-License-Identifier: AGPL-3.0-only
// Help and About over the fake back end. After whitenoise-android: HelpAboutScreensTest (the rows, the hand-offs and
// their Retry) and OpenSourceLicensesScreenTest (the list and a notice's text).
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { StrictMode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "../../../app/App";
import { BackendProvider } from "../../../backend/context";
import { openExternal } from "../../../backend/external";
import { createFakeBackend, fakeAccount, fakePeople } from "../../../backend/fake";
import { toasts } from "../../../ui";
import { SignUpProvider } from "../../onboarding/context";
import { createFakeIdentityService } from "../../onboarding/fakeService";
import { createSignUp } from "../../onboarding/signUp";
import { backendAccounts } from "../account/rules";
import { bugReportUrl, loadLicenses, sourceUrl } from "./documents";

vi.mock("../../../backend/external", async (original) => ({
  ...(await original<typeof import("../../../backend/external")>()),
  openExternal: vi.fn(async () => true),
}));

vi.mock("./documents", async (original) => {
  const documents = await original<typeof import("./documents")>();
  return { ...documents, loadLicenses: vi.fn(documents.loadLicenses) };
});

declare module "vitest" {
  interface Assertion {
    toHaveTextContent: (text: string) => void;
  }
}

// The one matcher of jest-dom these tests need: the element's text has `text` in it.
expect.extend({
  toHaveTextContent(received: Element | null | undefined, text: string) {
    const content = received?.textContent ?? "";
    return {
      pass: content.includes(text),
      message: () => `expected "${content.slice(0, 300)}" to contain "${text}"`,
    };
  },
});

const press = (testId: string) => fireEvent.click(screen.getByTestId(testId));

async function openHelp() {
  const backend = createFakeBackend();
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
  fireEvent.click(await screen.findByTestId("rail-profile"));
  fireEvent.click(await screen.findByTestId("settings-help"));
  await screen.findByTestId("help");
  return backend;
}

beforeEach(() => {
  localStorage.clear();
  window.innerWidth = 1280;
  vi.mocked(openExternal).mockClear();
  vi.mocked(openExternal).mockResolvedValue(true);
});

afterEach(() => {
  cleanup();
  act(() => toasts.dismiss());
});

describe("the settings", () => {
  it("have a Help row before More settings, which holds Developer Tools, as the revised m-settings draws it", async () => {
    await openHelp();
    const rows = [...screen.getByTestId("settings-home").querySelectorAll("[data-testid^='settings-']")].map((row) =>
      row.getAttribute("data-testid"),
    );
    expect(rows.slice(-2)).toEqual(["settings-help", "settings-more"]);
    expect(screen.getByTestId("settings-help")).toHaveTextContent("Help");
  });

  it("Help holds Report a bug and About & licenses, as HelpScreen does", async () => {
    await openHelp();
    const help = screen.getByTestId("help");
    expect(within(help).getAllByRole("button").map((row) => row.textContent)).toEqual([
      "Report a bugReview what is shared before opening GitHub",
      "About & licensesVersion, licenses, source code",
    ]);
  });
});

describe("Report a bug", () => {
  it("says what is shared, then opens the public issue form", async () => {
    await openHelp();
    press("help-report-bug");
    expect(await screen.findByTestId("help-bug-destination")).toHaveTextContent(
      "Opens the public peoples.chat issue form in your browser.",
    );
    expect(screen.getByTestId("help-bug-privacy")).toHaveTextContent(
      "Nothing is attached: no messages, media, contacts, profile details, keys or logs.",
    );
    expect(screen.getByTestId("help-bug-public")).toHaveTextContent("GitHub issues are public. Review what you add.");
    press("help-bug-open");
    await vi.waitFor(() => expect(openExternal).toHaveBeenCalledWith(bugReportUrl));
    expect(screen.queryByTestId("help-open-failed")).toBeNull();
  });

  it("keeps the page when no browser takes it, and Retry tries again", async () => {
    await openHelp();
    press("help-report-bug");
    vi.mocked(openExternal).mockResolvedValueOnce(false);
    await screen.findByTestId("help-bug-open");
    press("help-bug-open");
    const dialog = await screen.findByTestId("help-open-failed");
    expect(dialog).toHaveTextContent("Couldn’t open GitHub");
    expect(dialog).toHaveTextContent("No browser available. Try again or go back to Help.");
    fireEvent.click(within(dialog).getByRole("button", { name: "Retry" }));
    await vi.waitFor(() => expect(openExternal).toHaveBeenCalledTimes(2));
    expect(screen.getByTestId("subpage-bug")).toBeTruthy();
  });

  it("goes back to Help", async () => {
    await openHelp();
    press("help-report-bug");
    await screen.findByTestId("subpage-bug");
    press("subpage-back");
    expect(await screen.findByTestId("help")).toBeTruthy();
  });
});

describe("About & licenses", () => {
  async function openAbout() {
    const backend = await openHelp();
    press("help-about");
    await screen.findByTestId("subpage-about");
    return backend;
  }

  it("shows the version and MDK the back end reports", async () => {
    await openAbout();
    const info = await createFakeBackend().commands.appInfo();
    expect(await screen.findByTestId("about-version")).toHaveTextContent(`Version${info.version}`);
    expect(screen.getByTestId("about-mdk")).toHaveTextContent(`MDK${info.mdkVersion} (${info.mdkCommit.slice(0, 8)})`);
  });

  it("shows the AGPL-3.0 licence the app is under", async () => {
    await openAbout();
    press("about-license");
    const text = await screen.findByTestId("about-text");
    expect(text).toHaveTextContent("GNU AFFERO GENERAL PUBLIC LICENSE");
    expect(text).toHaveTextContent("Version 3, 19 November 2007");
    press("subpage-back");
    expect(await screen.findByTestId("subpage-about")).toBeTruthy();
  });

  it("shows NOTICE.md, which names White Noise, MDK and the font", async () => {
    await openAbout();
    press("about-notices");
    const text = await screen.findByTestId("about-text");
    expect(text).toHaveTextContent("derived from the White Noise apps");
    expect(text).toHaveTextContent("MDK");
    expect(text).toHaveTextContent("SIL Open Font License 1.1");
  });

  it("opens the source code outside the app, and offers Retry when it cannot", async () => {
    await openAbout();
    expect(screen.getByTestId("about-source")).toHaveTextContent(sourceUrl);
    press("about-source");
    await vi.waitFor(() => expect(openExternal).toHaveBeenCalledWith(sourceUrl));
    vi.mocked(openExternal).mockResolvedValueOnce(false);
    press("about-source");
    const dialog = await screen.findByTestId("help-open-failed");
    expect(dialog).toHaveTextContent("Couldn’t open the source code");
    expect(dialog).toHaveTextContent("Unavailable right now. Try again or go back to About & licenses.");
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(screen.queryByTestId("help-open-failed")).toBeNull();
  });

  it("lists the third-party software, and shows a package's own notice", async () => {
    await openAbout();
    press("about-licenses");
    const rows = await screen.findAllByTestId("license-row");
    const { packages, texts } = await loadLicenses();
    expect(rows).toHaveLength(packages.length);
    const react = packages.find((thirdParty) => thirdParty.name === "react");
    const index = packages.indexOf(react as (typeof packages)[number]);
    expect(rows[index]).toHaveTextContent(`react${react?.version} · MIT`);
    fireEvent.click(rows[index] as HTMLElement);
    const notice = await screen.findByTestId("package-notice");
    expect(within(notice).getByTestId("about-text")).toHaveTextContent((texts[react?.notices[0] ?? -1] ?? "x").slice(0, 40));
    press("package-repository");
    await vi.waitFor(() => expect(openExternal).toHaveBeenCalledWith(react?.repository));
    press("subpage-back");
    expect(await screen.findByTestId("subpage-licenses")).toBeTruthy();
  });

  it("says when the list cannot be read, and reads it again on Retry", async () => {
    await openAbout();
    const real = vi.mocked(loadLicenses).getMockImplementation();
    vi.mocked(loadLicenses).mockRejectedValue(new Error("gone"));
    press("about-licenses");
    expect(await screen.findByRole("alert")).toHaveTextContent("Couldn’t open licenses");
    vi.mocked(loadLicenses).mockImplementation(real ?? (() => Promise.reject(new Error("no implementation"))));
    press("retry");
    expect((await screen.findAllByTestId("license-row")).length).toBeGreaterThan(100);
  });

  it("says when a package ships no licence file of its own, and names its licence", async () => {
    await openAbout();
    press("about-licenses");
    const rows = await screen.findAllByTestId("license-row");
    const { packages } = await loadLicenses();
    const index = packages.findIndex((thirdParty) => thirdParty.notices.length === 0);
    fireEvent.click(rows[index] as HTMLElement);
    const notice = await screen.findByTestId("package-notice");
    expect(notice).toHaveTextContent("This package ships no license file of its own.");
    expect(notice).toHaveTextContent(`License: ${packages[index]?.license}`);
  });
});
