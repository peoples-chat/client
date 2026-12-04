// SPDX-License-Identifier: AGPL-3.0-only
// Opening a shared location (#1008): a web link as any link, a `geo:` place for Android's maps app, nothing else.
import { afterEach, describe, expect, it, vi } from "vitest";

const tauri = vi.hoisted(() => ({ inApp: false, invoke: vi.fn(async (_command: string, _args?: unknown) => undefined) }));
vi.mock("@tauri-apps/api/core", () => ({ isTauri: () => tauri.inApp, invoke: tauri.invoke }));

const { openMaps } = await import("./external");

afterEach(() => {
  tauri.inApp = false;
  tauri.invoke.mockClear();
  vi.unstubAllGlobals();
});

describe("opening a location in maps", () => {
  it("in the app hands a geo: place and a maps link to the opener, and nothing else that is not on the web", async () => {
    tauri.inApp = true;
    expect(await openMaps("geo:52.520008,13.404954?q=52.520008,13.404954")).toBe(true);
    expect(await openMaps("https://maps.apple.com/?ll=1.000000,2.000000&q=1.000000,2.000000")).toBe(true);
    expect(tauri.invoke.mock.calls.map(([command, args]) => [command, args])).toEqual([
      ["plugin:opener|open_url", { url: "geo:52.520008,13.404954?q=52.520008,13.404954" }],
      ["plugin:opener|open_url", { url: "https://maps.apple.com/?ll=1.000000,2.000000&q=1.000000,2.000000" }],
    ]);
    tauri.invoke.mockClear();
    expect(await openMaps("geo:0,0;u=35")).toBe(false);
    expect(await openMaps("tel:123")).toBe(false);
    expect(tauri.invoke).not.toHaveBeenCalled();
  });

  it("says when the opener could not", async () => {
    tauri.inApp = true;
    tauri.invoke.mockRejectedValueOnce(new Error("no app"));
    expect(await openMaps("geo:1,2?q=1,2")).toBe(false);
  });

  it("in a browser opens a new window that is not told where it came from", async () => {
    const opened = { opener: window as Window | null, location: { href: "" } };
    vi.stubGlobal("open", () => opened);
    expect(await openMaps("geo:1,2?q=1,2")).toBe(true);
    expect(opened).toEqual({ opener: null, location: { href: "geo:1,2?q=1,2" } });
  });
});
