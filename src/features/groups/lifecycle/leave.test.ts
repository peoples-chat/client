// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it, vi } from "vitest";
import { BackendError } from "../../../backend/call";
import { GroupChangeAdvisoryDeclined } from "./advisory";
import {
  adminHandoffCandidates,
  cancelBlockedLeave,
  cancelLeaveMessage,
  chatRowStatus,
  destructiveAction,
  destructiveActionFor,
  isLeaveBlocked,
  isSoleRemainingMember,
  lastAdminResolution,
  type LeaveState,
  leaveBlocker,
  leaveChat,
  leaveGuidance,
  offersCancelLeave,
  shouldSelfDemoteBeforeLeave,
} from "./leave";

const notBlocked = new BackendError({ code: "LeaveNotBlocked", groupIdHex: "ab" });

describe("a leave that cannot finish", () => {
  it("is a pending one that is blocked", () => {
    expect(isLeaveBlocked({ leaveRequestPending: true, leaveBlocked: true })).toBe(true);
    expect(isLeaveBlocked({ leaveRequestPending: false, leaveBlocked: true })).toBe(false);
    expect(offersCancelLeave({ leaveRequestPending: true, leaveBlocked: true, canCancelLeave: false })).toBe(false);
    expect(offersCancelLeave({ leaveRequestPending: true, leaveBlocked: true, canCancelLeave: true })).toBe(true);
  });

  it.each([
    ["rejoined", async () => {}, "You're still in this group"],
    ["noLongerBlocked", () => Promise.reject(notBlocked), "This leave is no longer blocked."],
    ["failed", () => Promise.reject(new BackendError({ code: "RuntimeBusy" })), null],
  ])("is cancelled: %s, and read again either way", async (type, cancel, message) => {
    const refresh = vi.fn(async () => {});
    const outcome = await cancelBlockedLeave(cancel, refresh);
    expect(outcome.type).toBe(type);
    expect(cancelLeaveMessage(outcome)).toBe(message);
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it("says nothing when who asked is gone", async () => {
    const controller = new AbortController();
    const refresh = async () => controller.abort();
    const outcome = await cancelBlockedLeave(() => Promise.reject(notBlocked), refresh, controller.signal);
    expect(outcome).toEqual({ type: "cancelled" });
  });
});

const ready: LeaveState = {
  membershipEnded: false,
  leaveRequestPending: false,
  canLeave: true,
  requiresSelfDemotion: false,
  blockedMessage: "Blocked",
};

function steps(states: (Partial<LeaveState> | Error)[], change: Partial<Parameters<typeof leaveChat>[0]> = {}) {
  return {
    isCurrent: () => true,
    readState: vi.fn(async () => {
      const next = states.shift() ?? {};
      if (next instanceof Error) throw next;
      return { ...ready, ...next };
    }),
    selfDemote: vi.fn(async () => {}),
    leave: vi.fn(async () => {}),
    ...change,
  };
}

describe("leaving", () => {
  it("leaves, and steps down first only when it has to", async () => {
    const plain = steps([{}]);
    expect(await leaveChat(plain)).toEqual({ type: "left" });
    expect(plain.selfDemote).not.toHaveBeenCalled();
    const order: string[] = [];
    const admin = steps([{ requiresSelfDemotion: true }], {
      selfDemote: async () => order.push("step down"),
      leave: async () => order.push("leave"),
    });
    expect(await leaveChat(admin)).toEqual({ type: "left" });
    expect(order).toEqual(["step down", "leave"]);
  });

  it("does nothing again what is settled, or what is blocked", async () => {
    const pending = steps([{ leaveRequestPending: true }]);
    expect(await leaveChat(pending)).toEqual({ type: "pending" });
    expect(await leaveChat(steps([{ membershipEnded: true, leaveRequestPending: true }]))).toEqual({ type: "left" });
    expect(await leaveChat(steps([{ canLeave: false }]))).toEqual({ type: "blocked", message: "Blocked" });
    expect(pending.leave).not.toHaveBeenCalled();
  });

  it("reads what a failure left rather than taking it as either", async () => {
    const leave = () => Promise.reject(new Error("publish"));
    expect(await leaveChat(steps([{}, { leaveRequestPending: true }], { leave }))).toEqual({ type: "pending" });
    expect(await leaveChat(steps([{}, { membershipEnded: true }], { leave }))).toEqual({ type: "left" });
    expect(await leaveChat(steps([{}, {}], { leave }))).toEqual({ type: "failed" });
    expect(await leaveChat(steps([{}, new Error("read")], { leave }))).toEqual({ type: "failed" });
  });

  it("takes a leave that was asked for already as pending, also when the state does not say so", async () => {
    const leave = () => Promise.reject(new BackendError({ code: "LeaveAlreadyRequested", groupIdHex: "aa" }));
    expect(await leaveChat(steps([{}, {}], { leave }))).toEqual({ type: "pending" });
  });

  it("notes that the user waits with the step down", async () => {
    const selfDemote = () => Promise.reject(new GroupChangeAdvisoryDeclined("catchingUp"));
    const result = await leaveChat(steps([{ requiresSelfDemotion: true }], { selfDemote }));
    expect(result).toEqual({
      type: "waited",
      title: "This chat may be out of date",
      message: "Group not changed. Try again once this chat has synced.",
    });
  });

  it("stops after a switch of accounts", async () => {
    let current = true;
    const switched = steps([{ requiresSelfDemotion: true }], {
      isCurrent: () => current,
      selfDemote: vi.fn(async () => {
        current = false;
      }),
    });
    expect(await leaveChat(switched)).toEqual({ type: "cancelled" });
    expect(switched.leave).not.toHaveBeenCalled();
  });
});

const eligible = {
  canLeave: true,
  requiresSelfDemoteBeforeLeave: false,
  leaveRequestPending: false,
  isLastAdmin: false,
};
const lastAdmin = { ...eligible, canLeave: false, requiresSelfDemoteBeforeLeave: true, isLastAdmin: true };
const member = (change: object) => ({ memberIdHex: "a", isSelf: false, isAdmin: false, canPromote: false, ...change });

describe("what can be offered", () => {
  it("is blocked for a reason", () => {
    expect(leaveBlocker("left", lastAdmin)).toBeNull();
    expect(leaveBlocker("member", eligible)).toBeNull();
    expect(leaveBlocker("member", { ...lastAdmin, isLastAdmin: false })).toBeNull();
    expect(leaveBlocker("member", { ...eligible, leaveRequestPending: true })).toBe("pending");
    expect(leaveBlocker("member", lastAdmin)).toBe("lastAdmin");
    expect(leaveBlocker("member", { ...eligible, canLeave: false })).toBe("unavailable");
    expect(shouldSelfDemoteBeforeLeave(lastAdmin)).toBe(false);
  });

  it("hands over, deletes, or is stuck, for a last admin", () => {
    const self = member({ isSelf: true, isAdmin: true });
    const promotable = member({ canPromote: true });
    expect(adminHandoffCandidates([self, promotable, member({ isAdmin: true, canPromote: true })])).toEqual([promotable]);
    expect(lastAdminResolution([self, promotable])).toBe("handOffAdmin");
    expect(lastAdminResolution([self])).toBe("deleteLocally");
    expect(isSoleRemainingMember([])).toBe(true);
    expect(lastAdminResolution([self, member({})])).toBe("blocked");
    expect(leaveGuidance("member", lastAdmin, "active", "handOffAdmin")).toContain("pick who takes over");
    expect(leaveGuidance("member", lastAdmin, "active", "deleteLocally")).toContain("Remove it from this device");
    expect(leaveGuidance("member", lastAdmin, "active", "blocked")).toContain("Invite someone");
    expect(leaveGuidance("member", eligible, "active", "blocked")).toBeNull();
    const unavailable = { ...eligible, canLeave: false };
    expect(leaveGuidance("member", unavailable, "active", "blocked")).toContain("isn't available");
  });

  it.each(["ending", "ended"] as const)("has nothing to explain in a group that is %s", (lifecycle) => {
    const states = [lastAdmin, { ...eligible, canLeave: false }, { ...eligible, leaveRequestPending: true }];
    for (const state of states) {
      for (const resolution of ["handOffAdmin", "deleteLocally", "blocked"] as const) {
        expect(leaveGuidance("member", state, lifecycle, resolution)).toBeNull();
      }
    }
  });

  it("never lets a member drop a chat the others go on writing in", () => {
    expect(destructiveAction("member", false)).toBe("leave");
    expect(destructiveAction("member", true)).toBeNull();
    expect(destructiveAction("left", true)).toBe("deleteLocally");
    expect(destructiveAction("removed", false)).toBe("deleteLocally");
    expect(destructiveAction("member", false, "ending")).toBeNull();
    expect(destructiveAction("member", true, "ended")).toBe("deleteLocally");
    expect(destructiveActionFor("member", lastAdmin, "active", "deleteLocally")).toBe("deleteLocally");
    expect(destructiveActionFor("member", lastAdmin, "active", "blocked")).toBe("leave");
    expect(destructiveActionFor("member", eligible, "active", "deleteLocally")).toBe("leave");
  });

  it("shows one badge, of the greatest fact", () => {
    expect(chatRowStatus("member", false, false)).toBeNull();
    expect(chatRowStatus("member", false, true)).toEqual({ type: "pendingInvite" });
    expect(chatRowStatus("member", true, true)).toEqual({ type: "leaving" });
    expect(chatRowStatus("left", true, true)).toEqual({ type: "membershipEnded", membership: "left" });
    expect(chatRowStatus("left", true, true, "ended")).toEqual({ type: "groupLifecycle", lifecycle: "ended" });
  });
});
