// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from "vitest";
import { unwrap } from "../../backend/call";
import { unfilteredQuery } from "../../backend/chatListQuery";
import { followChatList } from "../../backend/chatList";
import type { PresentedChatRow } from "../../backend/backend";
import { createFakeBackend } from "../../backend/fake";
import { createScopeOwner } from "./scope";

async function setUp() {
  const backend = createFakeBackend();
  const { accounts } = await unwrap(backend.commands.listAccounts());
  const [ava, bo] = accounts;
  if (!ava || !bo) throw new Error("The fake has no accounts");
  let activeAccountRef: string | null = ava.label;
  const listeners = new Set<() => void>();
  const session = {
    state: () => ({ activeAccountRef }) as ReturnType<Parameters<typeof createScopeOwner>[1]["state"]>,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
  const owner = createScopeOwner(backend, session);
  const switchTo = (label: string | null) => {
    activeAccountRef = label;
    for (const listener of [...listeners]) listener();
  };
  return { backend, owner, ava, bo, switchTo };
}

const settled = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("the scope's one owner", () => {
  it("activates once for every screen that reads it, and is loading while none does", async () => {
    const { backend, owner, ava } = await setUp();
    expect(owner.state()).toEqual({ status: "loading" });
    const stops = [owner.subscribe(() => {}), owner.subscribe(() => {}), owner.subscribe(() => {})];
    await settled();
    expect(owner.state()).toMatchObject({ status: "ready", data: { accountIdHex: ava.accountIdHex } });
    expect(backend.calls("activateAccountScope")).toEqual([[ava.label]]);
    for (const stop of stops) stop();
    await settled();
    expect(owner.state()).toEqual({ status: "loading" });
  });

  it("keeps the scope over a screen that replaces another in the same moment", async () => {
    const { backend, owner } = await setUp();
    const first = owner.subscribe(() => {});
    await settled();
    first();
    const second = owner.subscribe(() => {});
    await settled();
    expect(owner.state().status).toBe("ready");
    expect(backend.calls("activateAccountScope")).toHaveLength(1);
    second();
  });

  it("follows the account's new scope, not another account's", async () => {
    const { backend, owner, ava, bo } = await setUp();
    const stop = owner.subscribe(() => {});
    await settled();
    const held = owner.state();
    backend.emit("accountScopeChanged", { scope: { scopeId: "other", accountIdHex: bo.accountIdHex } });
    await settled();
    expect(owner.state()).toBe(held);
    backend.emit("accountScopeChanged", { scope: { scopeId: "again", accountIdHex: ava.accountIdHex } });
    await settled();
    expect(owner.state()).toEqual({ status: "ready", data: { scopeId: "again", accountIdHex: ava.accountIdHex } });
    stop();
  });

  it("gives the shown account its scope back after another was activated meanwhile", async () => {
    const { backend, owner, ava, bo } = await setUp();
    const stop = owner.subscribe(() => {});
    await settled();
    const before = owner.state();
    if (before.status !== "ready" || !before.data) throw new Error("no scope");
    // As an Add Profile's setup does.
    await unwrap(backend.commands.activateAccountScope(bo.label));
    await owner.restore();
    const after = owner.state();
    if (after.status !== "ready" || !after.data) throw new Error("no scope");
    expect(after.data.accountIdHex).toBe(ava.accountIdHex);
    expect(after.data.scopeId).not.toBe(before.data.scopeId);
    expect(backend.calls("activateAccountScope").at(-1)).toEqual([ava.label]);
    stop();
  });

  it("follows the account the session shows", async () => {
    const { owner, bo, switchTo } = await setUp();
    const stop = owner.subscribe(() => {});
    await settled();
    switchTo(bo.label);
    expect(owner.state()).toEqual({ status: "loading" });
    await settled();
    expect(owner.state()).toMatchObject({ status: "ready", data: { accountIdHex: bo.accountIdHex } });
    switchTo(null);
    expect(owner.state()).toEqual({ status: "ready", data: null });
    stop();
  });

  it("has the row the list drew at once, and follows it for all who show it", async () => {
    const { backend, owner } = await setUp();
    const stop = owner.subscribe(() => {});
    await settled();
    const state = owner.state();
    if (state.status !== "ready" || !state.data) throw new Error("no scope");
    const { scopeId } = state.data;
    const rows = await new Promise<PresentedChatRow[]>((resolve) => {
      const window = followChatList(backend, scopeId, unfilteredQuery("chats"), {
        onChange: ({ rows: drawn }) => {
          window.stop();
          resolve(drawn);
        },
      });
    });
    const [first] = rows;
    if (!first) throw new Error("no rows");
    const id = first.row.groupIdHex;
    expect(owner.rowOf(scopeId, id)).toBeUndefined();
    owner.remember(scopeId, rows);
    expect(owner.rowOf(scopeId, id)).toBe(first);
    expect(owner.rowOf("another scope", id)).toBeUndefined();

    const opened = backend.calls("openChatListWindow").length;
    const pane = owner.followRow(scopeId, id, () => {});
    const details = owner.followRow(scopeId, id, () => {});
    expect(backend.calls("openChatListWindow").length - opened).toBe(3);
    pane();
    details();
    stop();
  });
});
