// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-mac/whitenoise-macTests/PollTests.swift (selection, deadline, results, the draft)
import { describe, expect, it } from "vitest";
import type { PollIssue, TimelineMessageRecord } from "../../backend/backend";
import { BackendError } from "../../backend/call";
import { t } from "../../i18n";
import { fakePoll } from "./fixtures";
import {
  closesIn,
  emptyDraft,
  footerText,
  fraction,
  isOpen,
  issueTexts,
  offersVotes,
  optionState,
  type PollDraft,
  pollText,
  reached,
  refusedFor,
  submissionOf,
  toggledSelection,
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
      delivery: "received",
      deleted: false,
      poll: fakePoll({ participants: 1 }),
    } as TimelineMessageRecord;
    expect(reached(row)).toBe(true);
    expect(reached({ ...row, deleted: true })).toBe(false);
    expect(reached({ ...row, delivery: "sending" })).toBe(false);
    expect(reached({ ...row, delivery: "failed" })).toBe(false);
    expect(reached({ ...row, delivery: "sent" })).toBe(true);
    expect(offersVotes(row)).toBe(true);
    expect(offersVotes({ ...row, deleted: true })).toBe(false);
    expect(offersVotes({ ...row, poll: fakePoll() })).toBe(false);
    expect(offersVotes({ ...row, poll: null })).toBe(false);
  });

  it("shows nothing that turns the text around", () => expect(pollText("Ra\u{202e}men")).toBe("Ramen"));
});

// What a new poll may be is the core's (conversation/polls/draft.rs): the page sends it as written.
describe("a new poll", () => {
  const draft = (change: Partial<PollDraft>): PollDraft => ({ ...emptyDraft, question: "Q", options: ["A", "B"], ...change });

  it("is sent as it was written, with several answers and an end as chosen", () => {
    const written = draft({ question: "  Where\nto eat?  ", options: [" Tacos ", ""] });
    expect(submissionOf(written)).toEqual({
      question: "  Where\nto eat?  ",
      options: [" Tacos ", ""],
      pollType: "singleChoice",
      lastsSeconds: null,
    });
    expect(submissionOf(draft({ multiple: true, duration: "oneDay" }))).toMatchObject({
      pollType: "multipleChoice",
      lastsSeconds: 86_400,
    });
    expect(submissionOf(draft({ duration: "oneHour" })).lastsSeconds).toBe(3600);
    expect(submissionOf(draft({ duration: "oneWeek" })).lastsSeconds).toBe(604_800);
  });

  it("says what the core found wrong, by field", () => {
    const refused = (issue: PollIssue) => new BackendError({ code: "PollRefused", issue });
    expect(refusedFor(refused("missingQuestion"))).toBe("missingQuestion");
    expect(issueTexts.missingQuestion).toEqual({ key: "polls.missing-question", question: true });
    expect(issueTexts.duplicateOption).toEqual({ key: "polls.duplicate-option", question: false });
    // The sheet never has more options than the most: the failure is said as any other.
    expect(refusedFor(refused("tooManyOptions"))).toBeNull();
    expect(refusedFor(new BackendError({ code: "NoUsableRelay" }))).toBeNull();
  });

  it("has as many options as the core allows", () => {
    expect(withoutOption(emptyDraft, 0, 2)).toBe(emptyDraft);
    let many = emptyDraft;
    for (let count = 0; count < 20; count += 1) many = withOption(many, 10);
    expect(many.options).toHaveLength(10);
    expect(withoutOption(many, 3, 2).options).toHaveLength(9);
    expect(withoutOption(draft({ options: ["A", "B", "C"] }), 1, 2).options).toEqual(["A", "C"]);
  });
});
