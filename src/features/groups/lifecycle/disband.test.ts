// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it, vi } from "vitest";
import type { DisbandRequest } from "../../../backend/backend";
import { BackendError, unwrap } from "../../../backend/call";
import { createFakeBackend, fakePeople } from "../../../backend/fake";
import { AdvisoryPrompter } from "./advisory";
import {
  blockerMessage,
  canEndGroup,
  composerNotice,
  disbandFailureMessage,
  disbandState,
  disbandStatus,
  endGroupErrorMessage,
  endingBadge,
  type GroupDisbandState,
  groupLifecycle,
  mergingRequest,
  showsEndGroup,
} from "./disband";
import { GroupEnding } from "./endGroup";
import { lastAdminResolution, leaveGuidance } from "./leave";

const pending: DisbandRequest = { type: "pending", requestedAtMs: 1 };
const failed: DisbandRequest = { type: "failed", requestedAtMs: 1, reason: "noLongerAdmin" };

const state = (change: Partial<GroupDisbandState> = {}): GroupDisbandState => ({
  lifecycle: "active",
  isSelfAdmin: true,
  canDisband: true,
  canEnableDisbanding: false,
  blockerCount: 0,
  request: null,
  ...change,
});

describe("where a group stands", () => {
  it("is ended before it is ending", () => {
    expect(groupLifecycle({ lifecycleState: "stable", disbanding: false })).toBe("active");
    expect(groupLifecycle({ lifecycleState: "stable", disbanding: true })).toBe("ending");
    expect(groupLifecycle({ lifecycleState: "disbanded", disbanding: true })).toBe("ended");
  });

  it("has its words", () => {
    expect(composerNotice("active")).toBeNull();
    expect(composerNotice("ending")).toBe("This group is ending. New messages are disabled.");
    expect(composerNotice("ended")).toBe("This group has ended. New messages are disabled.");
    expect([endingBadge("active"), endingBadge("ending"), endingBadge("ended")]).toEqual([null, "Ending", null]);
  });

  const management = {
    lifecycleState: "stable" as const,
    disbanding: false,
    isSelfAdmin: true,
    canDisband: false,
    canEnableDisbanding: true,
    disbandingBlockers: ["a", "b"],
    disbandRequest: null,
  };

  it("counts what either the state or the record knows, and a failure most", () => {
    expect(disbandState(management)).toEqual(
      state({ canDisband: false, canEnableDisbanding: true, blockerCount: 2 }),
    );
    const record = { disbanding: true, disbanded: false, disbandRequest: failed };
    expect(disbandState({ ...management, disbandRequest: pending }, record)).toMatchObject({
      lifecycle: "ending",
      request: failed,
    });
    expect(disbandState(management, { ...record, disbanded: true }).lifecycle).toBe("ended");
    expect(disbandState(management, { disbanding: false, disbanded: false, disbandRequest: pending }).request).toBe(pending);
  });

  it("reports an end first, and a failure before what is pending", () => {
    expect(disbandStatus(state())).toEqual({ type: "none" });
    expect(disbandStatus(state({ lifecycle: "ending", request: pending }))).toEqual({ type: "pending" });
    expect(disbandStatus(state({ lifecycle: "ending", request: failed }))).toEqual({
      type: "failed",
      reason: "noLongerAdmin",
    });
    expect(disbandStatus(state({ lifecycle: "ended", request: failed }))).toEqual({ type: "disbanded" });
  });
});

describe("what is offered", () => {
  it("is to an admin of an active group", () => {
    expect(canEndGroup(state())).toBe(true);
    expect(canEndGroup(state({ canDisband: false, canEnableDisbanding: true }))).toBe(true);
    expect(canEndGroup(state({ canDisband: false }))).toBe(false);
    expect(canEndGroup(state({ isSelfAdmin: false }))).toBe(false);
    expect(canEndGroup(state({ lifecycle: "ending" }))).toBe(false);
  });

  it("stays in sight with the reason when others have to update", () => {
    const blocked = state({ canDisband: false, blockerCount: 2 });
    expect(showsEndGroup(blocked)).toBe(true);
    expect(blockerMessage(blocked)).toBe("2 members must update peoples.chat before you can end this group.");
    expect(blockerMessage({ ...blocked, blockerCount: 1 })).toContain("1 member must");
    expect(blockerMessage(state({ blockerCount: 2 }))).toBeNull();
    expect(blockerMessage({ ...blocked, isSelfAdmin: false })).toBeNull();
    expect(showsEndGroup(state({ request: failed }))).toBe(false);
  });

  it("follows an accepted request until the group reports one", () => {
    expect(mergingRequest(state(), null)).toEqual(state());
    expect(mergingRequest(state(), pending)).toMatchObject({ lifecycle: "ending", canDisband: false, request: pending });
    expect(mergingRequest(state(), failed)).toMatchObject({ lifecycle: "active", canDisband: false, request: failed });
    const reported = state({ request: failed });
    expect(mergingRequest(reported, pending)).toBe(reported);
  });
});

it("has its words for what goes wrong", () => {
  expect(disbandFailureMessage("noLongerAdmin")).toContain("no longer an admin");
  expect(disbandFailureMessage("noLongerMember")).toContain("no longer a member");
  const message = (error: ConstructorParameters<typeof BackendError>[0]) => endGroupErrorMessage(new BackendError(error));
  expect(message({ code: "DisbandingUnsupportedMembers", groupIdHex: "ab", memberIdsHex: ["a", "b", "c"] })).toContain(
    "3 members must update",
  );
  expect(message({ code: "DisbandingNotEnabled", groupIdHex: "ab" })).toBe("Group ending isn't ready yet. Try again.");
  expect(message({ code: "GroupDisbanding", groupIdHex: "ab" })).toContain("is ending");
  expect(message({ code: "Runtime", details: "PRIVATE" })).not.toContain("PRIVATE");
});

describe("ending a group", () => {
  async function group() {
    const backend = createFakeBackend();
    const account = fakePeople[0]?.accountIdHex ?? "";
    const { scopeId } = await unwrap(backend.commands.activateAccountScope(account));
    const { created } = await unwrap(backend.commands.createGroup(scopeId, "Club", [fakePeople[1]?.npub ?? ""], {}));
    const id = created?.groupIdHex ?? "";
    const read = async () => {
      const { managementState, details } = await unwrap(backend.commands.groupConversationSnapshot(scopeId, id));
      return disbandState(managementState, details.group);
    };
    return { backend, account, scopeId, id, read };
  }

  it("makes it one that can be ended first, and reads it again", async () => {
    const { backend, scopeId, id, read } = await group();
    const groupDidChange = vi.fn(async () => {});
    const ending = new GroupEnding(backend, scopeId, id, { groupDidChange });
    const before = await read();
    expect(await ending.endGroup(before, null)).toBe(true);
    expect(backend.calls("enableGroupDisbanding")).toHaveLength(1);
    expect(backend.calls("disbandGroup")).toHaveLength(1);
    expect(groupDidChange).toHaveBeenCalledTimes(1);
    expect(ending.alert).toBeNull();
    // What was read before the group's state followed does not offer it again.
    expect(canEndGroup(ending.reconciled(before))).toBe(false);
    const after = await read();
    expect(disbandStatus(after)).toEqual({ type: "pending" });
    ending.snapshotDidChange(after);
    expect(ending.reconciled(before)).toBe(before);
  });

  it("explains no leave once it was accepted, also while what was read is still active", async () => {
    const { backend, scopeId, id, read } = await group();
    const ending = new GroupEnding(backend, scopeId, id);
    const before = await read();
    const { managementState } = await unwrap(backend.commands.groupConversationSnapshot(scopeId, id));
    const guidance = () => {
      const { lifecycle } = ending.reconciled(before);
      return leaveGuidance("member", managementState, lifecycle, lastAdminResolution(managementState.memberActions));
    };
    expect(guidance()).toContain("pick who takes over");
    expect(await ending.endGroup(before, null)).toBe(true);
    expect(before.lifecycle).toBe("active");
    expect(guidance()).toBeNull();
  });

  it("tells that it runs until the group was read again", async () => {
    const { backend, scopeId, id, read } = await group();
    const order: unknown[] = [];
    let finishReading = () => {};
    const ending = new GroupEnding(backend, scopeId, id, {
      async groupDidChange() {
        order.push("reading");
        await new Promise<void>((resolve) => {
          finishReading = resolve;
        });
        order.push("read");
      },
      onEndingChanged: (isEnding) => order.push(isEnding),
    });
    const seen: boolean[] = [];
    const unsubscribe = ending.subscribe(() => seen.push(ending.current().isEnding));
    const run = ending.endGroup(await read(), null);
    await vi.waitFor(() => expect(order).toEqual([true, "reading"]));
    // The request shows before the group was read again.
    expect(ending.current()).toMatchObject({ isEnding: true, accepted: { type: "pending" } });
    expect(await ending.dismissFailure()).toBe(false);
    finishReading();
    expect(await run).toBe(true);
    expect(order).toEqual([true, "reading", "read", false]);
    expect(seen).toEqual([true, true, false]);
    unsubscribe();
    ending.snapshotDidChange(await read());
    expect(ending.current().accepted).toBeNull();
    expect(seen).toHaveLength(3);
  });

  it("tells that it stopped also when it failed or the group could not be read", async () => {
    const { backend, account, scopeId, id, read } = await group();
    backend.setGroupLifecycle(account, id, { disbandingBlockers: ["c".repeat(64)] });
    const onEndingChanged = vi.fn();
    const groupDidChange = () => Promise.reject(new Error("read"));
    const ending = new GroupEnding(backend, scopeId, id, { groupDidChange, onEndingChanged });
    await expect(ending.endGroup(await read(), null)).rejects.toThrow("read");
    expect(onEndingChanged.mock.calls).toEqual([[true], [false]]);
    const alerts: unknown[] = [];
    ending.subscribe(() => alerts.push(ending.alert));
    ending.clearAlert();
    ending.clearAlert();
    expect(alerts).toEqual([null]);
  });

  it("tells that a failure is being dismissed, which is no run", async () => {
    const { backend, account, scopeId, id } = await group();
    backend.setGroupLifecycle(account, id, { disbandRequest: failed });
    const onEndingChanged = vi.fn();
    const ending = new GroupEnding(backend, scopeId, id, { onEndingChanged });
    const seen: boolean[] = [];
    ending.subscribe(() => seen.push(ending.current().isDismissingFailure));
    expect(await ending.dismissFailure()).toBe(true);
    expect([seen[0], seen.at(-1)]).toEqual([true, false]);
    expect(onEndingChanged).not.toHaveBeenCalled();
  });

  it("asks once for both changes", async () => {
    const { backend, scopeId, id, read } = await group();
    backend.fail("enableGroupDisbanding", { code: "GroupCatchingUp", groupIdHex: id });
    backend.fail("disbandGroup", { code: "GroupCatchingUp", groupIdHex: id });
    const prompter = new AdvisoryPrompter();
    const asked = vi.fn();
    prompter.subscribe(() => {
      const prompt = prompter.current();
      if (!prompt) return;
      asked();
      prompter.resolve(prompt.id, true);
    });
    expect(await new GroupEnding(backend, scopeId, id).endGroup(await read(), prompter)).toBe(true);
    expect(asked).toHaveBeenCalledTimes(1);
    expect(backend.calls("acknowledgeGroupCatchingUp")).toHaveLength(2);
  });

  it("notes that the user waits, which is no failure", async () => {
    const { backend, scopeId, id, read } = await group();
    backend.fail("enableGroupDisbanding", { code: "GroupCommitUndelivered", groupIdHex: id });
    const ending = new GroupEnding(backend, scopeId, id);
    expect(await ending.endGroup(await read(), null)).toBe(false);
    expect(ending.alert?.title).toBe("Last group change not delivered");
    expect(backend.calls("disbandGroup")).toEqual([]);
  });

  it("says why it cannot", async () => {
    const { backend, account, scopeId, id, read } = await group();
    backend.setGroupLifecycle(account, id, { disbandingBlockers: ["c".repeat(64)] });
    const ending = new GroupEnding(backend, scopeId, id);
    expect(await ending.endGroup(await read(), null)).toBe(false);
    expect(ending.alert).toEqual({
      title: "Couldn't end group",
      message: "1 member must update peoples.chat before you can end this group.",
    });
    expect(await ending.endGroup(state({ canDisband: false }), null)).toBe(false);
    expect(ending.alert?.message).toBe("This group can't be ended right now.");
    expect(backend.calls("enableGroupDisbanding")).toEqual([]);
  });

  it("waits for another change of the group", async () => {
    const { backend, scopeId, id, read } = await group();
    const ending = new GroupEnding(backend, scopeId, id, { isOtherChangeInFlight: () => true });
    expect(await ending.endGroup(await read(), null)).toBe(false);
    expect(backend.calls("enableGroupDisbanding")).toEqual([]);
  });

  it("dismisses a failure, once", async () => {
    const { backend, account, scopeId, id, read } = await group();
    backend.setGroupLifecycle(account, id, { disbandRequest: failed });
    expect(disbandStatus(await read())).toMatchObject({ type: "failed" });
    const ending = new GroupEnding(backend, scopeId, id);
    expect(await ending.dismissFailure()).toBe(true);
    expect(await ending.dismissFailure()).toBe(false);
    expect(disbandStatus(await read())).toEqual({ type: "none" });
    backend.fail("acknowledgeDisbandFailure", { code: "Runtime", details: "PRIVATE" });
    expect(await ending.dismissFailure()).toBe(false);
    expect(ending.alert?.title).toBe("Couldn't dismiss group status");
    expect(ending.alert?.message).not.toContain("PRIVATE");
    expect(ending.isBusy).toBe(false);
  });
});
