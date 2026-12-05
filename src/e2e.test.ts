// @vitest-environment node
// SPDX-License-Identifier: AGPL-3.0-only
// The end-to-end tests' bridge and hub (docs/e2e.md): what crosses, how the hub passes it on, and that the bridge is in
// no release build and not in `npm run verify`. The scenarios themselves run with `npm run test:e2e`.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { carriesBytes, hostArguments, mapChannels } from "../tests/e2e/bridge/protocol.ts";
import { Hub } from "../tests/e2e/harness/hub.ts";
import { appArguments } from "../tests/e2e/harness/processes.ts";

const read = (path: string) => readFileSync(path, "utf8");

describe("what crosses the bridge", () => {
  const plusHundred = (id: number) => id + 100;

  it("gives every channel in the arguments the host page's callback", () => {
    expect(mapChannels({ scopeId: "7", channel: "__CHANNEL__:3", nested: [{ c: "__CHANNEL__:4" }] }, plusHundred)).toEqual({
      scopeId: "7",
      channel: "__CHANNEL__:103",
      nested: [{ c: "__CHANNEL__:104" }],
    });
  });

  it("leaves text that only looks like a channel, and other values, as they are", () => {
    const args = { text: "__CHANNEL__:3 and more", n: 3, none: null, flag: true };
    expect(mapChannels(args, plusHundred)).toEqual(args);
  });

  it("gives an event's listener the host page's callback", () => {
    expect(hostArguments("plugin:event|listen", { event: "x", target: { kind: "Any" }, handler: 5 }, plusHundred)).toEqual({
      event: "x",
      target: { kind: "Any" },
      handler: 105,
    });
    expect(hostArguments("other", { handler: 5 }, plusHundred)).toEqual({ handler: 5 });
  });

  it("refuses bytes, which JSON cannot carry", () => {
    expect(carriesBytes(new Uint8Array(2))).toBe(true);
    expect(carriesBytes(new ArrayBuffer(2))).toBe(true);
    expect(carriesBytes({ bytes: [1, 2] })).toBe(false);
  });
});

describe("the hub", () => {
  let dist: string;
  let hub: Hub;
  beforeEach(async () => {
    dist = mkdtempSync(join(tmpdir(), "peoples-chat-hub-"));
    writeFileSync(join(dist, "index.html"), '<html><head><script type="module" src="/assets/app.js"></script></head></html>');
    writeFileSync(join(dist, "app.js"), "export {};");
    hub = await Hub.start(dist);
  });
  afterEach(async () => {
    await hub.close();
    rmSync(dist, { recursive: true, force: true });
  });

  /** The events of a stream, as they come. */
  async function listen(path: string) {
    const controller = new AbortController();
    const response = await fetch(new URL(path, hub.url), { signal: controller.signal });
    const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader();
    let buffer = "";
    return {
      async next(): Promise<unknown> {
        for (;;) {
          const end = buffer.indexOf("\n\n");
          if (end >= 0) {
            const block = buffer.slice(0, end);
            buffer = buffer.slice(end + 2);
            const data = block.split("\n").find((line) => line.startsWith("data: "));
            if (data) return JSON.parse(data.slice("data: ".length));
            continue;
          }
          const { value, done } = await reader.read();
          if (done) return "ended";
          buffer += value;
        }
      },
      close: () => controller.abort(),
    };
  }

  const post = (path: string, body: unknown) =>
    fetch(new URL(path, hub.url), { method: "POST", body: JSON.stringify(body) });

  it("is on this machine only", () => {
    expect(hub.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/$/);
  });

  it("serves the front end with the bridge before the front end's own script, at any path", async () => {
    for (const path of ["/", "/chats/somewhere"]) {
      const page = await (await fetch(new URL(path, hub.url))).text();
      expect(page.indexOf("/__e2e/client.ts")).toBeGreaterThan(0);
      expect(page.indexOf("/__e2e/client.ts")).toBeLessThan(page.indexOf("/assets/app.js"));
    }
    expect(await (await fetch(new URL("/app.js", hub.url))).text()).toBe("export {};");
    expect((await fetch(new URL("/__e2e/host.html", hub.url))).status).toBe(200);
  });

  it("serves the bridge's scripts as JavaScript, and nothing outside its folder", async () => {
    const script = await fetch(new URL("/__e2e/protocol.ts", hub.url));
    expect(script.headers.get("content-type")).toMatch(/^text\/javascript/);
    expect(await script.text()).not.toMatch(/: unknown\b/);
    expect((await fetch(new URL("/__e2e/..%2F..%2Fpackage.json", hub.url))).status).not.toBe(200);
  });

  it("holds calls until the app's page is there, then passes them on in order", async () => {
    const first = { t: "invoke", session: "s", id: 1, cmd: "app_info", args: {} };
    const second = { ...first, id: 2 };
    await post("/__e2e/from-client", first);
    const ready = hub.waitForHost(5_000);
    const host = await listen("/__e2e/to-host");
    await ready;
    await post("/__e2e/from-client", second);
    expect(await host.next()).toEqual(first);
    expect(await host.next()).toEqual(second);
    host.close();
  });

  it("passes answers and callbacks to the front end", async () => {
    const client = await listen("/__e2e/to-client");
    const answer = { t: "result", session: "s", id: 1, ok: true, value: { version: "0.1.0" } };
    await post("/__e2e/from-host", answer);
    expect(await client.next()).toEqual(answer);
    client.close();
  });

  it("starts the app's page again when a new front end says hello", async () => {
    const host = await listen("/__e2e/to-host");
    await hub.waitForHost(5_000);
    await post("/__e2e/from-client", { t: "hello", session: "new" });
    expect(await host.next()).toEqual({ t: "reload" });
    expect(await host.next()).toBe("ended");
  });

  it("says so when the app's page never comes", async () => {
    await expect(hub.waitForHost(50)).rejects.toThrow(/did not open/);
  });
});

describe("the apps of a test", () => {
  it("are started awake on a Mac, where an app without a window on the screen is slowed down", () => {
    expect(appArguments("darwin")).toEqual(["-NSAppSleepDisabled", "YES"]);
    expect(appArguments("linux")).toEqual([]);
    expect(appArguments("win32")).toEqual([]);
  });

  it("run side by side: a second one is not the first asked to come to the front", () => {
    const shell = read("src-tauri/src/desktop/shell.rs");
    expect(shell).toContain("let builder = if one_instance() {");
    expect(shell).toMatch(/fn one_instance\(\) -> bool \{\s+#\[cfg\(feature = "e2e"\)\]\s+if crate::e2e::driven\(\) \{\s+return false;/);
  });
});

describe("the bridge in builds", () => {
  const manifest = read("src-tauri/Cargo.toml");
  const bridge = read("src-tauri/src/e2e.rs");

  it("is a feature of its own, off by default", () => {
    expect(manifest).toMatch(/^e2e = \[\]$/m);
    expect(manifest).not.toMatch(/^default = .*e2e/m);
  });

  it("cannot be compiled into a release build", () => {
    expect(bridge).toMatch(/#\[cfg\(all\(feature = "e2e", not\(debug_assertions\)\)\)\]\s*compile_error!/);
  });

  it("is turned on only by the end-to-end tests", () => {
    const builds = ["scripts/dev.ts", "scripts/cargo.sh", ".github/workflows/build.yml", "docs/release/desktop-builds.yml", "src-tauri/tauri.conf.json"];
    for (const file of builds) expect([file, /features[ =,"']+e2e|--features e2e/.test(read(file))]).toEqual([file, false]);
    expect(read("scripts/test-e2e.ts")).toContain('"--features", "e2e"');
  });

  it("refuses to start without a relay on this machine", () => {
    expect(bridge).toContain('"needs PEOPLES_CHAT_RELAY, a relay on this machine"');
  });
});

describe("npm run test:e2e", () => {
  it("is a script of its own, and not part of npm run verify", () => {
    const { scripts } = JSON.parse(read("package.json"));
    expect(scripts["test:e2e"]).toBe("node scripts/test-e2e.ts");
    expect(read("scripts/verify.sh")).not.toMatch(/e2e/);
    expect(read("playwright.config.ts")).toMatch(/testDir: "tests\/browser"/);
  });

  it("says in the release notes how CI could run it", () => {
    expect(read("docs/release/README.md")).toContain("npm run test:e2e");
  });
});
