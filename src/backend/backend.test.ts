// SPDX-License-Identifier: AGPL-3.0-only
import { mockIPC, clearMocks } from "@tauri-apps/api/mocks";
import { afterEach, describe, expect, it, vi } from "vitest";
import { commands } from "./bindings";
import { createBackend } from "./create";
import { createFakeBackend } from "./fake";
import { createTauriBackend } from "./tauri";

afterEach(() => {
  clearMocks();
  vi.unstubAllGlobals();
});

describe("back end", () => {
  it("is the fake one in a plain browser", async () => {
    const info = await createBackend().commands.appInfo();
    expect(info.mdkCommit).toBe("0".repeat(40));
  });

  it("is the Rust one inside Tauri, and calls its commands by name", async () => {
    vi.stubGlobal("isTauri", true);
    const calls: string[] = [];
    mockIPC((command) => {
      calls.push(command);
      return { version: "0.1.0", mdkVersion: "0.22.0", mdkCommit: "6ef5a34" };
    });
    expect((await createBackend().commands.appInfo()).mdkCommit).toBe("6ef5a34");
    expect(calls).toEqual(["app_info"]);
  });

  it("has the same commands in both implementations", () => {
    const names = Object.keys(commands).sort();
    expect(Object.keys(createFakeBackend().commands).sort()).toEqual(names);
    expect(Object.keys(createTauriBackend().commands).sort()).toEqual(names);
  });

  it("delivers the fake's events until the listener stops", async () => {
    const backend = createFakeBackend();
    const seen: boolean[] = [];
    const stop = await backend.listen("appFocusChanged", ({ focused }) => seen.push(focused));
    backend.emit("appFocusChanged", { focused: true });
    stop();
    backend.emit("appFocusChanged", { focused: false });
    expect(seen).toEqual([true]);
  });

  it("listens to the Rust side's event by its name", async () => {
    vi.stubGlobal("isTauri", true);
    const listened: unknown[] = [];
    mockIPC((command, args) => {
      if (command === "plugin:event|listen") listened.push((args as { event: string }).event);
      return 1;
    });
    await createTauriBackend().listen("appFocusChanged", () => {});
    expect(listened).toEqual(["app-focus-changed"]);
  });
});
