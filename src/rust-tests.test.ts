// @vitest-environment node
// SPDX-License-Identifier: AGPL-3.0-only
// scripts/test-rust.ts: which cargo commands it runs, with and without cargo-nextest (#910). A stand-in is cargo.
import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const read = (path: string) => readFileSync(path, "utf8");
const manifest = "--manifest-path src-tauri/Cargo.toml";

describe.skipIf(process.platform === "win32")("npm run test:rust", () => {
  let folder: string;
  beforeEach(() => {
    folder = mkdtempSync(join(tmpdir(), "peoples-chat-cargo-"));
  });
  afterEach(() => rmSync(folder, { recursive: true, force: true }));

  function run(cargo: string, env: Record<string, string> = {}) {
    const log = join(folder, "log");
    writeFileSync(log, "");
    writeFileSync(join(folder, "cargo"), `#!/bin/bash\necho "$* threads=\${NEXTEST_TEST_THREADS-unset}" >> "${log}"\n${cargo}\n`);
    chmodSync(join(folder, "cargo"), 0o755);
    const PATH = [folder, dirname(process.execPath), "/usr/bin", "/bin"].join(delimiter);
    const { status } = spawnSync(process.execPath, ["scripts/with-tools.ts", "node", "scripts/test-rust.ts"], { encoding: "utf8", env: { PATH, ...env } as unknown as NodeJS.ProcessEnv });
    return { status, commands: read(log).trim().split("\n") };
  }

  it("runs nextest, and the doc tests after it", () => {
    expect(run("exit 0")).toEqual({
      status: 0,
      commands: ["nextest --version threads=unset", `nextest run ${manifest} threads=unset`, `test ${manifest} --doc threads=unset`],
    });
  });

  it("runs every test with cargo test where there is no nextest", () => {
    expect(run('[[ "$1" != nextest ]]')).toEqual({ status: 0, commands: ["nextest --version threads=unset", `test ${manifest} threads=unset`] });
  });

  it("fails when a test fails, with and without nextest, and when a doc test does", () => {
    expect(run('[[ "$2" != run ]] || exit 100').status).toBe(100);
    expect(run("exit 101").status).toBe(101);
    expect(run('[[ "$1" != test ]] || exit 101').status).toBe(101);
  });

  it("keeps RUST_TEST_THREADS as the limit, unless nextest has its own", () => {
    expect(run("exit 0", { RUST_TEST_THREADS: "3" }).commands[1]).toBe(`nextest run ${manifest} threads=3`);
    expect(run("exit 0", { RUST_TEST_THREADS: "3", NEXTEST_TEST_THREADS: "5" }).commands[1]).toBe(`nextest run ${manifest} threads=5`);
  });
});

it("nextest retries nothing, so a test that fails now and then fails the run", () => {
  expect(read("src-tauri/.config/nextest.toml")).not.toMatch(/^\s*(retries|default-filter)\b/m);
});

it("docs/development.md says how to run the tests", () => {
  for (const text of ["npm run test:rust", "cargo install --locked cargo-nextest", "RUST_TEST_THREADS", "nextest run"]) {
    expect(read("docs/development.md")).toContain(text);
  }
});
