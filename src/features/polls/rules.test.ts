// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-mac/whitenoise-macTests/PollTests.swift (selection, deadline, results, the draft)
import { describe, expect, it } from "vitest";
import type { TimelineMessageRecord } from "../../backend/backend";
import { t } from "../../i18n";
import { fakePoll } from "./fixtures";
import {
  closesIn,
  emptyDraft,
  footerText,
  fraction,
  isOpen,
  maxOptions,
  maxQuestionBytes,
  normalized,
  offersVotes,
  optionState,
  type PollDraft,
  pollText,
  reached,
  toggledSelection,
  validated,
  withoutOption,
  withOption,
} from "./rules";

describe("choosing", () => {
  it("replaces a single choice, and ignores the one there is", () => {
    const poll = fakePoll();
    expect(toggledSelection([], "1", poll)).toEqual(["1"]);
    expect(toggledSelection(["1"], "2", poll)).toEqual(["2"]);
    expect(toggledSelection(["1"], "1", poll)).toBeNull();
  });

  it("adds and takes out in the options' order, but never the last one", () => {
    const poll = fakePoll({ pollType: "multipleChoice" });
    expect(toggledSelection(["2"], "0", poll)).toEqual(["0", "2"]);
    expect(toggledSelection(["0", "2"], "2", poll)).toEqual(["0"]);
    expect(toggledSelection(["0"], "0", poll)).toBeNull();
  });

  it("knows the poll's options only", () => expect(toggledSelection([], "9", fakePoll())).toBeNull());

  it("shows what is counted, and what a vote on its way changes", () => {
    const poll = fakePoll({ localSelection: ["0"] });
    expect(optionState("0", poll, null, true)).toEqual({ selected: true, changing: false });
    expect(optionState("0", poll, ["1"], true)).toEqual({ selected: true, changing: true });
    expect(optionState("1", poll, ["1"], true)).toEqual({ selected: false, changing: true });
    expect(optionState("2", poll, ["1"], true)).toEqual({ selected: false, changing: false });
    expect(optionState("1", poll, ["1"], false)).toEqual({ selected: false, changing: false });
  });
});

describe("the deadline and the results", () => {
  it("closes after its last second, also when MDK read it as open", () => {
    const poll = fakePoll({ endsAt: 1000 });
    expect(isOpen(poll, 1_000_000)).toBe(true);
    expect(isOpen(poll, 1_001_000)).toBe(false);
    expect(isOpen(fakePoll({ open: false }), 0)).toBe(false);
    expect(isOpen(fakePoll(), 9e12)).toBe(true);
  });

  it("is looked at again when it closes", () => {
    expect(closesIn(fakePoll({ endsAt: 1000 }), 990_000)).toBe(11_000);
    expect(closesIn(fakePoll({ endsAt: 1000 }), 1_002_000)).toBeNull();
    expect(closesIn(fakePoll(), 0)).toBeNull();
  });

  it("shares by voters", () => {
    expect(fraction(0, 0)).toBe(0);
    expect(fraction(1, 4)).toBe(0.25);
    expect(fraction(9, 4)).toBe(1);
  });

  it("says how many voted, when it ends and that it did", () => {
    const poll = fakePoll({ participants: 2, endsAt: 1_800_000_000 });
    expect(footerText(poll, true, "en-US", t)).toMatch(/^2 votes · Ends Jan 15, 2027/);
    expect(footerText(poll, false, "en-US", t)).toBe("2 votes · Final results");
    expect(footerText(fakePoll({ participants: 1 }), true, "en-US", t)).toBe("1 vote");
  });

  it("is offered to be voted in when the group has it, and to be looked at when somebody voted", () => {
    const row = {
      messageIdHex: "01",
      direction: "received",
      sender: "02",
      sourceMessageIdHex: "01",
      recipientConfirmed: false,
      invalidationStatus: null,
      deleted: false,
      poll: fakePoll({ participants: 1 }),
    } as TimelineMessageRecord;
    expect(reached(row, "03")).toBe(true);
    expect(reached({ ...row, deleted: true }, "03")).toBe(false);
    expect(reached({ ...row, direction: "sent", sourceMessageIdHex: null }, "03")).toBe(false);
    expect(reached({ ...row, direction: "sent", invalidationStatus: "local_publish_failed" }, "03")).toBe(false);
    expect(offersVotes(row)).toBe(true);
    expect(offersVotes({ ...row, deleted: true })).toBe(false);
    expect(offersVotes({ ...row, poll: fakePoll() })).toBe(false);
    expect(offersVotes({ ...row, poll: null })).toBe(false);
  });

  it("shows nothing that turns the text around", () => expect(pollText("Ra\u{202e}men")).toBe("Ramen"));
});

describe("a new poll", () => {
  const draft = (change: Partial<PollDraft>): PollDraft => ({ ...emptyDraft, question: "Q", options: ["A", "B"], ...change });
  const issue = (change: Partial<PollDraft>) => validated(draft(change), 0);

  it("is trimmed to one line, without options left blank", () => {
    const given = draft({ question: "  Where\nto eat?  ", options: [" Tacos ", "", "Ramen\u{202e}"] });
    expect(validated(given, 100_000)).toEqual({
      submission: { question: "Where to eat?", options: ["Tacos", "Ramen"], pollType: "singleChoice", endsAt: null },
    });
  });

  it("has several answers and an end as chosen", () => {
    expect(validated(draft({ multiple: true, duration: "oneDay" }), 100_900)).toMatchObject({
      submission: { pollType: "multipleChoice", endsAt: 100 + 86_400 },
    });
    expect(validated(draft({ duration: "oneHour" }), 0)).toMatchObject({ submission: { endsAt: 3600 } });
    expect(validated(draft({ duration: "oneWeek" }), 0)).toMatchObject({ submission: { endsAt: 604_800 } });
  });

  it("is refused where MDK would refuse it", () => {
    expect(issue({ question: " " })).toEqual({ issue: "missing-question" });
    expect(issue({ question: "q".repeat(maxQuestionBytes + 1) })).toEqual({ issue: "question-too-long" });
    expect(issue({ options: ["A", "  "] })).toEqual({ issue: "too-few-options" });
    expect(issue({ options: ["A", "é".repeat(129)] })).toEqual({ issue: "option-too-long" });
    expect(issue({ question: "q".repeat(maxQuestionBytes), options: ["A", "é".repeat(128)] })).toHaveProperty("submission");
  });

  it("has no option twice, whatever its capitals and accents", () => {
    expect(issue({ options: ["Yes", "yes"] })).toEqual({ issue: "duplicate-option" });
    expect(issue({ options: ["Café", "cafe"] })).toEqual({ issue: "duplicate-option" });
    // Two words: the marks are vowels.
    expect(issue({ options: ["कि", "की"] })).toHaveProperty("submission");
  });

  it("has two to ten options", () => {
    expect(withoutOption(emptyDraft, 0)).toBe(emptyDraft);
    let many = emptyDraft;
    for (let count = 0; count < 20; count += 1) many = withOption(many);
    expect(many.options).toHaveLength(maxOptions);
    expect(withoutOption(many, 3).options).toHaveLength(maxOptions - 1);
    expect(withoutOption(draft({ options: ["A", "B", "C"] }), 1).options).toEqual(["A", "C"]);
  });

  it("loses controls and keeps what is inside", () => {
    expect(normalized("a\tb\u{0}c")).toBe("abc");
    expect(normalized("\u{a0}a b\u{2028}")).toBe("a b");
    expect(normalized("a\r\nb")).toBe("a  b");
  });
});
