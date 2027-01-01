// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-android/app/src/main/java/dev/ipf/whitenoise/android/ui/onboarding/remotesigner/
// RemoteSignerPairing.kt, RemoteSignerApproval.kt, RemoteSignerFailure.kt and RemoteSignerPermissionReview.kt
// The fake's copy of the core's pairing flow (core/crates/domain/src/identity/nip46/flow.rs): the same steps and view,
// through the fake's own commands, so that a test holds, refuses and counts each.
import type {
  ChannelId,
  Commands,
  GrantGroup,
  GrantGroupView,
  GrantKind,
  Nip46Permissions,
  Nip46Review,
  OpenResult,
  PairedAccount,
  PairingAnswer,
  PairingCommand,
  PairingFailure,
  PairingMethod,
  PairingStep,
  PairingView,
  RemoteSignerMethod,
} from "../backend";
import { commandErrorOf } from "../backend";
import { unwrap } from "../call";
import type { FakeSubscriptions } from "./subscriptions";

/** As `APPROVAL_POLL`. */
const approvalPollMs = 500;

const known: Record<string, [GrantGroup, GrantKind]> = {
  "sign_event:13": ["messages", "seal"],
  "sign_event:450": ["messages", "groupProof"],
  "sign_event:30443": ["messages", "keyPackage"],
  nip44_encrypt: ["messages", "encrypt"],
  nip44_decrypt: ["messages", "decrypt"],
  "sign_event:0": ["profile", "profile"],
  "sign_event:3": ["profile", "follows"],
  "sign_event:10000": ["profile", "muteList"],
  "sign_event:10002": ["profile", "relayList"],
  "sign_event:10050": ["profile", "inboxRelays"],
  "sign_event:22242": ["access", "relayAuth"],
  "sign_event:24242": ["access", "upload"],
  "sign_event:451": ["access", "push"],
  "sign_event:30078": ["backup", "backup"],
  "sign_event:5": ["backup", "delete"],
};

/** As `Nip46Review::of`. */
export function fakeReview(permissions: Nip46Permissions): Nip46Review {
  const placed = permissions.grants.map((id) => {
    const entry = Object.hasOwn(known, id) ? known[id] : undefined;
    return { group: entry?.[0] ?? ("other" as const), grant: { id, kind: entry?.[1] ?? null } };
  });
  const groups: GrantGroupView[] = (["messages", "profile", "access", "backup", "other"] as const)
    .map((group) => ({ group, grants: placed.filter((it) => it.group === group).map((it) => it.grant) }))
    .filter(({ grants }) => grants.length > 0);
  return { permissions, groups };
}

const startsOver = (failure: PairingFailure) =>
  failure === "unlinked" || failure === "wrongAccount" || failure === "unsupported" || failure === "ended";

/** As `PairingFailure::of`; null when the user cancelled. */
function failureOf(error: unknown): PairingFailure | null {
  const answered = commandErrorOf(error);
  switch (answered?.code) {
    case "Nip46":
      switch (answered.reason) {
        case "cancelled":
          return null;
        case "rejected":
          return "declined";
        case "timeout":
          return "timedOut";
        case "storage":
          return "notSaved";
        case "mismatch":
          return "wrongAccount";
        case "unsupported":
        case "invalid":
        case "proxyConfig":
          return "unsupported";
        case "loggedOut":
          return "ended";
        case "permissionApprovalRequired":
          return "permissionsChanged";
        default:
          return "unreachable";
      }
    case "AccountUnlinked":
      return "unlinked";
    case "ExternalSignerRejected":
      return "declined";
    case "ExternalSignerMismatch":
      return "wrongAccount";
    default:
      return "signInFailed";
  }
}

const failed = (failure: PairingFailure): PairingStep => ({ kind: "failed", failure, startsOver: startsOver(failure) });
const review = (permissions: Nip46Permissions): PairingStep => ({ kind: "review", review: fakeReview(permissions) });

export function createFakePairing(subscriptions: FakeSubscriptions, commands: () => Commands) {
  let flow = 0;
  let step: PairingStep = { kind: "choose" };
  let method: PairingMethod | null = null;
  let linkError: PairingView["linkError"] = null;
  let linkField = 0;
  let pairing: number | null = null;
  let permissions: Nip46Permissions | null = null;
  let attempt = 0;
  let resume: PairingStep = { kind: "connecting" };
  let acknowledged: string | null = null;
  let lastOpen: RemoteSignerMethod | null = null;
  let repair: PairedAccount | null = null;
  let closed = true;
  let version = 0;
  const subIds = new Set<string>();

  const view = (): PairingView => ({
    version: String(version),
    step,
    method,
    linkError,
    linkField: String(linkField),
  });
  const changed = () => {
    version += 1;
    for (const subId of subIds) subscriptions.sendUpdate(subId, { latest: view });
  };
  const busy = () => step.kind === "signingIn";
  const cancel = (id: number) => void commands().cancelRemoteSignerPairing(id).catch(() => {});
  function discard() {
    attempt += 1;
    const id = pairing;
    pairing = null;
    if (id !== null) cancel(id);
  }

  async function open(opened: RemoteSignerMethod) {
    discard();
    lastOpen = opened;
    step = { kind: "connecting" };
    changed();
    const token = attempt;
    const started = await unwrap(commands().startRemoteSignerPairing(opened)).catch(() => null);
    const kept = token === attempt && !closed && started !== null;
    if (token === attempt && !closed) {
      if (started) {
        pairing = started.pairingId;
        permissions = started.permissions;
        step = review(started.permissions);
      } else if (opened.type === "bunkerLink") {
        linkError = "invalid";
        step = { kind: "enterLink" };
      } else {
        step = failed("unreachable");
      }
      changed();
    }
    if (!kept && started) cancel(started.pairingId);
  }

  function launch(block: (id: number, token: number) => Promise<void>) {
    if (pairing === null) return;
    attempt += 1;
    const token = attempt;
    block(pairing, token).catch((error: unknown) => {
      if (token !== attempt) return;
      const failure = failureOf(error);
      if (failure === null) {
        // Cancelled: the flow steps back.
        discard();
        step = { kind: "choose" };
      } else if (failure === "permissionsChanged" && pairing !== null && permissions) {
        step = review(permissions);
      } else {
        step = failed(failure);
      }
      changed();
    });
  }

  /** Reads the status for a browser check while the pairing connects. */
  async function watch(id: number, isCurrent: () => boolean) {
    while (isCurrent()) {
      const status = await unwrap(commands().remoteSignerPairingStatus(id)).catch(() => null);
      if (!isCurrent()) return;
      const approval = status?.state === "approval" ? status.approval : null;
      if (approval && !approval.host) {
        // A page that is not https is never opened.
        step = failed("unsupported");
        discard();
        changed();
        return;
      }
      if (approval?.host) {
        const shown = step.kind === "approval" && step.requestId === approval.requestId && step.url === approval.url;
        if (approval.requestId !== acknowledged && !shown) {
          step = { kind: "approval", url: approval.url, host: approval.host, requestId: approval.requestId };
          changed();
        }
      } else if (status && step.kind === "approval") {
        step = resume;
        changed();
      }
      await new Promise((resolve) => setTimeout(resolve, approvalPollMs));
    }
  }

  /** Pairs, checks the account, then hands the pairing over. A replaced attempt stops at its next check. */
  async function pair(id: number, token: number) {
    if (method === "connectionCode") {
      if (token === attempt) {
        step = { kind: "connecting" };
        changed();
      }
      resume = { kind: "waiting", offer: await unwrap(commands().remoteSignerPairingOffer(id)) };
    } else {
      resume = { kind: "connecting" };
    }
    if (token === attempt) {
      step = resume;
      changed();
    }
    let connecting = true;
    void watch(id, () => connecting && token === attempt && !closed && step.kind !== "failed");
    let accountIdHex: string;
    try {
      accountIdHex = await unwrap(commands().connectRemoteSignerPairing(id));
    } finally {
      connecting = false;
    }
    if (token !== attempt) return;
    const repaired = repair;
    if (repaired && repaired.accountIdHex.toLowerCase() !== accountIdHex.toLowerCase()) {
      step = failed("wrongAccount");
      changed();
      return;
    }
    // From here the account may own the pairing: it is never cancelled by the flow.
    step = { kind: "signingIn" };
    pairing = null;
    changed();
    let account: PairedAccount;
    try {
      if (repaired) {
        await unwrap(commands().pairRemoteSignerAgain(id, repaired.accountRef));
        account = repaired;
      } else {
        const signedIn = await unwrap(commands().signInWithRemoteSigner(id));
        account = { accountRef: signedIn.account.label, accountIdHex: signedIn.account.accountIdHex };
      }
    } catch (error) {
      // Nobody took it: it ends here.
      cancel(id);
      throw error;
    }
    if (token !== attempt) return;
    lastOpen = null;
    step = { kind: "done", account };
    changed();
  }

  function back(): boolean {
    if (busy()) return true;
    if (step.kind === "choose" || step.kind === "done") return false;
    const fromLink = step.kind === "enterLink";
    if (fromLink) linkField += 1;
    else discard();
    step = { kind: method === "bunkerLink" && !fromLink ? "enterLink" : "choose" };
    changed();
    return true;
  }

  function retry() {
    if (step.kind !== "failed") return;
    if (step.startsOver) back();
    // A bunker link's secret is spent once it connected: the signer has to give a new one.
    else if (pairing === null && lastOpen?.type === "bunkerLink") {
      linkField += 1;
      step = { kind: "enterLink" };
      changed();
    } else if (pairing === null && lastOpen) void open(lastOpen);
    else if (pairing === null) back();
    else launch(pair);
  }

  function close(which: number) {
    if (which !== flow || closed) return;
    closed = true;
    lastOpen = null;
    if (!busy()) discard();
    changed();
  }

  async function handle(command: PairingCommand): Promise<boolean> {
    switch (command.type) {
      case "choose":
        if (closed || step.kind !== "choose") return true;
        method = command.method;
        linkError = null;
        if (command.method === "bunkerLink") {
          step = { kind: "enterLink" };
          changed();
        } else void open({ type: "connectionCode" });
        return true;
      case "submitLink":
        if (step.kind !== "enterLink") return true;
        if (/^bunker:\/\//i.test(command.link.trim())) void open({ type: "bunkerLink", link: command.link.trim() });
        else {
          linkError = "notBunkerLink";
          changed();
        }
        return true;
      case "linkEdited":
        if (linkError !== null) {
          linkError = null;
          changed();
        }
        return true;
      case "approve": {
        if (step.kind !== "review") return true;
        const reviewed = step.review.permissions;
        launch(async (id, token) => {
          await unwrap(commands().approveRemoteSignerPairing(id, reviewed));
          await pair(id, token);
        });
        return true;
      }
      case "retry":
        retry();
        return true;
      case "approvalFinished": {
        if (step.kind !== "approval") return true;
        const { requestId } = step;
        acknowledged = requestId;
        step = resume;
        changed();
        if (pairing !== null) await commands().completeRemoteSignerPairingApproval(pairing, requestId).catch(() => {});
        return true;
      }
      case "back":
        return back();
    }
  }

  return {
    commands: {
      async openRemoteSignerFlow(
        repairRef: string | null,
        link: string | null,
        channel: ChannelId,
      ): Promise<OpenResult<PairingView>> {
        let repaired: PairedAccount | null = null;
        if (repairRef !== null) {
          const listed = await unwrap(commands().listAccounts()).catch(() => null);
          const account = listed?.accounts.find(
            ({ label, accountIdHex }) => label === repairRef || accountIdHex === repairRef,
          );
          if (!account) return { status: "error", error: { code: "UnknownAccount", accountRef: repairRef } };
          repaired = { accountRef: account.label, accountIdHex: account.accountIdHex };
        }
        if (busy()) {
          attempt += 1;
          pairing = null;
        } else discard();
        flow += 1;
        const which = flow;
        step = { kind: "choose" };
        method = link === null ? null : "bunkerLink";
        linkError = null;
        linkField += 1;
        permissions = null;
        resume = { kind: "connecting" };
        acknowledged = null;
        lastOpen = null;
        repair = repaired;
        closed = false;
        changed();
        // The key field sends only what the core called a bunker link, and it is read again when the pairing starts.
        if (link !== null) void open({ type: "bunkerLink", link: link.trim() });
        const opened = subscriptions.openSubscription(null, channel, view(), 1, () => {
          subIds.delete(subId);
          close(which);
        });
        if (opened.status !== "ok") {
          close(which);
          return opened;
        }
        const { subId } = opened.data;
        subIds.add(subId);
        return opened;
      },
      async sendRemoteSignerFlow(command: PairingCommand): Promise<PairingAnswer> {
        const handled = await handle(command);
        return { handled, view: view() };
      },
    } satisfies Partial<Commands>,
  };
}
