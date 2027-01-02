// SPDX-License-Identifier: AGPL-3.0-only
// After whitenoise-mac/whitenoise-macTests/ChatListSearchTests.swift. The search itself is the core's
// (chats/list/search.rs).
import { describe, expect, it } from "vitest";
import { unfilteredQuery } from "./chatListQuery";

describe("a tab's list", () => {
  it("is the whole view, or the part of it that meets a condition", () => {
    expect(unfilteredQuery("left")).toEqual({ view: "left", filter: [] });
    expect(unfilteredQuery("chats", "pendingInvite")).toEqual({
      view: "chats",
      filter: [{ type: "condition", condition: "pendingInvite" }],
    });
  });
});
