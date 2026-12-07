// SPDX-License-Identifier: AGPL-3.0-only
// Runs a command with the environment MDK's build needs: `node scripts/with-tools.ts [NAME=value] <command> [arguments]`.
// The package.json scripts use it, and scripts/cargo.sh (tauri.conf.json's `build.runner`) uses it to call cargo.
import { spawn } from "node:child_process";
import { constants } from "node:os";
import { join } from "node:path";
import { checkIosProject } from "./ios-push.ts";
import { buildTarget, engineEnv } from "./webrtc-engine.ts";

const root = join(import.meta.dirname, "..");
const odin = join(root, ".tools", "odin", process.platform === "win32" ? "odin.exe" : "odin");

const env: Record<string, string | undefined> = { ...process.env };
// scripts/verify.sh installs Odin as its first step, so the path is set before the file exists.
if (!env.ODIN) env.ODIN = odin;
// MDK's .cargo/config.toml: unoptimized OpenMLS needs more than the default 2 MiB thread stack.
env.RUST_MIN_STACK ??= "4194304";
// The limit that `cargo test` reads is the one of `cargo nextest` too.
env.NEXTEST_TEST_THREADS ??= env.RUST_TEST_THREADS;
if (env.NEXTEST_TEST_THREADS === undefined) delete env.NEXTEST_TEST_THREADS;
// Android: OpenSSL (in SQLCipher) asks for <target>-ranlib, which the NDK no longer has. Point at its llvm-ranlib.
if (env.NDK_HOME) {
  const host = { darwin: "darwin-x86_64", win32: "windows-x86_64" }[process.platform as string] ?? "linux-x86_64";
  const exe = process.platform === "win32" ? ".exe" : "";
  const ranlib = join(env.NDK_HOME, "toolchains/llvm/prebuilt", host, "bin", `llvm-ranlib${exe}`);
  for (const target of ["aarch64_linux_android", "armv7_linux_androideabi", "i686_linux_android", "x86_64_linux_android"]) {
    env[`RANLIB_${target}`] ??= ranlib;
  }
}

const words = process.argv.slice(2);
// npm runs the package.json scripts with cmd.exe on Windows, which cannot set a variable for one command.
for (let set = /^(\w+)=(.*)$/s.exec(words[0] ?? ""); set; set = /^(\w+)=(.*)$/s.exec(words[0] ?? "")) {
  env[set[1] as string] = set[2];
  words.shift();
}
const [command, ...args] = words;
if (!command) {
  console.error("usage: node scripts/with-tools.ts [NAME=value] <command> [arguments]");
  process.exit(2);
}
// The notification extension is in an iOS build exactly when the feature push is (scripts/ios-push.ts, #1092).
const misfit = checkIosProject(root, args);
if (misfit) {
  console.error(`with-tools: ${misfit}`);
  process.exit(1);
}
// The call media engine with BoringSSL's symbols renamed (scripts/webrtc-engine.ts, docs/calls.md), for the target a
// cargo command or Tauri's Xcode or Gradle script names, or for this machine. If it cannot be prepared, the build says
// why (src-tauri/build.rs).
try {
  Object.assign(env, await engineEnv(env, buildTarget(command, args, env)));
} catch (error) {
  console.error(`with-tools: the call media engine is not ready: ${(error as Error).message}`);
}
// Windows cannot start a .sh file itself; run it from Git Bash, whose bash is then first on PATH.
const [program, ...first] = process.platform === "win32" && command.endsWith(".sh") ? ["bash", command] : [command];
const child = spawn(program as string, [...first, ...args], { env, stdio: "inherit" });
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.on(signal, () => child.kill(signal));
child.on("error", (error) => {
  console.error(`with-tools: ${error.message}`);
  process.exit(127);
});
child.on("exit", (code, signal) => process.exit(code ?? 128 + (signal ? constants.signals[signal] : 0)));
