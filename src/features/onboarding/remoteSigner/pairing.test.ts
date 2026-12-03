// SPDX-License-Identifier: AGPL-3.0-only
// After White Noise: whitenoise-android/app/src/test/java/dev/ipf/whitenoise/android/ui/onboarding/remotesigner/
// RemoteSignerPairingTest.kt and RemoteSignerPresentationTest.kt, over the fake back end.
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CommandError, Nip46Error } from "../../../backend/backend";
import { createFakeBackend, fakeNip46Permissions } from "../../../backend/fake";
import { failureFor, startsOver } from "./failure";
import { grantsByGroup } from "./grants";
import { createPairing, isBunkerLink, type Pairing, type PairingState } from "./pairing";

const signer = "ab".repeat(32);
const link = "bunker://key?relay=wss://relay.example&secret=s";
const nip46 = (reason: Nip46Error): CommandError => ({ code: "Nip46", reason });

let pairing: Pairing | null = null;
afterEach(() => pairing?.dispose());

function setUp({ expectedAccountHex, finish }: { expectedAccountHex?: string; finish?: () => Promise<void> } = {}) {
  const backend = createFakeBackend();
  backend.setRemoteSignerUser(signer);
  const finished = vi.fn(finish ?? (async () => {}));
  pairing = createPairing({
    commands: backend.commands,
    finish: finished,
    expectedAccountHex,
    pollMs: 1,
    sleep: () => new Promise((resolve) => setTimeout(resolve, 1)),
  });
  return { backend, pairing, finished };
}

const until = async (pairing: Pairing, kind: PairingState["step"]["kind"]) =>
  vi.waitFor(() => expect(pairing.state().step.kind).toBe(kind));

/** Up to the review of a bunker link. */
async function reviewing(setup = setUp()) {
  setup.pairing.choose("bunkerLink");
  setup.pairing.setLink(`  ${link}  `);
  setup.pairing.submitLink();
  await until(setup.pairing, "review");
  return setup;
}

describe("the method", () => {
  it("is chosen before anything starts, and a connection code starts at once", async () => {
    const { backend, pairing } = setUp();
    expect(pairing.state().step).toEqual({ kind: "choose" });
    pairing.choose("bunkerLink");
    expect(pairing.state().step).toEqual({ kind: "enterLink" });
    expect(backend.calls("startRemoteSignerPairing")).toEqual([]);
    expect(pairing.back()).toBe(true);
    pairing.choose("connectionCode");
    await until(pairing, "review");
    expect(backend.calls("startRemoteSignerPairing")).toEqual([[{ type: "connectionCode" }]]);
  });

  it("knows a bunker link from a key", () => {
    expect(isBunkerLink(" BUNKER://abc")).toBe(true);
    expect(isBunkerLink("nsec1abc")).toBe(false);
    expect(isBunkerLink("nostrconnect://abc")).toBe(false);
  });
});

describe("the bunker link", () => {
  it("must start with bunker://, and editing clears what was wrong", async () => {
    const { backend, pairing } = setUp();
    pairing.choose("bunkerLink");
    pairing.setLink("nostrconnect://abc");
    pairing.submitLink();
    expect(pairing.state()).toMatchObject({ step: { kind: "enterLink" }, linkError: "remoteSigner.error-not-bunker-link" });
    pairing.setLink("bunker://");
    expect(pairing.state().linkError).toBeNull();
    expect(backend.calls("startRemoteSignerPairing")).toEqual([]);
  });

  it("that MDK cannot use says so under the field", async () => {
    const { backend, pairing } = setUp();
    backend.fail("startRemoteSignerPairing", nip46("invalid"));
    pairing.choose("bunkerLink", link);
    await vi.waitFor(() => expect(pairing.state().linkError).toBe("remoteSigner.error-invalid-link"));
    expect(pairing.state().step.kind).toBe("enterLink");
  });

  it("from the key field goes straight to the review, trimmed", async () => {
    const { backend, pairing } = setUp();
    pairing.choose("bunkerLink", ` ${link} `);
    await until(pairing, "review");
    expect(backend.calls("startRemoteSignerPairing")).toEqual([[{ type: "bunkerLink", link }]]);
  });

  it("is cleared when going back from its field", () => {
    const { pairing } = setUp();
    pairing.choose("bunkerLink");
    pairing.setLink(link);
    expect(pairing.back()).toBe(true);
    expect(pairing.state()).toMatchObject({ step: { kind: "choose" }, link: "" });
    expect(pairing.back()).toBe(false);
  });
});

describe("the review", () => {
  it("shows MDK's exact grants, approves exactly them and signs in with the signer's account", async () => {
    const { backend, pairing, finished } = await reviewing();
    expect(pairing.state().step).toEqual({ kind: "review", permissions: fakeNip46Permissions });
    pairing.approve();
    await until(pairing, "done");
    expect(backend.calls("approveRemoteSignerPairing")).toEqual([[1, fakeNip46Permissions]]);
    expect(finished).toHaveBeenCalledWith(1, signer);
    expect(pairing.state().link).toBe("");
    expect(backend.calls("cancelRemoteSignerPairing")).toEqual([]);
  });

  it("going back ends the pairing and returns to the link", async () => {
    const { backend, pairing } = await reviewing();
    expect(pairing.back()).toBe(true);
    expect(pairing.state().step.kind).toBe("enterLink");
    // The field keeps what was put in it, to correct.
    expect(pairing.state().link.trim()).toBe(link);
    await vi.waitFor(() => expect(backend.calls("cancelRemoteSignerPairing")).toEqual([[1]]));
  });

  it("comes back when the grants changed", async () => {
    const { backend, pairing } = await reviewing();
    backend.fail("connectRemoteSignerPairing", nip46("permissionApprovalRequired"));
    pairing.approve();
    await vi.waitFor(() => expect(backend.calls("connectRemoteSignerPairing")).toHaveLength(1));
    await until(pairing, "review");
  });
});

describe("the connection code", () => {
  it("is shown while MDK listens, and the signer's account signs in", async () => {
    const { backend, pairing, finished } = setUp();
    const gate = backend.hold("connectRemoteSignerPairing");
    pairing.choose("connectionCode");
    await until(pairing, "review");
    pairing.approve();
    await gate.reached;
    const { step } = pairing.state();
    expect(step.kind).toBe("waiting");
    if (step.kind === "waiting") expect(step.offer).toMatch(/^nostrconnect:\/\//);
    gate.release();
    await until(pairing, "done");
    expect(finished).toHaveBeenCalledWith(1, signer);
  });

  it("that could not start fails as unreachable, and tries again", async () => {
    const { backend, pairing } = setUp();
    backend.fail("startRemoteSignerPairing", nip46("unavailable"));
    pairing.choose("connectionCode");
    await vi.waitFor(() => expect(pairing.state().step).toEqual({ kind: "failed", failure: "unreachable" }));
    pairing.retry();
    await until(pairing, "review");
    expect(backend.calls("startRemoteSignerPairing")).toHaveLength(2);
  });
});

describe("a browser check", () => {
  it("is shown with its host, acknowledged once, and not shown again", async () => {
    const { backend, pairing } = await reviewing();
    const gate = backend.hold("connectRemoteSignerPairing");
    pairing.approve();
    await gate.reached;
    backend.askRemoteSignerApproval("https://signer.example/approve?token=t");
    await until(pairing, "approval");
    expect(pairing.state().step).toEqual({
      kind: "approval",
      url: "https://signer.example/approve?token=t",
      host: "signer.example",
      requestId: "request-1",
    });
    pairing.approvalFinished();
    expect(pairing.state().step.kind).toBe("connecting");
    expect(backend.calls("completeRemoteSignerPairingApproval")).toEqual([[1, "request-1"]]);
    // The fake's status moved on; another poll does not bring the acknowledged one back.
    backend.askRemoteSignerApproval("https://signer.example/approve?token=t");
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(pairing.state().step.kind).toBe("connecting");
    gate.release();
    await until(pairing, "done");
  });

  it("on a page that is not https ends the pairing as unsupported, never opened", async () => {
    const { backend, pairing } = await reviewing();
    const gate = backend.hold("connectRemoteSignerPairing");
    pairing.approve();
    await gate.reached;
    backend.askRemoteSignerApproval("http://signer.example/approve");
    await vi.waitFor(() => expect(pairing.state().step).toEqual({ kind: "failed", failure: "unsupported" }));
    await vi.waitFor(() => expect(backend.calls("cancelRemoteSignerPairing")).toEqual([[1]]));
    gate.release();
    // Start over: back to the link.
    pairing.retry();
    expect(pairing.state().step.kind).toBe("enterLink");
  });
});

describe("a failure", () => {
  it("is tried again on the same pairing", async () => {
    const { backend, pairing } = await reviewing();
    backend.fail("connectRemoteSignerPairing", nip46("timeout"));
    pairing.approve();
    await vi.waitFor(() => expect(pairing.state().step).toEqual({ kind: "failed", failure: "timedOut" }));
    pairing.retry();
    await until(pairing, "done");
    expect(backend.calls("startRemoteSignerPairing")).toHaveLength(1);
    expect(backend.calls("connectRemoteSignerPairing")).toHaveLength(2);
  });

  it("that was a cancel steps back to the choice", async () => {
    const { backend, pairing } = await reviewing();
    backend.fail("connectRemoteSignerPairing", nip46("cancelled"));
    pairing.approve();
    await until(pairing, "choose");
  });

  it("of the sign-in asks the signer for a new link, as the old one is spent", async () => {
    const { backend, pairing } = await reviewing(
      setUp({
        finish: async () => {
          throw new Error("no");
        },
      }),
    );
    pairing.approve();
    await vi.waitFor(() => expect(pairing.state().step).toEqual({ kind: "failed", failure: "signInFailed" }));
    await vi.waitFor(() => expect(backend.calls("cancelRemoteSignerPairing")).toEqual([[1]]));
    pairing.retry();
    expect(pairing.state()).toMatchObject({ step: { kind: "enterLink" }, link: "" });
  });

  it("of a signer for another account, when pairing again, is refused and starts over", async () => {
    const { pairing, finished } = await reviewing(setUp({ expectedAccountHex: "cd".repeat(32) }));
    pairing.approve();
    await vi.waitFor(() => expect(pairing.state().step).toEqual({ kind: "failed", failure: "wrongAccount" }));
    expect(finished).not.toHaveBeenCalled();
    pairing.retry();
    expect(pairing.state().step.kind).toBe("enterLink");
  });

  it("maps MDK's reasons as White Noise does", () => {
    const of = (error: CommandError) => failureFor({ answered: error });
    expect(of(nip46("cancelled"))).toBeNull();
    expect(of(nip46("rejected"))).toBe("declined");
    expect(of(nip46("timeout"))).toBe("timedOut");
    expect(of(nip46("storage"))).toBe("notSaved");
    expect(of(nip46("mismatch"))).toBe("wrongAccount");
    for (const reason of ["unsupported", "invalid", "proxyConfig"] as const) expect(of(nip46(reason))).toBe("unsupported");
    expect(of(nip46("loggedOut"))).toBe("ended");
    expect(of(nip46("permissionApprovalRequired"))).toBe("permissionsChanged");
    for (const reason of ["unavailable", "relayPublish", "busy", "disconnected", "requestNotFound"] as const) {
      expect(of(nip46(reason))).toBe("unreachable");
    }
    expect(of({ code: "AccountUnlinked", accountRef: "a" })).toBe("unlinked");
    expect(of({ code: "ExternalSignerRejected" })).toBe("declined");
    expect(of({ code: "ExternalSignerMismatch" })).toBe("wrongAccount");
    expect(failureFor(new Error("other"))).toBe("signInFailed");
    expect(["unlinked", "wrongAccount", "unsupported", "ended"].every((it) => startsOver(it as never))).toBe(true);
    expect(["declined", "timedOut", "unreachable", "notSaved", "signInFailed"].some((it) => startsOver(it as never))).toBe(
      false,
    );
  });
});

describe("leaving", () => {
  it("ends the pairing under way", async () => {
    const { backend, pairing } = await reviewing();
    pairing.dispose();
    await vi.waitFor(() => expect(backend.calls("cancelRemoteSignerPairing")).toEqual([[1]]));
  });

  it("waits while signing in, and a sign-in under way finishes on its own", async () => {
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { backend, pairing, finished } = await reviewing(setUp({ finish: () => held }));
    pairing.approve();
    await until(pairing, "signingIn");
    expect(pairing.back()).toBe(true);
    expect(pairing.state().step.kind).toBe("signingIn");
    pairing.dispose();
    release();
    await vi.waitFor(() => expect(finished).toHaveBeenCalledOnce());
    expect(backend.calls("cancelRemoteSignerPairing")).toEqual([]);
  });
});

describe("the grants", () => {
  it("are grouped in plain words, in MDK's order, an unknown one kept under Other", () => {
    const groups = grantsByGroup([...fakeNip46Permissions.grants, "sign_event:9999"]);
    expect(groups.map(({ group }) => group.group)).toEqual(["messages", "profile", "access", "backup", "other"]);
    expect(groups.flatMap(({ grants }) => grants).filter((grant) => grant.label !== null)).toHaveLength(15);
    expect(groups[0]?.grants.map((grant) => grant.id)).toEqual([
      "sign_event:450",
      "sign_event:30443",
      "sign_event:13",
      "nip44_encrypt",
      "nip44_decrypt",
    ]);
    expect(groups.at(-1)?.grants).toEqual([{ id: "sign_event:9999", group: "other", label: null }]);
  });
});
