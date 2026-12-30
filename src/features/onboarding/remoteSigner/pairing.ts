// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-android/app/src/main/java/dev/ipf/whitenoise/android/ui/onboarding/remotesigner/
// RemoteSignerPairing.kt and RemoteSignerApproval.kt
// One pairing with a remote signer (NIP-46): choose how, review MDK's exact grants, pair, check the account, and hand the
// pairing to it. An attempt that was replaced or left changes nothing on the screen. docs/remote-signer.md has the commands.
import type { Commands, Nip46Permissions, RemoteSignerMethod } from "../../../backend/backend";
import { unwrap } from "../../../backend/call";
import type { MessageKey } from "../../../i18n";
import { failureFor, type RemoteSignerFailure, startsOver } from "./failure";

export type Method = RemoteSignerMethod["type"];

/** One screen of the flow. The secrets are in `waiting.offer` and the link only. */
export type Step =
  | { kind: "choose" }
  | { kind: "enterLink" }
  | { kind: "review"; permissions: Nip46Permissions }
  | { kind: "connecting" }
  /** The connection code is on screen while MDK listens for the signer. */
  | { kind: "waiting"; offer: string }
  | { kind: "approval"; url: string; host: string; requestId: string }
  | { kind: "signingIn" }
  | { kind: "done" }
  | { kind: "failed"; failure: RemoteSignerFailure };

export interface PairingState {
  step: Step;
  method: Method | null;
  /** The pasted bunker link: a masked field, never kept. */
  link: string;
  /** Under the link field; editing it clears it. */
  linkError: MessageKey | null;
}

type PairingCommands = Pick<
  Commands,
  | "classifyKeyInput"
  | "startRemoteSignerPairing"
  | "approveRemoteSignerPairing"
  | "remoteSignerPairingOffer"
  | "connectRemoteSignerPairing"
  | "remoteSignerPairingStatus"
  | "completeRemoteSignerPairingApproval"
  | "cancelRemoteSignerPairing"
>;

export interface PairingOptions {
  commands: PairingCommands;
  /** Signs in with the connected pairing, or gives it to the account that pairs again. */
  finish: (pairingId: number, accountIdHex: string) => Promise<void>;
  /** Pairs this account again: a signer for another account is refused. */
  expectedAccountHex?: string;
  /** How often the status is read for a browser check while `connect` runs. */
  pollMs?: number;
  sleep?: (milliseconds: number) => Promise<void>;
}

/** As White Noise's APPROVAL_POLL_MS. */
export const approvalPollMs = 500;

const initial: PairingState = { step: { kind: "choose" }, method: null, link: "", linkError: null };

export function createPairing({
  commands,
  finish,
  expectedAccountHex,
  pollMs = approvalPollMs,
  sleep = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds)),
}: PairingOptions) {
  let state = initial;
  const listeners = new Set<() => void>();
  let pairingId: number | null = null;
  let permissions: Nip46Permissions | null = null;
  let attempt = 0;
  /** Where a cleared or finished browser check returns to. */
  let resume: Step = { kind: "connecting" };
  let acknowledged: string | null = null;
  let lastOpen: RemoteSignerMethod | null = null;
  let disposed = false;

  const set = (patch: Partial<PairingState>) => {
    if (disposed) return;
    state = { ...state, ...patch };
    for (const listener of [...listeners]) listener();
  };
  const busy = () => state.step.kind === "signingIn";
  const cancel = (id: number) => void commands.cancelRemoteSignerPairing(id).catch(() => {});

  /** Ends the pairing under way, and every attempt on it. */
  function discard() {
    attempt += 1;
    const id = pairingId;
    pairingId = null;
    if (id !== null) cancel(id);
  }

  async function open(method: RemoteSignerMethod) {
    discard();
    lastOpen = method;
    const token = attempt;
    set({ step: { kind: "connecting" } });
    const started = await unwrap(commands.startRemoteSignerPairing(method)).catch(() => null);
    if (token !== attempt || disposed) {
      if (started) cancel(started.pairingId);
      return;
    }
    if (started) {
      pairingId = started.pairingId;
      permissions = started.permissions;
      set({ step: { kind: "review", permissions: started.permissions } });
    } else if (method.type === "bunkerLink") {
      set({ linkError: "remoteSigner.error-invalid-link", step: { kind: "enterLink" } });
    } else {
      set({ step: { kind: "failed", failure: "unreachable" } });
    }
  }

  function launchAttempt(block: (id: number, token: number) => Promise<void>) {
    const id = pairingId;
    if (id === null) return;
    attempt += 1;
    const token = attempt;
    block(id, token).catch((error: unknown) => {
      if (token !== attempt) return;
      const failure = failureFor(error);
      if (failure === null) {
        // Cancelled: the flow steps back.
        discard();
        set({ step: { kind: "choose" } });
      } else if (failure === "permissionsChanged" && permissions && pairingId !== null) {
        set({ step: { kind: "review", permissions } });
      } else {
        set({ step: { kind: "failed", failure } });
      }
    });
  }

  /** Reads the status while `isCurrent`, for a browser check. */
  async function watch(id: number, isCurrent: () => boolean) {
    while (isCurrent()) {
      const status = await unwrap(commands.remoteSignerPairingStatus(id)).catch(() => null);
      if (!isCurrent()) return;
      const approval = status?.state === "approval" ? status.approval : null;
      if (approval && !approval.host) {
        // A page that is not https is never opened.
        set({ step: { kind: "failed", failure: "unsupported" } });
        discard();
        return;
      }
      if (approval?.host) {
        const { step } = state;
        const shown = step.kind === "approval" && step.requestId === approval.requestId && step.url === approval.url;
        if (approval.requestId !== acknowledged && !shown) {
          set({ step: { kind: "approval", url: approval.url, host: approval.host, requestId: approval.requestId } });
        }
      } else if (status && state.step.kind === "approval") {
        set({ step: resume });
      }
      await sleep(pollMs);
    }
  }

  /** Pairs, checks the account, then hands the pairing over. A replaced attempt stops at its next check. */
  async function pair(id: number, token: number) {
    if (state.method === "connectionCode") {
      set({ step: { kind: "connecting" } });
      resume = { kind: "waiting", offer: await unwrap(commands.remoteSignerPairingOffer(id)) };
    } else {
      resume = { kind: "connecting" };
    }
    if (token === attempt) set({ step: resume });
    let connecting = true;
    void watch(id, () => connecting && !disposed && token === attempt && state.step.kind !== "failed");
    let accountIdHex: string;
    try {
      accountIdHex = await unwrap(commands.connectRemoteSignerPairing(id));
    } finally {
      connecting = false;
    }
    if (token !== attempt) return;
    if (expectedAccountHex && accountIdHex.toLowerCase() !== expectedAccountHex.toLowerCase()) {
      set({ step: { kind: "failed", failure: "wrongAccount" } });
      return;
    }
    // From here the account may own the pairing: it is never cancelled by the flow.
    set({ step: { kind: "signingIn" } });
    pairingId = null;
    try {
      await finish(id, accountIdHex);
    } catch (error) {
      // Nobody took it: it ends here.
      cancel(id);
      throw error;
    }
    lastOpen = null;
    set({ link: "", step: { kind: "done" } });
  }

  function back(): boolean {
    const current = state.step.kind;
    const handled = busy() || (current !== "choose" && current !== "done");
    if (!busy() && handled) {
      if (current === "enterLink") set({ link: "" });
      else discard();
      const linkPath = state.method === "bunkerLink" && current !== "enterLink";
      set({ step: { kind: linkPath ? "enterLink" : "choose" } });
    }
    return handled;
  }

  /** The core says whether the link is one (`classifyKeyInput`). A link that was edited meanwhile is not this one. */
  async function submitLink() {
    if (state.step.kind !== "enterLink") return;
    const value = state.link.trim();
    const input = await commands.classifyKeyInput(value, "field").catch(() => null);
    if (state.step.kind !== "enterLink" || state.link.trim() !== value) return;
    if (input?.type === "bunkerLink") void open({ type: "bunkerLink", link: value });
    else set({ linkError: "remoteSigner.error-not-bunker-link" });
  }

  return {
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    state: () => state,
    /** A connection code starts at once; a bunker link waits for its link unless `prefill`, from the key field, is one. */
    choose(method: Method, prefill?: string) {
      if (busy()) return;
      set({ method, linkError: null });
      if (method === "connectionCode") {
        void open({ type: "connectionCode" });
        return;
      }
      if (prefill === undefined) {
        set({ step: { kind: "enterLink" } });
        return;
      }
      // The key field sends only what the core called a bunker link, and the core reads it again when the pairing starts.
      const link = prefill.trim();
      set({ link });
      void open({ type: "bunkerLink", link });
    },
    setLink(link: string) {
      set({ link, linkError: null });
    },
    submitLink: () => void submitLink(),
    /** Approves exactly the reviewed grants, then pairs. */
    approve() {
      const { step } = state;
      if (step.kind !== "review") return;
      launchAttempt(async (id, token) => {
        await unwrap(commands.approveRemoteSignerPairing(id, step.permissions));
        await pair(id, token);
      });
    },
    /** Tries again on the same pairing, or starts over where it cannot work. */
    retry() {
      const { step } = state;
      if (step.kind !== "failed") return;
      if (startsOver(step.failure)) back();
      // A bunker link's secret is spent once it connected: the signer has to give a new one.
      else if (pairingId === null && lastOpen?.type === "bunkerLink") set({ link: "", step: { kind: "enterLink" } });
      else if (pairingId === null && lastOpen) void open(lastOpen);
      else if (pairingId === null) back();
      else launchAttempt(pair);
    },
    /** The user is back from the signer's page; the signer's own answer still completes the request. */
    approvalFinished() {
      const { step } = state;
      if (step.kind !== "approval") return;
      acknowledged = step.requestId;
      if (pairingId !== null) {
        void commands.completeRemoteSignerPairingApproval(pairingId, step.requestId).catch(() => {});
      }
      set({ step: resume });
    },
    /** One screen back, ending a pairing under way. `false`: the flow closes. */
    back,
    /** The flow is gone. A sign-in under way finishes on its own. */
    dispose() {
      lastOpen = null;
      if (!busy()) discard();
      state = { ...state, link: "" };
      disposed = true;
      listeners.clear();
    },
  };
}

export type Pairing = ReturnType<typeof createPairing>;
