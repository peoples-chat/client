// SPDX-License-Identifier: AGPL-3.0-only
// Runs a command with the environment MDK's build needs: `bun scripts/with-tools.ts <command> [arguments]`.
// The package.json scripts use it, and scripts/cargo.sh (tauri.conf.json's `build.runner`) uses it to call cargo.
import { join } from "node:path";

const root = join(import.meta.dir, "..");
const odin = join(root, ".tools", "odin", process.platform === "win32" ? "odin.exe" : "odin");

const env: Record<string, string | undefined> = { ...process.env };
// scripts/verify.sh installs Odin as its first step, so the path is set before the file exists.
if (!env.ODIN) env.ODIN = odin;
// MDK's .cargo/config.toml: unoptimized OpenMLS needs more than the default 2 MiB thread stack.
env.RUST_MIN_STACK ??= "4194304";
// Android: OpenSSL (in SQLCipher) asks for <target>-ranlib, which the NDK no longer has. Point at its llvm-ranlib.
if (env.NDK_HOME) {
  const host = { darwin: "darwin-x86_64", win32: "windows-x86_64" }[process.platform as string] ?? "linux-x86_64";
  const exe = process.platform === "win32" ? ".exe" : "";
  const ranlib = join(env.NDK_HOME, "toolchains/llvm/prebuilt", host, "bin", `llvm-ranlib${exe}`);
  for (const target of ["aarch64_linux_android", "armv7_linux_androideabi", "i686_linux_android", "x86_64_linux_android"]) {
    env[`RANLIB_${target}`] ??= ranlib;
  }
}

const [command, ...args] = process.argv.slice(2);
if (!command) {
  console.error("usage: bun scripts/with-tools.ts <command> [arguments]");
  process.exit(2);
}
// Windows cannot start a .sh file itself; run it from Git Bash, whose bash is then first on PATH.
const run = process.platform === "win32" && command.endsWith(".sh") ? ["bash", command] : [command];
const child = Bun.spawn([...run, ...args], { env, stdin: "inherit", stdout: "inherit", stderr: "inherit" });
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.on(signal, () => child.kill(signal));
process.exit(await child.exited);
