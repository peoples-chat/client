// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise (shape): whitenoise-android/app/src/test/java/dev/ipf/whitenoise/android/ui/onboarding/
// remotesigner/FakeRemoteSignerSession.kt. What it refuses, and when, is what core/crates/domain/src/identity/nip46/ refuses.
import type {
  AccountItem,
  CommandError,
  Nip46Error,
  Nip46Permissions,
  RemoteSignerMethod,
  RuntimeError,
} from "../../backend";
import { fakeAccount } from "../accounts";
import { type FakeArea, type FakeContext, fail, ok } from "../context";
import { npub } from "../fixtures";
import { createFakePairing, fakeReview } from "../pairing";
import { type FakePairing, fakeNip46Permissions, fakeRemoteSignerStatus } from "../remoteSigners";

const OFFER_RELAYS = ["wss://relay.nsec.app", "wss://nos.lol"];

const sameGrants = (permissions: Nip46Permissions) =>
  permissions.version === fakeNip46Permissions.version &&
  permissions.grants.length === fakeNip46Permissions.grants.length &&
  permissions.grants.every((grant, index) => grant === fakeNip46Permissions.grants[index]);

export const nip46 = (({ accounts, remoteSigners: state, runtime, subscriptions, commands }: FakeContext) => {
  type Failed = { status: "error"; error: CommandError | RuntimeError };
  const whileOpen = <Answer>(answer: () => Answer): Answer | Failed => {
    const { phase } = runtime.state();
    if (phase === "failed" || phase === "closed") return { status: "error", error: { code: "runtimeUnavailable" } };
    return answer();
  };
  const refused = (reason: Nip46Error) => fail({ code: "Nip46", reason });
  const unknown = (accountRef: string) => fail({ code: "UnknownAccount", accountRef });

  /** A pairing that is not known any more ended, as MDK says of a cancelled session. */
  const withPairing = <Answer>(pairingId: number, answer: (pairing: FakePairing) => Answer) => {
    const pairing = state.pairings.get(pairingId);
    return pairing ? answer(pairing) : refused("cancelled");
  };

  /** An account that signs with a remote signer; there is no other external signer. */
  const withSigner = <Answer>(accountRef: string, answer: (account: AccountItem) => Answer) =>
    whileOpen(() => {
      const account = accounts.find(accountRef);
      if (!account) return unknown(accountRef);
      return account.externalSigning ? answer(account) : refused("unavailable");
    });

  const withSession = <Answer>(accountRef: string, answer: (account: AccountItem) => Answer) =>
    withSigner(accountRef, (account) =>
      state.hasSession(account.accountIdHex) ? answer(account) : refused("unavailable"),
    );

  return {
    ...createFakePairing(subscriptions, commands).commands,
    startRemoteSignerPairing: async (method: RemoteSignerMethod) =>
      whileOpen(() => {
        if (method.type === "bunkerLink" && !/^bunker:\/\//i.test(method.link.trim())) return refused("invalid");
        const pairingId = state.nextPairing();
        state.pairings.set(pairingId, {
          method: method.type,
          approved: false,
          offered: false,
          status: {
            state: "permissionApproval",
            lastError: "permissionApprovalRequired",
            approval: null,
            generation: "0",
          },
        });
        return ok({ pairingId, permissions: fakeNip46Permissions });
      }),
    approveRemoteSignerPairing: async (pairingId: number, permissions: Nip46Permissions) =>
      withPairing(pairingId, (pairing) => {
        if (!sameGrants(permissions)) return refused("permissionApprovalRequired");
        pairing.approved = true;
        pairing.status = { ...pairing.status, state: "unavailable", lastError: null };
        return ok(null);
      }),
    remoteSignerPairingOffer: async (pairingId: number) =>
      withPairing(pairingId, (pairing) => {
        if (!pairing.approved) return refused("permissionApprovalRequired");
        if (pairing.method !== "connectionCode") return refused("invalid");
        pairing.offered = true;
        pairing.status = { ...pairing.status, state: "listening" };
        const relays = OFFER_RELAYS.map((relay) => `relay=${encodeURIComponent(relay)}`).join("&");
        const perms = encodeURIComponent(fakeNip46Permissions.grants.join(","));
        return ok(`nostrconnect://${state.user()}?${relays}&secret=fake-secret&perms=${perms}&name=peoples.chat`);
      }),
    connectRemoteSignerPairing: async (pairingId: number) =>
      withPairing(pairingId, (pairing) => {
        if (!pairing.approved) return refused("permissionApprovalRequired");
        pairing.status = { ...pairing.status, state: "ready", lastError: null, approval: null };
        return ok(state.user());
      }),
    remoteSignerPairingStatus: async (pairingId: number) => withPairing(pairingId, (pairing) => ok(pairing.status)),
    completeRemoteSignerPairingApproval: async (pairingId: number, requestId: string) =>
      withPairing(pairingId, (pairing) => {
        // A stale request is ignored.
        if (pairing.status.approval?.requestId === requestId) {
          pairing.status = { ...pairing.status, state: "connecting", approval: null };
        }
        return ok(pairing.status);
      }),
    cancelRemoteSignerPairing: async (pairingId: number) => {
      state.pairings.delete(pairingId);
      return ok(null);
    },
    signInWithRemoteSigner: async (pairingId: number) =>
      whileOpen(() =>
        withPairing(pairingId, (pairing) => {
          if (pairing.status.state !== "ready") return refused("unavailable");
          state.pairings.delete(pairingId);
          const id = state.user();
          const known = accounts.find(id);
          const signedIn = { signedOut: false, running: true, unlinked: false, externalSigning: true };
          if (known) accounts.change(id, signedIn);
          else accounts.add({ ...fakeAccount(id, npub(id), null), localSigning: false, ...signedIn });
          state.setRemoteSignerStatus(id, fakeRemoteSignerStatus("paired"));
          const account = accounts.find(id) as AccountItem;
          return ok({ account, scope: accounts.enter(id) });
        }),
      ),
    pairRemoteSignerAgain: async (pairingId: number, accountRef: string) =>
      withSigner(accountRef, (account) =>
        withPairing(pairingId, (pairing) => {
          if (pairing.status.state !== "ready") return refused("unavailable");
          if (state.user() !== account.accountIdHex) return refused("mismatch");
          state.pairings.delete(pairingId);
          state.setRemoteSignerStatus(account.accountIdHex, fakeRemoteSignerStatus("paired"));
          accounts.announce();
          return ok(null);
        }),
      ),
    remoteSignerStatus: async (accountRef: string) =>
      whileOpen(() => {
        const account = accounts.find(accountRef);
        if (!account) return unknown(accountRef);
        return ok(account.externalSigning ? state.status(account.accountIdHex) : null);
      }),
    reconnectRemoteSigner: async (accountRef: string) =>
      withSigner(accountRef, ({ accountIdHex }) => {
        if (state.hasSession(accountIdHex)) state.setRemoteSignerStatus(accountIdHex, fakeRemoteSignerStatus("paired"));
        return ok(state.status(accountIdHex));
      }),
    reviewRemoteSignerPermissions: async (accountRef: string) =>
      withSession(accountRef, () => ok(fakeReview(fakeNip46Permissions))),
    approveRemoteSignerPermissions: async (accountRef: string, permissions: Nip46Permissions) =>
      withSession(accountRef, ({ accountIdHex }) => {
        if (!sameGrants(permissions)) return refused("permissionApprovalRequired");
        state.setRemoteSignerStatus(accountIdHex, fakeRemoteSignerStatus("paired"));
        return ok(state.status(accountIdHex));
      }),
    completeRemoteSignerApproval: async (accountRef: string, requestId: string) =>
      withSigner(accountRef, ({ accountIdHex }) => {
        if (state.status(accountIdHex).approval?.requestId === requestId) {
          state.setRemoteSignerStatus(accountIdHex, fakeRemoteSignerStatus("connecting"));
        }
        return ok(state.status(accountIdHex));
      }),
    disconnectRemoteSigner: async (accountRef: string) =>
      withSigner(accountRef, ({ accountIdHex }) => {
        state.setRemoteSignerStatus(accountIdHex, null);
        return ok(state.status(accountIdHex));
      }),
    removeRemoteSigner: async (accountRef: string) =>
      withSigner(accountRef, ({ accountIdHex }) => {
        state.setRemoteSignerStatus(accountIdHex, null);
        return ok(null);
      }),
  };
}) satisfies FakeArea;
