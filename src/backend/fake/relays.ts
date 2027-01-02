// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Onboarding/AccountSetupRelayRepairPresentation.swift and
// AccountSetupRelayDraft.swift
// What the core adds to a relay step's lists (core/crates/domain/src/identity/onboarding/relays.rs), and its defaults
// (core/crates/marmot/src/runtime/deployment.rs, which a test compares).
import type {
  DefaultRelays,
  DraftRelay,
  OnboardingRelayRepair,
  OnboardingRelayTag,
  OnboardingRelayTagChange,
  OnboardingRepairProposal,
  OnboardingStep,
  ProposedRelay,
  RelayDraftCheck,
  RelayDraftEntry,
  RelayRepairRow,
  RelayUse,
  ShownRelay,
} from "../backend";
import {
  enteredRelay,
  maxRelays,
  normalizedRelay,
  normalizedRelays,
  relayName,
  shownAddress,
} from "../../features/onboarding/relays/address";

/** An inbox relay list's, and where existing settings are searched. */
export const inboxRelays: readonly string[] = [
  "wss://relay.us.whitenoise.chat",
  "wss://relay.eu.whitenoise.chat",
  "wss://relay.peoples.chat",
];

/** A relay list's. */
export const accountRelays: readonly string[] = [
  "wss://relay.us.whitenoise.chat",
  "wss://relay.eu.whitenoise.chat",
  "wss://nos.lol",
  "wss://relay.primal.net",
  "wss://whitenoise.nostrdev.com",
  "wss://relay.peoples.chat",
];

export const shownRelay = (address: string): ShownRelay => ({
  address,
  shown: shownAddress(address),
  name: relayName(address),
  invalid: normalizedRelay(address) === null,
});

export const fakeDefaultRelays = (): DefaultRelays => ({
  relays: accountRelays.map(shownRelay),
  inboxRelays: inboxRelays.map(shownRelay),
});

export function enteredShownRelay(text: string): ShownRelay | null {
  const address = enteredRelay(text);
  return address === null ? null : shownRelay(address);
}

const relayUse = (role: OnboardingRelayTag["role"]): RelayUse => (role === "unmarked" ? "readAndWrite" : role);

const isValidTag = ({ endpoint, role }: Pick<OnboardingRelayTag, "endpoint" | "role">) =>
  relayUse(role) === "other" || (endpoint != null && normalizedRelay(endpoint) !== null);

const kinds = { added: "added", removed: "removed", retained: "kept" } as const;

function rowText({ endpoint, fields }: OnboardingRelayTagChange): string | null {
  const address = endpoint == null ? null : shownAddress(endpoint);
  return address ?? shownAddress(fields.slice(0, 4).map((field) => [...field].slice(0, 128).join("")).join(" "));
}

/** Whether the changes tell of each published tag, and of each once. */
function accountsForTags(changes: OnboardingRelayTagChange[], afterTags: OnboardingRelayTag[]): boolean {
  const published = new Set<number>();
  for (const { disposition, afterIndex, fields } of changes) {
    if (disposition === "removed") {
      if (afterIndex != null) return false;
      continue;
    }
    if (afterIndex == null || published.has(afterIndex)) return false;
    const tag = afterTags[afterIndex];
    if (!tag || JSON.stringify(tag.fields) !== JSON.stringify(fields)) return false;
    published.add(afterIndex);
  }
  return published.size === afterTags.length;
}

/** An address that is there already gets the other use too. */
function merged(draft: DraftRelay[], address: string, reads: boolean, writes: boolean): DraftRelay[] {
  const normalized = normalizedRelay(address);
  const same = ({ relay }: DraftRelay) =>
    normalized === null ? relay.address === address : enteredRelay(relay.address) === normalized;
  if (!draft.some(same)) return [...draft, { relay: shownRelay(address), reads, writes }];
  return draft.map((it) => (same(it) ? { ...it, reads: it.reads || reads, writes: it.writes || writes } : it));
}

function draftOfProposal(readRelays: string[], writeRelays: string[]): DraftRelay[] {
  const reads = readRelays.reduce((draft, address) => merged(draft, address, true, false), [] as DraftRelay[]);
  return writeRelays.reduce((draft, address) => merged(draft, address, false, true), reads);
}

/** Tags that are not a relay's are not edited: MDK keeps them. */
function draftOfTags(tags: OnboardingRelayTag[]): DraftRelay[] {
  return tags.reduce((draft, { endpoint, role }) => {
    const use = relayUse(role);
    if (!endpoint?.trim() || use === "other") return draft;
    return merged(draft, endpoint, use !== "write", use === "write" || use === "readAndWrite");
  }, [] as DraftRelay[]);
}

export function checkRelayDraft(draft: RelayDraftEntry[], step: OnboardingStep): RelayDraftCheck {
  const reads = new Set<string>();
  const writes = new Set<string>();
  const inbox = step === "inboxRelays";
  for (const [index, { address: entered, ...relay }] of draft.entries()) {
    const address = enteredRelay(entered);
    if (address === null) return { type: "invalidAddress", index };
    if (!inbox && !relay.reads && !relay.writes) return { type: "missingRole", index };
    if (inbox || relay.reads) reads.add(address);
    if (!inbox && relay.writes) writes.add(address);
  }
  if (inbox && reads.size === 0) return { type: "missingInboxRelay" };
  if (!inbox && writes.size === 0) return { type: "missingWriteRelay" };
  if (new Set([...reads, ...writes]).size > maxRelays) return { type: "tooManyRelays" };
  return { type: "selection", reads: [...reads], writes: [...writes] };
}

/** Replacing changes nothing when the list declares exactly the defaults, each for both uses. */
function differsFromDefaults(beforeTags: OnboardingRelayTag[], step: OnboardingStep): boolean {
  const defaults = step === "inboxRelays" ? inboxRelays : accountRelays;
  const wanted = new Set(normalizedRelays([...defaults]) ?? defaults);
  const differs = (...uses: RelayUse[]) => {
    const declared = new Set(
      beforeTags.flatMap(({ endpoint, role }) =>
        endpoint != null && uses.includes(relayUse(role)) ? [normalizedRelay(endpoint) ?? endpoint] : [],
      ),
    );
    return declared.size !== wanted.size || [...declared].some((address) => !wanted.has(address));
  };
  if (step === "inboxRelays") return differs("readAndWrite", "read", "write", "inbox");
  return differs("readAndWrite", "read") || differs("readAndWrite", "write");
}

/** A repair as MDK tells it. */
export type FakeRelayRepair = Omit<OnboardingRelayRepair, "rows" | "approvable" | "draft" | "differsFromDefaults">;

function shownRepair(repair: FakeRelayRepair, step: OnboardingStep): OnboardingRelayRepair {
  const manual = repair.mode === "manualReview";
  const rows = repair.changes.map((change): RelayRepairRow => {
    const kind = kinds[change.disposition];
    return {
      change: kind,
      use: relayUse(change.role),
      text: rowText(change),
      host: change.endpoint == null ? null : relayName(change.endpoint),
      restores: kind === "added" ? change.restores : "none",
      removalReason: kind === "removed" ? change.removalReason : "none",
      invalid: kind !== "removed" && !isValidTag(change),
    };
  });
  return {
    ...repair,
    rows,
    approvable:
      !manual &&
      repair.afterTags.every(isValidTag) &&
      repair.originalContent === repair.proposedContent &&
      accountsForTags(repair.changes, repair.afterTags),
    draft: draftOfTags(manual ? repair.beforeTags : repair.afterTags),
    differsFromDefaults: differsFromDefaults(repair.beforeTags, step),
  };
}

/** A proposal as MDK tells it. */
export type FakeProposal = Omit<OnboardingRepairProposal, "relays" | "valid" | "draft" | "relayRepair"> & {
  relayRepair: FakeRelayRepair | null;
};

/** With what the core adds to it. */
export function shownProposal({ relayRepair, ...proposal }: FakeProposal): OnboardingRepairProposal {
  const { step, readRelays, writeRelays } = proposal;
  const repair = relayRepair && shownRepair(relayRepair, step);
  if (step !== "relays" && step !== "inboxRelays") return { ...proposal, relayRepair: repair, relays: [], valid: false, draft: [] };
  const listed = [...new Set([...readRelays, ...writeRelays])];
  const relays = listed.map(
    (address): ProposedRelay => ({
      relay: shownRelay(address),
      reads: readRelays.includes(address),
      writes: writeRelays.includes(address),
    }),
  );
  const draft = repair?.draft ?? draftOfProposal(readRelays, writeRelays);
  const valid =
    normalizedRelays(readRelays) !== null &&
    normalizedRelays(writeRelays) !== null &&
    !(step === "inboxRelays" && writeRelays.length > 0) &&
    (repair
      ? repair.approvable
      : checkRelayDraft(
          draft.map(({ relay, reads, writes }) => ({ address: relay.address, reads, writes })),
          step,
        ).type === "selection");
  return { ...proposal, relayRepair: repair, relays, valid, draft };
}
