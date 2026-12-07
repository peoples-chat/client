// SPDX-License-Identifier: AGPL-3.0-only
// Who "Add people" lists and when the call is full (#1067).
import { describe, expect, it } from "vitest";
import { callIsFull, notInCall } from "./AddPeopleSheet";

const member = (memberIdHex: string, isSelf = false) => ({ memberIdHex, isSelf });

describe("Add people", () => {
  it("lists the group's other members who are not in the call, in the group's order", () => {
    const members = [member("aa", true), member("BB"), member("cc"), member("dd")];
    expect(notInCall(members, [{ accountIdHex: "bb" }])).toEqual(["cc", "dd"]);
    expect(notInCall(members, [])).toEqual(["BB", "cc", "dd"]);
    expect(notInCall(members, [{ accountIdHex: "bb" }, { accountIdHex: "cc" }, { accountIdHex: "dd" }])).toEqual([]);
  });

  it("finds the call full with this account and three others in it", () => {
    expect(callIsFull([1, 2])).toBe(false);
    expect(callIsFull([1, 2, 3])).toBe(true);
  });
});
