// SPDX-License-Identifier: AGPL-3.0-only
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { RuntimeState } from "../backend/backend";
import { createFakeBackend } from "../backend/fake";
import { createTauriBackend } from "../backend/tauri";
import { t } from "../i18n";
import { asRuntimeError, runtimeErrorMessage } from "./runtimeError";

afterEach(() => {
  clearMocks();
  vi.unstubAllGlobals();
});

describe("the fake runtime", () => {
  it("runs from the start, and starting it again changes nothing", async () => {
    const { commands } = createFakeBackend();
    expect(await commands.runtimeState()).toEqual({ phase: "running", generation: 1, error: null });
    expect(await commands.startRuntime()).toEqual({
      status: "ok",
      data: { phase: "running", generation: 1, error: null },
    });
  });

  it("tells the listeners of every phase, and counts a new generation when it runs again", async () => {
    const backend = createFakeBackend();
    const seen: RuntimeState[] = [];
    await backend.listen("runtimeStateChanged", ({ state }) => seen.push(state));
    backend.setRuntimePhase("suspending");
    backend.setRuntimePhase("suspended");
    await backend.commands.startRuntime();
    expect(seen.map(({ phase, generation }) => [phase, generation])).toEqual([
      ["suspending", 1],
      ["suspended", 1],
      ["starting", 1],
      ["running", 2],
    ]);
  });

  it("fails with a code, keeps it in the state, and can be tried again", async () => {
    const backend = createFakeBackend();
    backend.setRuntimePhase("suspended");
    backend.failNextStart({ code: "runtimeOwnershipContention" });
    const error = { code: "runtimeOwnershipContention" };
    expect(await backend.commands.startRuntime()).toEqual({ status: "error", error });
    expect((await backend.commands.runtimeState()).error).toEqual(error);
    expect(await backend.commands.startRuntime()).toEqual({
      status: "ok",
      data: { phase: "running", generation: 2, error: null },
    });
  });

  it("does not start again once closed", async () => {
    const backend = createFakeBackend();
    backend.setRuntimePhase("closed");
    expect(await backend.commands.startRuntime()).toEqual({ status: "error", error: { code: "runtimeUnavailable" } });
  });
});

it("calls the Rust side's runtime commands by name, and passes on its errors", async () => {
  vi.stubGlobal("isTauri", true);
  const calls: string[] = [];
  mockIPC((command) => {
    calls.push(command);
    if (command === "start_runtime") return Promise.reject({ code: "storageFull" });
    return { phase: "failed", generation: 0, error: { code: "storageFull" } };
  });
  const { commands } = createTauriBackend();
  expect((await commands.runtimeState()).phase).toBe("failed");
  expect(await commands.startRuntime()).toEqual({ status: "error", error: { code: "storageFull" } });
  expect(calls).toEqual(["runtime_state", "start_runtime"]);
});

describe("runtime errors", () => {
  it.each([
    ["runtimeOwnershipContention", "peoples.chat is still finishing another secure background operation. Please try again."],
    ["runtimeUnavailable", "The secure runtime isn't ready yet. Try again in a moment."],
    ["accountWorkerBusy", "This account is still catching up. Try again in a moment."],
    ["storageFull", "This device is out of storage. Free up some space and try again."],
    ["keystoreUnavailable", "The account keystore is unavailable right now."],
    ["secretNotFound", "This account’s private key isn’t stored on this device."],
    ["io", "Please try again."],
  ])("explain %s", (code, text) => {
    expect(t(runtimeErrorMessage({ code }))).toBe(text);
  });

  it.each([null, undefined, "secret text", new Error("secret text"), { code: "toString" }, { code: 1 }])(
    "are not made from anything else (%s)",
    (failure) => {
      expect(asRuntimeError(failure)).toBeNull();
      expect(t(runtimeErrorMessage(failure))).toBe("Please try again.");
    },
  );
});
