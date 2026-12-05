// SPDX-License-Identifier: AGPL-3.0-only
// Relays and key packages over the fake, and what the real commands send.
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { RelayLiveness } from "./backend";
import { unwrap } from "./call";
import { createFakeBackend, fakePeople } from "./fake";
import { fakeRelays, retiredHost } from "./fake/network";
import { followSubscription } from "./subscription";
import { createTauriBackend } from "./tauri";

const [alice, bob] = fakePeople;
if (!alice || !bob) throw new Error("the fake knows too few people");

afterEach(() => clearMocks());

const refusal = (code: string) => ({ status: "error", error: { code } });

async function active() {
  const backend = createFakeBackend();
  const { scopeId } = await unwrap(backend.commands.activateAccountScope(alice?.accountIdHex ?? ""));
  return { backend, commands: backend.commands, scopeId };
}

describe("relay lists", () => {
  it("are read, changed one at a time, and never emptied", async () => {
    const { commands, scopeId } = await active();
    const before = await unwrap(commands.accountRelayLists(scopeId));
    expect(before).toMatchObject({ complete: true, missing: [], nip65: { kind: 10002 }, inbox: { kind: 10050 } });
    expect(await unwrap(commands.defaultRelayLists())).toEqual(fakeRelays);

    const added = [" wss://new.example ", "", "wss://new.example", "wss://relay.one.example"];
    const after = await unwrap(commands.setAccountNip65Relays(scopeId, added));
    expect(after.nip65.relays).toEqual(["wss://new.example", "wss://relay.one.example"]);
    expect(after.inbox).toEqual(before.inbox);
    expect(await unwrap(commands.accountRelayLists(scopeId))).toEqual(after);
    const inbox = await unwrap(commands.setAccountInboxRelays(scopeId, ["wss://new.example"]));
    expect(inbox.inbox.relays).toEqual(["wss://new.example"]);

    expect(await commands.setAccountNip65Relays(scopeId, [])).toMatchObject(refusal("Runtime"));
    expect(await commands.setAccountInboxRelays(scopeId, [" "])).toMatchObject(refusal("Runtime"));
    const other = await unwrap(commands.activateAccountScope(bob.accountIdHex));
    expect((await unwrap(commands.accountRelayLists(other.scopeId))).inbox.relays).toEqual(fakeRelays.inbox);
    expect(await commands.setAccountNip65Relays(scopeId, added)).toMatchObject(refusal("scopeClosed"));
  });

  it("take addresses that are allowed", async () => {
    const { commands } = createFakeBackend();
    const asked = ["wss://a.example/", "no", "ws://b.example", `wss://${retiredHost}`, "wss://u@c.example", "wss://a.example/"];
    const answer = await unwrap(commands.classifyRelayEndpoints(asked));
    expect(answer.map(({ endpoint }) => endpoint)).toEqual(asked);
    expect(answer.map(({ policy }) => policy)).toEqual(["allowed", "invalid", "unsafe", "retired", "invalid", "allowed"]);
    expect(answer[0]?.normalizedEndpoint).toBe("wss://a.example");
    expect(await commands.retiredRelayHosts()).toEqual([retiredHost]);
  });
});

describe("relay connections", () => {
  it("are shown, followed and made again", async () => {
    const { backend, commands, scopeId } = await active();
    const [url = ""] = fakeRelays.nip65;
    const seen: RelayLiveness[][] = [];
    const stop = followSubscription(
      backend,
      (channel) => commands.openRelayLiveness(scopeId, channel),
      { onSnapshot: (data) => seen.push(data), onUpdate: (data) => seen.push(data), onError: vi.fn() },
    );
    await vi.waitFor(() => expect(seen).toHaveLength(1));
    const statusOf = (data: RelayLiveness[] | undefined) => data?.find((row) => row.url === url)?.status;
    backend.setRelayStatus(url, "offline");
    expect(statusOf(await unwrap(commands.accountRelayLiveness(scopeId)))).toBe("offline");
    expect(await unwrap(commands.relayHealth())).toMatchObject({ totalRelays: 3, connected: 2, disconnected: 1 });
    expect(await unwrap(commands.reconnectRelay(scopeId, `${url}/`))).toMatchObject({ url, status: "connected" });
    await vi.waitFor(() => expect(seen.map(statusOf)).toEqual(["connected", "offline", "connected"]));
    // Nothing that the lists do not name is contacted.
    expect(await commands.reconnectRelay(scopeId, "wss://other.example")).toMatchObject(refusal("Runtime"));
    stop();
  });
});

describe("key packages", () => {
  it("are listed, replaced, deleted and published again", async () => {
    const { commands, scopeId } = await active();
    const [first] = await unwrap(commands.localAccountKeyPackages(scopeId));
    expect(first).toMatchObject({ accountIdHex: alice.accountIdHex, localState: "current", local: true, relay: false });
    expect(await unwrap(commands.rotateKeyPackage(scopeId))).toBe(1);
    const local = await unwrap(commands.localAccountKeyPackages(scopeId));
    expect(local.map(({ localState }) => localState)).toEqual(["current", "retainedPrivateMaterial"]);
    expect(local[1]?.keyPackageRefHex).toBe(first?.keyPackageRefHex);
    const refreshed = await unwrap(commands.refreshAccountKeyPackages(scopeId));
    expect(refreshed.map(({ relay }) => relay)).toEqual([true, false]);

    const events = await unwrap(commands.accountKeyPackageRelayEvents(scopeId));
    expect(events.map(({ isCurrent }) => isCurrent)).toEqual([true, false]);
    const remove = (id: string) => commands.deleteAccountKeyPackage(scopeId, id, []);
    expect(await remove("xx")).toMatchObject(refusal("InvalidHex"));
    expect(await remove("ab")).toMatchObject(refusal("InvalidKeyPackageEvent"));
    await unwrap(remove(events[0]?.keyPackageEventId ?? ""));
    const left = await unwrap(commands.accountKeyPackageRelayEvents(scopeId));
    expect(left.map(({ isCurrent }) => isCurrent)).toEqual([false]);
    expect(await unwrap(commands.republishKeyPackage(scopeId))).toBe(1);
    const again = await unwrap(commands.accountKeyPackageRelayEvents(scopeId));
    expect(again[0]).toMatchObject({ isCurrent: true, keyPackageRefHex: local[0]?.keyPackageRefHex });
  });
});

describe("the real commands", () => {
  it("send their arguments under Rust's names", async () => {
    const calls: unknown[] = [];
    mockIPC((command, args) => void calls.push([command, args]));
    const { commands } = createTauriBackend();
    await commands.setAccountInboxRelays("1", ["wss://a.example"]);
    await commands.reconnectRelay("1", "wss://a.example");
    await commands.deleteAccountKeyPackage("1", "ab", ["wss://a.example"]);
    expect(calls).toEqual([
      ["set_account_inbox_relays", { scopeId: "1", relays: ["wss://a.example"] }],
      ["reconnect_relay", { scopeId: "1", url: "wss://a.example" }],
      ["delete_account_key_package", { scopeId: "1", eventIdHex: "ab", relays: ["wss://a.example"] }],
    ]);
  });
});
