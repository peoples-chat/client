// SPDX-License-Identifier: AGPL-3.0-only
// The intercept over a back end of the test's own: what it records, holds, refuses, fails and answers, and that a call
// it lets through is the back end's.
import { describe, expect, it, vi } from "vitest";
import type { Backend } from "../backend";
import { interceptFromAddress, interceptParameters, intercepted } from "./intercept";

/** A back end with the two commands the tests call: one that cannot fail and one that can. */
function over() {
  const asked: unknown[][] = [];
  const commands = {
    appInfo: async () => {
      asked.push([]);
      return { version: "1.2.3" };
    },
    normalizeMemberRef: async (memberRef: string) => {
      asked.push([memberRef]);
      return { status: "ok", data: memberRef.toLowerCase() };
    },
  };
  const backend = { commands, avatarUrl: (path: string) => `/avatar/${path}` } as unknown as Backend;
  return { host: intercepted(backend), asked };
}

describe("a call that nothing is asked of", () => {
  it("is the back end's own, and is recorded with its arguments", async () => {
    const { host, asked } = over();
    expect(await host.commands.normalizeMemberRef("ANA")).toEqual({ status: "ok", data: "ana" });
    expect(await host.commands.appInfo()).toEqual({ version: "1.2.3" });
    expect(asked).toEqual([["ANA"], []]);
    expect(host.calls("normalizeMemberRef")).toEqual([["ANA"]]);
    expect(host.calls("appInfo")).toEqual([[]]);
    expect(host.calls("runtimeState")).toEqual([]);
    // What is not a command is as it was.
    expect(host.avatarUrl("a.png")).toBe("/avatar/a.png");
  });
});

describe("what the calls answered", () => {
  it("is recorded for those that came back, whoever answered, and not for one that threw", async () => {
    const { host } = over();
    expect(host.answers("normalizeMemberRef")).toEqual([]);
    await host.commands.normalizeMemberRef("ANA");
    host.fail("normalizeMemberRef", { code: "RuntimeBusy" });
    await host.commands.normalizeMemberRef("BEN");
    host.refuse("normalizeMemberRef");
    await expect(host.commands.normalizeMemberRef("CARLA")).rejects.toThrow();
    expect(host.answers("normalizeMemberRef")).toEqual([
      { status: "ok", data: "ana" },
      { status: "error", error: { code: "RuntimeBusy" } },
    ]);
    expect(host.calls("normalizeMemberRef")).toHaveLength(3);
  });

  it("is not recorded while a call waits", async () => {
    const { host } = over();
    const gate = host.hold("appInfo");
    const call = host.commands.appInfo();
    await gate.reached;
    expect(host.answers("appInfo")).toEqual([]);
    gate.release();
    await call;
    expect(host.answers("appInfo")).toEqual([{ version: "1.2.3" }]);
  });
});

describe("a command that is held", () => {
  it("waits until it is let go, and later calls pass", async () => {
    const { host, asked } = over();
    const gate = host.hold("appInfo");
    let answered = false;
    const call = host.commands.appInfo().then((info) => {
      answered = true;
      return info;
    });
    await gate.reached;
    // It is recorded while it waits, and the back end was not asked.
    expect(host.calls("appInfo")).toHaveLength(1);
    expect(asked).toEqual([]);
    expect(answered).toBe(false);
    gate.release();
    expect(await call).toEqual({ version: "1.2.3" });
    expect(await host.commands.appInfo()).toEqual({ version: "1.2.3" });
  });
});

describe("a command that fails or is refused", () => {
  it("answers the error as often as asked, in order, without the back end; then the back end answers", async () => {
    const { host, asked } = over();
    host.fail("normalizeMemberRef", { code: "RuntimeBusy" }, 2);
    host.fail("normalizeMemberRef", { code: "AccountWorkerBusy" });
    const answers = [];
    for (let call = 0; call < 4; call += 1) answers.push(await host.commands.normalizeMemberRef("Ana"));
    expect(answers).toEqual([
      { status: "error", error: { code: "RuntimeBusy" } },
      { status: "error", error: { code: "RuntimeBusy" } },
      { status: "error", error: { code: "AccountWorkerBusy" } },
      { status: "ok", data: "ana" },
    ]);
    expect(asked).toEqual([["Ana"]]);
    expect(host.calls("normalizeMemberRef")).toHaveLength(4);
  });

  it("throws when it is refused, as when Tauri refuses a call", async () => {
    const { host, asked } = over();
    host.refuse("appInfo");
    await expect(host.commands.appInfo()).rejects.toThrow("The back end refused the call.");
    expect(asked).toEqual([]);
    expect(await host.commands.appInfo()).toEqual({ version: "1.2.3" });
  });

  it("fails after it was held", async () => {
    const { host } = over();
    const gate = host.hold("normalizeMemberRef");
    const call = host.commands.normalizeMemberRef("Ana");
    await gate.reached;
    // Decided while the call waits.
    host.fail("normalizeMemberRef", { code: "RuntimeBusy" });
    gate.release();
    expect(await call).toEqual({ status: "error", error: { code: "RuntimeBusy" } });
  });
});

describe("a command the test answers", () => {
  it("answers what the test gives", async () => {
    const { host, asked } = over();
    host.answer("appInfo", { version: "9.9.9" } as never);
    expect(await host.commands.appInfo()).toEqual({ version: "9.9.9" });
    expect(asked).toEqual([]);
    expect(await host.commands.appInfo()).toEqual({ version: "1.2.3" });
  });

  it("answers what the test makes of the call and of the back end's own command", async () => {
    const { host, asked } = over();
    host.answer("normalizeMemberRef", (normalize, memberRef) => normalize(`${memberRef} Berg`), Number.POSITIVE_INFINITY);
    expect(await host.commands.normalizeMemberRef("Ana")).toEqual({ status: "ok", data: "ana berg" });
    expect(await host.commands.normalizeMemberRef("Ben")).toEqual({ status: "ok", data: "ben berg" });
    // The call is recorded as the screen made it.
    expect(host.calls("normalizeMemberRef")).toEqual([["Ana"], ["Ben"]]);
    expect(asked).toEqual([["Ana Berg"], ["Ben Berg"]]);
  });
});

describe("a command the back end does not have", () => {
  it("is refused by name", () => {
    const { host } = over();
    expect(() => host.hold("noSuchCommand" as never)).toThrow("There is no command noSuchCommand");
    expect(() => host.refuse("noSuchCommand" as never)).toThrow("There is no command noSuchCommand");
    expect(() => host.fail("noSuchCommand" as never, { code: "RuntimeBusy" })).toThrow("There is no command noSuchCommand");
    expect(() => host.answer("noSuchCommand" as never, null as never)).toThrow("There is no command noSuchCommand");
  });
});

describe("what a page's address asks", () => {
  it("holds, refuses and fails for as long as the page is open, in the fake's words", async () => {
    const { host, asked } = over();
    interceptFromAddress(host, "?phone=android&refuse=appInfo&fail=normalizeMemberRef:RuntimeBusy");
    for (let call = 0; call < 3; call += 1) {
      await expect(host.commands.appInfo()).rejects.toThrow("The back end refused the call.");
      expect(await host.commands.normalizeMemberRef("Ana")).toEqual({ status: "error", error: { code: "RuntimeBusy" } });
    }
    expect(asked).toEqual([]);

    const held = over();
    interceptFromAddress(held.host, "?hold=appInfo");
    let answered = false;
    void held.host.commands.appInfo().then(() => {
      answered = true;
    });
    await new Promise((later) => setTimeout(later, 20));
    expect(answered).toBe(false);
    expect(held.host.calls("appInfo")).toHaveLength(1);
    // A test lets it go.
    held.host.gate("appInfo")?.release();
    await vi.waitFor(() => expect(answered).toBe(true));
    expect(held.host.gate("appInfo")).toBeDefined();
    expect(held.host.gate("startRuntime")).toBeUndefined();
  });

  it("refuses a command or an error that there is not", () => {
    expect(() => interceptFromAddress(over().host, "?hold=noSuchCommand")).toThrow("There is no command noSuchCommand");
    expect(() => interceptFromAddress(over().host, "?fail=normalizeMemberRef:NoSuchError")).toThrow("There is no error NoSuchError");
    expect(() => interceptFromAddress(over().host, "?fail=noSuchCommand:RuntimeBusy")).toThrow("There is no command noSuchCommand");
  });

  it("names the parameters that are the test's", () => {
    expect(interceptParameters).toEqual(["hold", "refuse", "fail"]);
  });
});
