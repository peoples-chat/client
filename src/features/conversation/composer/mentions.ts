// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Conversation/ComposerMentionSupport.swift
// Who can be picked for what is typed after an "@". What becomes a mention, and what is sent for it, is the core's
// (core/crates/domain/src/conversation/composer/mentions.rs).
import type { Distinction } from "../../people/identity";

export interface MentionCandidate {
  accountIdHex: string;
  npub: string;
  displayName: string;
  /** What tells them from a member of the same name, in the list to pick from. */
  distinction?: Distinction;
}

export const maxVisibleCandidates = 8;
const npubLength = 63;

/** The character before or at a place in the text, of one or two units. */
const characterBefore = (text: string, index: number) => [...text.slice(Math.max(0, index - 2), index)].at(-1);

/** What is being typed after an "@" at the end of the text, which somebody can be picked for. */
export interface MentionQuery {
  at: number;
  query: string;
}

export function activeQuery(text: string): MentionQuery | null {
  const at = text.lastIndexOf("@");
  if (at < 0) return null;
  const before = characterBefore(text, at);
  if (before !== undefined && !/\s/u.test(before)) return null;
  const query = text.slice(at + 1);
  if (/\s/u.test(query)) return null;
  // A whole key needs nobody picked.
  return query.startsWith("npub1") && query.length >= npubLength ? null : { at, query };
}

export function matching(candidates: readonly MentionCandidate[], query: string): MentionCandidate[] {
  const needle = query.trim().toLowerCase();
  return candidates
    .filter(({ displayName, npub, accountIdHex }) =>
      [displayName, npub, accountIdHex].some((field) => field.toLowerCase().includes(needle)),
    )
    .slice(0, maxVisibleCandidates);
}

