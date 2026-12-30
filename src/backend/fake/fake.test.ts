// @vitest-environment node
// SPDX-License-Identifier: AGPL-3.0-only
// What a test can do to the fake back end, after White Noise Mac's FakeMarmotRuntime.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { createFakeBackend, fail, fakePeople, ok } from ".";
import { newKeys, npub } from "./fixtures";
import { fakeBackendFromUrl } from "./fromUrl";

const [alice] = fakePeople;
if (!alice) throw new Error("the fake knows nobody");

describe("the fake's areas", () => {
  const files = (folder: string, ending: string, not: string) =>
    readdirSync(folder)
      .filter((file) => file.endsWith(ending))
      .map((file) => file.slice(0, -ending.length))
      .filter((name) => name !== not)
      .sort();

  it("are Rust's areas", () => {
    // The areas as Tauri has them: one file each, made from the core's tables (core/crates/domain/src/api/).
    const rust = "core/crates/tauri/src/commands";
    expect(existsSync(rust)).toBe(true);
    const areas = files("src/backend/fake/areas", ".ts", "index");
    expect(areas).toEqual(files(rust, ".rs", "mod"));
    const index = readFileSync("src/backend/fake/areas/index.ts", "utf8");
    expect(areas.filter((area) => !index.includes(`from "./${area}"`) || !index.includes(`\n  ${area},`))).toEqual([]);
  });
});

describe("the fake's people", () => {
  it("have the address of their key", () => {
    // From core/crates/domain/src/api/people.rs.
    expect(npub("79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798")).toBe(
      "npub10xlxvlhemja6c4dqv22uapctqupfhlxm9h8z3k2e72q4k9hcz7vqpkge6d",
    );
    // The example of NIP-19.
    expect(npub("7e7e9c42a91bfef19fa929e5fda1b72e0ebc1a4c1141673e2794234d86addf4e")).toBe(
      "npub10elfcs4fr0l0r8af98jlmgdh9c8tcxjvz9qkw038js35mp4dma8qzvjptg",
    );
  });

  it("have valid keys, each their own", () => {
    const p = 2n ** 256n - 2n ** 32n - 977n;
    const power = (base: bigint, exponent: bigint): bigint => {
      let result = 1n;
      let factor = base % p;
      for (let rest = exponent; rest > 0n; rest >>= 1n) {
        if (rest & 1n) result = (result * factor) % p;
        factor = (factor * factor) % p;
      }
      return result;
    };
    for (const accountIdHex of [...fakePeople.map((person) => person.accountIdHex), ...newKeys]) {
      const x = BigInt(`0x${accountIdHex}`);
      // On the curve: x³ + 7 is a square.
      expect(power((x * x * x + 7n) % p, (p - 1n) / 2n), accountIdHex).toBe(1n);
    }
    expect(new Set(fakePeople.map((person) => person.npub)).size).toBe(fakePeople.length);
  });
});

describe("a fake command", () => {
  it("remembers its calls, also those that fail", async () => {
    const backend = createFakeBackend();
    backend.fail("normalizeMemberRef", { code: "RuntimeBusy" });
    await backend.commands.normalizeMemberRef("one");
    await backend.commands.normalizeMemberRef("two");
    expect(backend.calls("normalizeMemberRef")).toEqual([["one"], ["two"]]);
    expect(backend.calls("appInfo")).toEqual([]);
  });

  it("fails as often as asked, in order, then answers again", async () => {
    const backend = createFakeBackend();
    const call = () => backend.commands.normalizeMemberRef(alice.npub);
    backend.fail("normalizeMemberRef", { code: "RuntimeBusy" }, 2);
    backend.fail("normalizeMemberRef", { code: "StorageFull", details: "" });
    expect([await call(), await call(), await call(), await call()]).toEqual([
      fail({ code: "RuntimeBusy" }),
      fail({ code: "RuntimeBusy" }),
      fail({ code: "StorageFull", details: "" }),
      ok(alice),
    ]);
  });

  it("can be refused, as Tauri refuses a call", async () => {
    const backend = createFakeBackend();
    backend.refuse("appInfo");
    await expect(backend.commands.appInfo()).rejects.toThrow("The back end refused the call.");
    expect((await backend.commands.appInfo()).mdkVersion).toBe("0.24.0");
  });

  it("waits at a gate, and answers what is true after it", async () => {
    const backend = createFakeBackend();
    const gate = backend.hold("normalizeMemberRef");
    let settled = false;
    const answer = backend.commands.normalizeMemberRef(alice.npub).finally(() => {
      settled = true;
    });
    await gate.reached;
    await new Promise((resolve) => setTimeout(resolve));
    expect(settled).toBe(false);
    backend.fail("normalizeMemberRef", { code: "RuntimeStopping" });
    gate.release();
    expect(await answer).toEqual(fail({ code: "RuntimeStopping" }));
    expect(await backend.commands.normalizeMemberRef(alice.npub)).toEqual(ok(alice));
  });

  it("does not share anything with another fake", async () => {
    const one = createFakeBackend();
    one.fail("normalizeMemberRef", { code: "RuntimeBusy" });
    expect(await createFakeBackend().commands.normalizeMemberRef(alice.npub)).toEqual(ok(alice));
  });
});

describe("the fake's events", () => {
  it("reach every listener, and are lost when there is none", async () => {
    const backend = createFakeBackend();
    backend.emit("appFocusChanged", { focused: true });
    const seen: string[] = [];
    const stop = await backend.listen("appFocusChanged", () => {
      seen.push("one");
      // Stopping while the event is delivered does not skip the others.
      stop();
    });
    await backend.listen("appFocusChanged", () => seen.push("two"));
    backend.emit("appFocusChanged", { focused: false });
    backend.emit("appFocusChanged", { focused: false });
    expect(seen).toEqual(["one", "two", "two"]);
  });
});

describe("the fake from an address", () => {
  it("fails, refuses and holds what it says", async () => {
    const backend = fakeBackendFromUrl("?fail=normalizeMemberRef:RuntimeBusy&refuse=appInfo");
    for (const _ of [1, 2]) {
      expect(await backend.commands.normalizeMemberRef(alice.npub)).toEqual(fail({ code: "RuntimeBusy" }));
      await expect(backend.commands.appInfo()).rejects.toThrow();
    }
    let settled = false;
    const held = fakeBackendFromUrl("?hold=appInfo").commands.appInfo();
    void held.then(() => {
      settled = true;
    });
    await new Promise((resolve) => setTimeout(resolve));
    expect(settled).toBe(false);
  });

  it("is the plain one without any", async () => {
    expect(await fakeBackendFromUrl("").commands.normalizeMemberRef(alice.npub)).toEqual(ok(alice));
  });

  it.each([
    ["incoming", { direction: "incoming", state: { type: "ringing" } }],
    ["answered", { direction: "outgoing", state: { type: "offering" } }],
    ["failed", { direction: "outgoing", state: { type: "offering" } }],
    ["video", { direction: "outgoing", video: true, state: { type: "offering" } }],
    ["incoming-video", { direction: "incoming", video: true, state: { type: "ringing" } }],
  ])("plays ?call=%s once the account follows its calls", async (scenario, expected) => {
    const backend = fakeBackendFromUrl(`?call=${scenario}`);
    const opened = await backend.commands.activateAccountScope(alice.accountIdHex);
    if (opened.status !== "ok") throw new Error("no scope");
    const lists: unknown[] = [];
    const channel = backend.channel((message) => {
      if (message.type === "update") lists.push(message.data);
    });
    const following = await backend.commands.openCallChanges(opened.data.scopeId, channel);
    // It starts after the first list, as a call that comes while the app is open.
    expect(following).toMatchObject(ok({ snapshot: { calls: [] } }));
    await new Promise((resolve) => setTimeout(resolve));
    expect(lists).toEqual([{ calls: [expect.objectContaining(expected)], screen: null }]);
  });

  it.each(["?hold=nothing", "?refuse=toString", "?fail=appInfo:Nonsense", "?fail=normalizeMemberRef", "?call=voice"])(
    "refuses %s",
    (search) => {
      expect(() => fakeBackendFromUrl(search)).toThrow(/^There is no/);
    },
  );
});
