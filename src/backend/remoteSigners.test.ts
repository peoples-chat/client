// SPDX-License-Identifier: AGPL-3.0-only
// The remote-signer (NIP-46) area of the fake, which answers as core/crates/domain/src/api/nip46.rs does.
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { afterEach, describe, expect, expectTypeOf, it, vi } from "vitest";
import type { Nip46Error, Nip46Status, PairingView, RemoteSignerAccountStatus, RemoteSignerHealth } from "./backend";
import { unwrap } from "./call";
import { createFakeBackend, fakeNip46Permissions, fakePeople, fakeRemoteSignerStatus } from "./fake";
import { createTauriBackend } from "./tauri";
import { userFacingError } from "../i18n/userFacingError";

const [ava] = fakePeople;
if (!ava) throw new Error("the fake knows too few people");
const signerUser = "ab".repeat(32);

afterEach(() => clearMocks());

function backend() {
  const fake = createFakeBackend();
  fake.setRemoteSignerUser(signerUser);
  return fake;
}

async function refusal(answer: Promise<{ status: "ok" } | { status: "error"; error: { code: string } }>) {
  const result = await answer;
  if (result.status !== "error") throw new Error("it did not fail");
  return result.error;
}

const refused = (reason: Nip46Error) => ({ code: "Nip46", reason });

/** A pairing whose signer was verified. */
async function connected(fake = backend(), link = "bunker://key?relay=wss://relay.example&secret=s") {
  const { commands } = fake;
  const { pairingId, permissions } = await unwrap(
    commands.startRemoteSignerPairing({ type: "bunkerLink", link }),
  );
  await unwrap(commands.approveRemoteSignerPairing(pairingId, permissions));
  await unwrap(commands.connectRemoteSignerPairing(pairingId));
  return { fake, commands, pairingId };
}

describe("remote signer pairings", () => {
  it("start offline with MDK's grants, and take only those back", async () => {
    const { commands } = backend();
    expect(await refusal(commands.startRemoteSignerPairing({ type: "bunkerLink", link: "nsec1abc" }))).toEqual(
      refused("invalid"),
    );
    const pairing = await unwrap(commands.startRemoteSignerPairing({ type: "connectionCode" }));
    expect(pairing.permissions).toEqual(fakeNip46Permissions);
    expect(pairing.permissions.grants).toHaveLength(15);
    expect(await unwrap(commands.remoteSignerPairingStatus(pairing.pairingId))).toEqual({
      state: "permissionApproval",
      lastError: "permissionApprovalRequired",
      approval: null,
      generation: "0",
    } satisfies Nip46Status);

    // Nothing is offered or connected before the reviewed grants are approved.
    expect(await refusal(commands.remoteSignerPairingOffer(pairing.pairingId))).toEqual(
      refused("permissionApprovalRequired"),
    );
    expect(await refusal(commands.connectRemoteSignerPairing(pairing.pairingId))).toEqual(
      refused("permissionApprovalRequired"),
    );
    const fewer = { ...pairing.permissions, grants: pairing.permissions.grants.slice(1) };
    expect(await refusal(commands.approveRemoteSignerPairing(pairing.pairingId, fewer))).toEqual(
      refused("permissionApprovalRequired"),
    );
    await unwrap(commands.approveRemoteSignerPairing(pairing.pairingId, pairing.permissions));

    const offer = await unwrap(commands.remoteSignerPairingOffer(pairing.pairingId));
    expect(offer).toMatch(/^nostrconnect:\/\//);
    expect(offer).toContain("name=peoples.chat");
    expect((await unwrap(commands.remoteSignerPairingStatus(pairing.pairingId))).state).toBe("listening");
    expect(await unwrap(commands.connectRemoteSignerPairing(pairing.pairingId))).toBe(signerUser);
    expect((await unwrap(commands.remoteSignerPairingStatus(pairing.pairingId))).state).toBe("ready");
  });

  it("offer a connection code for that method only", async () => {
    const { commands } = backend();
    const { pairingId, permissions } = await unwrap(
      commands.startRemoteSignerPairing({ type: "bunkerLink", link: "bunker://key" }),
    );
    await unwrap(commands.approveRemoteSignerPairing(pairingId, permissions));
    expect(await refusal(commands.remoteSignerPairingOffer(pairingId))).toEqual(refused("invalid"));
  });

  it("show the signer's browser check until the user is back", async () => {
    const fake = backend();
    const { commands } = fake;
    const { pairingId, permissions } = await unwrap(
      commands.startRemoteSignerPairing({ type: "bunkerLink", link: "bunker://key" }),
    );
    await unwrap(commands.approveRemoteSignerPairing(pairingId, permissions));
    fake.askRemoteSignerApproval("https://signer.example/approve");
    const asked = await unwrap(commands.remoteSignerPairingStatus(pairingId));
    expect(asked.state).toBe("approval");
    expect(asked.approval).toEqual({
      url: "https://signer.example/approve",
      host: "signer.example",
      requestId: `request-${pairingId}`,
    });
    // A stale request changes nothing.
    expect((await unwrap(commands.completeRemoteSignerPairingApproval(pairingId, "old"))).approval).not.toBeNull();
    const back = await unwrap(commands.completeRemoteSignerPairingApproval(pairingId, `request-${pairingId}`));
    expect(back.approval).toBeNull();

    // A page that is not https is never to be opened.
    fake.askRemoteSignerApproval("http://signer.example/approve");
    const plain = await unwrap(commands.remoteSignerPairingStatus(pairingId));
    expect(plain.approval?.host).toBeNull();
  });

  it("end when cancelled", async () => {
    const { commands, pairingId } = await connected();
    await unwrap(commands.cancelRemoteSignerPairing(pairingId));
    expect(await refusal(commands.remoteSignerPairingStatus(pairingId))).toEqual(refused("cancelled"));
    expect(await refusal(commands.signInWithRemoteSigner(pairingId))).toEqual(refused("cancelled"));
    // Ended already.
    await unwrap(commands.cancelRemoteSignerPairing(pairingId));
  });

  it("in the flow a screen follows end when the screen lets it go", async () => {
    const fake = backend();
    const views: PairingView[] = [];
    const channel = fake.channel<PairingView>((message) => {
      if (message.type !== "update") return;
      views.push(message.data);
      void fake.commands.ackSubscription(message.subId);
    });
    const opened = await unwrap(fake.commands.openRemoteSignerFlow(null, null, channel));
    expect(opened.snapshot.step).toEqual({ kind: "choose" });
    await fake.commands.sendRemoteSignerFlow({ type: "choose", method: "connectionCode" });
    await vi.waitFor(() => expect(views.at(-1)?.step.kind).toBe("review"));
    expect(fake.calls("cancelRemoteSignerPairing")).toEqual([]);
    await unwrap(fake.commands.closeSubscription(opened.subId));
    expect(fake.calls("cancelRemoteSignerPairing")).toEqual([[1]]);
  });

  it("sign in once the signer is verified, and the account keeps its signer", async () => {
    const fake = backend();
    const { commands } = fake;
    const { pairingId, permissions } = await unwrap(
      commands.startRemoteSignerPairing({ type: "bunkerLink", link: "bunker://key" }),
    );
    await unwrap(commands.approveRemoteSignerPairing(pairingId, permissions));
    expect(await refusal(commands.signInWithRemoteSigner(pairingId))).toEqual(refused("unavailable"));
    await unwrap(commands.connectRemoteSignerPairing(pairingId));
    const events: unknown[] = [];
    await fake.listen("accountScopeChanged", (change) => events.push(change.scope?.accountIdHex));

    const { account, scope } = await unwrap(commands.signInWithRemoteSigner(pairingId));
    expect(account).toMatchObject({ accountIdHex: signerUser, externalSigning: true, localSigning: false });
    expect(scope?.accountIdHex).toBe(signerUser);
    expect(events).toEqual([signerUser]);
    expect(await refusal(commands.remoteSignerPairingStatus(pairingId))).toEqual(refused("cancelled"));
    expect(await unwrap(commands.remoteSignerStatus(signerUser))).toEqual(fakeRemoteSignerStatus("paired"));
  });
});

describe("an account's remote signer", () => {
  async function signedIn() {
    const { fake, commands, pairingId } = await connected();
    await unwrap(commands.signInWithRemoteSigner(pairingId));
    return { fake, commands };
  }

  it("is none for an account with a key of its own", async () => {
    const { commands } = backend();
    expect(await unwrap(commands.remoteSignerStatus(ava.accountIdHex))).toBeNull();
    expect(await refusal(commands.reconnectRemoteSigner(ava.accountIdHex))).toEqual(refused("unavailable"));
    expect(await refusal(commands.remoteSignerStatus("nobody"))).toEqual({
      code: "UnknownAccount",
      accountRef: "nobody",
    });
  });

  it("reconnects, and has its changed grants reviewed and approved", async () => {
    const { fake, commands } = await signedIn();
    fake.setRemoteSignerStatus(signerUser, fakeRemoteSignerStatus("unreachable"));
    const unreachable = await unwrap(commands.remoteSignerStatus(signerUser));
    expect(unreachable).toMatchObject({ health: "unreachable", needsAttention: true, canDisconnect: true });
    expect((await unwrap(commands.reconnectRemoteSigner(signerUser))).health).toBe("paired");

    fake.setRemoteSignerStatus(signerUser, fakeRemoteSignerStatus("permissionReview"));
    const { permissions: reviewed, groups } = await unwrap(commands.reviewRemoteSignerPermissions(signerUser));
    expect(reviewed).toEqual(fakeNip46Permissions);
    expect(groups.map(({ group }) => group)).toEqual(["messages", "profile", "access", "backup"]);
    expect(
      await refusal(commands.approveRemoteSignerPermissions(signerUser, { version: 2, grants: reviewed.grants })),
    ).toEqual(refused("permissionApprovalRequired"));
    expect((await unwrap(commands.approveRemoteSignerPermissions(signerUser, reviewed))).health).toBe("paired");
  });

  it("asks for a browser check until the user is back", async () => {
    const { fake, commands } = await signedIn();
    const approval = { url: "https://signer.example/a", host: "signer.example", requestId: "r1" };
    fake.setRemoteSignerStatus(signerUser, fakeRemoteSignerStatus("approvalNeeded", approval));
    expect((await unwrap(commands.remoteSignerStatus(signerUser)))?.approval).toEqual(approval);
    expect((await unwrap(commands.completeRemoteSignerApproval(signerUser, "stale"))).health).toBe("approvalNeeded");
    expect((await unwrap(commands.completeRemoteSignerApproval(signerUser, "r1"))).health).toBe("connecting");
  });

  it("is disconnected or removed, and the account stays", async () => {
    const { commands } = await signedIn();
    const ended = await unwrap(commands.disconnectRemoteSigner(signerUser));
    expect(ended).toMatchObject({ health: "pairingEnded", needsAttention: true, canDisconnect: false });
    expect((await unwrap(commands.remoteSignerStatus(signerUser)))?.health).toBe("pairingEnded");
    expect(await refusal(commands.reviewRemoteSignerPermissions(signerUser))).toEqual(refused("unavailable"));
    expect((await unwrap(commands.listAccounts())).accounts.some((a) => a.accountIdHex === signerUser)).toBe(true);
    await unwrap(commands.removeRemoteSigner(signerUser));
    expect((await unwrap(commands.remoteSignerStatus(signerUser)))?.health).toBe("pairingEnded");
  });

  it("is paired again with its own signer only", async () => {
    const { fake, commands } = await signedIn();
    await unwrap(commands.disconnectRemoteSigner(signerUser));
    fake.setRemoteSignerUser(ava.accountIdHex);
    const wrong = await connected(fake);
    expect(await refusal(commands.pairRemoteSignerAgain(wrong.pairingId, signerUser))).toEqual(refused("mismatch"));
    expect((await unwrap(commands.remoteSignerPairingStatus(wrong.pairingId))).state).toBe("ready");

    fake.setRemoteSignerUser(signerUser);
    const right = await connected(fake);
    await unwrap(commands.pairRemoteSignerAgain(right.pairingId, signerUser));
    expect((await unwrap(commands.remoteSignerStatus(signerUser)))?.health).toBe("paired");
    expect(await refusal(commands.pairRemoteSignerAgain(right.pairingId, ava.accountIdHex))).toEqual(
      refused("unavailable"),
    );
  });

  it("says why it failed in the user's words", () => {
    expect(userFacingError({ code: "Nip46", reason: "rejected" })).toBeTruthy();
    expect(userFacingError({ code: "Nip46", reason: "permissionApprovalRequired" })).toBeTruthy();
  });
});

describe("the remote-signer commands", () => {
  it("send what Rust expects", async () => {
    const calls: unknown[] = [];
    mockIPC((command, args) => {
      calls.push([command, args]);
      return null;
    });
    const { commands } = createTauriBackend();
    const permissions = fakeNip46Permissions;
    await commands.startRemoteSignerPairing({ type: "bunkerLink", link: "bunker://k" });
    await commands.approveRemoteSignerPairing(1, permissions);
    await commands.remoteSignerPairingOffer(1);
    await commands.connectRemoteSignerPairing(1);
    await commands.remoteSignerPairingStatus(1);
    await commands.completeRemoteSignerPairingApproval(1, "r");
    await commands.cancelRemoteSignerPairing(1);
    await commands.signInWithRemoteSigner(1);
    await commands.pairRemoteSignerAgain(1, "a");
    await commands.remoteSignerStatus("a");
    await commands.reconnectRemoteSigner("a");
    await commands.reviewRemoteSignerPermissions("a");
    await commands.approveRemoteSignerPermissions("a", permissions);
    await commands.completeRemoteSignerApproval("a", "r");
    await commands.disconnectRemoteSigner("a");
    await commands.removeRemoteSigner("a");
    await commands.openRemoteSignerFlow("a", null, "__CHANNEL__:1");
    await commands.sendRemoteSignerFlow({ type: "submitLink", link: "bunker://k" });
    const pairing = { pairingId: 1 };
    const account = { accountRef: "a" };
    expect(calls).toEqual([
      ["start_remote_signer_pairing", { method: { type: "bunkerLink", link: "bunker://k" } }],
      ["approve_remote_signer_pairing", { ...pairing, permissions }],
      ["remote_signer_pairing_offer", pairing],
      ["connect_remote_signer_pairing", pairing],
      ["remote_signer_pairing_status", pairing],
      ["complete_remote_signer_pairing_approval", { ...pairing, requestId: "r" }],
      ["cancel_remote_signer_pairing", pairing],
      ["sign_in_with_remote_signer", pairing],
      ["pair_remote_signer_again", { ...pairing, accountRef: "a" }],
      ["remote_signer_status", account],
      ["reconnect_remote_signer", account],
      ["review_remote_signer_permissions", account],
      ["approve_remote_signer_permissions", { ...account, permissions }],
      ["complete_remote_signer_approval", { ...account, requestId: "r" }],
      ["disconnect_remote_signer", account],
      ["remove_remote_signer", account],
      ["open_remote_signer_flow", { repair: "a", link: null, channel: "__CHANNEL__:1" }],
      ["send_remote_signer_flow", { command: { type: "submitLink", link: "bunker://k" } }],
    ]);
  });

  it("are typed", () => {
    expectTypeOf<RemoteSignerAccountStatus["health"]>().toEqualTypeOf<RemoteSignerHealth>();
    expectTypeOf<Nip46Status["lastError"]>().toEqualTypeOf<Nip46Error | null>();
  });
});
