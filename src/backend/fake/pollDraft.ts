// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-mac/whitenoise-mac/Features/Conversation/PollPresentation.swift (the draft's
// rules)
// What core/crates/domain/src/conversation/polls/draft.rs says of a new poll: what is sent of it, or what is wrong. The page
// checked it before the core did (docs/core-split, P4.10).
import type { PollIssue } from "../backend";
import { fakeLimits } from "./areas/app";
import { bytes } from "./scoped";

/** As MDK takes text: no controls, nothing that turns the text around, no space around it. Line breaks become spaces. */
const normalized = (value: string) =>
  value
    .replace(/[\n-\r\u{85}\u{2028}\u{2029}]/gu, " ")
    .replace(/[\p{Cc}\u{61c}\u{200e}\u{200f}\u{202a}-\u{202e}\u{2066}-\u{2069}]/gu, "")
    .replace(/^\p{Zs}+|\p{Zs}+$/gu, "");

/** The same but for capitals and accents. Only the accents of Latin, Greek and Cyrillic: elsewhere marks are vowels. */
const folded = (text: string) =>
  text
    .normalize("NFD")
    .replace(/[\u{300}-\u{36f}]/gu, "")
    .toLowerCase();

/** The question and the options that are sent, or what is wrong. Options that are left blank do not count. */
export function checked(question: string, labels: readonly string[]): { question: string; options: string[] } | PollIssue {
  const asked = normalized(question);
  if (asked === "") return "missingQuestion";
  if (bytes(asked) > 1024) return "questionTooLong";
  const options = labels.map(normalized).filter((label) => label !== "");
  if (options.length < fakeLimits.pollOptionsMinimum) return "tooFewOptions";
  if (options.length > fakeLimits.pollOptionsMaximum) return "tooManyOptions";
  if (options.some((label) => bytes(label) > 256)) return "optionTooLong";
  if (new Set(options.map(folded)).size < options.length) return "duplicateOption";
  return { question: asked, options };
}
