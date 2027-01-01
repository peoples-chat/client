// SPDX-License-Identifier: AGPL-3.0-only
// After White Noise: whitenoise-android/app/src/test/java/dev/ipf/whitenoise/android/ui/onboarding/remotesigner/
// RemoteSignerScreenshotTest.kt and RemoteSignerPresentationTest.kt: the screens over the fake back end.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { StrictMode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "../../../app/App";
import { useSession } from "../../../app/context";
import { appScreens, type Screens } from "../../../app/screens";
import type { CommandError } from "../../../backend/backend";
import { BackendProvider } from "../../../backend/context";
import { createFakeBackend, type FakeBackend, fakeAccount, fakeNip46Permissions } from "../../../backend/fake";
import { toasts } from "../../../ui";
import { SignInProvider, SignUpProvider } from "../context";
import { Onboarding, type OnboardingProps } from "../Onboarding";
import { createSignIn } from "../setup/signIn";
import { createSignUp } from "../signUp";
import { clipboardClearMs } from "./RemoteSignerFlow";

const signer = "ab".repeat(32);
const link = "bunker://key?relay=wss://relay.example&secret=s";

let backend: FakeBackend;
let active: string | null = null;
let adding: OnboardingProps["addingProfile"];
let clipboardText = "";

function show() {
  const signIn = createSignIn({ backend });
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
        <SignUpProvider signUp={createSignUp({ backend })}>
          <SignInProvider signIn={signIn}>
            <App screens={screens} />
          </SignInProvider>
        </SignUpProvider>
      </BackendProvider>
    </StrictMode>,
  );
}

const press = async (testId: string) => fireEvent.click(await screen.findByTestId(testId));
const title = () => screen.getByRole("heading", { level: 1 }).textContent;

/** From the start screen to the remote signer's first screen. */
async function openFlow() {
  show();
  await press("sign-in");
  await press("use-remote-signer");
  await screen.findByTestId("remote-signer");
}

async function toReview() {
  await openFlow();
  await press("signer-method-link");
  fireEvent.change(await screen.findByTestId("signer-link"), { target: { value: link } });
  await press("signer-continue");
  await screen.findByTestId("signer-review");
}

beforeEach(() => {
  localStorage.clear();
  toasts.dismiss();
  active = null;
  adding = undefined;
  clipboardText = "";
  backend = createFakeBackend();
  backend.setAccounts([]);
  backend.setRemoteSignerUser(signer);
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: {
      readText: async () => clipboardText,
      writeText: async (text: string) => {
        clipboardText = text;
      },
    },
  });
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  Reflect.deleteProperty(navigator, "clipboard");
});

describe("the way in", () => {
  it("is under the key field, and leads to the two methods", async () => {
    await openFlow();
    expect(title()).toBe("Remote signer");
    expect(screen.getByText(/Your key stays in a signer app or on another device/)).toBeTruthy();
    expect(screen.getByTestId("signer-method-link").textContent).toContain("Use a link from your signer");
    expect(screen.getByTestId("signer-method-code").textContent).toContain("Show a connection code");
    // Choosing starts nothing; back leaves the flow.
    expect(backend.calls("startRemoteSignerPairing")).toEqual([]);
    await press("onboarding-back");
    await screen.findByTestId("sign-in-screen");
  });

  it("takes a bunker link put in the key field, straight to the review", async () => {
    show();
    await press("sign-in");
    fireEvent.change(await screen.findByTestId("key"), { target: { value: ` ${link}` } });
    expect(screen.queryByText("That isn’t a valid private key.")).toBeNull();
    await press("submit-key");
    await screen.findByTestId("signer-review");
    expect(backend.calls("startRemoteSignerPairing").at(-1)).toEqual([{ type: "bunkerLink", link }]);
    expect(backend.calls("beginOnboarding")).toEqual([]);
  });
});

describe("the bunker link", () => {
  it("is a masked field with paste, and says what is wrong with it", async () => {
    await openFlow();
    await press("signer-method-link");
    const field = await screen.findByTestId<HTMLInputElement>("signer-link");
    expect(document.activeElement).toBe(field);
    expect(field.type).toBe("password");
    expect(screen.getByLabelText("Signer link")).toBe(field);
    expect(screen.getByText("The link works like a password. peoples.chat doesn’t show or store it.")).toBeTruthy();
    clipboardText = ` ${link} `;
    await press("signer-link-paste");
    await waitFor(() => expect(field.value).toBe(link));
    fireEvent.change(field, { target: { value: "nsec1abc" } });
    fireEvent.keyDown(field, { key: "Enter" });
    expect(await screen.findByText("Paste a link that starts with bunker://")).toBeTruthy();
    expect(field.getAttribute("aria-invalid")).toBe("true");
    // No Cancel on this step: back returns to the choice.
    expect(screen.queryByTestId("signer-cancel")).toBeNull();
    await press("onboarding-back");
    await screen.findByTestId("signer-method-link");
  });

  it("is emptied when going back from its field", async () => {
    await openFlow();
    await press("signer-method-link");
    fireEvent.change(await screen.findByTestId("signer-link"), { target: { value: link } });
    await press("onboarding-back");
    await press("signer-method-link");
    await waitFor(() => expect(screen.getByTestId<HTMLInputElement>("signer-link").value).toBe(""));
  });

  it("that MDK refuses asks for it again", async () => {
    backend.fail("startRemoteSignerPairing", { code: "Nip46", reason: "invalid" });
    await openFlow();
    await press("signer-method-link");
    fireEvent.change(await screen.findByTestId("signer-link"), { target: { value: link } });
    await press("signer-continue");
    expect(await screen.findByText("This link isn’t valid. Copy it again from your signer.")).toBeTruthy();
  });
});

describe("the review", () => {
  it("names every group, shows every grant on request, and signs in with the signer's account", async () => {
    await toReview();
    expect(title()).toBe("Allow this signer");
    expect(document.activeElement).toBe(screen.getByRole("heading", { level: 1 }));
    const review = screen.getByTestId("signer-review");
    for (const group of ["Messages and groups", "Profile and lists", "Servers, uploads and notifications", "Backup and deletion"]) {
      expect(within(review).getByText(group)).toBeTruthy();
    }
    expect(screen.queryAllByTestId("signer-grant")).toHaveLength(0);
    await press("signer-review-details");
    expect(screen.getAllByTestId("signer-grant")).toHaveLength(15);
    expect(screen.getByText("Seal private messages")).toBeTruthy();
    expect(screen.getByText("sign_event:13")).toBeTruthy();
    expect(screen.getByTestId("signer-review-version").textContent).toBe("Permission set 1");
    expect(screen.getByTestId("signer-review-details").textContent).toBe("Hide details");

    clipboardText = link;
    await press("signer-approve");
    await screen.findByText("Signed in");
    expect(backend.calls("approveRemoteSignerPairing")).toEqual([[1, fakeNip46Permissions]]);
    expect(backend.calls("signInWithRemoteSigner")).toEqual([[1]]);
    expect(active).toBe(signer);
    // The used link leaves the clipboard.
    await waitFor(() => expect(clipboardText).toBe(""));
  });

  it("Cancel ends the pairing and returns to the link, kept to correct", async () => {
    await toReview();
    await press("signer-cancel");
    const field = await screen.findByTestId<HTMLInputElement>("signer-link");
    expect(field.value).toBe(link);
    await waitFor(() => expect(backend.calls("cancelRemoteSignerPairing")).toEqual([[1]]));
  });
});

describe("the connection code", () => {
  it("shows the code to copy while it waits, and clears the clipboard after a minute", async () => {
    const gate = backend.hold("connectRemoteSignerPairing");
    await openFlow();
    await press("signer-method-code");
    await press("signer-approve");
    await gate.reached;
    const code = await screen.findByTestId("signer-code");
    // A real code is too long for the app's QR encoder: no QR code, so nothing asks to scan.
    expect(within(code).queryByTestId("qr-code")).toBeNull();
    expect(code.textContent).not.toMatch(/scan/i);
    expect(within(code).getByText("Connect your signer")).toBeTruthy();
    expect(within(code).getByText("Copy this connection code and paste it into your signer.")).toBeTruthy();
    expect(within(code).getByText("Waiting for your signer…")).toBeTruthy();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    fireEvent.click(screen.getByTestId("signer-code-copy"));
    await vi.waitFor(() => expect(clipboardText).toMatch(/^nostrconnect:\/\//));
    await vi.waitFor(() =>
      expect(screen.getByText("Copied. peoples.chat clears it from the clipboard in a minute.")).toBeTruthy(),
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(clipboardClearMs);
    });
    await vi.waitFor(() => expect(clipboardText).toBe(""));
    vi.useRealTimers();
    gate.release();
    await screen.findByText("Signed in");
  });

  it("asks to scan, as White Noise does, when the code fits a QR code", async () => {
    vi.spyOn(backend.commands, "remoteSignerPairingOffer").mockResolvedValue({
      status: "ok",
      data: "nostrconnect://ab?s=1",
    });
    const gate = backend.hold("connectRemoteSignerPairing");
    await openFlow();
    await press("signer-method-code");
    await press("signer-approve");
    await gate.reached;
    const code = await screen.findByTestId("signer-code");
    expect(within(code).getByText("Scan with your signer")).toBeTruthy();
    expect(
      within(code).getByText("Open your signer and scan this code. You can also copy it and paste it into your signer."),
    ).toBeTruthy();
    expect(within(code).getByRole("img", { name: "Connection code for your signer" })).toBeTruthy();
    gate.release();
    await screen.findByText("Signed in");
  });
});

describe("a browser check", () => {
  it("names the page's host, opens it, and only then offers I've finished", async () => {
    const opened: string[] = [];
    vi.spyOn(window, "open").mockImplementation(() => {
      const page = { opener: {}, location: { href: "" } };
      queueMicrotask(() => opened.push(page.location.href));
      return page as unknown as Window;
    });
    const gate = backend.hold("connectRemoteSignerPairing");
    await toReview();
    await press("signer-approve");
    await gate.reached;
    backend.askRemoteSignerApproval("https://signer.example/approve?token=t");
    expect(await screen.findByText("Open signer.example in your browser, finish there, then come back.")).toBeTruthy();
    expect(screen.queryByTestId("signer-approval-done")).toBeNull();
    await press("signer-approval-open");
    await waitFor(() => expect(opened).toEqual(["https://signer.example/approve?token=t"]));
    await press("signer-approval-done");
    await screen.findByTestId("signer-progress");
    expect(backend.calls("completeRemoteSignerPairingApproval")).toEqual([[1, "request-1"]]);
    gate.release();
    await screen.findByText("Signed in");
  });
});

describe("a failure", () => {
  const failing = async (error: CommandError) => {
    backend.fail("connectRemoteSignerPairing", error);
    await toReview();
    await press("signer-approve");
    return screen.findByTestId("signer-error");
  };

  it("says why, and Try again pairs again", async () => {
    const error = await failing({ code: "Nip46", reason: "rejected" });
    expect(error.textContent).toBe("Your signer declined the request.");
    expect(error.getAttribute("aria-live")).toBe("polite");
    expect(screen.getByTestId("signer-retry").textContent).toBe("Try again");
    await press("signer-retry");
    await screen.findByText("Signed in");
    expect(backend.calls("connectRemoteSignerPairing")).toHaveLength(2);
  });

  it("that cannot be retried starts over", async () => {
    await failing({ code: "Nip46", reason: "loggedOut" });
    expect(screen.getByText("The signer ended this connection. Pair again to continue.")).toBeTruthy();
    expect(screen.getByTestId("signer-retry").textContent).toBe("Start over");
    await press("signer-retry");
    await screen.findByTestId("signer-link");
  });
});

describe("adding a profile", () => {
  it("signs in with the signer and is done with the new account open", async () => {
    const onDone = vi.fn();
    adding = { onClose: () => {}, onDone };
    const other = "cd".repeat(32);
    backend.setAccounts([fakeAccount(other, "npub1other", "Bo")]);
    show();
    await press("sign-in");
    await press("use-remote-signer");
    await press("signer-method-link");
    fireEvent.change(await screen.findByTestId("signer-link"), { target: { value: link } });
    await press("signer-continue");
    await press("signer-approve");
    await waitFor(() => expect(onDone).toHaveBeenCalledOnce());
    expect(active).toBe(signer);
  });
});
