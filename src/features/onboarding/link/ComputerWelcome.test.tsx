// SPDX-License-Identifier: AGPL-3.0-only
// A computer has the phone's Welcome (whitenoise-ios/whitenoise-ios/Onboarding/WelcomeView.swift), which opens nothing on a
// relay. Its "I already have a profile" shows the code to link at once (#413, UI spec U11, board 7.1.11): the session that
// opens ends the moment the person picks another way, and stops renewing after ten minutes without a scan.
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ConnectedApp } from "../../../app/ConnectedApp";
import { createFakeBackend, type FakeBackend, fakeAccount, fakePhone } from "../../../backend/fake";
import { codeShownFor } from "./LinkThisDevice";
import { changeDeviceSettings } from "../../../backend/deviceSettings";

let backend: FakeBackend;

beforeEach(() => {
  localStorage.clear();
  void changeDeviceSettings({ acceptedTerms: true });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const press = async (id: string) => fireEvent.click(await screen.findByTestId(id));
const linkState = async () => (await backend.commands.codeLinkState()).type;

/** A new install, on a computer unless a phone is named. */
async function open(on: "computer" | "phone" = "computer") {
  backend = createFakeBackend({}, { phone: on === "phone" ? fakePhone({ system: "ios" }) : null });
  backend.setAccounts([]);
  render(<ConnectedApp backend={backend} />);
  return screen.findByTestId("welcome");
}

/** The code to link, from a computer's Welcome. */
async function openCode() {
  await open();
  await press("sign-in");
  return screen.findByTestId("link-welcome");
}

describe("a computer's first screen", () => {
  it("is the phone's, and opens nothing on a relay", async () => {
    const welcome = await open();
    expect(within(welcome).getByTestId("create-account").textContent).toBe("I’m new here");
    expect(within(welcome).getByTestId("sign-in").textContent).toBe("I already have a profile");
    await press("create-account");
    await screen.findByTestId("create-profile");
    expect(backend.calls("showLinkCode")).toEqual([]);
  });
});

describe("a computer's code to link", () => {
  it("comes at once, with I am new here and Use my profile key as the quiet ways", async () => {
    const welcome = await openCode();
    await within(welcome).findByTestId("link-code");
    expect(within(welcome).getByRole("heading", { level: 1 }).textContent).toBe("peoples.chat");
    expect(welcome.textContent).toContain("Scan this with your other device.");
    const ways = within(within(welcome).getByTestId("welcome-ways")).getAllByRole("button");
    expect(ways.map((way) => way.textContent)).toEqual(["I am new here", "Use my profile key"]);
    expect(backend.calls("showLinkCode")).toEqual([["Computer", "macOS"]]);
    expect(await linkState()).toBe("showingCode");
    // Back to the Welcome, which ends the session.
    fireEvent.click(within(welcome).getByTestId("onboarding-back"));
    await screen.findByTestId("welcome");
    expect(await linkState()).toBe("ended");
  });

  it("ends the session when the person picks I am new here, and opens the sign-up", async () => {
    const welcome = await openCode();
    await within(welcome).findByTestId("link-code");
    fireEvent.click(within(welcome).getByTestId("create-account"));
    // At once, in the same click.
    expect(backend.calls("cancelCodeLink")).toHaveLength(1);
    expect(await linkState()).toBe("ended");
    await screen.findByTestId("create-profile");
    // Back is the Welcome, from where a new session shows a new code.
    await press("onboarding-back");
    await press("sign-in");
    await within(await screen.findByTestId("link-welcome")).findByTestId("link-code");
    expect(backend.calls("showLinkCode")).toHaveLength(2);
  });

  it("ends the session when the person picks Use my profile key, whose way back is the code", async () => {
    const welcome = await openCode();
    await within(welcome).findByTestId("link-code");
    fireEvent.click(within(welcome).getByTestId("sign-in"));
    expect(backend.calls("cancelCodeLink")).toHaveLength(1);
    expect(await linkState()).toBe("ended");
    await screen.findByTestId("sign-in-screen");
    await press("onboarding-back");
    await within(await screen.findByTestId("link-welcome")).findByTestId("link-code");
  });

  it("stops renewing after ten minutes without a scan, and shows a new code when asked", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const welcome = await openCode();
    await within(welcome).findByTestId("link-code");
    await act(() => vi.advanceTimersByTimeAsync(codeShownFor - 1000));
    expect(within(welcome).getByTestId("link-code")).toBeTruthy();
    expect(backend.calls("cancelCodeLink")).toEqual([]);

    await act(() => vi.advanceTimersByTimeAsync(1000));
    // The session ended: nothing renews it.
    expect(backend.calls("cancelCodeLink")).toHaveLength(1);
    expect(await linkState()).toBe("ended");
    const stopped = await within(welcome).findByTestId("link-stopped");
    expect(within(welcome).queryByTestId("link-code")).toBeNull();
    expect(stopped.textContent).toContain("This code has stopped.");
    expect(within(stopped).getByTestId("link-show-new").textContent).toBe("Show a new code");
    // The quiet ways stay.
    expect(within(stopped).getByTestId("create-account")).toBeTruthy();
    await act(() => vi.advanceTimersByTimeAsync(codeShownFor));
    expect(backend.calls("showLinkCode")).toHaveLength(1);

    fireEvent.click(within(stopped).getByTestId("link-show-new"));
    await within(welcome).findByTestId("link-code");
    expect(backend.calls("showLinkCode")).toHaveLength(2);
    expect(await linkState()).toBe("showingCode");
  });

  it("offers the quiet ways while the first code is on its way", async () => {
    backend = createFakeBackend({}, { phone: null });
    backend.setAccounts([]);
    backend.hold("showLinkCode");
    render(<ConnectedApp backend={backend} />);
    await screen.findByTestId("welcome");
    await press("sign-in");
    const welcome = await screen.findByTestId("link-welcome");
    await within(welcome).findByTestId("welcome-ways");
    expect(within(welcome).queryByTestId("link-code")).toBeNull();
    fireEvent.click(within(welcome).getByTestId("create-account"));
    await screen.findByTestId("create-profile");
  });

  it("names the profiles whose key is not here", async () => {
    backend = createFakeBackend({}, { phone: null });
    backend.setAccounts([{ ...fakeAccount("b".repeat(64), `npub1${"b".repeat(58)}`, "Bo"), signedOut: true, keyMissing: true }]);
    render(<ConnectedApp backend={backend} />);
    const welcome = await screen.findByTestId("welcome");
    expect((await within(welcome).findByTestId("key-missing-notice")).textContent).toContain("Bo");
  });
});

describe("a phone's first screen", () => {
  it("keeps New user and I already have a profile, and opens nothing on a relay", async () => {
    const welcome = await open("phone");
    expect(within(welcome).getByTestId("create-account").textContent).toBe("I’m new here");
    expect(within(welcome).getByTestId("sign-in").textContent).toBe("I already have a profile");
    expect(within(welcome).queryByTestId("link-code")).toBeNull();
    expect(backend.calls("showLinkCode")).toEqual([]);
  });
});
