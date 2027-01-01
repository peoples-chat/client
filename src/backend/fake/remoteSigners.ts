// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise (shape): whitenoise-android/app/src/test/java/dev/ipf/whitenoise/android/ui/onboarding/
// remotesigner/FakeRemoteSignerSession.kt
// Remote signers (NIP-46), as core/crates/domain/src/identity/nip46/ keeps them: pairings under way, and each account's signer status.
import type {
  Nip46Approval,
  Nip46Permissions,
  Nip46Status,
  RemoteSignerAccountStatus,
  RemoteSignerHealth,
  SignerAction,
} from "../backend";
import { newKeys } from "./fixtures";

/** MDK's grants and their version, in its order. */
export const fakeNip46Permissions: Nip46Permissions = {
  version: 1,
  grants: [
    "sign_event:450",
    "sign_event:30443",
    "sign_event:13",
    "sign_event:22242",
    "sign_event:10002",
    "sign_event:10050",
    "sign_event:5",
    "sign_event:0",
    "sign_event:3",
    "sign_event:10000",
    "sign_event:24242",
    "sign_event:451",
    "sign_event:30078",
    "nip44_encrypt",
    "nip44_decrypt",
  ],
};

/** As `needs_attention`, `can_disconnect` and `actions` in core/crates/domain/src/identity/nip46/mod.rs. */
export function fakeRemoteSignerStatus(
  health: RemoteSignerHealth,
  approval: Nip46Approval | null = null,
): RemoteSignerAccountStatus {
  const canDisconnect = health !== "pairingEnded";
  const recovery: Record<RemoteSignerHealth, SignerAction[]> = {
    approvalNeeded: approval?.host ? ["openApproval", "finishApproval"] : ["retry"],
    permissionReview: ["review"],
    unreachable: ["retry", "pairAgain"],
    declined: ["retry", "pairAgain"],
    disconnected: ["retry", "pairAgain"],
    pairingEnded: ["pairAgain"],
    paired: [],
    connecting: [],
    reconnecting: [],
  };
  return {
    health,
    needsAttention: !["paired", "connecting", "reconnecting"].includes(health),
    canDisconnect,
    approval: health === "approvalNeeded" ? approval : null,
    actions: [...recovery[health], ...(canDisconnect ? (["disconnect"] as const) : [])],
    generation: "1",
  };
}

export interface FakePairing {
  method: "bunkerLink" | "connectionCode";
  approved: boolean;
  offered: boolean;
  status: Nip46Status;
}

export interface FakeRemoteSigners {
  /** The account the fake signer holds. A new one at first. */
  setRemoteSignerUser(accountIdHex: string): void;
  /** The signer asks for a check at `url` in every pairing under way, as MDK shows it while `connect` runs. */
  askRemoteSignerApproval(url: string): void;
  /** What an account's signer shows; `null` takes its session away, as a disconnect does. */
  setRemoteSignerStatus(accountIdHex: string, status: RemoteSignerAccountStatus | null): void;
}

export interface FakeRemoteSignerState extends FakeRemoteSigners {
  user(): string;
  pairings: Map<number, FakePairing>;
  nextPairing(): number;
  /** The status of an external-signing account: `pairingEnded` without a session. */
  status(accountIdHex: string): RemoteSignerAccountStatus;
  hasSession(accountIdHex: string): boolean;
}

export function createFakeRemoteSigners(): FakeRemoteSignerState {
  let user = newKeys[newKeys.length - 1] ?? "";
  let next = 0;
  const statuses = new Map<string, RemoteSignerAccountStatus>();
  const pairings = new Map<number, FakePairing>();
  return {
    user: () => user,
    pairings,
    nextPairing: () => {
      next += 1;
      return next;
    },
    status: (accountIdHex) => statuses.get(accountIdHex) ?? fakeRemoteSignerStatus("pairingEnded"),
    hasSession: (accountIdHex) => statuses.has(accountIdHex),
    setRemoteSignerUser(accountIdHex) {
      user = accountIdHex;
    },
    askRemoteSignerApproval(url) {
      let host: string | null = null;
      try {
        const page = new URL(url);
        host = page.protocol === "https:" && page.hostname ? page.hostname : null;
      } catch {
        host = null;
      }
      for (const [id, pairing] of pairings) {
        pairing.status = {
          ...pairing.status,
          state: "approval",
          approval: { url, host, requestId: `request-${id}` },
        };
      }
    },
    setRemoteSignerStatus(accountIdHex, status) {
      if (status) statuses.set(accountIdHex, status);
      else statuses.delete(accountIdHex);
    },
  };
}
