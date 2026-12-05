// SPDX-License-Identifier: AGPL-3.0-only
// The block list of an account scope: what it shows, and which changes it allows when.
import { afterEach, describe, expect, it } from "vitest";
import { createFakeBackend, fakePeople } from "../../backend/fake";
import { toasts } from "../../ui";
import { blockListOf, createBlockList } from "./blockList";

const [self, ana, ben] = fakePeople.map(({ accountIdHex }) => accountIdHex) as [string, string, string];

afterEach(() => toasts.dismiss());

async function opened() {
  const backend = createFakeBackend();
  const answer = await backend.commands.activateAccountScope(self);
  if (answer.status !== "ok") throw new Error("no scope");
  const list = createBlockList(backend, answer.data.scopeId);
  const stop = list.subscribe(() => {});
  await expect.poll(() => list.state().loaded).toBe(true);
  return { backend, list, stop, scopeId: answer.data.scopeId };
}

describe("the block list", () => {
  it("follows MDK's list, also changes from another device", async () => {
    const { backend, list } = await opened();
    expect(list.isBlocked(ana)).toBe(false);
    backend.setBlockedUsers([ana]);
    await expect.poll(() => list.isBlocked(ana.toUpperCase())).toBe(true);
  });

  it("is one for each scope", async () => {
    const backend = createFakeBackend();
    expect(blockListOf(backend, "1")).toBe(blockListOf(backend, "1"));
    expect(blockListOf(backend, "1")).not.toBe(blockListOf(backend, "2"));
  });

  it("blocks and unblocks, one change at a time", async () => {
    const { backend, list } = await opened();
    const gate = backend.hold("blockUser");
    const blocking = list.setBlocked(true, ana);
    expect(list.state().saving).toEqual({ accountIdHex: ana, blocked: true });
    // Nothing else while it publishes.
    expect(await list.setBlocked(true, ben)).toBe("refused");
    gate.release();
    expect(await blocking).toBe("done");
    expect(list.isBlocked(ana)).toBe(true);
    expect(await list.setBlocked(false, ana)).toBe("done");
    expect(list.isBlocked(ana)).toBe(false);
    expect(backend.calls("blockUser")).toHaveLength(1);
  });

  it("holds an uncertain change: only the same change again, by Retry", async () => {
    const { backend, list } = await opened();
    backend.fail("blockUser", { code: "BlockPublicationUncertain" });
    expect(await list.setBlocked(true, ana)).toBe("uncertain");
    expect(list.state().uncertain).toEqual({ accountIdHex: ana, blocked: true });
    expect(list.state().error).toBe(
      "The block-list update could not be confirmed. Retry the same change to check its status.",
    );
    // Not the other way, and nobody else.
    expect(await list.setBlocked(false, ana)).toBe("refused");
    expect(await list.setBlocked(true, ben)).toBe("refused");
    await list.retry();
    expect(list.isBlocked(ana)).toBe(true);
    expect(list.state().uncertain).toBeNull();
    expect(list.state().error).toBeNull();
  });

  it("says why a change failed, and says it in words", async () => {
    const { backend, list } = await opened();
    backend.fail("blockUser", { code: "BlockListUnavailable" });
    expect(await list.setBlocked(true, ana)).toBe("failed");
    expect(list.state().error).toBe("The block list is unavailable. Please try again.");
    expect(list.state().uncertain).toBeNull();
  });

  it("Block and Report reports after the block, with no reason the user chose", async () => {
    const { backend, list } = await opened();
    backend.setModerationReporting(true);
    await list.block(ana, true);
    expect(list.isBlocked(ana)).toBe(true);
    expect(backend.calls("submitModerationReport").map((call) => call.slice(1))).toEqual([
      [ana, "other", "", "blockAndReport"],
    ]);
    expect(toasts.active()?.title).toBe("Report submitted");
  });

  it("a block that failed sends no report, and says so", async () => {
    const { backend, list } = await opened();
    backend.setModerationReporting(true);
    backend.fail("blockUser", { code: "BlockListUnavailable" });
    await list.block(ana, true);
    expect(backend.calls("submitModerationReport")).toEqual([]);
    expect(toasts.active()).toMatchObject({ title: "Couldn't block user", message: "The block list is unavailable. Please try again." });
    // A later block of its own reports nothing.
    await list.block(ana, false);
    expect(backend.calls("submitModerationReport")).toEqual([]);
  });

  it("a report that failed is said, and the block stays", async () => {
    const { list } = await opened();
    await list.block(ana, true);
    expect(list.isBlocked(ana)).toBe(true);
    expect(toasts.active()).toMatchObject({ title: "Report not sent" });
  });

  it("keeps the last list while it cannot be read, and changes nothing meanwhile", async () => {
    const { backend, list, stop } = await opened();
    backend.setBlockedUsers([ana]);
    await expect.poll(() => list.isBlocked(ana)).toBe(true);
    stop();
    backend.refuse("openBlockedUsers");
    list.subscribe(() => {});
    await expect.poll(() => list.state().error).not.toBeNull();
    expect(list.isBlocked(ana)).toBe(true);
    expect(list.canMutate(ben)).toBe(false);
    // It is opened again by itself.
    await expect.poll(() => list.state().loaded, { timeout: 5000 }).toBe(true);
  });
});
