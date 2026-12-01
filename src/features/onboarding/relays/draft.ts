// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Onboarding/AccountSetupRelayDraft.swift
// The list the user edits.
import type { OnboardingRelayTag, OnboardingRepairProposal } from "../../../backend/backend";
import { enteredRelay, maxRelays, normalizedRelay } from "./address";
import type { RelayStep } from "./plan";

export type RelayUse = "readAndWrite" | "read" | "write" | "inbox" | "other";

export const relayUse = (role: OnboardingRelayTag["role"]): RelayUse => (role === "unmarked" ? "readAndWrite" : role);

export interface DraftRelay {
  id: number;
  address: string;
  reads: boolean;
  writes: boolean;
}

export type RelayDraft = DraftRelay[];

let ids = 0;

export function draftRelay(change: Partial<Omit<DraftRelay, "id">> = {}): DraftRelay {
  ids += 1;
  return { address: "", reads: true, writes: true, ...change, id: ids };
}

/** An address that is there already gets the other use too. */
function merged(draft: RelayDraft, address: string, reads: boolean, writes: boolean): RelayDraft {
  const normalized = normalizedRelay(address);
  const same = (it: DraftRelay) => (normalized === null ? it.address === address : enteredRelay(it.address) === normalized);
  if (!draft.some(same)) return [...draft, draftRelay({ address, reads, writes })];
  return draft.map((it) => (same(it) ? { ...it, reads: it.reads || reads, writes: it.writes || writes } : it));
}

export function draftOfProposal({ readRelays, writeRelays }: OnboardingRepairProposal): RelayDraft {
  const reads = readRelays.reduce((draft, address) => merged(draft, address, true, false), [] as RelayDraft);
  return writeRelays.reduce((draft, address) => merged(draft, address, false, true), reads);
}

/** Tags that are not a relay's are not edited: MDK keeps them. */
export function draftOfTags(tags: OnboardingRelayTag[]): RelayDraft {
  return tags.reduce((draft, { endpoint, role }) => {
    const use = relayUse(role);
    if (!endpoint?.trim() || use === "other") return draft;
    return merged(draft, endpoint, use !== "write", use === "write" || use === "readAndWrite");
  }, [] as RelayDraft);
}

export type DraftProblem =
  | { type: "invalidAddress" | "missingRole"; id: number }
  | { type: "missingWriteRelay" | "missingInboxRelay" | "tooManyRelays" };

export type DraftSelection = { reads: string[]; writes: string[] };

/** What the draft proposes, or the first thing that is wrong with it. */
export function selectionOf(draft: RelayDraft, step: RelayStep): DraftSelection | DraftProblem {
  const reads = new Set<string>();
  const writes = new Set<string>();
  const inbox = step === "inboxRelays";
  for (const { id, address: entered, ...relay } of draft) {
    const address = enteredRelay(entered);
    if (address === null) return { type: "invalidAddress", id };
    // Inbox relays have no uses to choose.
    if (!inbox && !relay.reads && !relay.writes) return { type: "missingRole", id };
    if (inbox || relay.reads) reads.add(address);
    if (!inbox && relay.writes) writes.add(address);
  }
  if (inbox && reads.size === 0) return { type: "missingInboxRelay" };
  if (!inbox && writes.size === 0) return { type: "missingWriteRelay" };
  if (new Set([...reads, ...writes]).size > maxRelays) return { type: "tooManyRelays" };
  return { reads: [...reads], writes: [...writes] };
}

export const isProblem = (selection: DraftSelection | DraftProblem): selection is DraftProblem => "type" in selection;
