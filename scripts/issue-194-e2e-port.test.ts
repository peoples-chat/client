// Issue #194: every desktop e2e run has a port of its own, and notices when the app behind it isn't
// the one it started. Runs only where the e2e does, on a Mac (and wherever lsof is).
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { createServer, type Server } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { freePort, listener, notOurApp } from "../e2e/app-port";

const hasLsof = spawnSync("lsof", ["-v"]).error === undefined;
const servers: Server[] = [];
const children: ChildProcess[] = [];

afterEach(async () => {
  for (const child of children.splice(0)) child.kill("SIGKILL");
  await Promise.all(servers.splice(0).map((server) => new Promise((done) => server.close(done))));
});

const listen = (port: number) =>
  new Promise<void>((resolve, reject) => {
    const server = createServer().once("error", reject);
    server.listen(port, "127.0.0.1", () => {
      servers.push(server);
      resolve();
    });
  });

/** A process that listens on `port`, as the app does. */
const listenElsewhere = (port: number) =>
  new Promise<ChildProcess>((resolve, reject) => {
    const script = `require("node:net").createServer().listen(${port}, "127.0.0.1", () => console.log("up"))`;
    const child = spawn(process.execPath, ["-e", script], { stdio: ["ignore", "pipe", "inherit"] });
    children.push(child);
    child.once("error", reject);
    child.stdout?.once("data", () => resolve(child));
  });

describe("issue #194: the e2e app's port", () => {
  it("is free, and not one that is taken", async () => {
    const taken = await freePort();
    await listen(taken);
    const port = await freePort();
    expect(port).not.toBe(taken);
    await listen(port);
  });

  it("is the run's choice, which its workers inherit", () => {
    const config = readFileSync("e2e/wdio.conf.ts", "utf8");
    expect(config).toMatch(/if \(!process\.env\.WDIO_WORKER_ID\) \{[^}]*TAURI_WEBDRIVER_PORT = String\(await freePort\(\)\)/);
    expect(config).not.toContain("4445");
    // Checked in the worker, whose parent is the run, before it opens a session.
    expect(config).toMatch(/beforeSession: \(\) => \{\s*const problem = notOurApp\([^;]*process\.ppid\);/);
  });

  it.runIf(hasLsof)("belongs to the app the run started", async () => {
    const port = await freePort();
    const child = await listenElsewhere(port);
    expect(listener(port)).toEqual({ pid: child.pid, parent: process.pid });
    expect(notOurApp(port, process.pid)).toBeNull();
  });

  it.runIf(hasLsof)("is refused when another run's app has it", async () => {
    const port = await freePort();
    const child = await listenElsewhere(port);
    expect(notOurApp(port, process.pid + 1)).toContain(`belongs to process ${child.pid}`);
  });

  it.runIf(hasLsof)("with no server yet is left to the service to report", async () => {
    expect(notOurApp(await freePort(), process.pid)).toBeNull();
  });
});

describe("issue #194: going back", () => {
  it("is always waited for in the specs", () => {
    for (const file of readdirSync("e2e").filter((name) => name.endsWith(".spec.ts"))) {
      const spec = readFileSync(`e2e/${file}`, "utf8");
      expect(spec, file).not.toMatch(/history\.back\(|"header-leading"\]'\)\.click/);
    }
  });
});

describe("issue #194: no blanket retries", () => {
  it("keeps retries out of the e2e config", () => {
    expect(readFileSync("e2e/wdio.conf.ts", "utf8")).not.toMatch(/retries|specFileRetries|bail/i);
  });
});
