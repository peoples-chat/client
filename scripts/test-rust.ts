// SPDX-License-Identifier: AGPL-3.0-only
// `npm run test:rust`: every Rust test. With cargo-nextest installed each test is a process of its own, and then the doc
// tests, which nextest does not run. Without it plain `cargo test` runs the same tests. See docs/development.md.
import { spawnSync } from "node:child_process";

const manifest = ["--manifest-path", "src-tauri/Cargo.toml"];

function cargo(...args: string[]) {
  const { status, error } = spawnSync("cargo", args, { stdio: "inherit" });
  if (error) throw error;
  if (status !== 0) process.exit(status ?? 1);
}

if (spawnSync("cargo", ["nextest", "--version"], { stdio: "ignore" }).status === 0) {
  cargo("nextest", "run", ...manifest);
  cargo("test", ...manifest, "--doc");
} else {
  console.log("test-rust: cargo-nextest is not installed, so this takes several times as long");
  cargo("test", ...manifest);
}
