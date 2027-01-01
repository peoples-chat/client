// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Onboarding/AccountSetupRelayDraft.swift
// The list the user edits. What it proposes, and what is wrong with it, is the core's (`checkRelayDraft`).
import type { DraftRelay as Relay, RelayDraftCheck, RelayDraftEntry, ShownRelay } from "../../../backend/backend";

export interface DraftRelay {
  id: number;
  relay: ShownRelay;
  reads: boolean;
  writes: boolean;
}

export type RelayDraft = DraftRelay[];

export type DraftProblem = Exclude<RelayDraftCheck, { type: "selection" }>;

let ids = 0;

const nothing: ShownRelay = { address: "", shown: null, name: null, invalid: true };

export function draftRelay(change: Partial<Omit<DraftRelay, "id">> = {}): DraftRelay {
  ids += 1;
  return { relay: nothing, reads: true, writes: true, ...change, id: ids };
}

/** The core's list, with an id for each row. */
export const withIds = (draft: Relay[]): RelayDraft => draft.map((relay) => draftRelay(relay));

export const entriesOf = (draft: RelayDraft): RelayDraftEntry[] =>
  draft.map(({ relay, reads, writes }) => ({ address: relay.address, reads, writes }));
