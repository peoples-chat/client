// SPDX-License-Identifier: AGPL-3.0-only
// Runs a command with the environment MDK's build needs: `bun scripts/with-tools.ts <command> [arguments]`.
// The package.json scripts use it, and scripts/cargo.sh (tauri.conf.json's `build.runner`) uses it to call cargo.
import { existsSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dir, "..");
const odin = join(root, ".tools", "odin", process.platform === "win32" ? "odin.exe" : "odin");

const env: Record<string, string | undefined> = { ...process.env };
// scripts/verify.sh installs Odin as its first step, so the path is set before the file exists.
if (!env.ODIN && (existsSync(odin) || process.platform !== "win32")) env.ODIN = odin;
// MDK's .cargo/config.toml: unoptimized OpenMLS needs more than the default 2 MiB thread stack.
env.RUST_MIN_STACK ??= "4194304";

const [command, ...args] = process.argv.slice(2);
if (!command) {
  console.error("usage: bun scripts/with-tools.ts <command> [arguments]");
  process.exit(2);
}
const child = Bun.spawn([command, ...args], { env, stdin: "inherit", stdout: "inherit", stderr: "inherit" });
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.on(signal, () => child.kill(signal));
process.exit(await child.exited);
