// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise Linux: scripts/cross-smoke.sh (unpack, isolate, run for at most 120 seconds, require the
// evidence) and package_allowed and stage_clean in scripts/cross-package.sh (what a package may not hold).
import { spawn, spawnSync } from "node:child_process";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, relative, resolve, sep } from "node:path";

export type Kind = "deb" | "rpm" | "appimage" | "nsis" | "zip" | "executable";

/** The binary Cargo names; the bundler puts it in usr/bin, or beside its files on Windows. */
export const BINARY = "peoples-chat";
/** cross-smoke.sh: `timeout 120`. */
export const TIMEOUT_MS = 120_000;

export function kindOf(file: string): Kind {
  const name = file.toLowerCase();
  if (name.endsWith(".deb")) return "deb";
  if (name.endsWith(".rpm")) return "rpm";
  if (name.endsWith(".appimage")) return "appimage";
  if (name.endsWith("-setup.exe")) return "nsis";
  if (name.endsWith(".zip")) return "zip";
  return "executable";
}

/** How to unpack a package into `folder`. The silent installer takes its folder last and unquoted: no spaces in it. */
export function unpackCommand(kind: Kind, file: string, folder: string): string[] | null {
  switch (kind) {
    case "deb":
      return ["dpkg-deb", "-x", file, folder];
    case "rpm":
      return ["bsdtar", "-xf", file, "-C", folder];
    case "appimage":
      return [file, "--appimage-extract"];
    case "nsis":
      return [file, "/S", `/D=${folder}`];
    case "zip":
      return ["tar", "-xf", file, "-C", folder];
    case "executable":
      return null;
  }
}

/** Where the files are after unpacking, and what starts the app. */
export function layout(kind: Kind, file: string, folder: string): { root: string; executable: string } {
  switch (kind) {
    case "deb":
    case "rpm":
      return { root: folder, executable: join(folder, "usr", "bin", BINARY) };
    case "appimage":
      return { root: join(folder, "squashfs-root"), executable: join(folder, "squashfs-root", "AppRun") };
    case "nsis":
    case "zip":
      return { root: folder, executable: join(folder, `${BINARY}.exe`) };
    case "executable":
      return { root: resolve(file, ".."), executable: file };
  }
}

/** A path no package may hold: version control and environment files. */
export function excluded(path: string): boolean {
  return path.split(/[\\/]/).some((part) => /^\.(git|hg|svn)$/.test(part) || part.endsWith(".env"));
}

/** What is wrong with the files of an unpacked package. */
export function treeProblems(root: string): string[] {
  const problems: string[] = [];
  const real = realpathSync(root);
  const visit = (folder: string) => {
    for (const name of readdirSync(folder).sort()) {
      const path = join(folder, name);
      const shown = relative(root, path).split(sep).join("/");
      if (excluded(shown)) {
        problems.push(`${shown}: may not be in a package`);
      } else if (lstatSync(path).isSymbolicLink()) {
        if (!existsSync(path)) problems.push(`${shown}: leads nowhere`);
        else if (excluded(relative(real, realpathSync(path)))) problems.push(`${shown}: leads to an excluded file`);
      } else if (statSync(path).isDirectory()) {
        visit(path);
      }
    }
  };
  visit(root);
  return problems;
}

function files(folder: string): string[] {
  return existsSync(folder) ? readdirSync(folder) : [];
}

/**
 * The name the end-to-end tests' bridge read. The bridge is gone from the code (docs/e2e.md); a program that has the
 * name was built from code that had it.
 */
export const BRIDGE_MARKER = "PEOPLES_CHAT_E2E";

/** The app's own program in an unpacked package: an AppImage starts it through AppRun. */
export function programOf(kind: Kind, root: string, executable: string): string {
  return kind === "appimage" ? join(root, "usr", "bin", BINARY) : executable;
}

/** A package whose program has the end-to-end tests' bridge in it, which no release may. */
export function bridgeProblems(program: string): string[] {
  if (!existsSync(program)) return [];
  return readFileSync(program).includes(BRIDGE_MARKER) ? [`${basename(program)}: has the end-to-end tests' bridge`] : [];
}

/**
 * What the dev host says when it listens (core/crates/devhost/src/host/mod.rs): only a program built with that crate's
 * feature `host` has it.
 */
export const HOST_MARKER = "pc-devhost: listening on ";

/** A package whose program has the dev host in it: the core with MDK's test paths, which no release may have. */
export function hostProblems(program: string): string[] {
  if (!existsSync(program)) return [];
  return readFileSync(program).includes(HOST_MARKER) ? [`${basename(program)}: has the dev host`] : [];
}

/** What is wrong with the desktop entry, icon and metadata of an unpacked Linux package. */
export function linuxProblems(root: string): string[] {
  const entries = files(join(root, "usr/share/applications")).filter((name) => name.endsWith(".desktop"));
  const [entry] = entries;
  if (!entry || entries.length !== 1) return [`expected one desktop entry, found ${entries.length}`];

  const problems: string[] = [];
  const text = readFileSync(join(root, "usr/share/applications", entry), "utf8");
  const value = (key: string) => text.match(new RegExp(`^${key}=(.*)$`, "m"))?.[1]?.trim();
  if (text.includes("{{")) problems.push(`${entry}: a placeholder is not filled in`);
  for (const [key, expected] of [
    ["Type", "Application"],
    ["Name", "peoples.chat"],
    ["Terminal", "false"],
    ["Categories", "Network;InstantMessaging;Chat;"],
  ] as const) {
    if (value(key) !== expected) problems.push(`${entry}: ${key} is ${value(key)}, expected ${expected}`);
  }
  const command = value("Exec")?.split(" ")[0] ?? "";
  if (!command || !existsSync(join(root, "usr/bin", basename(command)))) {
    problems.push(`${entry}: Exec names ${command || "nothing"}, which is not in usr/bin`);
  }
  const icons = join(root, "usr/share/icons/hicolor");
  const icon = value("Icon") ?? "";
  if (!icon || !files(icons).some((size) => existsSync(join(icons, size, "apps", `${icon}.png`)))) {
    problems.push(`${entry}: no icon ${icon}.png in usr/share/icons/hicolor`);
  }

  const metadata = join(root, "usr/share/metainfo/dk.alexandra.peoples.chat.metainfo.xml");
  if (!existsSync(metadata)) return [...problems, "no metainfo file"];
  const launchable = readFileSync(metadata, "utf8").match(/<launchable type="desktop-id">(.*?)<\/launchable>/)?.[1];
  if (launchable !== entry) problems.push(`the metainfo launches ${launchable}, the desktop entry is ${entry}`);
  return problems;
}

export interface Report {
  ok: boolean;
  os: string;
  arch: string;
  version: string | null;
  failures: string[];
}

/** What is wrong with the report the app wrote (src-tauri/src/smoke.rs); `text` is null when it wrote none. */
export function reportProblems(text: string | null, version: string): string[] {
  if (text === null) return ["the app wrote no report"];
  let report: Partial<Report> | null;
  try {
    report = JSON.parse(text);
  } catch {
    return ["the app's report is not JSON"];
  }
  const problems = Array.isArray(report?.failures) ? report.failures.map(String) : ["the report has no failures list"];
  if (report?.ok !== true && problems.length === 0) problems.push("the report is not ok");
  if (report?.version !== version) problems.push(`the app is ${report?.version}, expected ${version}`);
  return problems;
}

/** The command that starts the app: on Linux without a display, under a virtual one. */
export function launchCommand(executable: string, platform: string, env: NodeJS.ProcessEnv): string[] {
  const headless = platform === "linux" && !env.DISPLAY && !env.WAYLAND_DISPLAY;
  return headless ? ["xvfb-run", "-a", executable] : [executable];
}

/** The app's home and settings folders, all inside `work`, so that a check never meets a person's data. */
export function isolated(work: string): Record<string, string> {
  const folders = {
    HOME: join(work, "home"),
    XDG_CONFIG_HOME: join(work, "config"),
    XDG_DATA_HOME: join(work, "data"),
    XDG_CACHE_HOME: join(work, "cache"),
  };
  for (const folder of Object.values(folders)) mkdirSync(folder, { recursive: true });
  return folders;
}

function stop(pid: number) {
  try {
    if (process.platform === "win32") spawnSync("taskkill", ["/pid", String(pid), "/T", "/F"]);
    else process.kill(-pid, "SIGKILL");
  } catch {
    // It ended by itself in between.
  }
}

/** Starts the app and returns what did not work. */
export async function smoke(
  executable: string,
  version: string,
  work: string,
  timeout: number = TIMEOUT_MS,
): Promise<string[]> {
  if (!existsSync(executable)) return [`${executable}: not found`];
  const folder = join(work, "smoke");
  const [command = executable, ...args] = launchCommand(executable, process.platform, process.env);
  const ended = await new Promise<string | null>((done) => {
    const child = spawn(command, args, {
      cwd: work,
      env: { ...process.env, ...isolated(work), PEOPLES_CHAT_SMOKE: folder },
      stdio: "inherit",
      // Its own process group, so that a stop reaches the web view's processes as well.
      detached: process.platform !== "win32",
    });
    const timer = setTimeout(() => {
      if (child.pid) stop(child.pid);
      done(`the app did not exit within ${timeout / 1000} seconds`);
    }, timeout);
    child.on("error", (error) => {
      clearTimeout(timer);
      done(`the app did not start: ${error.message}`);
    });
    child.on("exit", (code, signal) => {
      clearTimeout(timer);
      done(code === 0 ? null : `the app ended with ${signal ?? code}`);
    });
  });
  const path = join(folder, "report.json");
  const problems = reportProblems(existsSync(path) ? readFileSync(path, "utf8") : null, version);
  return ended ? [ended, ...problems] : problems;
}

/** Unpacks a package, looks at its files, opens the app, and returns what did not work. */
export async function checkPackage(file: string, version: string, timeout: number = TIMEOUT_MS): Promise<string[]> {
  const kind = kindOf(file);
  const work = mkdtempSync(join(tmpdir(), "peoples-chat-smoke-"));
  try {
    const folder = join(work, "package");
    mkdirSync(folder);
    const unpack = unpackCommand(kind, resolve(file), folder);
    if (unpack) {
      const [command = "", ...args] = unpack;
      const result = spawnSync(command, args, { cwd: folder, stdio: ["ignore", "ignore", "inherit"] });
      if (result.error) return [`${command}: ${result.error.message}`];
      if (result.status !== 0) return [`${command} ended with ${result.status ?? result.signal}`];
    }
    const { root, executable } = layout(kind, resolve(file), folder);
    if (!existsSync(executable)) return [`${relative(folder, executable) || executable}: not in the package`];
    const problems = kind === "executable" ? [] : treeProblems(root);
    if (kind === "deb" || kind === "rpm" || kind === "appimage") problems.push(...linuxProblems(root));
    problems.push(...bridgeProblems(programOf(kind, root, executable)));
    problems.push(...hostProblems(programOf(kind, root, executable)));
    problems.push(...(await smoke(executable, version, work, timeout)));
    if (kind === "nsis") spawnSync(join(root, "uninstall.exe"), ["/S"]);
    return problems;
  } finally {
    // The web view's processes may outlive the app for a moment and keep writing.
    rmSync(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 });
  }
}
