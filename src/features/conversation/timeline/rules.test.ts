// SPDX-License-Identifier: AGPL-3.0-only
// After whitenoise-ios: TimelineDatePinningTests, TimelinePaginationVisibilityTests, TimelineDownArrowStopsTests,
// TimelineBottomTests, MessageClusterAndReactionLayoutTests, and the rules of ConversationWindowIntent.
import { describe, expect, it, vi } from "vitest";
import type { ConversationMessage, ConversationWindowRevision } from "../../../backend/backend";
import { BackendError } from "../../../backend/call";
import { createFakeConversations } from "../../../backend/fake/conversations";
import { seedChats } from "../../../backend/fake/chats";
import { createFakeGroups } from "../../../backend/fake/groups";
import { createFakeRuntime } from "../../../backend/fake/runtime";
import { createFakeSubscriptions } from "../../../backend/fake/subscriptions";
import { fakePeople } from "../../../backend/fake";
import { t } from "../../../i18n";
import { isConversationTail, movedAwayState, pinnedThreshold, showsScrollDown, suppressesUnreadDivider } from "./bottom";
import { clusterPositions } from "./clusters";
import { headingPadding, type HeadingPosition, headingPosition, pinnedDate, pinnedOpacity } from "./datePinning";
import { dayHeadings, dayLabel, nextDay, startOfDay, timestampOf } from "./days";
import {
  compareKeys,
  destinationOf,
  hasPassed,
  isAhead,
  isOnScreenOrAhead,
  isPassed,
  keyRange,
  type OrderKey,
  orderKey,
  placementOf,
} from "./downArrow";
import { createPageAdmission, isAfter, needsLatestCommand, runCommand } from "./intent";
import { createPagingEdge, isWithinReach, retryLimit } from "./paging";

const at = (sequence: number, generation = "g"): ConversationWindowRevision => ({ generation, sequence: String(sequence) });
const failure = (code: "ConversationWindowStale" | "ConversationWindowTimedOut" | "ConversationWindowNotReady" | "ConversationWindowClosed") =>
  new BackendError({ code });

describe("running a command", () => {
  const steps = {
    isCurrent: () => true,
    revision: () => at(1) as ConversationWindowRevision | null,
    waitForUpdate: async () => {},
    execute: async () => "done",
  };

  it("answers with the result", async () => {
    expect(await runCommand(steps)).toEqual({ type: "applied", value: "done" });
  });

  it("tries a stale one three times, each with the revision that is shown then", async () => {
    let shown = 0;
    const tried: string[] = [];
    const waited: string[] = [];
    const result = await runCommand({
      ...steps,
      revision: () => at(shown),
      waitForUpdate: async (revision) => {
        waited.push(revision.sequence);
        shown += 1;
      },
      execute: async (revision) => {
        tried.push(revision.sequence);
        throw failure("ConversationWindowStale");
      },
    });
    expect(tried).toEqual(["0", "1", "2"]);
    expect(waited).toEqual(["0", "1"]);
    expect(result).toMatchObject({ type: "rejected" });
  });

  it("succeeds on a later try", async () => {
    const execute = vi.fn().mockRejectedValueOnce(failure("ConversationWindowStale")).mockResolvedValue("done");
    expect(await runCommand({ ...steps, execute })).toEqual({ type: "applied", value: "done" });
  });

  it.each(["ConversationWindowTimedOut", "ConversationWindowNotReady"] as const)("does not repeat %s: it may still happen", async (code) => {
    const execute = vi.fn().mockRejectedValue(failure(code));
    expect(await runCommand({ ...steps, execute })).toMatchObject({ type: "awaitingProjection" });
    expect(execute).toHaveBeenCalledOnce();
  });

  it("does not repeat any other error", async () => {
    for (const error of [failure("ConversationWindowClosed"), new Error("refused")]) {
      const execute = vi.fn().mockRejectedValue(error);
      expect(await runCommand({ ...steps, execute })).toEqual({ type: "rejected", error });
      expect(execute).toHaveBeenCalledOnce();
    }
  });

  it("is superseded before, while and without a window", async () => {
    const execute = vi.fn().mockResolvedValue("done");
    expect(await runCommand({ ...steps, isCurrent: () => false, execute })).toEqual({ type: "superseded" });
    expect(await runCommand({ ...steps, revision: () => null, execute })).toEqual({ type: "superseded" });
    expect(execute).not.toHaveBeenCalled();
    const current = vi.fn().mockReturnValueOnce(true).mockReturnValue(false);
    expect(await runCommand({ ...steps, isCurrent: current, execute })).toEqual({ type: "superseded" });
  });
});

describe("a page that timed out", () => {
  it("blocks the next until the same window is later", () => {
    const admission = createPageAdmission();
    admission.awaitCompletion(at(3), at(3));
    expect(admission.isAwaiting()).toBe(true);
    admission.observe(at(3));
    admission.observe(at(9, "other"));
    expect(admission.isAwaiting()).toBe(true);
    admission.observe(at(4));
    expect(admission.isAwaiting()).toBe(false);
  });

  it("does not block when a later one is shown already, or the window was opened again", () => {
    const admission = createPageAdmission();
    admission.awaitCompletion(at(3), at(4));
    expect(admission.isAwaiting()).toBe(false);
    admission.awaitCompletion(at(3), null);
    admission.reset();
    expect(admission.isAwaiting()).toBe(false);
  });

  it("compares sequences larger than JavaScript counts", () => {
    const large = { generation: "g", sequence: "18446744073709551614" };
    expect(isAfter({ generation: "g", sequence: "18446744073709551615" }, large)).toBe(true);
    expect(isAfter(large, large)).toBe(false);
    expect(isAfter(large, large, true)).toBe(true);
  });
});

it("following the tail needs a command only when something would change", () => {
  const following = {
    hasWindow: true,
    intent: { type: "followingLatest" as const },
    hasMoreAfter: false,
    pendingAnchor: null,
    navigationFailed: false,
  };
  expect(needsLatestCommand(following)).toBe(false);
  expect(needsLatestCommand({ ...following, hasWindow: false })).toBe(true);
  expect(needsLatestCommand({ ...following, intent: { type: "history", messageIdHex: null } })).toBe(true);
  expect(needsLatestCommand({ ...following, hasMoreAfter: true })).toBe(true);
  expect(needsLatestCommand({ ...following, pendingAnchor: "a" })).toBe(true);
  expect(needsLatestCommand({ ...following, navigationFailed: true })).toBe(true);
});

function message(id: string, timelineAt: number, change: Partial<ConversationMessage["timeline"]> = {}): ConversationMessage {
  const runtime = createFakeRuntime(() => {});
  const self = fakePeople[0]?.accountIdHex ?? "";
  const subscriptions = createFakeSubscriptions(runtime);
  const group = seedChats(self)[0]?.row.groupIdHex ?? "";
  const base = createFakeConversations(subscriptions, createFakeGroups()).of(self, group)?.messages[0];
  if (!base) throw new Error("the fake has no message");
  return { ...base, timeline: { ...base.timeline, messageIdHex: id, timelineAt, receivedAt: 0, ...change } };
}

const noon = (year: number, month: number, day: number) => new Date(year, month - 1, day, 12).getTime();
const seconds = (milliseconds: number) => milliseconds / 1000;

describe("the days", () => {
  const today = startOfDay(noon(2026, 3, 20));

  it("head the first message of each, also when the order comes back to one", () => {
    const [monday, tuesday] = [seconds(noon(2026, 3, 16)), seconds(noon(2026, 3, 17))];
    const days = dayHeadings(
      [message("a", monday), message("b", monday + 60), message("c", tuesday), message("d", monday + 120)],
      today,
    );
    expect(days.headings.map(({ id }) => id)).toEqual(["a", "c", "d"]);
    expect(days.headingOf.get("b")?.id).toBe("a");
    expect(days.byMessage.get("b")).toBeUndefined();
    expect(days.headings[0]?.day).toBe(days.headings[2]?.day);
  });

  it("are never later than today, nor than when this device saw the message", () => {
    const tomorrow = seconds(noon(2026, 3, 21));
    expect(dayHeadings([message("a", tomorrow)], today).headings[0]?.day).toBe(today);
    expect(timestampOf({ timelineAt: 200, receivedAt: 100 })).toBe(100);
    expect(timestampOf({ timelineAt: 100, receivedAt: 200 })).toBe(100);
    expect(timestampOf({ timelineAt: 100, receivedAt: 0 })).toBe(100);
  });

  describe("are called", () => {
    const now = new Date(2026, 2, 20, 18).getTime();
    const label = (year: number, month: number, day: number, locale = "en-US", at = now) =>
      dayLabel(startOfDay(noon(year, month, day)), at, locale, t);

    it("today, also when they are later, and yesterday", () => {
      expect(label(2026, 3, 20)).toBe("Today");
      expect(label(2026, 3, 21)).toBe("Today");
      expect(label(2026, 3, 19)).toBe("Yesterday");
    });

    it("by weekday and date for six months, also across New Year", () => {
      expect(label(2026, 3, 18)).toBe("Wed, Mar 18");
      expect(label(2026, 3, 13)).toBe("Fri, Mar 13");
      expect(label(2025, 12, 31)).toBe("Wed, Dec 31");
      expect(label(2025, 9, 21)).toBe("Sun, Sep 21");
    });

    it("by date and year from six months on, also within the year", () => {
      expect(label(2025, 9, 20)).toBe("Sep 20, 2025");
      expect(label(2025, 3, 18)).toBe("Mar 18, 2025");
      expect(label(2026, 3, 18, "en-US", noon(2026, 11, 17))).toBe("Mar 18, 2026");
    });

    // dateHeaderSwitchesFromWeekdayToYearAtSixCalendarMonths
    it("with the year at six calendar months, to the hour", () => {
      const november = new Date(2026, 10, 17, 18).getTime();
      const may = (day: number, hour: number) => dayLabel(new Date(2026, 4, day, hour).getTime(), november, "en-US", t);
      expect(may(17, 18)).toBe("May 17, 2026");
      expect(may(17, 21)).toBe("Sun, May 17");
      expect(may(18, 21)).toBe("Mon, May 18");
      // A heading has the start of its day, so all of the 17th is six months ago.
      expect(label(2026, 5, 17, "en-US", november)).toBe("May 17, 2026");
      expect(label(2026, 5, 18, "en-US", november)).toBe("Mon, May 18");
    });

    it("with the year where the sixth month has no such day", () => {
      expect(label(2025, 8, 31, "en-US", noon(2026, 2, 27))).toBe("Sun, Aug 31");
      expect(label(2025, 8, 31, "en-US", noon(2026, 2, 28))).toBe("Aug 31, 2025");
    });

    it("in the order of the language", () => {
      expect(label(2026, 3, 18, "fr")).toBe("mer. 18 mars");
      expect(label(2025, 3, 18, "fr")).toBe("18 mars 2025");
    });
  });

  it("change at midnight, also when the clock does", () => {
    expect(nextDay(noon(2026, 3, 28))).toBe(startOfDay(noon(2026, 3, 29)));
    expect(nextDay(noon(2026, 3, 29))).toBe(startOfDay(noon(2026, 3, 30)));
    expect(nextDay(noon(2026, 12, 31))).toBe(startOfDay(noon(2027, 1, 1)));
  });
});

describe("the pinned date", () => {
  const below: HeadingPosition = { type: "below" };
  const passed: HeadingPosition = { type: "passed" };
  const approaching = (offset: number): HeadingPosition => ({ type: "approaching", offset });
  const shows = (ids: string[], positions: Record<string, HeadingPosition>, top: string | null = null, days: Record<string, number> = {}) =>
    pinnedDate(ids, new Map(Object.entries(positions)), top, (id) => days[id]);

  it("is not there while the heading itself is", () => {
    expect(shows(["first"], { first: below })).toBeNull();
    expect(shows(["first"], { first: approaching(-10) })).toBeNull();
    expect(shows(["first", "second"], { first: below }, "second")).toBeNull();
    expect(shows(["monday", "tuesday"], { monday: below, tuesday: below }, "tuesday")).toBeNull();
  });

  it("is the last that passed, and the one before it on the way back", () => {
    expect(shows(["first", "second", "third"], { first: passed, second: passed, third: below })).toEqual({ headingId: "second", offset: 0 });
    expect(shows(["first", "second"], { first: passed, second: below })).toEqual({ headingId: "first", offset: 0 });
  });

  it("is pushed away by the next one", () => {
    expect(shows(["first", "second"], { first: passed, second: approaching(-25) })).toEqual({ headingId: "first", offset: -25 });
    expect(shows(["first", "second"], { first: passed, second: passed })).toEqual({ headingId: "second", offset: 0 });
  });

  it("follows the order of the timeline, not the calendar", () => {
    const ids = ["today-first", "yesterday", "today-second"];
    expect(shows(ids, { "today-first": passed, yesterday: passed, "today-second": below })?.headingId).toBe("yesterday");
  });

  it("is never one that is gone", () => {
    expect(shows(["replacement"], { removed: passed, replacement: below })).toBeNull();
    expect(shows([], { removed: passed })).toBeNull();
  });

  it("is the day of the top message, whose heading was not measured", () => {
    const ids = ["first", "second", "third"];
    expect(shows(ids, {}, "second")).toEqual({ headingId: "second", offset: 0 });
    expect(shows(ids, { third: approaching(-12) }, "second")).toEqual({ headingId: "second", offset: -12 });
    expect(shows(["first", "second"], { second: approaching(-8) }, "second")).toEqual({ headingId: "first", offset: -8 });
    expect(shows(["first", "second"], { first: below }, "first")).toBeNull();
  });

  it("does not repeat a day whose heading is on the screen", () => {
    const days = { first: 0, middle: 1, again: 0 };
    const ids = ["first", "middle", "again"];
    expect(shows(ids, { again: below }, "first", days)).toBeNull();
    expect(shows(ids, { again: { type: "offscreenBelow" } }, "first", days)?.headingId).toBe("first");
  });

  it("fades before its top is cut off", () => {
    expect(pinnedOpacity(0)).toBe(1);
    const [early, late] = [pinnedOpacity(-headingPadding / 3), pinnedOpacity((-2 * headingPadding) / 3)];
    expect(1 > early && early > late && late > 0).toBe(true);
    expect(pinnedOpacity(-headingPadding)).toBe(0);
    expect(pinnedOpacity(-headingPadding - 10)).toBe(0);
  });

  it("reads where a heading is", () => {
    expect(headingPosition(100, 50)).toEqual(below);
    expect(headingPosition(50, 50)).toEqual(below);
    expect(headingPosition(25, 50)).toEqual(approaching(-25));
    expect(headingPosition(0, 50)).toEqual(passed);
    expect(headingPosition(-100, 50)).toEqual(passed);
    expect(headingPosition(0, 0)).toEqual(below);
    expect(headingPosition(500 - headingPadding, 56, 500)).toEqual({ type: "offscreenBelow" });
    expect(headingPosition(499 - headingPadding, 56, 500)).toEqual(below);
  });

  it("takes over from the first heading when its label has left", () => {
    const height = 22 + 2 * headingPadding;
    const first = (labelBottom: number) => headingPosition(labelBottom - 22 - headingPadding, height, undefined, true);
    expect(first(60)).toEqual(below);
    expect(first(1)).toEqual(below);
    expect(first(0)).toEqual(passed);
  });
});

describe("the end of what is loaded", () => {
  it("asks once each time it comes near", () => {
    const edge = createPagingEdge();
    expect(edge.enablementChanged(true)).toBe(false);
    expect(edge.visibilityChanged(false, true)).toBe(false);
    expect(edge.visibilityChanged(true, true)).toBe(true);
    expect(edge.visibilityChanged(true, true)).toBe(false);
    expect(edge.visibilityChanged(false, true)).toBe(false);
    expect(edge.visibilityChanged(true, true)).toBe(true);
    edge.disappeared();
    expect(edge.visibilityChanged(true, true)).toBe(true);
  });

  it("waits until it may ask, and does not ask again for that", () => {
    const edge = createPagingEdge();
    expect(edge.visibilityChanged(true, false)).toBe(false);
    expect(edge.enablementChanged(true)).toBe(true);
    expect(edge.enablementChanged(false)).toBe(false);
    expect(edge.enablementChanged(true)).toBe(false);
  });

  it("asks again after a refusal, twice for each time it comes near", () => {
    const edge = createPagingEdge();
    expect(edge.retryRequested(true)).toBe(false);
    edge.visibilityChanged(false, true);
    expect(edge.visibilityChanged(true, true)).toBe(true);
    for (let retry = 0; retry < retryLimit; retry += 1) expect(edge.retryRequested(true)).toBe(true);
    expect(edge.retryRequested(true)).toBe(false);
    edge.visibilityChanged(false, true);
    expect(edge.visibilityChanged(true, true)).toBe(true);
    expect(edge.retryRequested(true)).toBe(true);
  });

  it("is near three screens before it", () => {
    expect(isWithinReach(0, 700)).toBe(true);
    expect(isWithinReach(2099, 700)).toBe(true);
    expect(isWithinReach(2100, 700)).toBe(false);
    expect(isWithinReach(0, 0)).toBe(false);
    expect(isWithinReach(Number.NaN, 700)).toBe(false);
  });
});

describe("the end of the conversation", () => {
  it("is within a few pixels, with all loaded and nothing on its way", () => {
    const end = { distanceToBottom: pinnedThreshold, hasMoreAfter: false, isPaging: false };
    expect(isConversationTail(end)).toBe(true);
    expect(isConversationTail({ ...end, distanceToBottom: pinnedThreshold + 1 })).toBe(false);
    expect(isConversationTail({ ...end, hasMoreAfter: true })).toBe(false);
    expect(isConversationTail({ ...end, isPaging: true })).toBe(false);
  });

  it("is left by the reader's scrolling alone", () => {
    const away = { previous: false, isTail: false, isUserScrolling: true, hasMoreAfter: false };
    expect(movedAwayState(away)).toBe(true);
    expect(movedAwayState({ ...away, isUserScrolling: false })).toBe(false);
    expect(movedAwayState({ ...away, isUserScrolling: false, previous: true })).toBe(true);
    expect(movedAwayState({ ...away, isTail: true, previous: true })).toBe(false);
    expect(movedAwayState({ ...away, isTail: true, hasMoreAfter: true })).toBe(true);
  });

  it("has the button to it while it is out of reach", () => {
    expect(showsScrollDown({ movedAway: false, hasMoreAfter: false, isAtBottom: false })).toBe(false);
    expect(showsScrollDown({ movedAway: true, hasMoreAfter: false, isAtBottom: false })).toBe(true);
    expect(showsScrollDown({ movedAway: false, hasMoreAfter: true, isAtBottom: false })).toBe(true);
    expect(showsScrollDown({ movedAway: false, hasMoreAfter: true, isAtBottom: true })).toBe(false);
  });
});

it("the divider is left out when what it stands for is on the screen anyway", () => {
  const now = { firstUnread: "b", visible: ["a", "b"], openedAtUnread: false };
  expect(suppressesUnreadDivider(now)).toBe(true);
  expect(suppressesUnreadDivider({ ...now, visible: ["a"] })).toBe(false);
  expect(suppressesUnreadDivider({ ...now, openedAtUnread: true })).toBe(false);
  expect(suppressesUnreadDivider({ ...now, firstUnread: null })).toBe(false);
});

describe("the down arrow", () => {
  const key = (timelineAt: number, change: { epoch?: string | null; id?: string; source?: string; system?: boolean } = {}): OrderKey =>
    orderKey({
      sourceMessageIdHex: change.source ?? null,
      sourceEpoch: change.epoch === undefined ? "10" : change.epoch,
      content: { type: change.system ? "system" : "text" },
      timelineAt,
      messageIdHex: change.id ?? "m",
    });
  const page = { first: key(100), last: key(200) };
  const unloaded = (wanted: OrderKey | null, hasMoreAfter = true, loaded: typeof page | null = page) =>
    placementOf({ index: null, visible: { first: 5, last: 9 }, key: wanted, loaded, hasMoreAfter });
  const loaded = (index: number, first: number, last: number) =>
    placementOf({ index, visible: { first, last }, key: null, loaded: page, hasMoreAfter: false });

  it("knows where a loaded message is", () => {
    expect([2, 5, 9, 10].map((index) => loaded(index, 5, 9))).toEqual(["above", "visible", "visible", "below"]);
    expect(placementOf({ index: 3, visible: null, key: null, loaded: page, hasMoreAfter: false })).toBe("unknown");
  });

  it("places one that left the window by its place in the history", () => {
    expect(unloaded(key(50))).toBe("unloadedOlder");
    expect(unloaded(key(250))).toBe("unloadedNewer");
    expect(unloaded(key(250), false)).toBe("unknown");
    expect(unloaded(key(150))).toBe("unknown");
    expect(unloaded(null)).toBe("unknown");
    expect(unloaded(key(250), true, null)).toBe("unknown");
    // A later epoch is newer, whatever its clock says; equal times go by the id.
    expect(unloaded(key(100, { epoch: "11" }))).toBe("unloadedNewer");
    expect(unloaded(key(300, { epoch: "9" }))).toBe("unloadedOlder");
    expect(unloaded(key(200, { id: "n" }))).toBe("unloadedNewer");
    expect(unloaded(key(100, { id: "l" }))).toBe("unloadedOlder");
  });

  it("has MDK's order", () => {
    const expected = [
      key(900, { epoch: null, source: "s" }),
      key(500, { id: "z", system: true }),
      key(1, { id: "a" }),
      key(0, { epoch: "11" }),
      key(0, { epoch: "18446744073709551615" }),
      key(0, { epoch: null }),
    ];
    expect([...expected].reverse().sort(compareKeys)).toEqual(expected);
    expect(keyRange([key(150), key(120), key(180)])).toEqual({ first: key(120), last: key(180) });
    expect(keyRange([])).toBeNull();
  });

  it("goes to the quote's message, then the first unread one, then the latest", () => {
    const stop = (messageIdHex: string, placement: ReturnType<typeof loaded>) => ({ messageIdHex, placement });
    expect(destinationOf(stop("origin", "below"), stop("unread", "below"))).toEqual({ type: "replyOrigin", messageIdHex: "origin" });
    expect(destinationOf(null, stop("unread", "below"))).toEqual({ type: "firstUnread", messageIdHex: "unread" });
    expect(destinationOf(stop("origin", "visible"), stop("unread", "unloadedNewer"))).toEqual({ type: "firstUnread", messageIdHex: "unread" });
    expect(destinationOf(stop("origin", "unloadedOlder"), stop("unread", "above"))).toEqual({ type: "latest" });
    expect(destinationOf(stop("origin", "unknown"), null)).toEqual({ type: "latest" });
    expect(destinationOf(null, null)).toEqual({ type: "latest" });
  });

  it("passes a stop only after it was on the screen or ahead", () => {
    expect((["above", "unloadedOlder", "visible", "below", "unloadedNewer", "unknown"] as const).map((placement) => [
      isPassed(placement), isAhead(placement), isOnScreenOrAhead(placement),
    ])).toEqual([
      [true, false, false], [true, false, false], [false, false, true], [false, true, true], [false, true, true], [false, false, false],
    ]);
    expect(hasPassed("above", false)).toBe(false);
    expect(hasPassed("above", true)).toBe(true);
    expect(hasPassed("below", true)).toBe(false);
  });
});

describe("a run of messages", () => {
  const start = seconds(noon(2026, 3, 16));
  const from = (id: string, sender: string, after: number, change: Partial<ConversationMessage["timeline"]> = {}) =>
    message(id, start + after, { sender, direction: "received", ...change });
  const runs = (messages: ConversationMessage[], boundary: string | null = null) =>
    [...clusterPositions(messages, boundary).values()].map(({ startsCluster, endsCluster }) =>
      startsCluster ? (endsCluster ? "alone" : "first") : endsCluster ? "last" : "middle",
    );

  it("is from one person, with short pauses, on one day", () => {
    expect(runs([from("a", "ana", 0), from("b", "ANA", 300), from("c", "ana", 600)])).toEqual(["first", "middle", "last"]);
    expect(runs([from("a", "ana", 0), from("b", "ana", 301)])).toEqual(["alone", "alone"]);
    expect(runs([from("a", "ana", 0), from("b", "ben", 1)])).toEqual(["alone", "alone"]);
    expect(runs([from("a", "ana", 10), from("b", "ana", 0)])).toEqual(["alone", "alone"]);
    const midnight = 12 * 3600;
    expect(runs([from("a", "ana", midnight - 1), from("b", "ana", midnight + 1)])).toEqual(["alone", "alone"]);
  });

  it("is of all own messages, also those of a linked device", () => {
    const own = { direction: "sent" };
    expect(runs([from("a", "me", 0, own), from("b", "other", 1, own)])).toEqual(["first", "last"]);
  });

  it("is broken by the divider, and by what is no message", () => {
    expect(runs([from("a", "ana", 0), from("b", "ana", 1), from("c", "ana", 2)], "b")).toEqual(["alone", "first", "last"]);
    expect(runs([from("a", "ana", 0), from("b", "ana", 1, { content: { type: "system" } }), from("c", "ana", 2)])).toEqual(["alone", "alone", "alone"]);
  });
});
