// SPDX-License-Identifier: AGPL-3.0-only
// What the call log's rows say (boards 1.7.1 and 2.1.6).
import { describe, expect, it } from "vitest";
import type { CallLogEntry } from "../../../backend/backend";
import { t } from "../../../i18n";
import { detailLabel, detailTime, directionIcon, durationLabel, isMissed, listLabel } from "./format";

type Row = Pick<CallLogEntry, "direction" | "outcome" | "video">;
const row = (direction: Row["direction"], outcome: Row["outcome"], video = false): Row => ({ direction, outcome, video });

describe("a row of the list (1.7.1)", () => {
  it.each([
    [row("outgoing", "answered"), false, "Outgoing"],
    [row("outgoing", "notAnswered"), false, "Outgoing"],
    [row("incoming", "answered"), false, "Incoming"],
    [row("incoming", "missed"), false, "Missed"],
    [row("incoming", "declined"), false, "Declined"],
    [row("incoming", "answered"), true, "Incoming group call"],
    [row("outgoing", "answered"), true, "Outgoing group call"],
    [row("incoming", "missed"), true, "Missed group call"],
  ] as const)("%o in a group: %s says %s", (entry, group, text) => {
    expect(listLabel(entry, group, t)).toBe(text);
  });

  it("is red and in Missed only when an incoming call was not taken", () => {
    expect(isMissed(row("incoming", "missed"))).toBe(true);
    for (const other of [row("incoming", "declined"), row("outgoing", "notAnswered"), row("incoming", "answered")]) {
      expect(isMissed(other)).toBe(false);
    }
  });

  it("points up and right for one's own call, down and left for one that came in", () => {
    expect(directionIcon(row("outgoing", "answered"))).toBe("arrow-up-right");
    expect(directionIcon(row("incoming", "missed"))).toBe("arrow-down-left");
  });
});

describe("a row of the Recent calls (2.1.6)", () => {
  it.each([
    [row("outgoing", "answered"), "Outgoing voice call"],
    [row("incoming", "answered", true), "Incoming video call"],
    [row("incoming", "missed"), "Missed voice call"],
    [row("incoming", "declined", true), "Declined video call"],
    [row("outgoing", "notAnswered", true), "Outgoing video call"],
  ] as const)("%o says %s", (entry, text) => {
    expect(detailLabel(entry, t)).toBe(text);
  });

  it("says when: today, yesterday, or the day, with the time", () => {
    const now = new Date(2026, 11, 5, 21, 40);
    expect(detailTime(new Date(2026, 11, 5, 13, 10).getTime(), now, "en-GB", t)).toBe("Today 13:10");
    expect(detailTime(new Date(2026, 11, 4, 8, 15).getTime(), now, "en-GB", t)).toBe("Yesterday 08:15");
    expect(detailTime(new Date(2026, 10, 18, 19, 2).getTime(), now, "en-GB", t)).toBe("18 Nov 19:02");
    expect(detailTime(new Date(2025, 10, 18, 19, 2).getTime(), now, "en-GB", t)).toBe("18 Nov 2025 19:02");
  });

  it("says how long a taken call lasted, and nothing for one that was not taken", () => {
    expect(durationLabel(null, t)).toBe("");
    expect(durationLabel(undefined, t)).toBe("");
    expect(durationLabel(45, t)).toBe("45 s");
    expect(durationLabel(12 * 60 + 10, t)).toBe("12 min");
    expect(durationLabel(65 * 60, t)).toBe("1 h 5 min");
  });
});
