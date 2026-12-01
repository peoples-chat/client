// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Onboarding/AccountSetupRelayRepairPresentation.swift
// What a proposal changes in the published list, entry by entry. It is approved only when that is all it changes.
import type {
  OnboardingRelayRepair,
  OnboardingRelayTag,
  OnboardingRelayTagChange,
  OnboardingRepairProposal,
  OnboardingSnapshot,
} from "../../../backend/backend";
import { stepOf } from "../setup/presentation";
import { normalizedRelay, normalizedRelays, relayName, shownAddress } from "./address";
import { draftOfTags, type RelayDraft, type RelayUse, relayUse } from "./draft";
import type { RelayStep } from "./plan";

export interface RepairRow {
  id: number;
  change: "added" | "removed" | "kept";
  use: RelayUse;
  /** Bounded plain text. `null` when nothing of it can be shown. */
  text: string | null;
  host: string | null;
  /** What adding it makes possible. */
  restores: OnboardingRelayTagChange["restores"];
  /** Why it cannot serve its role. */
  removalReason: OnboardingRelayTagChange["removalReason"];
  /** It would be published, and is no relay's address. */
  isInvalid: boolean;
}

export interface Repair {
  rows: RepairRow[];
  /** MDK found nothing to change: the current list is shown, and there is nothing to approve. */
  isManualReview: boolean;
  isApprovable: boolean;
  /** For a manual review the list as it is, else as it would be. */
  draft: RelayDraft;
}

const isValidTag = ({ endpoint, role }: Pick<OnboardingRelayTag, "endpoint" | "role">) =>
  relayUse(role) === "other" || (endpoint != null && normalizedRelay(endpoint) !== null);

const kinds = { added: "added", removed: "removed", retained: "kept" } as const;

function rowText({ endpoint, fields }: OnboardingRelayTagChange): string | null {
  const address = endpoint == null ? null : shownAddress(endpoint);
  return address ?? shownAddress(fields.slice(0, 4).map((field) => [...field].slice(0, 128).join("")).join(" "));
}

/** Whether the changes tell of each published tag, and of each once. */
function accountsForTags({ changes, afterTags }: OnboardingRelayRepair): boolean {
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

export function repairOf(proposal: OnboardingRepairProposal | null, step: RelayStep): Repair | null {
  const repair = proposal?.step === step ? proposal.relayRepair : null;
  if (!repair) return null;
  const isManualReview = repair.mode === "manualReview";
  return {
    rows: repair.changes.map((change, id) => {
      const kind = kinds[change.disposition];
      return {
        id,
        change: kind,
        use: relayUse(change.role),
        text: rowText(change),
        host: change.endpoint == null ? null : relayName(change.endpoint),
        restores: kind === "added" ? change.restores : "none",
        removalReason: kind === "removed" ? change.removalReason : "none",
        isInvalid: kind !== "removed" && !isValidTag(change),
      };
    }),
    isManualReview,
    isApprovable:
      !isManualReview &&
      repair.afterTags.every(isValidTag) &&
      repair.originalContent === repair.proposedContent &&
      accountsForTags(repair),
    draft: draftOfTags(isManualReview ? repair.beforeTags : repair.afterTags),
  };
}

/** Replacing changes nothing when the list declares exactly the defaults, each for both uses. */
export function differsFromDefaults(
  { beforeTags }: OnboardingRelayRepair,
  defaults: readonly string[],
  step: RelayStep,
): boolean {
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

/** What came of an edit: a change to review, the list as it was, or nothing. */
export function editOutcome(snapshot: OnboardingSnapshot, step: RelayStep, failed: boolean): "review" | "unchanged" | "failed" {
  const { proposal } = snapshot;
  const actions = stepOf(snapshot, step)?.actions;
  if (failed || proposal?.step !== step || !actions) return "failed";
  if (proposal.relayRepair?.mode === "manualReview" && actions.includes("editRelays")) return "unchanged";
  return actions.includes("approveRepair") ? "review" : "failed";
}
