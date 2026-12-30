// SPDX-License-Identifier: AGPL-3.0-only
// The new device's side of a link by code (docs/device-linking-protocol.md, flows A and B), with the words of section 9
// and the cases of section 7, over the fake back end: Welcome back → I have my other device here.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ConnectedApp } from "../../../app/ConnectedApp";
import type { CodeLinkState } from "../../../backend/backend";
import { changeDeviceSettings } from "../../../backend/deviceSettings";
import { createFakeBackend, type FakeBackend, fakeAccount, fakePhone, fakeSignIn } from "../../../backend/fake";
import {
  fakeCheckEmoji,
  fakeLinkedAccount,
  fakeLinkTiming,
  fakeSourceCode,
  fakeTargetCode,
} from "../../../backend/fake/areas/linking";

let backend: FakeBackend;
const timing = { ...fakeLinkTiming };

beforeEach(() => {
  localStorage.clear();
  void changeDeviceSettings({ acceptedTerms: true });
});

afterEach(() => {
  cleanup();
  Object.assign(fakeLinkTiming, timing);
});

const press = async (id: string) => fireEvent.click(await screen.findByTestId(id));
const shown = (id: string) => screen.findByTestId(id);
const say = (state: CodeLinkState) => act(() => backend.emit("codeLinkChanged", { state }));

/** What the back end has done once the key arrived and "Yes, that’s me" was answered: Anna is signed in here. */
function signedInAsAnna() {
  const { accountIdHex, npub, displayName } = fakeLinkedAccount;
  act(() => backend.setAccounts([fakeAccount(accountIdHex, npub, displayName)]));
  // MDK knows of the old device: an installation that signed in before this one.
  backend.setDevices(accountIdHex, { signIns: [fakeSignIn("77".repeat(32), { beforeThisDevice: true })] });
  say({ type: "linking", accountIdHex });
}

/**
 * A new install on a computer (no camera), whose I already have a profile shows the code (#413), or on a phone, at I
 * have my other device here.
 */
async function openLink(on: "computer" | "phone" = "computer") {
  backend = createFakeBackend({}, { phone: on === "phone" ? fakePhone({ system: "ios" }) : null });
  backend.setAccounts([]);
  render(<ConnectedApp backend={backend} />);
  await press("sign-in");
  if (on === "computer") return shown("link-welcome");
  // Welcome back is the chooser now: the link first, the key last (board 1.1.2).
  const chooser = await shown("welcome-back");
  expect(within(chooser).getAllByRole("button").map((button) => button.dataset.testid)).toContain("way-link");
  expect(within(chooser).getByTestId("way-link").textContent).toContain("I have my other device here");
  await press("way-link");
  return shown("link-this-device");
}

describe("flow A on the new device: it shows its code", () => {
  it("shows where the code will be, saying it connects, within 200 ms while the relays are slow (#465)", async () => {
    fakeLinkTiming.connectAfter = 1000;
    backend = createFakeBackend({}, { phone: null });
    backend.setAccounts([]);
    render(<ConnectedApp backend={backend} />);
    await press("sign-in");
    const page = await shown("link-welcome");
    const opened = performance.now();
    const pending = await within(page).findByTestId("link-code-pending", {}, { timeout: 200 });
    expect(performance.now() - opened).toBeLessThan(200);
    expect(within(pending).getByRole("status").textContent).toBe("Connecting…");
    // The words and the other ways are there meanwhile: a slow relay keeps nobody from the sign-up.
    expect(page.textContent).toContain("Scan this with your other device.");
    expect(within(page).getByTestId("create-account")).toBeTruthy();
    expect(within(page).queryByTestId("qr-code")).toBeNull();
    await within(page).findByTestId("link-code", {}, { timeout: 3000 });
    expect(within(page).queryByTestId("link-code-pending")).toBeNull();
  });

  it("shows where the code will be on a phone too, with the camera offered meanwhile (#465)", async () => {
    fakeLinkTiming.connectAfter = 1000;
    const page = await openLink("phone");
    const opened = performance.now();
    await within(page).findByTestId("link-code-pending", {}, { timeout: 200 });
    expect(performance.now() - opened).toBeLessThan(200);
    expect(within(page).getByTestId("link-scan-instead")).toBeTruthy();
    await within(page).findByTestId("link-code", {}, { timeout: 3000 });
  });

  it("shows the code at once, worded as section 9, on a computer", async () => {
    fakeLinkTiming.scanAfter = 60_000;
    const page = await openLink();
    expect(within(page).getByRole("heading", { level: 1 }).textContent).toBe("peoples.chat");
    await within(page).findByTestId("link-code");
    expect(page.textContent).toContain("Scan this with your other device.");
    expect(page.textContent).toContain("On your other device, open Settings → Linked devices → Link a new device.");
    expect(within(page).getByTestId("qr-code").getAttribute("aria-label")).toBe("Code for linking");
    // The code is drawn, never written out.
    expect(page.textContent).not.toContain(fakeTargetCode);
    // It names this device and its system for the other one to show (S1).
    // Only once it knows its system: the first code went out without it (#1020).
    expect(backend.calls("showLinkCode")).toEqual([["Computer", "macOS"]]);
  });

  it("offers the import of the key on a device without a camera, which opens the key form", async () => {
    fakeLinkTiming.scanAfter = 60_000;
    const page = await openLink();
    await within(page).findByTestId("link-code");
    expect(within(page).queryByTestId("link-scan-instead")).toBeNull();
    expect(within(page).getByTestId("sign-in").textContent).toBe("Use my profile key");
    await press("sign-in");
    // The import of #1010: paste, a file (and a scan on a phone).
    await shown("sign-in-screen");
    expect(screen.getByTestId("key-file")).toBeTruthy();
    // The code is put away.
    expect(backend.calls("cancelCodeLink").length).toBeGreaterThan(0);
  });

  it("offers on a phone to scan the other device's code instead", async () => {
    fakeLinkTiming.scanAfter = 60_000;
    const page = await openLink("phone");
    expect(within(page).getByRole("heading", { level: 1 }).textContent).toBe("Link this phone");
    await within(page).findByTestId("link-code");
    expect(page.textContent).toContain("No camera on your other device?");
    expect(within(page).getByTestId("link-scan-instead").textContent).toBe("Scan its code instead");
    expect(within(page).queryByTestId("link-import-key")).toBeNull();
    expect(backend.calls("showLinkCode")).toEqual([["iPhone", "iOS"]]);
    await press("link-scan-instead");
    expect(await within(page).findByText("Point at the code on your other device.")).toBeTruthy();
    // The code is no longer offered while the camera is on, and the way back shows a new one.
    await waitFor(() => expect(within(page).queryByTestId("link-code")).toBeNull());
    await press("link-show-instead");
    await within(page).findByTestId("link-code");
    expect(backend.calls("showLinkCode")).toHaveLength(2);
  });

  it("waits for the other device, asks Sign in as …? and opens the chats once linked", async () => {
    fakeLinkTiming.scanNewDeviceAfter = 10;
    fakeLinkTiming.approveAfter = 10;
    const page = await openLink();
    const confirm = await within(page).findByTestId("link-confirm");
    expect(confirm.textContent).toContain(`Sign in as ${fakeLinkedAccount.displayName}?`);
    expect(within(confirm).getByTestId("link-confirm-yes").textContent).toBe("Yes, that’s me");
    expect(within(confirm).getByTestId("link-confirm-no").textContent).toBe("No, stop");
    // Nothing is stored before the answer (6.4).
    expect(backend.calls("answerLinkSignIn")).toEqual([]);
    fireEvent.click(within(confirm).getByTestId("link-confirm-yes"));
    expect(backend.calls("answerLinkSignIn")).toEqual([[true]]);
    const done = await within(page).findByTestId("link-linked", {}, { timeout: 3000 });
    expect(done.textContent).toBe("You’re in.Your chats are on their way.");
    await press("link-open-chats");
    await shown("chats");
  });

  it("says Waiting for your other device… once the code was scanned", async () => {
    fakeLinkTiming.scanAfter = 60_000;
    const page = await openLink();
    await within(page).findByTestId("link-code");
    say({ type: "waitingForApproval" });
    expect((await within(page).findByTestId("link-waiting")).textContent).toBe("Waiting for your other device…");
  });

  it("stores nothing after No, stop", async () => {
    fakeLinkTiming.scanNewDeviceAfter = 10;
    fakeLinkTiming.approveAfter = 10;
    const page = await openLink();
    await press("link-confirm-no");
    expect(backend.calls("answerLinkSignIn")).toEqual([[false]]);
    const ended = await within(page).findByTestId("link-ended-declined");
    expect(ended.textContent).toContain("Stopped.");
    const listed = await backend.commands.listAccounts();
    expect(listed.status === "ok" && listed.data.accounts).toEqual([]);
  });

  it("ends the link when the user goes back", async () => {
    fakeLinkTiming.scanAfter = 60_000;
    // A computer's first screen has no way back.
    const page = await openLink("phone");
    await within(page).findByTestId("link-code");
    await press("onboarding-back");
    await shown("welcome-back");
    expect(backend.calls("cancelCodeLink")).toHaveLength(1);
  });
});

describe("flow B on the new device: it scans, then shows three pictures", () => {
  it("shows the three emoji with their names, worded as section 9", async () => {
    fakeLinkTiming.scanAfter = 60_000;
    const page = await openLink("phone");
    await press("link-scan-instead");
    await within(page).findByText("Point at the code on your other device.");
    say({ type: "checkEmoji", emoji: fakeCheckEmoji });
    expect(await within(page).findByText("Tap these on your other device.")).toBeTruthy();
    const emoji = within(page).getByTestId("check-emoji");
    expect(emoji.getAttribute("aria-label")).toBe("Three pictures to find on your other device");
    expect(within(emoji).getAllByRole("listitem").map((item) => item.textContent)).toEqual(["🐶Dog", "🐱Cat", "🦁Lion"]);
    // It does not take the code that the old device shows as its own (fake: a real scan goes through the camera).
    expect(page.textContent).not.toContain(fakeSourceCode);
  });

  it("opens the camera again when a scanned code had no answer (section 7)", async () => {
    fakeLinkTiming.scanAfter = 60_000;
    const page = await openLink("phone");
    await press("link-scan-instead");
    await within(page).findByText("Point at the code on your other device.");
    say({ type: "ended", reason: "noAnswer" });
    expect((await within(page).findByTestId("link-no-answer")).textContent).toBe(
      "No answer from that code. A code changes every two minutes, so that one may have expired. Scan the code it shows now.",
    );
    expect(within(page).getByText("Point at the code on your other device.")).toBeTruthy();
  });

  it("says which screen to open when it scanned another new device's code (section 7)", async () => {
    fakeLinkTiming.scanAfter = 60_000;
    const page = await openLink("phone");
    await press("link-scan-instead");
    say({ type: "ended", reason: "sameRole" });
    const ended = await within(page).findByTestId("link-ended-sameRole");
    expect(ended.textContent).toContain("That code is from another new device.");
    expect(ended.textContent).toContain("Open Settings → Linked devices → Link a new device on the device you already use.");
  });

  it("says nothing was shared when the old device's user did not find the pictures", async () => {
    fakeLinkTiming.scanAfter = 60_000;
    const page = await openLink("phone");
    await press("link-scan-instead");
    say({ type: "ended", reason: "notMatched" });
    expect((await within(page).findByTestId("link-ended-notMatched")).textContent).toContain("nothing was shared");
  });
});

describe("how a link ends on the new device", () => {
  it.each([
    ["timedOut", "That took too long.Nothing was shared."],
    ["failed", "Something got in the way.Nothing was shared."],
    ["twoAnswers", "Stopped.Two devices scanned the same code, so nothing was shared. Try again."],
    ["cancelledElsewhere", "Stopped.The other device stopped, so nothing was shared."],
    ["unreachable", "Couldn’t reach the network.Nothing was shared."],
  ] as const)("%s: says so and starts again on Try again", async (reason, words) => {
    fakeLinkTiming.scanAfter = 60_000;
    const page = await openLink();
    await within(page).findByTestId("link-code");
    say({ type: "ended", reason });
    const ended = await within(page).findByTestId(`link-ended-${reason}`);
    expect(within(ended).getByRole("heading").textContent + (ended.querySelector("p")?.textContent ?? "")).toBe(words);
    // Without a camera the key is still offered.
    expect(within(page).getByTestId("sign-in")).toBeTruthy();
    fireEvent.click(within(ended).getByTestId("link-retry"));
    await within(page).findByTestId("link-code");
    expect(backend.calls("showLinkCode")).toHaveLength(2);
  });

  it("goes on to the setup when the account needs the user before it can be linked", async () => {
    fakeLinkTiming.scanAfter = 60_000;
    const page = await openLink();
    await within(page).findByTestId("link-code");
    say({ type: "ended", reason: "setupNeeded" });
    await waitFor(() => expect(page.isConnected).toBe(false));
    await shown("sign-in-screen");
  });

  // Devices link by QR code only (#473): no emoji comparison follows, neither offered nor opened. Where the devices could
  // not check MDK's emoji with each other, or another device kept answering first, the link ends (spike #474, card 2).
  it.each([
    ["the link failed (section 7)", "linkFailed", "You’re signed in, but this device isn’t linked yet."],
    ["the devices could not check MDK's emoji with each other", "notVerified", "someone else may have your profile key"],
    ["another device answered first three times", "answeredElsewhere", "Another of your devices answered this request."],
  ] as const)("says it is signed in but not linked, and opens the chats with no emoji comparison, when %s", async (_, reason, words) => {
    fakeLinkTiming.scanAfter = 60_000;
    const page = await openLink();
    await within(page).findByTestId("link-code");
    // The key moved and was installed; MDK did not link.
    signedInAsAnna();
    say({ type: "ended", reason });
    const ended = await within(page).findByTestId(`link-ended-${reason}`);
    expect(ended.textContent).toContain(words);
    // Signed in: no code again, the way on is into the chats.
    expect(within(page).queryByTestId("link-retry")).toBeNull();
    expect(page.textContent).not.toContain("emoji");
    await press("link-open-chats");
    await shown("chats");
    expect(screen.queryByTestId("new-device-offer")).toBeNull();
    expect(screen.queryByTestId("new-device-link")).toBeNull();
    expect(screen.queryByTestId("approve-link")).toBeNull();
    expect(backend.calls("startDeviceLink")).toEqual([]);
    expect(backend.calls("confirmDeviceLinkMatch")).toEqual([]);
  });
});
