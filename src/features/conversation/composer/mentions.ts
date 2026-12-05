// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Conversation/ComposerMentionSupport.swift
// The text field shows "@Ana"; what is stored and sent says "@npub1…". Only a person who was picked, or a name that one
// member has, becomes a mention.
import { personName } from "../../chats/text";
import type { Distinction } from "../../people/identity";

export interface MentionCandidate {
  accountIdHex: string;
  npub: string;
  displayName: string;
  /** What tells them from a member of the same name, in the list to pick from. */
  distinction?: Distinction;
}

/** A person who was picked, and where the "@" of their name is in the text. */
export interface MentionSelection {
  start: number;
  displayName: string;
  npub: string;
}

/** What the text field holds. */
export interface MentionText {
  text: string;
  mentions: MentionSelection[];
}

export const maxVisibleCandidates = 8;
const npubLength = 63;

const isWordCharacter = (character: string | undefined) => character !== undefined && /[\p{L}\p{M}\p{N}_/]/u.test(character);

/** The character before or at a place in the text, of one or two units. */
const characterBefore = (text: string, index: number) => [...text.slice(Math.max(0, index - 2), index)].at(-1);
const characterAt = (text: string, index: number) => [...text.slice(index, index + 2)][0];

const boundaryBefore = (text: string, index: number) => !isWordCharacter(characterBefore(text, index));
const boundaryAt = (text: string, index: number) => !isWordCharacter(characterAt(text, index));

const alphabet = "qpzry9x8gf2tvdw0s3jn54khce6mua7l";
const generators = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3];

/** Whether it is a public key as NIP-19 writes it (bech32, BIP-173). */
export function isNpub(text: string): boolean {
  if (text.length !== npubLength || !text.startsWith("npub1")) return false;
  const data = [...text.slice(5)].map((letter) => alphabet.indexOf(letter));
  if (data.includes(-1)) return false;
  const prefix = [..."npub"].map((letter) => letter.charCodeAt(0));
  let sum = 1;
  for (const value of [...prefix.map((code) => code >> 5), 0, ...prefix.map((code) => code & 31), ...data]) {
    const top = sum >> 25;
    sum = ((sum & 0x1ffffff) << 5) ^ value;
    generators.forEach((generator, bit) => {
      if ((top >> bit) & 1) sum ^= generator;
    });
  }
  return sum === 1;
}

/** The key in "@npub1…" at `at`. */
function npubAt(text: string, at: number): string | null {
  const npub = text.slice(at + 1, at + 1 + npubLength);
  return boundaryAt(text, at + 1 + npubLength) && isNpub(npub) ? npub : null;
}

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

/** The text with the person picked for what was typed after the "@". */
export function picked({ text, mentions }: MentionText, candidate: MentionCandidate): MentionText {
  const query = activeQuery(text);
  if (!query) return { text, mentions };
  const { displayName, npub } = candidate;
  const updated = `${text.slice(0, query.at)}@${displayName} `;
  const end = query.at + displayName.length + 1;
  const kept = reconciled(mentions, text, updated).filter((mention) => endOf(mention) <= query.at || mention.start >= end);
  return { text: updated, mentions: [...kept, { start: query.at, displayName, npub }] };
}

const endOf = ({ start, displayName }: MentionSelection) => start + displayName.length + 1;
const isPresent = (mention: MentionSelection, text: string) =>
  text.slice(mention.start, endOf(mention)) === `@${mention.displayName}`;
const occurrences = (text: string, token: string) => text.split(token).length - 1;

/**
 * Where the picked people are after the text changed. An edit that touches a name takes its person away, and so does one
 * that could have added or removed any of several same names.
 */
export function reconciled(mentions: readonly MentionSelection[], before: string, after: string): MentionSelection[] {
  if (before === after) return mentions.filter((mention) => isPresent(mention, after));
  let prefix = 0;
  while (prefix < before.length && prefix < after.length && before[prefix] === after[prefix]) prefix += 1;
  let suffix = 0;
  const most = Math.min(before.length, after.length) - prefix;
  while (suffix < most && before.at(-suffix - 1) === after.at(-suffix - 1)) suffix += 1;
  const changeEnd = before.length - suffix;
  const moved = after.length - before.length;
  return mentions.flatMap((mention) => {
    const token = `@${mention.displayName}`;
    const [were, are] = [occurrences(before, token), occurrences(after, token)];
    if (were !== are && Math.max(were, are) > 1) return [];
    if (endOf(mention) > prefix && mention.start < changeEnd) return [];
    const adjusted = endOf(mention) <= prefix ? mention : { ...mention, start: mention.start + moved };
    return isPresent(adjusted, after) ? [adjusted] : [];
  });
}

/** Canonical text as the field shows it. A key nobody knows the name of stays a key. */
export function displayed(canonical: string, nameOf: (npub: string) => string | null | undefined): MentionText {
  let text = "";
  const mentions: MentionSelection[] = [];
  for (let index = 0; index < canonical.length; ) {
    const npub = canonical[index] === "@" && boundaryBefore(canonical, index) ? npubAt(canonical, index) : null;
    const displayName = npub === null ? null : personName(nameOf(npub));
    if (npub !== null && displayName !== null) {
      mentions.push({ start: text.length, displayName, npub });
      text += `@${displayName}`;
      index += npubLength + 1;
    } else {
      text += canonical[index];
      index += 1;
    }
  }
  return { text, mentions };
}

/**
 * The text as it is stored and sent. `members` is null while they are not known: then only who was picked is a mention. A
 * picked person who is not a member any more is none.
 */
export function canonical({ text, mentions }: MentionText, members: readonly MentionCandidate[] | null): string {
  const candidates = [...(members ?? [])]
    .filter(({ displayName, npub }) => npub !== "" && displayName.trim() !== "")
    .sort((a, b) => b.displayName.length - a.displayName.length);
  let result = "";
  for (let index = 0; index < text.length; ) {
    const match = text[index] === "@" && boundaryBefore(text, index) ? mentionAt(index) : null;
    result += match ? `@${match.npub}` : text[index];
    index = match ? match.end : index + 1;
  }
  return result;

  function mentionAt(at: number): { npub: string; end: number } | null {
    const npub = npubAt(text, at);
    if (npub !== null) return { npub, end: at + 1 + npubLength };
    const selected = mentions.find(({ start }) => start === at);
    if (selected && isPresent(selected, text) && boundaryAt(text, endOf(selected))) {
      const valid = members === null ? isNpub(selected.npub) : members.some((member) => member.npub === selected.npub);
      return valid ? { npub: selected.npub, end: endOf(selected) } : null;
    }
    for (const { displayName } of candidates) {
      const end = at + 1 + displayName.length;
      if (!text.startsWith(displayName, at + 1) || !boundaryAt(text, end)) continue;
      const keys = new Set(candidates.filter((other) => other.displayName === displayName).map((other) => other.npub));
      const [key] = keys;
      return keys.size === 1 && key !== undefined ? { npub: key, end } : null;
    }
    return null;
  }
}

/** Trimmed, with the picked people where they are then. Trimming may not move them. */
export function trimmed({ text, mentions }: MentionText): MentionText {
  const start = text.length - text.trimStart().length;
  const result = text.trim();
  const shifted = mentions.map((mention) => ({ ...mention, start: mention.start - start }));
  return { text: result, mentions: shifted.filter((mention) => isPresent(mention, result)) };
}
