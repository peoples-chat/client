// @vitest-environment node
// SPDX-License-Identifier: AGPL-3.0-only
// The end-to-end tests (docs/e2e.md): each person's app is a dev host on the test's relay, no app is built for them,
// they are not part of `npm run verify`, and the bridge they once drove the whole app through is gone from every
// build. The scenarios themselves run with `npm run test:e2e`.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { hostArguments, hostProgram } from "../scripts/dev-host.ts";
import { BUILT } from "../tests/e2e/harness/processes.ts";

const read = (path: string) => readFileSync(path, "utf8");

/** Every file under a folder, by its path. */
function filesUnder(folder: string): string[] {
  return readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
    const path = join(folder, entry.name);
    if (entry.isDirectory()) return entry.name === "target" ? [] : filesUnder(path);
    return [path];
  });
}

describe("the apps of a test", () => {
  const harness = read("tests/e2e/harness/processes.ts");

  it("are dev hosts, as `npm run dev:host` and the browser tests start one", () => {
    expect(BUILT.host).toBe(hostProgram);
    expect(hostArguments).toEqual(["--port", "0", "--until-input-closes"]);
    expect(harness).toContain('launch(BUILT.host, [...hostArguments, "--relay", relay.url], folders, log, "held")');
  });

  it("are each one person alone on the test's relay, which the dev host has a scenario and an argument for", () => {
    expect(harness).toContain('const SCENARIO = "alone";');
    expect(read("core/crates/devhost/src/host/scenarios/mod.rs")).toContain('pub(crate) const ALONE: &str = "alone";');
    expect(read("core/crates/devhost/src/main.rs")).toContain('value_of("--relay")');
  });

  it("keep their data in a folder of their own, which goes with them", () => {
    expect(harness).toContain("const folders = { TMPDIR: data, TMP: data, TEMP: data };");
    expect(harness).toMatch(/async stop\(\) \{\s+await this\.program\.stop\(\);\s+rmSync\(this\.data, /);
  });

  it("show the front end as a release has it, and not the development server's", () => {
    const script = read("scripts/test-e2e.ts");
    expect(script).toContain('"build", "--logLevel", "warn"');
    expect(read("playwright.e2e.config.ts")).toContain("vite.js preview --port ${port} --strictPort");
  });
});

describe("npm run test:e2e", () => {
  const script = read("scripts/test-e2e.ts");

  it("is a script of its own, and not part of npm run verify", () => {
    const { scripts } = JSON.parse(read("package.json"));
    expect(scripts["test:e2e"]).toBe("node scripts/test-e2e.ts");
    expect(read("scripts/verify.sh")).not.toMatch(/e2e/);
    expect(read("playwright.config.ts")).toMatch(/testDir: "tests\/browser"/);
  });

  it("builds the dev host and the relay, and no app", () => {
    expect(script).toContain("buildHost();");
    expect(script).toContain('"-p", "pc-testkit", "--example", "relay"');
    expect(script).not.toMatch(/--bin|peoples-chat|--features/);
  });

  it("says in the release notes how CI could run it", () => {
    expect(read("docs/release/README.md")).toContain("npm run test:e2e");
  });
});

describe("the bridge the scenarios once drove the whole app through", () => {
  it("is gone: its code, its pages and its hub", () => {
    for (const path of ["src-tauri/src/e2e.rs", "tests/e2e/bridge", "tests/e2e/harness/hub.ts"]) {
      expect([path, existsSync(path)]).toEqual([path, false]);
    }
  });

  it("is no feature of the app, and no build asks for one", () => {
    expect(read("src-tauri/Cargo.toml")).not.toMatch(/^e2e\b/m);
    const rust = [...filesUnder("src-tauri/src"), ...filesUnder("src-tauri/tests"), ...filesUnder("core/crates")].filter((path) =>
      path.endsWith(".rs"),
    );
    expect(rust.length).toBeGreaterThan(400);
    for (const path of rust) expect([path, /feature = "e2e"/.test(read(path))]).toEqual([path, false]);
    const builds = [
      "scripts/dev.ts",
      "scripts/cargo.sh",
      "scripts/test-e2e.ts",
      ".github/workflows/build.yml",
      "docs/release/desktop-builds.yml",
      "src-tauri/tauri.conf.json",
    ];
    for (const file of builds) expect([file, /features[ =,"']+e2e|--features e2e/.test(read(file))]).toEqual([file, false]);
  });

  it("left the app as one instance: a second launch brings the first to the front", () => {
    const shell = read("src-tauri/src/desktop/shell.rs");
    expect(shell).toContain("tauri_plugin_single_instance::init(");
    expect(shell).not.toContain("one_instance");
  });
});
