// @vitest-environment node
// SPDX-License-Identifier: AGPL-3.0-only
import { inspect } from "node:util";
import { describe, expect, it } from "vitest";
import { commandErrorOf } from "./backend";
import { BackendError, hasCode, unwrap } from "./call";
import { createFakeBackend, fail, fakePeople, ok } from "./fake";

const secret = "nsec1secret";
const error = { code: "Runtime", details: secret } as const;

describe("unwrap", () => {
  it("gives the data", async () => {
    const backend = createFakeBackend();
    expect(await unwrap(backend.commands.normalizeMemberRef(fakePeople[0]?.npub ?? ""))).toEqual(fakePeople[0]);
    expect(await unwrap(Promise.resolve(ok(null)))).toBe(null);
  });

  it("throws the error, with its data for code and without it in text", async () => {
    const thrown: unknown = await unwrap(Promise.resolve(fail(error))).catch((reason: unknown) => reason);
    expect(thrown).toBeInstanceOf(BackendError);
    expect(commandErrorOf(thrown)).toEqual(error);
    for (const text of [String(thrown), JSON.stringify(thrown), inspect(thrown, { showHidden: true })]) {
      expect(text).not.toContain(secret);
    }
    expect(String(thrown)).toBe("BackendError: Runtime");
  });

  it("takes the runtime's errors too", async () => {
    const backend = createFakeBackend();
    expect((await unwrap(backend.commands.startRuntime())).phase).toBe("running");
    backend.setRuntimePhase("suspended");
    backend.failNextStart({ code: "storageFull" });
    await expect(unwrap(backend.commands.startRuntime())).rejects.toThrow(new BackendError({ code: "storageFull" }));
  });

  it("passes on what else is thrown", async () => {
    const backend = createFakeBackend();
    backend.refuse("normalizeMemberRef");
    await expect(unwrap(backend.commands.normalizeMemberRef(""))).rejects.toThrow("The back end refused the call.");
  });
});

describe("the command error of a value", () => {
  it.each([undefined, null, "RuntimeBusy", {}, { code: "Nonsense" }, { code: 1 }, new Error("x"), { answered: null }])(
    "is none for %j",
    (value) => {
      expect(commandErrorOf(value)).toBeUndefined();
    },
  );

  it("is compared by code", () => {
    expect(hasCode(error, "RuntimeBusy", "Runtime")).toBe(true);
    expect(hasCode(new BackendError({ code: "RuntimeBusy" }), "RuntimeBusy")).toBe(true);
    expect(hasCode(error, "RuntimeBusy")).toBe(false);
    expect(hasCode(new Error("Runtime"), "Runtime")).toBe(false);
  });
});
