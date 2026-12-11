// SPDX-License-Identifier: AGPL-3.0-only
// After White Noise: whitenoise-android/app/src/main/java/dev/ipf/whitenoise/android/ui/settings/
// RemoteSignerAccountSection.kt (what is offered when, and the wording), over the fake back end.
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { StrictMode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AccountItem, RemoteSignerHealth } from "../../../backend/backend";
import { BackendProvider } from "../../../backend/context";
import {
  createFakeBackend,
  type FakeBackend,
  fakeAccount,
  fakeNip46Permissions,
  fakePeople,
  fakeRemoteSignerStatus,
} from "../../../backend/fake";
import { t } from "../../../i18n";
import { Keys } from "./Keys";
import { RemoteSignerSection } from "./RemoteSigner";
import { signerActions, signerStatusText } from "./remoteSignerRules";

const person = fakePeople[0];
if (!person) throw new Error("the fake knows nobody");
const id = person.accountIdHex;
const signerAccount: AccountItem = {
  ...fakeAccount(id, person.npub, "Ava Lind"),
  localSigning: false,
  externalSigning: true,
};
const approval = { url: "https://signer.example/check?token=t", host: "signer.example", requestId: "r1" };

let backend: FakeBackend;

function show(account = signerAccount) {
  render(
    <StrictMode>
      <BackendProvider backend={backend}>
        <RemoteSignerSection account={account} />
      </BackendProvider>
    </StrictMode>,
  );
}

const press = async (testId: string) => fireEvent.click(await screen.findByTestId(testId));
const rows = () =>
  screen
    .queryAllByTestId(/^signer-(retry|openApproval|finishApproval|review|pairAgain|disconnect)$/)
    .map((row) => row.dataset.testid);

beforeEach(() => {
  backend = createFakeBackend();
  backend.setAccounts([signerAccount]);
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("what is offered", () => {
  const offered = (health: RemoteSignerHealth, opened = false, page = approval) =>
    signerActions(fakeRemoteSignerStatus(health, page), opened);

  it("fits the signer's state, as White Noise offers it", () => {
    expect(offered("paired")).toEqual(["disconnect"]);
    expect(offered("connecting")).toEqual(["disconnect"]);
    expect(offered("reconnecting")).toEqual(["disconnect"]);
    expect(offered("approvalNeeded")).toEqual(["openApproval", "disconnect"]);
    expect(offered("approvalNeeded", true)).toEqual(["openApproval", "finishApproval", "disconnect"]);
    expect(offered("approvalNeeded", false, { ...approval, url: "http://signer.example", host: null } as never)).toEqual([
      "retry",
      "disconnect",
    ]);
    expect(offered("permissionReview")).toEqual(["review", "disconnect"]);
    for (const health of ["unreachable", "declined", "disconnected"] as const) {
      expect(offered(health)).toEqual(["retry", "pairAgain", "disconnect"]);
    }
    expect(offered("pairingEnded")).toEqual(["pairAgain"]);
  });

  it("says how the signer is, naming the page of a check", () => {
    const text = (health: RemoteSignerHealth, page: typeof approval | null = null) =>
      signerStatusText(t, fakeRemoteSignerStatus(health, page as never));
    expect(text("paired")).toBe("Connected");
    expect(text("connecting")).toBe("Connecting…");
    expect(text("reconnecting")).toBe("Reconnecting…");
    expect(text("approvalNeeded", approval)).toBe("Your signer needs an extra check at signer.example.");
    expect(text("approvalNeeded")).toBe("Your signer asked for a check peoples.chat can’t open. Retry to ask again.");
    expect(text("permissionReview")).toBe("peoples.chat needs updated permissions. Review them to keep signing.");
    expect(text("unreachable")).toBe("Signer offline. Reading still works; sending waits until it’s back.");
    expect(text("declined")).toBe("Your signer declined the last request.");
    expect(text("disconnected")).toBe("Signer disconnected. Reading still works; sending waits until it’s back.");
    expect(text("pairingEnded")).toBe("Pairing ended. Pair again to keep signing.");
  });
});

describe("the section", () => {
  it("says who holds the key", async () => {
    backend.setRemoteSignerStatus(id, fakeRemoteSignerStatus("paired"));
    show();
    const info = await screen.findByTestId("signer-info");
    expect(info.textContent).toContain("Signed in with a remote signer");
    expect(info.textContent).toContain("Your signer holds your key. peoples.chat asks it to approve each action.");
    expect(within(info).getByTestId("signer-status").textContent).toBe("Connected");
    expect(info.className).not.toContain("failed");
    expect(screen.queryByText("Private Key")).toBeNull();
    expect(screen.queryByTestId("key-export")).toBeNull();
    expect(rows()).toEqual(["signer-disconnect"]);
  });

  it("is on its own page (Advanced's Signer app, U13): the key's page shows the public key, and nothing to export", async () => {
    const renderKeys = (account: AccountItem) =>
      render(
        <BackendProvider backend={backend}>
          <Keys account={account} />
        </BackendProvider>,
      );
    renderKeys(signerAccount);
    expect(screen.getByTestId("public-key")).toBeTruthy();
    expect(screen.getByTestId("cannot-export")).toBeTruthy();
    expect(screen.queryByTestId("signer-status-loading")).toBeNull();
    cleanup();
    renderKeys({ ...signerAccount, localSigning: true, externalSigning: false });
    expect(screen.getByTestId("key-export")).toBeTruthy();
    expect(backend.calls("remoteSignerStatus")).toEqual([]);
  });

  it("shows that the status is read, and when it could not be", async () => {
    const gate = backend.hold("remoteSignerStatus");
    backend.fail("remoteSignerStatus", { code: "UnknownAccount", accountRef: id }, 2);
    show();
    expect(screen.getByTestId("signer-status-loading").textContent).toContain("Reading the signer’s status…");
    gate.release();
    expect((await screen.findByTestId("signer-status-failed")).textContent).toContain(
      "Couldn’t read the signer’s status.",
    );
    await press("signer-status-retry");
    await screen.findByTestId("signer-info");
  });

  it("reads the status again while it is shown", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    try {
      backend.setRemoteSignerStatus(id, fakeRemoteSignerStatus("paired"));
      show();
      await screen.findByTestId("signer-info");
      backend.setRemoteSignerStatus(id, fakeRemoteSignerStatus("unreachable"));
      vi.advanceTimersByTime(2_000);
      await waitFor(() => expect(screen.getByTestId("signer-status").textContent).toContain("Signer offline"));
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("the way back", () => {
  it("retries the connection", async () => {
    backend.setRemoteSignerStatus(id, fakeRemoteSignerStatus("unreachable"));
    show();
    await screen.findByTestId("signer-info");
    expect(rows()).toEqual(["signer-retry", "signer-pairAgain", "signer-disconnect"]);
    expect(screen.getByTestId("signer-retry").textContent).toContain("Retry connection");
    await press("signer-retry");
    await waitFor(() => expect(screen.getByTestId("signer-status").textContent).toBe("Connected"));
    expect(backend.calls("reconnectRemoteSigner")).toEqual([[signerAccount.label]]);
  });

  it("disconnects after asking, and keeps the account", async () => {
    backend.setRemoteSignerStatus(id, fakeRemoteSignerStatus("paired"));
    show();
    await press("signer-disconnect");
    const question = await screen.findByTestId("signer-disconnect-question");
    expect(question.textContent).toContain("Disconnect the signer?");
    expect(question.textContent).toContain(
      "This profile stays on this device. Sending and other signed actions stop until you pair again.",
    );
    fireEvent.click(within(question).getByTestId("confirm"));
    await waitFor(() => expect(screen.getByTestId("signer-status").textContent).toBe(
      "Pairing ended. Pair again to keep signing.",
    ));
    expect(backend.calls("disconnectRemoteSigner")).toEqual([[signerAccount.label]]);
    expect(screen.getByTestId("signer-info").className).toContain("signer-callout-failed");
    expect(rows()).toEqual(["signer-pairAgain"]);
  });

  it("reviews the permissions again and approves exactly them", async () => {
    backend.setRemoteSignerStatus(id, fakeRemoteSignerStatus("permissionReview"));
    show();
    await press("signer-review");
    const dialog = await screen.findByTestId("signer-review-dialog");
    expect(within(dialog).getByText("Messages and groups")).toBeTruthy();
    fireEvent.click(within(dialog).getByTestId("signer-review-approve"));
    await waitFor(() => expect(screen.getByTestId("signer-status").textContent).toBe("Connected"));
    expect(backend.calls("approveRemoteSignerPermissions")).toEqual([[signerAccount.label, fakeNip46Permissions]]);
  });

  it("opens the page of a check, and only then offers I've finished", async () => {
    const opened: string[] = [];
    vi.spyOn(window, "open").mockImplementation(() => {
      const page = { opener: {}, location: { href: "" } };
      queueMicrotask(() => opened.push(page.location.href));
      return page as unknown as Window;
    });
    backend.setRemoteSignerStatus(id, fakeRemoteSignerStatus("approvalNeeded", approval));
    show();
    expect((await screen.findByTestId("signer-status")).textContent).toBe(
      "Your signer needs an extra check at signer.example.",
    );
    expect(rows()).toEqual(["signer-openApproval", "signer-disconnect"]);
    await press("signer-openApproval");
    await waitFor(() => expect(rows()).toEqual(["signer-openApproval", "signer-finishApproval", "signer-disconnect"]));
    expect(opened).toEqual([approval.url]);
    await press("signer-finishApproval");
    await waitFor(() => expect(screen.getByTestId("signer-status").textContent).toBe("Connecting…"));
    expect(backend.calls("completeRemoteSignerApproval")).toEqual([[signerAccount.label, "r1"]]);
  });

  it("pairs again with the account's own signer", async () => {
    backend.setRemoteSignerUser(id);
    backend.setRemoteSignerStatus(id, fakeRemoteSignerStatus("disconnected"));
    show();
    await press("signer-pairAgain");
    const sheet = await screen.findByTestId("signer-pair-sheet");
    fireEvent.click(within(sheet).getByTestId("signer-method-link"));
    fireEvent.change(within(sheet).getByTestId("signer-link"), { target: { value: "bunker://key?secret=s" } });
    fireEvent.click(within(sheet).getByTestId("signer-continue"));
    fireEvent.click(await within(sheet).findByTestId("signer-approve"));
    await waitFor(() => expect(screen.queryByTestId("signer-pair-sheet")).toBeNull());
    expect(backend.calls("pairRemoteSignerAgain").at(-1)?.[1]).toBe(signerAccount.label);
    await waitFor(() => expect(screen.getByTestId("signer-status").textContent).toBe("Connected"));
  });

  it("refuses a signer for another account when pairing again", async () => {
    backend.setRemoteSignerUser("cd".repeat(32));
    backend.setRemoteSignerStatus(id, fakeRemoteSignerStatus("pairingEnded"));
    show();
    await press("signer-pairAgain");
    const sheet = await screen.findByTestId("signer-pair-sheet");
    fireEvent.click(within(sheet).getByTestId("signer-method-link"));
    fireEvent.change(within(sheet).getByTestId("signer-link"), { target: { value: "bunker://key?secret=s" } });
    fireEvent.click(within(sheet).getByTestId("signer-continue"));
    fireEvent.click(await within(sheet).findByTestId("signer-approve"));
    expect((await within(sheet).findByTestId("signer-error")).textContent).toBe(
      "The signer answered for a different profile. Nothing was saved.",
    );
    expect(backend.calls("pairRemoteSignerAgain")).toEqual([]);
  });
});
