// @vitest-environment node
// SPDX-License-Identifier: AGPL-3.0-only
// The project uses npm and node only (#904): the lock file, the scripts, and that nothing names the one used before.
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const read = (path: string) => readFileSync(path, "utf8");
const { scripts, dependencies, devDependencies, engines } = JSON.parse(read("package.json"));

// Written so that this file does not name it either.
const old = ["b", "un"].join("");
const names = (text: string) => new RegExp(`(?<![a-z])${old}(x|fig)?(?![a-z])`, "i").test(text);

/** The guarded files, which only the foreman changes, right after #904. Remove each from here when it is changed. */
const foremans = [".github/", ".claude/", "CLAUDE.md", "scripts/verify.sh", "scripts/hooks/"];
/** Changelogs, and the foreman's record of the tasks, which has the title of #904. */
const records = /(^|\/)CHANGELOG\.md$|^docs\/plan\.md$|^docs\/tasks\//;

const tracked = execFileSync("git", ["ls-files", "--cached", "--others", "--exclude-standard"], { encoding: "utf8" }).trim().split("\n").filter((file) => existsSync(file));

describe("npm and node only", () => {
  it("is so in every file and file name", () => {
    expect(tracked.length).toBeGreaterThan(200);
    const found = tracked.filter((file) => !records.test(file) && !foremans.some((path) => file.startsWith(path)));
    // A zero byte: an icon or a font, no text.
    expect(found.filter((file) => names(file) || (!read(file).includes("\0") && names(read(file))))).toEqual([]);
  });

  it("notices a name, and nothing that only looks like one", () => {
    for (const text of [`${old} run dev`, `${old}x tauri`, `${old}.lock`, `setup-${old}@v2`, `"${old}"`, `B${old.slice(1)}.spawnSync()`, `install-${old}.sh`, `${old}fig.toml`]) {
      expect([text, names(text)]).toEqual([text, true]);
    }
    for (const text of [`${old}dle`, `u${old}tu-24.04`, `${old}ch`]) expect([text, names(text)]).toEqual([text, false]);
  });
});

describe("package-lock.json", () => {
  const lock = JSON.parse(read("package-lock.json"));

  it("is the only lock file, and has what package.json asks for", () => {
    const locks = [`${old}.lock`, `${old}.lockb`, "pnpm-lock.yaml", "yarn.lock", "npm-shrinkwrap.json"];
    expect(tracked.filter((file) => locks.includes(file))).toEqual([]);
    expect(lock.packages[""]).toMatchObject({ dependencies, devDependencies, engines });
  });

  it("has the versions of the direct dependencies the former lock file had", () => {
    const versions = Object.fromEntries(
      Object.keys({ ...dependencies, ...devDependencies }).map((name) => [name, lock.packages[`node_modules/${name}`]?.version]),
    );
    // Changes with each update of a dependency; the first commit of this file has the former lock file's.
    expect(versions).toEqual({
      "@fontsource-variable/albert-sans": "5.3.0",
      "@playwright/test": "1.65.1",
      "@tauri-apps/api": "2.13.0",
      "@tauri-apps/cli": "2.13.0",
      "@testing-library/react": "16.3.3",
      "@types/node": "26.6.11",
      "@types/react": "19.3.3",
      "@types/react-dom": "19.3.0",
      "@vitejs/plugin-react": "6.3.0",
      jsdom: "31.0.1",
      jsqr: "1.4.0",
      react: "19.3.1",
      "react-dom": "19.3.1",
      typescript: "7.0.2",
      vite: "8.4.0",
      vitest: "5.1.2",
      yaml: "2.9.1",
    });
  });

  it("has the programs of every system the app is built on", () => {
    for (const system of ["darwin-arm64", "linux-x64-gnu", "linux-arm64-gnu", "win32-x64-msvc"]) {
      for (const name of ["@tauri-apps/cli", "@rolldown/binding", "lightningcss"]) expect(lock.packages).toHaveProperty([`node_modules/${name}-${system}`]);
    }
    for (const entry of Object.entries<{ resolved?: string; integrity?: string }>(lock.packages)) {
      if (entry[0]) expect([entry[0], entry[1].resolved?.startsWith("https://registry.npmjs.org/"), Boolean(entry[1].integrity)]).toEqual([entry[0], true, true]);
    }
  });
});

describe("the scripts", () => {
  const node = (...args: string[]) => spawnSync(process.execPath, args, { encoding: "utf8" });
  const files = tracked.filter((file) => /^(scripts\/.*|packaging\/(package|smoke))\.ts$/.test(file));

  it("are started by node and tools of node_modules", () => {
    for (const [name, script] of Object.entries<string>(scripts)) expect([name, /^(node (scripts|node_modules)\/|(vite|vitest|tsc)\b)/.test(script)]).toEqual([name, true]);
  });

  it("load in node itself: every import resolves and only erasable TypeScript is used", () => {
    expect(files.length).toBeGreaterThanOrEqual(9);
    for (const file of files) {
      // --check parses as node would; a relative import without its extension is what node cannot resolve.
      const { status, stderr } = node("--check", file);
      expect([file, status, stderr]).toEqual([file, 0, ""]);
      for (const [, path] of read(file).matchAll(/from "(\.[^"]+)"/g)) expect([file, path]).toEqual([file, expect.stringMatching(/\.ts$/)]);
      expect(read(file)).not.toMatch(/import\.meta\.dir\b/);
    }
  });

  it("run: version, smoke, ios-signing, dev and the simulator's list", () => {
    expect(node("scripts/version.ts").stdout).toBe(`${JSON.parse(read("package.json")).version}\n`);
    expect([node("packaging/smoke.ts").status, node("packaging/smoke.ts").stderr]).toEqual([2, "usage: node packaging/smoke.ts <package or executable>...\n"]);
    expect(node("scripts/dev.ts", "phone").stderr).toMatch(/^dev: usage: node /);
    const signing = spawnSync(process.execPath, ["scripts/ios-signing.ts"], { encoding: "utf8", env: { PATH: process.env.PATH } as NodeJS.ProcessEnv });
    expect([signing.status, signing.stderr]).toEqual([1, "ios-signing: APPLE_TEAM_ID and PP_NAME are not set\n"]);
    const notes = spawnSync(process.execPath, ["scripts/testflight-notes.ts"], { encoding: "utf8", env: { PATH: process.env.PATH } as NodeJS.ProcessEnv });
    expect(notes.stdout + notes.stderr).toMatch(/^testflight-notes: (no RELEASE_NOTES\.txt, skipped|APPLE_API_KEY_ID, .* is not set)\n$/);
    expect(read("scripts/simulator-only/xcrun")).toContain('exec node "$(dirname "$0")/only.ts"');
  });

  it("run Tauri and Playwright, through npm", () => {
    const npm = (...args: string[]) => spawnSync("npm", ["run", "--silent", ...args], { encoding: "utf8" });
    expect(npm("tauri", "--", "--version").stdout).toMatch(/^tauri-cli 2\./);
    expect(npm("test:browser", "--", "--version").stdout).toMatch(/Version 1\./);
  });

  describe("with-tools.ts", () => {
    const show = "console.log(process.env.ODIN, process.env.RUST_MIN_STACK, process.env.UPDATE_BINDINGS, process.argv.slice(1).join())";
    const run = (...args: string[]) => spawnSync(process.execPath, ["scripts/with-tools.ts", ...args], { encoding: "utf8", env: { PATH: process.env.PATH } as NodeJS.ProcessEnv });

    it("sets MDK's environment, a variable of the command line, and passes the arguments on", () => {
      const { stdout } = run("UPDATE_BINDINGS=1", "node", "-e", show, "a b", "--", "X=1");
      expect(stdout).toBe(`${join(process.cwd(), ".tools/odin/odin")} 4194304 1 a b,--,X=1\n`);
    });

    it("ends as its command does, and says when there is none", () => {
      expect(run("node", "-e", "process.exit(7)").status).toBe(7);
      expect(run("node", "-e", "process.kill(process.pid, 'SIGTERM')").status).toBe(143);
      expect([run("no-such-program").status, run("no-such-program").stderr]).toEqual([127, "with-tools: spawn no-such-program ENOENT\n"]);
      expect(run().status).toBe(2);
    });
  });
});

describe.skipIf(process.platform === "win32")("scripts/install-node.sh", () => {
  const script = read("scripts/install-node.sh");
  const version = read(".node-version").trim();
  const sums = [...script.matchAll(/sha256=([0-9a-f]{64})/g)].map(([, sum]) => sum as string);
  let root: string;
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "peoples-chat-node-"));
    for (const folder of ["scripts", "bin"]) mkdirSync(join(root, folder));
    cpSync("scripts/install-node.sh", join(root, "scripts/install-node.sh"));
    cpSync(".node-version", join(root, ".node-version"));
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  function program(name: string, body: string) {
    writeFileSync(join(root, "bin", name), `#!/bin/bash\n${body}\n`);
    chmodSync(join(root, "bin", name), 0o755);
  }

  function install(system: string, machine: string, checksum: string) {
    program("uname", `[[ "$1" == -m ]] && echo ${machine} || echo ${system}`);
    program("curl", `printf '%s\\n' "$@" >> "${root}/curl.log"; while (( $# )); do [[ "$1" == --output ]] && echo archive > "$2"; shift; done`);
    program("sha256sum", `echo "${checksum}  $1"`);
    const unpacked = (folder: string) => `mkdir -p "${folder}"; printf '#!/bin/bash\\necho v${version}\\n' > "${folder}/node"; chmod +x "${folder}/node"; touch "${root}/unpacked"`;
    program("tar", `archive="$(basename "$2" .tar.gz)"; ${unpacked("$4/$archive/bin")}`);
    program("cygpath", 'echo "$2"');
    program("powershell.exe", `archive="$(basename "$NODE_ARCHIVE" .zip)"; ${unpacked("$NODE_UNPACK/$archive")}`);
    return spawnSync("/bin/bash", [join(root, "scripts/install-node.sh"), join(root, "node")], {
      encoding: "utf8",
      env: { ...process.env, PATH: `${join(root, "bin")}:/usr/bin:/bin`, GITHUB_PATH: join(root, "github-path") },
    });
  }

  it.each([
    ["Darwin", "arm64", "darwin-arm64.tar.gz", 0, "node/bin"],
    ["Linux", "x86_64", "linux-x64.tar.gz", 1, "node/bin"],
    ["MINGW64_NT-10.0-26100", "x86_64", "win-x64.zip", 2, "node/."],
  ])("installs the Node of .node-version on %s %s, and puts it on the job's PATH", (system, machine, file, sum, path) => {
    const { status, stderr } = install(system, machine, sums[sum] as string);
    expect([status, stderr]).toEqual([0, ""]);
    expect(read(join(root, "curl.log")).split("\n")).toContain(`https://nodejs.org/dist/v${version}/node-v${version}-${file}`);
    expect(read(join(root, "github-path"))).toBe(`${join(root, "node")}${path.slice("node".length)}\n`);
  });

  it("refuses an archive with another checksum before unpacking it, and a system without one", () => {
    const wrong = install("Linux", "x86_64", "0".repeat(64));
    expect([wrong.status, existsSync(join(root, "unpacked")), existsSync(join(root, "node"))]).toEqual([1, false, false]);
    expect(wrong.stderr).toContain(`expected ${sums[1]}`);
    expect(install("Linux", "riscv64", "").stderr).toBe("install-node: no checksum for Linux/riscv64\n");
  });
});
