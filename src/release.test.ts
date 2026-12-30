// @vitest-environment node
// SPDX-License-Identifier: AGPL-3.0-only
// The version script, the release workflow (.github/workflows/build.yml) and its helper scripts.
import { execFileSync, spawnSync } from "node:child_process";
import { createPublicKey, generateKeyPairSync, verify } from "node:crypto";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { parse } from "yaml";
import { BUNDLE_SYMBOLS } from "../scripts/build";
import { exportOptions, signProject } from "../scripts/ios-signing";
import { artifactNames } from "../scripts/symbolicate";
import { identifier } from "../scripts/tauri-config";
import { setNotes, token } from "../scripts/testflight-notes";
import { checkTag, isReleaseOnly, isVersion, main, readVersion, readVersions, writeVersion } from "../scripts/version";

const read = (path: string) => readFileSync(path, "utf8");

describe("the version", () => {
  const files = [
    "package.json",
    "package-lock.json",
    "src-tauri/tauri.conf.json",
    "src-tauri/Cargo.toml",
    "src-tauri/Cargo.lock",
    "src-tauri/gen/apple/project.yml",
    "src-tauri/gen/apple/project.push.yml",
    "src-tauri/gen/apple/peoples-chat_iOS/Info.plist",
    "src-tauri/gen/apple/NotificationService/Info.plist",
  ];
  // The files that carry the version twice, and project.push.yml, which has the app's and the notification extension's.
  const twice = [
    "package-lock.json",
    "src-tauri/gen/apple/project.yml",
    "src-tauri/gen/apple/peoples-chat_iOS/Info.plist",
    "src-tauri/gen/apple/NotificationService/Info.plist",
  ];
  const lines = (file: string) => (file === "src-tauri/gen/apple/project.push.yml" ? 4 : twice.includes(file) ? 2 : 1);
  let root: string;
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "peoples-chat-version-"));
    mkdirSync(join(root, "src-tauri/gen/apple/peoples-chat_iOS"), { recursive: true });
    mkdirSync(join(root, "src-tauri/gen/apple/NotificationService"), { recursive: true });
    for (const file of files) cpSync(file, join(root, file));
  });
  afterEach(() => rmSync(root, { recursive: true }));

  it("is the same in every file of this repository", () => {
    expect(Object.keys(readVersions("."))).toEqual(files);
    expect(isVersion(readVersion("."))).toBe(true);
  });

  it("is changed everywhere, and nothing else is", () => {
    const old = readVersion(root);
    expect(main(root, ["98.76.54"])).toBe("98.76.54");
    expect(Object.values(readVersions(root))).toEqual(Array(files.length).fill("98.76.54"));
    for (const file of files) {
      const before = read(file).split("\n");
      const after = read(join(root, file)).split("\n");
      const changed = after.filter((line, index) => line !== before[index]);
      expect(after.length).toBe(before.length);
      expect([file, changed.length]).toEqual([file, lines(file)]);
      for (const line of changed) expect(line.replace("98.76.54", old)).toBe(before[after.indexOf(line)]);
    }
    expect(JSON.parse(read(join(root, "package.json"))).dependencies).toEqual(JSON.parse(read("package.json")).dependencies);
  });

  it("refuses what is not three numbers, and changes nothing", () => {
    for (const bad of ["v1.2.3", "1.2", "1.2.3-rc.1", "01.2.3", "", "1.2.3\n"]) {
      expect(() => writeVersion(root, bad)).toThrow("is not a version");
    }
    expect(readVersions(root)).toEqual(readVersions("."));
  });

  it("changes nothing when a file has no version", () => {
    writeFileSync(join(root, "src-tauri/Cargo.lock"), "");
    expect(() => writeVersion(root, "98.76.54")).toThrow("no version in src-tauri/Cargo.lock");
    expect(read(join(root, "package.json"))).toBe(read("package.json"));
  });

  it("reports a file that differs", () => {
    const path = join(root, "src-tauri/Cargo.toml");
    writeFileSync(path, read(path).replace(/^version = ".*"/m, 'version = "9.9.9"'));
    expect(() => readVersion(root)).toThrow("src-tauri/Cargo.toml has 9.9.9");
  });

  it("reports both versions of package-lock.json when they differ", () => {
    const path = join(root, "package-lock.json");
    writeFileSync(path, read(path).replace(/^ {2}"version": ".*"/m, '  "version": "9.9.9"'));
    expect(() => readVersion(root)).toThrow("package-lock.json has 9.9.9 and ");
  });

  it("must match the release tag", () => {
    writeVersion(root, "1.2.3");
    expect(() => checkTag(root, "v1.2.3")).not.toThrow();
    for (const tag of ["1.2.3", "v1.2.4", "", "v1.2.3-rc.1"]) expect(() => checkTag(root, tag)).toThrow("the tag is");
  });
});

// A pull request that only releases gets the short verify: the type checks and unit tests, not the build.
describe("a release-only change", () => {
  const files = Object.keys(readVersions("."));
  let root: string;
  // Every version file before and after `npm run version`, in a copy of this repository's files.
  const bump = (version: string) => {
    const before = Object.fromEntries(files.map((file) => [file, read(join(root, file))]));
    writeVersion(root, version);
    return files.map((file) => ({ file, before: before[file], after: read(join(root, file)) }));
  };
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "peoples-chat-release-only-"));
    for (const file of files) {
      mkdirSync(join(root, file, ".."), { recursive: true });
      cpSync(file, join(root, file));
    }
  });
  afterEach(() => rmSync(root, { recursive: true }));

  it("is the version files as npm run version writes them, the release notes and the changelog", () => {
    const notes = [
      { file: "CHANGELOG.md", before: "a", after: "b" },
      { file: "RELEASE_NOTES.txt", before: "a", after: "b" },
    ];
    expect(isReleaseOnly([...bump("98.76.54"), ...notes])).toBe(true);
  });

  it("is not a dependency changed beside the version", () => {
    const changes = bump("98.76.54");
    const lock = changes.find(({ file }) => file === "src-tauri/Cargo.lock")!;
    lock.after = lock.after!.replace(/^(name = "serde"\nversion = ")[^"]*/m, "$19.9.9");
    expect(lock.after).not.toBe(read(join(root, "src-tauri/Cargo.lock")));
    expect(isReleaseOnly(changes)).toBe(false);
    const pkg = bump("98.76.55").find(({ file }) => file === "package.json")!;
    expect(isReleaseOnly([{ ...pkg, after: pkg.after!.replace('"dependencies": {', '"dependencies": {\n    "left-pad": "1.3.0",') }])).toBe(false);
  });

  it("is not code, a document below the root, a removed version file, or nothing", () => {
    const changes = bump("98.76.54");
    expect(isReleaseOnly([...changes, { file: "src/main.tsx" }])).toBe(false);
    expect(isReleaseOnly([...changes, { file: "docs/release/README.md" }])).toBe(false);
    const pkg = changes.find(({ file }) => file === "package.json")!;
    expect(isReleaseOnly([{ file: "package.json", before: pkg.before }])).toBe(false);
    expect(isReleaseOnly([{ ...pkg, after: pkg.before!.replace(/"version": "[^"]*"/, '"version": "1.2"') }])).toBe(false);
    expect(isReleaseOnly([])).toBe(false);
  });

  it("is read from git, since a base", () => {
    const git = (...args: string[]) =>
      execFileSync("git", ["-c", "user.name=test", "-c", "user.email=test@example.com", "-c", "commit.gpgsign=false", ...args], {
        cwd: root,
        stdio: "ignore",
      });
    git("init", "-q");
    git("add", ".");
    git("commit", "-q", "-m", "base");
    writeVersion(root, "98.76.54");
    writeFileSync(join(root, "RELEASE_NOTES.txt"), "notes");
    git("add", ".");
    git("commit", "-q", "-m", "release");
    expect(main(root, ["--release-only", "HEAD~1"])).toBe("true");
    writeFileSync(join(root, "build.rs"), "fn main() {}");
    git("add", ".");
    git("commit", "-q", "-m", "code");
    expect(main(root, ["--release-only", "HEAD~2"])).toBe("false");
    expect(() => main(root, ["--release-only"])).toThrow("usage");
  });
});

interface Step {
  name: string;
  uses?: string;
  run?: string;
  if?: string;
  env?: Record<string, string>;
}
interface Job {
  if?: string;
  needs?: string | string[];
  permissions?: Record<string, string>;
  steps: Step[];
  strategy?: { matrix: { include: { target: string }[] } };
}
interface Workflow {
  on: Record<string, unknown>;
  permissions: Record<string, string>;
  jobs: Record<string, Job>;
}

type Value = string | boolean | null | Value[];

/**
 * The value of a GitHub Actions expression (an `if`, with or without `${{ }}`) in the given contexts: strings, `true`,
 * `false`, context paths, `!`, `&&`, `||`, `==`, `!=`, brackets, and the functions the workflow uses. A path the contexts
 * do not have is an error, so that a misspelt output fails the test instead of reading as empty.
 */
function expression(text: string, contexts: Record<string, Value>): Value {
  const inner = (/^\s*\$\{\{(.*)\}\}\s*$/s.exec(text)?.[1] ?? text).trim();
  const tokens = inner.match(/'(?:[^']|'')*'|[A-Za-z_][\w-]*(?:\.[A-Za-z_][\w-]*)*|&&|\|\||==|!=|!|\(|\)|,|\S/g) ?? [];
  const js = tokens.map((token, index) => {
    if (token.startsWith("'")) return JSON.stringify(token.slice(1, -1).replace(/''/g, "'"));
    if (token === "true" || token === "false") return token;
    if (/^[A-Za-z_]/.test(token)) {
      if (tokens[index + 1] === "(") {
        if (!["startsWith", "contains", "fromJSON", "always", "cancelled", "success"].includes(token)) throw new Error(`unsupported function ${token}`);
        return `fn.${token}`;
      }
      if (!(token in contexts)) throw new Error(`no context ${token} for ${text}`);
      return `ctx[${JSON.stringify(token)}]`;
    }
    if (token === "==") return "===";
    if (token === "!=") return "!==";
    if (["&&", "||", "!", "(", ")", ","].includes(token)) return token;
    throw new Error(`unsupported in ${text}: ${token}`);
  });
  const fn = {
    startsWith: (a: Value, b: Value) => String(a).toLowerCase().startsWith(String(b).toLowerCase()),
    contains: (list: Value, item: Value) => (Array.isArray(list) ? list.includes(item) : String(list).includes(String(item))),
    fromJSON: (value: Value) => JSON.parse(String(value)) as Value,
    always: () => true,
    cancelled: () => false,
    success: () => true,
  };
  return new Function("ctx", "fn", `return (${js.join(" ")});`)(contexts, fn) as Value;
}

interface Run {
  event: "push" | "workflow_dispatch";
  ref: string;
  cacheOnly?: boolean;
  /** The outputs of `config`, apart from the version. */
  config: Record<string, "true" | "false">;
}

/** The steps that run in a run of the workflow, as `job: step`, when every job that runs succeeds (one matrix leg: Linux). */
function runningSteps(workflow: Workflow, run: Run): (Step & { job: string })[] {
  const contexts: Record<string, Value> = {
    "github.event_name": run.event,
    "github.ref": run.ref,
    "inputs.cache_only": run.event === "workflow_dispatch" ? (run.cacheOnly ?? false) : null,
    "matrix.platform": "ubuntu-22.04",
  };
  for (const [name, value] of Object.entries(run.config)) contexts[`needs.config.outputs.${name}`] = value;
  for (const name of Object.keys(workflow.jobs)) contexts[`needs.${name}.result`] = "success";
  const truthy = (value: Value) => Boolean(value) && value !== "";
  return Object.entries(workflow.jobs).flatMap(([job, { if: condition, steps }]) => {
    if (condition !== undefined && !truthy(expression(condition, contexts))) return [];
    return steps.filter((step) => step.if === undefined || truthy(expression(step.if, contexts))).map((step) => ({ job, ...step }));
  });
}

/** The value of a `${{ … }}` expression of the workflow, made only of `vars.*`, strings, `||`, `&&`, `==` and brackets. */
function evaluate(expression: string, vars: Record<string, string>): string {
  const inner = /^\$\{\{(.*)\}\}$/.exec(expression)?.[1];
  if (inner === undefined) throw new Error(`not an expression: ${expression}`);
  const rest = inner.replace(/'[^']*'|vars\.\w+|\|\||&&|==|[()\s]/g, "");
  if (rest) throw new Error(`unsupported in ${expression}: ${rest}`);
  // Unset variables are empty strings, which are falsy, as in GitHub's expressions.
  const js = inner.replace(/vars\.(\w+)/g, (_, name: string) => JSON.stringify(vars[name] ?? "")).replace(/==/g, "===");
  return new Function(`return (${js});`)() as string;
}

// The workflow keeps every release's symbols (#1098), rolls internal-track Play uploads out at once (#378, updates plan
// card 2), builds no simulator app on tags, and fills main's Rust cache for them (#514).
describe("build.yml", () => {
  const source = read(".github/workflows/build.yml");
  const workflow = parse(source) as Workflow;
  const jobs = workflow.jobs;
  const job = (name: string) => jobs[name] as Job;
  const steps = Object.entries(jobs).flatMap(([name, { steps }]) => steps.map((step) => ({ job: name, ...step })));
  const signed = ["build-macos-appstore", "build-ios-appstore"];
  const reference = ["build-desktop", ...signed, "build-android", "release-stable"];

  it("has the reference's jobs, and three more", () => {
    expect(Object.keys(jobs)).toEqual(["config", "build-desktop", ...signed, "build-ios-simulator", "build-android", "upload-play", "release-stable"]);
    expect(Object.keys(jobs)).toEqual(expect.arrayContaining(reference));
    for (const { steps } of Object.values(jobs)) {
      for (const step of steps) expect([step.name, Boolean(step.run) !== Boolean(step.uses)]).toEqual([step.name, true]);
    }
  });

  // Brian, 2026-12-11: a full build for a release or by hand, not on every push to main.
  // #514: and a cache run by hand; not on a push to main, as each release commit changes Cargo.lock (Brian, 2026-12-12).
  it("runs on the decided triggers", () => {
    expect(workflow.on).toEqual({
      push: { tags: ["v*"] },
      workflow_dispatch: { inputs: { cache_only: { description: expect.any(String), type: "boolean", default: false } } },
    });
    expect(source).toContain("# A full build only for a release (a version tag) or by hand: not on every push to main (Brian, 2026-12-11).");
  });

  it("builds macOS for both processors, Linux and Windows", () => {
    expect(job("build-desktop").strategy?.matrix.include.map(({ target }) => target)).toEqual([
      "aarch64-apple-darwin",
      "x86_64-apple-darwin",
      "x86_64-unknown-linux-gnu",
      "x86_64-pc-windows-msvc",
    ]);
  });

  it("builds OpenSSL with Strawberry Perl on Windows, and leaves Perl alone elsewhere", () => {
    // The step's own script, with an `npm` that prints what it was given.
    const step = job("build-desktop").steps.find(({ name }) => name === "Build Tauri app");
    const npm =
      'npm() { echo "$* perl=${OPENSSL_SRC_PERL-unset} strip=${CARGO_PROFILE_RELEASE_STRIP-unset}${CARGO_PROFILE_RELEASE_SPLIT_DEBUGINFO+ split=$CARGO_PROFILE_RELEASE_SPLIT_DEBUGINFO}"; }\n';
    const env = { ...process.env, TARGET: "the-target" } as NodeJS.ProcessEnv;
    delete env.OPENSSL_SRC_PERL;
    delete env.CARGO_PROFILE_RELEASE_STRIP;
    delete env.CARGO_PROFILE_RELEASE_SPLIT_DEBUGINFO;
    const run = (os: string) =>
      execFileSync("bash", ["--noprofile", "--norc", "-eo", "pipefail", "-c", `${npm}${step?.run}`], {
        encoding: "utf8",
        env: { ...env, RUNNER_OS: os },
      }).trim();
    const build = (config = '{"build":{"devUrl":null}}') => `run tauri -- build --target the-target --no-sign --config ${config}`;
    // With symbols (#1098): cargo strips only the macOS app (and makes its .dSYM: the profile's packed split); Linux keeps
    // them in the binary, not a .dwp, and splits them off before the bundler packs it.
    const strip = (os: string) => (os !== "macOS" ? "none" : "unset") + (os === "Linux" ? " split=off" : "");
    const split = '{"build":{"devUrl":null,"beforeBundleCommand":"node scripts/symbols.ts split the-target"}}';
    expect(run("Windows")).toBe(`${build()} -- --no-default-features perl=C:\\Strawberry\\perl\\bin\\perl.exe strip=${strip("Windows")}`);
    expect(run("macOS")).toBe(`${build()} perl=unset strip=unset`);
    expect(run("Linux")).toBe(`${build(split)} perl=unset strip=${strip("Linux")}`);
    expect(read("docs/release/README.md")).toContain("`OPENSSL_SRC_PERL`");
  });

  it("pins every action to a commit", () => {
    const used = steps.flatMap(({ uses }) => uses ?? []);
    expect(used.length).toBeGreaterThan(0);
    for (const action of used) expect(action).toMatch(/^[\w-]+\/[\w-]+@[0-9a-f]{40}$/);
    expect(source).not.toMatch(/delete-older-releases|download-ort|onnx|nightly/i);
  });

  it("runs the signing jobs only for a tag or by hand, and only with their secrets", () => {
    for (const name of signed) {
      expect(job(name).needs).toBe("config");
      expect(job(name).if).toContain("startsWith(github.ref, 'refs/tags/v') || github.event_name == 'workflow_dispatch'");
      expect(job(name).if).toContain(`needs.config.outputs.${name.slice("build-".length)} == 'true'`);
    }
    const withSecrets = new Set(steps.filter((step) => JSON.stringify(step).includes("secrets.")).map((step) => step.job));
    expect([...withSecrets]).toEqual(["config", ...signed, "build-android", "upload-play"]);
    // Android signs only release builds of a tag, and Google Play gets only what a tag published.
    for (const step of job("build-android").steps.filter((step) => JSON.stringify(step).includes("secrets."))) {
      expect(step.if).toContain("startsWith(github.ref, 'refs/tags/v')");
    }
    expect(job("upload-play").if).toContain("startsWith(github.ref, 'refs/tags/v') && needs.config.outputs.play == 'true'");
    expect(source).toContain(`echo "play=$(all "$PUBLISH" "$ANDROID_SIGNING" "$PLAY")"`);
    // The AppImage bundler's own linuxdeploy tools are not uploaded with the app.
    expect(source).toContain("!src-tauri/target/${{ matrix.target }}/release/bundle/**/linuxdeploy*.AppImage");
    // Play knows the app by its Android application id.
    const upload = job("upload-play").steps.find(({ uses }) => uses?.startsWith("r0adkll/upload-google-play@"));
    expect((upload as { with?: Record<string, string> } | undefined)?.with?.packageName).toBe(identifier(join(import.meta.dirname, ".."), "android"));
  });

  it("attaches the APK under one name for every release, so the website can link the latest one", () => {
    const steps = job("release-stable").steps;
    const names = steps.map(({ name }) => name);
    const rename = steps.find(({ name }) => name === "Name the Android APK") as Step & { run: string };
    expect(rename.run).toContain("-name 'app-universal-release.apk'");
    expect(rename.run).toContain("artifacts/android-build/peoples.chat-android-arm64.apk");
    expect(names.indexOf("Name the Android APK")).toBeGreaterThan(names.indexOf("Download Android artifacts"));
    expect(names.indexOf("Name the Android APK")).toBeLessThan(names.indexOf("Create stable release"));
    expect(read("docs/release/README.md")).toContain("`releases/latest/download/peoples.chat-android-arm64.apk`");
  });

  it("rolls internal-track Play uploads out at once, other tracks stay drafts", () => {
    const upload = job("upload-play").steps.find(({ uses }) => uses?.startsWith("r0adkll/upload-google-play@")) as Step & { with: { track: string; status: string } };
    const play = (vars: Record<string, string>) => ({ track: evaluate(upload.with.track, vars), status: evaluate(upload.with.status, vars) });
    expect(play({})).toEqual({ track: "internal", status: "completed" });
    expect(play({ PLAY_TRACK: "internal" })).toEqual({ track: "internal", status: "completed" });
    for (const track of ["alpha", "beta", "production"]) expect(play({ PLAY_TRACK: track })).toEqual({ track, status: "draft" });
    // The variable still decides when it is set: draft to roll out by hand, completed on another track.
    expect(play({ PLAY_RELEASE_STATUS: "draft" })).toEqual({ track: "internal", status: "draft" });
    expect(play({ PLAY_TRACK: "beta", PLAY_RELEASE_STATUS: "completed" })).toEqual({ track: "beta", status: "completed" });
    // The documentation says the same.
    const docs = read("docs/release/README.md");
    expect(docs).toContain("| `PLAY_RELEASE_STATUS` | `upload-play` | `completed` when unset on the `internal` track");
  });

  it("publishes only when PUBLISH_RELEASES is true", () => {
    expect(source.match(/vars\.PUBLISH_RELEASES/g)).toHaveLength(1);
    expect(source).toContain("vars.PUBLISH_RELEASES == 'true'");
    for (const name of ["release-stable"]) {
      expect(job(name).if).toContain("needs.config.outputs.publish == 'true'");
      expect(job(name).permissions).toEqual({ contents: "write" });
    }
    const store = steps.filter(({ run }) => /altool|testflight-notes/.test(run ?? ""));
    expect(store.map((step) => step.job)).toEqual([...signed.slice(0, 1), ...signed.slice(0, 1), ...signed.slice(1), ...signed.slice(1)]);
    for (const step of store) expect(step.if).toContain("needs.config.outputs.upload == 'true'");
    expect(workflow.permissions).toEqual({ contents: "read" });
    expect(steps.filter(({ run }) => /gh release/.test(run ?? "")).map((step) => step.job)).toEqual(["release-stable"]);
  });

  it("keeps secrets out of commands, logs and the runner's home", () => {
    for (const step of steps) {
      expect(step.run ?? "").not.toMatch(/\$\{\{[^}]*(secrets|github\.(ref|head)|inputs|vars)\b/);
      expect(step.run ?? "").not.toMatch(/(^|[\s"'])\/tmp\/|set -x|~\/private_keys/);
    }
    // Every decoded secret goes to the runner's temp folder, and none is printed.
    const decodes = steps.flatMap(({ run }) => (run ?? "").split("\n").filter((line) => line.includes("base64 --decode")));
    expect(decodes).toHaveLength(8);
    for (const line of decodes) expect(line).toMatch(/> "\$RUNNER_TEMP\//);
    const secretNames = [...new Set([...source.matchAll(/secrets\.(\w+)/g)].map((match) => match[1]))];
    for (const name of secretNames) {
      for (const { run } of steps) {
        for (const line of (run ?? "").split("\n").filter((line) => /\b(echo|printf|cat)\b/.test(line))) {
          if (new RegExp(`\\$\\{?${name}\\b`).test(line)) expect(line).toContain("| base64 --decode");
        }
      }
    }
    expect(job("build-android").steps.find(({ name }) => name === "Remove Android upload key")?.if).toContain("always()");
    for (const name of signed) {
      const cleanup = job(name).steps.at(-1);
      expect(cleanup?.if).toBe("always()");
      expect(cleanup?.run).toContain("security delete-keychain");
    }
  });

  it("is documented: every job, secret, variable and action", () => {
    const readme = read("docs/release/README.md");
    const names = [...source.matchAll(/\b(?:secrets|vars)\.(\w+)/g)].map((match) => match[1] as string);
    const actions = steps.flatMap(({ uses }) => uses?.split("@")[0] ?? []);
    for (const name of new Set([...Object.keys(jobs), ...names, ...actions])) expect(readme).toContain(`\`${name}\``);
  });

  it("calls only scripts that exist", () => {
    const called = steps.flatMap(({ run }) => [...(run ?? "").matchAll(/scripts\/[\w-]+\.(?:sh|ts)/g)].map(([path]) => path));
    expect(called).toEqual(expect.arrayContaining(["scripts/install-node.sh", "scripts/setup.sh", "scripts/ios-signing.ts"]));
    for (const path of new Set(called)) expect(read(path)).toContain("SPDX-License-Identifier: AGPL-3.0-only");
    const scripts = JSON.parse(read("package.json")).scripts;
    for (const { run } of steps) {
      for (const [, name] of (run ?? "").matchAll(/npm run ([\w:]+)/g)) expect(scripts).toHaveProperty([name as string]);
    }
  });

  it("has shell that bash can parse", () => {
    for (const { job, name, run } of steps) {
      if (!run) continue;
      const result = spawnSync("bash", ["-n"], { input: run.replace(/\$\{\{.*?\}\}/g, "x"), encoding: "utf8" });
      expect([job, name, result.stderr]).toEqual([job, name, ""]);
    }
    for (const path of ["scripts/setup.sh", "scripts/install-node.sh"]) {
      expect(spawnSync("bash", ["-n", path], { encoding: "utf8" }).stderr).toBe("");
    }
  });

  it("keeps every release build's symbols as an artifact named with the version (#1098)", () => {
    const uploads = steps.filter(({ name }) => name === "Upload symbols") as (Step & { job: string; with?: Record<string, string> })[];
    const artifact = (build: string) => `symbols-\${{ needs.config.outputs.version }}-${build}`;
    expect(uploads.map(({ job, with: options }) => [job, options?.name, options?.path])).toEqual([
      ["build-desktop", artifact("${{ matrix.target }}"), "src-tauri/target/${{ matrix.target }}/release/${{ matrix.symbols }}"],
      ["build-macos-appstore", artifact("macos-appstore"), "src-tauri/target/aarch64-apple-darwin/release/peoples-chat.dSYM"],
      ["build-ios-appstore", artifact("aarch64-apple-ios"), "src-tauri/gen/apple/build/*.xcarchive/dSYMs"],
      ["build-android", artifact("aarch64-linux-android"), "src-tauri/target/aarch64-linux-android/release/libpeoples_chat_lib.so"],
    ]);
    for (const { with: options } of uploads) {
      expect(options?.["if-no-files-found"]).toBe("error");
      expect(options?.["retention-days"]).toBe(90);
    }
    // Android keeps them for a release build: a tag's (and not a cache run's).
    const tagOnly = "startsWith(github.ref, 'refs/tags/v') && needs.config.outputs.cache != 'true'";
    expect(uploads.at(-1)?.if).toBe(tagOnly);
    // What each desktop build keeps: rustc's .dSYM, the Linux split's .debug, MSVC's .pdb.
    const matrix = job("build-desktop").strategy?.matrix.include as { target: string; symbols: string }[];
    expect(matrix.map(({ target, symbols }) => [target, symbols])).toEqual([
      ["aarch64-apple-darwin", "peoples-chat.dSYM"],
      ["x86_64-apple-darwin", "peoples-chat.dSYM"],
      ["x86_64-unknown-linux-gnu", "peoples-chat.debug"],
      ["x86_64-pc-windows-msvc", "*.pdb"],
    ]);
    // The version comes from the version script, and the symbolicate script asks for the same names.
    expect(job("config").steps.find(({ name }) => name === "Look for secrets and variables")?.run).toContain('echo "version=$(node scripts/version.ts)"');
    expect((jobs.config as Job & { outputs: Record<string, string> }).outputs.version).toBe("${{ steps.config.outputs.version }}");
    expect(artifactNames("macos", "arm64", "1.2.3")).toEqual(["symbols-1.2.3-aarch64-apple-darwin", "symbols-1.2.3-macos-appstore"]);
    expect(artifactNames("macos", "x86_64", "1.2.3")).toEqual(["symbols-1.2.3-x86_64-apple-darwin"]);
    expect(artifactNames("ios", "arm64", "1.2.3")).toEqual(["symbols-1.2.3-aarch64-apple-ios"]);
    expect(artifactNames("android", "arm64", "1.2.3")).toEqual(["symbols-1.2.3-aarch64-linux-android"]);
    // App Store Connect gets the iOS symbols in the IPA; Google Play gets Android's in the App Bundle.
    expect(job("build-ios-appstore").steps.find(({ name }) => name === "Find the IPA")?.run).toContain(`grep -q 'Symbols/.*\\.symbols$'`);
    const check = job("build-android").steps.find(({ name }) => name === "Check the symbols");
    expect(check?.run).toContain(BUNDLE_SYMBOLS);
    expect(check?.if).toBe(tagOnly);
    // The upload comes after the build it keeps the symbols of.
    const names = job("build-android").steps.map(({ name }) => name);
    expect(names.indexOf("Upload symbols")).toBeGreaterThan(names.indexOf("Build Android app (APK and App Bundle)"));
    // The stable release carries them as symbols-<version>-<build>.zip, kept as long as the release (Brian, 2026-12-08).
    const release = job("release-stable").steps;
    const download = release.find(({ name }) => name === "Download symbols artifacts") as Step & { with?: Record<string, unknown> };
    expect(download?.with).toEqual({ path: "artifacts-symbols", pattern: "symbols-*", "merge-multiple": false });
    const create = release.find(({ name }) => name === "Create stable release")?.run ?? "";
    expect(create).toContain('(cd artifacts-symbols && zip -qr "$RUNNER_TEMP/$name.zip" "$name")');
    expect(create.indexOf('files+=("$RUNNER_TEMP/$name.zip")')).toBeLessThan(create.indexOf("gh release upload"));
  });
});

describe("build.yml's Rust cache runs (#514)", () => {
  const workflow = parse(read(".github/workflows/build.yml")) as Workflow;
  const compiling = ["build-desktop", "build-macos-appstore", "build-ios-appstore", "build-android"];
  const outputs = (value: "true" | "false", cache: "true" | "false") =>
    ({ cache, publish: value, upload: value, "macos-appstore": value, "ios-appstore": value, "android-signing": value, play: value }) as const;
  const tag = (value: "true" | "false"): Run => ({ event: "push", ref: "refs/tags/v1.2.3", config: outputs(value, "false") });
  const dispatch = (value: "true" | "false"): Run => ({ event: "workflow_dispatch", ref: "refs/heads/main", cacheOnly: false, config: outputs(value, "false") });
  // A cache run with every secret there and publishing on, as if `config` did not turn them off: the steps must refuse
  // on their own. Also by hand on a tag, where the tag's own conditions hold.
  const cacheRuns: [string, Run][] = [
    ["a push to main", { event: "push", ref: "refs/heads/main", config: outputs("true", "true") }],
    ["cache_only by hand", { event: "workflow_dispatch", ref: "refs/heads/main", cacheOnly: true, config: outputs("true", "true") }],
    ["cache_only by hand on a tag", { event: "workflow_dispatch", ref: "refs/tags/v1.2.3", cacheOnly: true, config: outputs("true", "true") }],
  ];
  // What a step is, apart from when it runs; rust-cache's `save-if` is checked on its own below.
  const what = ({ if: _, ...step }: Step & { job: string; with?: Record<string, unknown> }) => {
    if (!step.with || !("save-if" in step.with)) return step;
    const { "save-if": __, ...options } = step.with;
    return { ...step, with: options };
  };
  const key = (step: Step & { job: string }) => `${step.job}: ${step.name}`;
  /** The jobs a run runs, and the steps of those jobs it leaves out. */
  const shape = (run: Run) => {
    const steps = runningSteps(workflow, run);
    const jobs = [...new Set(steps.map(({ job }) => job))];
    const ran = new Set(steps.map(key));
    const skipped = jobs.flatMap((job) => (workflow.jobs[job] as Job).steps.map((step) => key({ job, ...step }))).filter((name) => !ran.has(name));
    return { jobs, skipped };
  };
  const androidTagOnly = [
    "build-android: Decode Android upload key",
    "build-android: Build Android app (APK and App Bundle)",
    "build-android: Remove Android upload key",
    "build-android: Check the symbols",
    "build-android: Upload symbols",
  ];

  it("runs a tag's release in full, without the simulator app or the cache run's builds", () => {
    expect(shape(tag("true"))).toEqual({
      jobs: ["config", ...compiling, "upload-play", "release-stable"],
      skipped: [
        "build-ios-appstore: Build iOS app for the Rust cache (unsigned)",
        "build-android: Build Android debug APK",
        "build-android: Build Android app for the Rust cache (unsigned)",
      ],
    });
    // Without secrets or publishing: the unsigned builds, and an unsigned Android release build.
    expect(shape(tag("false"))).toEqual({
      jobs: ["config", "build-desktop", "build-android"],
      skipped: [
        "build-android: Build Android debug APK",
        "build-android: Build Android app for the Rust cache (unsigned)",
        "build-android: Decode Android upload key",
      ],
    });
    expect(workflow.jobs["release-stable"]?.needs).toEqual(["config", "build-desktop", "build-macos-appstore", "build-ios-appstore", "build-android"]);
  });

  it("runs a plain run by hand with the simulator app, and none of a tag's own steps", () => {
    expect(shape(dispatch("true"))).toEqual({
      jobs: ["config", "build-desktop", "build-macos-appstore", "build-ios-appstore", "build-ios-simulator", "build-android"],
      skipped: [
        "config: Check that a release tag is the version",
        "build-ios-appstore: Build iOS app for the Rust cache (unsigned)",
        "build-ios-appstore: Set TestFlight release notes",
        "build-android: Build Android app for the Rust cache (unsigned)",
        ...androidTagOnly,
      ],
    });
    expect(shape(dispatch("false"))).toEqual({
      jobs: ["config", "build-desktop", "build-ios-simulator", "build-android"],
      skipped: ["config: Check that a release tag is the version", "build-android: Build Android app for the Rust cache (unsigned)", ...androidTagOnly],
    });
  });

  it.each(cacheRuns)("on %s compiles every release job's Rust, and signs, uploads and publishes nothing", (_, run) => {
    const steps = runningSteps(workflow, run);
    const jobs = [...new Set(steps.map(({ job }) => job))];
    expect(jobs).toEqual(["config", ...compiling]);
    const unsafe = steps.filter(
      (step) =>
        /^(actions\/upload-artifact|actions\/download-artifact|r0adkll\/upload-google-play)@/.test(step.uses ?? "") ||
        (step.job !== "config" && JSON.stringify(step).includes("secrets.")) ||
        /altool|codesign|productbuild|security (import|create-keychain)|gh release|testflight-notes|base64 --decode|ios-signing|--export-method/.test(step.run ?? ""),
    );
    expect(unsafe.map(key)).toEqual([]);
    // Each compiling job restores and saves its cache as a tag's run of it does: same job, same inputs, so the same keys.
    const release = runningSteps(workflow, tag("true"));
    const cache = (list: typeof steps, job: string) => what(list.find((step) => step.job === job && step.uses?.startsWith("swatinem/rust-cache@")) as Step & { job: string });
    for (const job of compiling) expect([job, cache(steps, job)]).toEqual([job, cache(release, job)]);
    // It runs nothing a tag's run does not, apart from the unsigned builds of the two jobs whose release build signs.
    const releaseSteps = new Set(release.map(key));
    expect(steps.map(key).filter((name) => !releaseSteps.has(name))).toEqual([
      "build-ios-appstore: Build iOS app for the Rust cache (unsigned)",
      "build-android: Build Android app for the Rust cache (unsigned)",
    ]);
  });

  it("builds what a tag builds: the same targets, profile and configuration", () => {
    const step = (job: string, name: string) => workflow.jobs[job]?.steps.find((step) => step.name === name);
    const ios = step("build-ios-appstore", "Build iOS app for the Rust cache (unsigned)");
    expect(ios?.run).toBe(`npm run tauri -- ios build --ci --no-sign --archive-only --config '{"build":{"devUrl":null}}'`);
    expect(ios?.env).toBeUndefined();
    expect(step("build-ios-appstore", "Build iOS app for App Store")?.run).toBe(
      `npm run tauri -- ios build --ci --export-method app-store-connect --config '{"build":{"devUrl":null}}'`,
    );
    const android = step("build-android", "Build Android app for the Rust cache (unsigned)");
    expect(android?.run).toBe(step("build-android", "Build Android app (APK and App Bundle)")?.run);
    expect(android?.env).toBeUndefined();
    // Desktop and the Mac App Store build compile unsigned already: a cache run runs the same step as a tag.
    for (const [job, name] of [["build-desktop", "Build Tauri app"], ["build-macos-appstore", "Build Tauri app (Apple Silicon)"]] as const) {
      expect([job, step(job, name)?.if, JSON.stringify(step(job, name)).includes("secrets.")]).toEqual([job, undefined, false]);
    }
  });

  it("saves only the Apple jobs' Rust caches, on main, not on a tag, whose caches nothing else could restore", () => {
    const caches = Object.entries(workflow.jobs).flatMap(([job, { steps }]) =>
      steps.filter(({ uses }) => uses?.startsWith("swatinem/rust-cache@")).map((step) => [job, (step as Step & { with: Record<string, string> }).with["save-if"]]),
    );
    const saveIf = "${{ !startsWith(github.ref, 'refs/tags/') }}";
    const desktop = "${{ !startsWith(github.ref, 'refs/tags/') && startsWith(matrix.platform, 'macos') }}";
    expect(caches).toEqual([
      ["build-desktop", desktop],
      ["build-macos-appstore", saveIf],
      ["build-ios-appstore", saveIf],
      ["build-ios-simulator", undefined],
      ["build-android", false],
    ]);
    const save = (ref: string) => expression(saveIf, { "github.ref": ref });
    expect([save("refs/tags/v1.2.3"), save("refs/heads/main")]).toEqual([false, true]);
    // The 10 GB GitHub keeps per repository hold one set of the Apple caches; Linux, Windows and Android never save.
    const leg = (ref: string, platform: string) => expression(desktop, { "github.ref": ref, "matrix.platform": platform });
    expect(["macos-latest", "ubuntu-22.04", "windows-latest"].map((platform) => leg("refs/heads/main", platform))).toEqual([true, false, false]);
    expect(leg("refs/tags/v1.2.3", "macos-latest")).toBe(false);
  });

  it("knows a cache run in config, and then lets nothing be signed, uploaded or published", () => {
    const step = workflow.jobs.config?.steps.find(({ name }) => name === "Look for secrets and variables") as Step & { env: Record<string, string> };
    const cache = (event: string, ref: string, cacheOnly: boolean | null) =>
      expression(step.env.CACHE as string, { "github.event_name": event, "github.ref": ref, "inputs.cache_only": cacheOnly });
    expect(cache("push", "refs/heads/main", null)).toBe(true);
    expect(cache("push", "refs/tags/v1.2.3", null)).toBe(false);
    expect(cache("workflow_dispatch", "refs/heads/main", true)).toBe(true);
    expect(cache("workflow_dispatch", "refs/heads/main", false)).toBe(false);
    expect(cache("workflow_dispatch", "refs/tags/v1.2.3", false)).toBe(false);
    // The step's own script, with every secret there (or none) and publishing on (or off).
    const run = (cacheRun: boolean, value = "true") => {
      const dir = mkdtempSync(join(tmpdir(), "peoples-chat-config-"));
      try {
        const output = join(dir, "output");
        const names = ["PUBLISH", "STORE_API", "SIGNING", "MACOS", "MACOS_ENTITLEMENTS", "IOS", "ANDROID_SIGNING", "PLAY"];
        const secrets = Object.fromEntries(names.map((name) => [name, value]));
        execFileSync("bash", ["--noprofile", "--norc", "-eo", "pipefail", "-c", step.run as string], {
          env: { ...process.env, ...secrets, CACHE: String(cacheRun), GITHUB_OUTPUT: output },
          stdio: "ignore",
        });
        return Object.fromEntries(read(output).trim().split("\n").map((line) => line.split("=")).filter(([name]) => name !== "version"));
      } finally {
        rmSync(dir, { recursive: true });
      }
    };
    const all = (value: string) => ({ publish: value, upload: value, "macos-appstore": value, "ios-appstore": value, "android-signing": value, play: value });
    expect(run(true)).toEqual({ cache: "true", ...all("false") });
    expect(run(true, "false")).toEqual({ cache: "true", ...all("false") });
    expect(run(false)).toEqual({ cache: "false", ...all("true") });
    // Any other run gets what its secrets and variables allow.
    expect(run(false, "false")).toEqual({ cache: "false", ...all("false") });
    expect((workflow.jobs.config as Job & { outputs: Record<string, string> }).outputs.cache).toBe("${{ steps.config.outputs.cache }}");
  });

  it("builds the simulator app only by hand", () => {
    expect(workflow.jobs["build-ios-simulator"]?.if).toBe("github.event_name == 'workflow_dispatch' && needs.config.outputs.cache != 'true'");
  });

  it("is documented as installed: no patches wait for the foreman", () => {
    const readme = read("docs/release/README.md");
    expect(readme).not.toMatch(/\.patch\b|not installed yet/i);
    expect(existsSync("docs/release/play-completed.patch") || existsSync("docs/release/release-cache.patch")).toBe(false);
    expect(readme).toContain("## The Rust cache");
    expect(readme).toContain("`cache_only`");
  });
});

it("the release skill asks before it commits, pushes or tags, and uses the version script", () => {
  const skill = read(".claude/skills/release/SKILL.md");
  expect(skill).toMatch(/^---\nname: release\n/);
  for (const text of ["npm run version", "CHANGELOG.md", "RELEASE_NOTES.txt", "origin/main"]) expect(skill).toContain(text);
  // A question stands between the preparation and each push.
  const order = ["git switch -c release/", "`npm run version -- X.Y.Z`", "**Ask: push the branch?**", "git push -u origin release/", "**Ask: tag and push the tag?**", "git tag vX.Y.Z <commit>", "git push origin v"];
  const places = order.map((text) => skill.indexOf(text));
  expect(places).not.toContain(-1);
  expect(places).toEqual([...places].sort((a, b) => a - b));
});

describe("iOS signing", () => {
  const yml = `name: peoples-chat
targets:
  peoples-chat_iOS:
    type: application
    sources:
      - path: peoples-chat_iOS
    settings:
      base:
        ENABLE_BITCODE: false
      groups: [app]
`;
  it("sets manual signing in the app's target", () => {
    expect(signProject(yml, "TEAM123456", 'Store: "x"')).toBe(
      yml.replace(
        "      base:\n",
        `      base:
        CODE_SIGN_STYLE: "Manual"
        CODE_SIGN_IDENTITY: "Apple Distribution"
        DEVELOPMENT_TEAM: "TEAM123456"
        PROVISIONING_PROFILE_SPECIFIER: "Store: \\"x\\""
`,
      ),
    );
    expect(() => signProject("targets:\n", "T", "P")).toThrow("no settings of peoples-chat_iOS");
  });

  it("writes the export options", () => {
    const plist = exportOptions("dk.alexandra.peoples.chat", "TEAM123456", "A & B");
    expect(plist).toContain("<key>dk.alexandra.peoples.chat</key>\n        <string>A &amp; B</string>");
    expect(plist).toContain("<string>app-store-connect</string>");
  });
});

describe("TestFlight notes", () => {
  it("signs the token with ES256", () => {
    const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
    const pem = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
    const [head, body, signature] = token(pem, "KEY", "ISSUER", 1000).split(".") as [string, string, string];
    expect(JSON.parse(Buffer.from(head, "base64url").toString())).toEqual({ alg: "ES256", kid: "KEY", typ: "JWT" });
    expect(JSON.parse(Buffer.from(body, "base64url").toString())).toMatchObject({ iss: "ISSUER", exp: 2200 });
    const key = { key: createPublicKey(publicKey.export({ type: "spki", format: "pem" })), dsaEncoding: "ieee-p1363" as const };
    expect(verify("sha256", Buffer.from(`${head}.${body}`), key, Buffer.from(signature, "base64url"))).toBe(true);
  });

  function server(builds: object[][], texts: object[]) {
    const calls: { method: string; url: URL; body?: string }[] = [];
    const fetch = async (address: string, init?: RequestInit) => {
      const url = new URL(address);
      calls.push({ method: init?.method ?? "GET", url, body: init?.body as string | undefined });
      const path = url.pathname.replace("/v1", "");
      const data = path === "/apps" ? [{ id: "app" }] : path === "/builds" ? (builds.shift() ?? []) : texts;
      return new Response(JSON.stringify({ data }));
    };
    let waits = 0;
    const options = { identifier: "dk.alexandra.peoples.chat", version: "1.2.3", notes: "New", bearer: "b", fetch, wait: async () => void waits++ };
    return { calls, options, waits: () => waits };
  }

  it("waits for this version's build and changes its text", async () => {
    const { calls, options, waits } = server([[], [{ id: "build" }]], [{ id: "text", attributes: { locale: "en-US" } }]);
    expect(await setNotes(options)).toBe(true);
    expect(waits()).toBe(1);
    expect(calls[1]?.url.searchParams.get("filter[preReleaseVersion.version]")).toBe("1.2.3");
    const last = calls.at(-1);
    expect([last?.method, last?.url.pathname]).toEqual(["PATCH", "/v1/betaBuildLocalizations/text"]);
    expect(JSON.parse(last?.body ?? "").data.attributes.whatsNew).toBe("New");
  });

  it("adds a text when there is none, and gives up when the build never appears", async () => {
    const first = server([[{ id: "build" }]], []);
    expect(await setNotes(first.options)).toBe(true);
    expect(first.calls.at(-1)?.method).toBe("POST");
    const never = server([], []);
    expect(await setNotes(never.options)).toBe(false);
    expect(never.waits()).toBe(29);
  });
});

// The updater of the direct downloads (docs/updates.md, docs/updates-plan.md 4.1 and card 3, #379).
describe("the updater", () => {
  const cargo = read("src-tauri/Cargo.toml");
  const conf = JSON.parse(read("src-tauri/tauri.updater.conf.json")) as {
    plugins: { updater: Record<string, unknown> & { pubkey: string; endpoints: string[] } };
  };
  const placeholder = conf.plugins.updater.pubkey.includes("PLACEHOLDER-UPDATER-PUBLIC-KEY");
  const workflow = parse(read(".github/workflows/build.yml")) as Workflow;
  const asksForUpdater = (job: Job) => /features[^"\n]*\bupdater\b|tauri\.updater\.conf\.json/.test(JSON.stringify(job.steps));

  it("is a feature that is off by default, with the plugin on computers only", () => {
    expect(cargo).toMatch(/^updater = \["dep:tauri-plugin-updater"\]$/m);
    expect(cargo).toMatch(/^default = \["calls-media"\]$/m);
    const desktop = cargo.slice(cargo.indexOf(`[target.'cfg(not(any(target_os = "android", target_os = "ios")))'.dependencies]`));
    const section = desktop.slice(0, desktop.indexOf("\n[", 1));
    expect(section).toMatch(/^tauri-plugin-updater = \{ version = "2", optional = true \}$/m);
    expect(cargo.match(/^tauri-plugin-updater = /gm)).toHaveLength(1);
  });

  // Without `cargo tree`: on a cold runner it fetched every crate of every target and took 76 s (#538). The manifest as
  // cargo reads it (`cargo metadata --no-deps --offline`), Cargo.lock, and rustc's own cfg of each target prove the same.
  // Each call takes well under a second once the toolchain is there. But the first `cargo` or `rustc` call goes through
  // rustup, which on CI's frontend runner (no `rustup show`, no Rust cache) first downloads and installs the toolchain
  // pinned in rust-toolchain.toml; `--offline` does not stop that. Another test file may be installing it at the same
  // moment, holding rustup's lock. So each call gets 240 s, and the test 300 s: one install plus eight fast calls.
  it("is linked only with the feature, and never into a phone's build", { timeout: 300_000 }, () => {
    const run = (command: string, args: string[]) => execFileSync(command, args, { encoding: "utf8", timeout: 240_000 });
    const metadata = JSON.parse(
      run("cargo", ["metadata", "--no-deps", "--offline", "--format-version", "1", "--manifest-path", "src-tauri/Cargo.toml"]),
    ) as {
      packages: {
        name: string;
        features: Record<string, string[]>;
        dependencies: { name: string; kind: string | null; optional: boolean; target: string | null }[];
      }[];
    };
    // The workspace's other members are the core library's crates (docs/core-split/README.md): the app is the one that
    // may link the plugin, and Cargo.lock below shows that no other package does.
    const app = metadata.packages.find((p) => p.name === "peoples-chat") ?? { name: "", features: {}, dependencies: [] };
    expect(app.name).toBe("peoples-chat");
    const plugin = "tauri-plugin-updater";

    // Nothing else in the build depends on the plugin: the app is the only package in Cargo.lock that lists it.
    const dependents = read("src-tauri/Cargo.lock")
      .split("\n[[package]]\n")
      .filter((block) => new RegExp(`^ "${plugin}[ "]`, "m").test(block))
      .map((block) => /^name = "([^"]+)"$/m.exec(block)?.[1]);
    expect(dependents).toEqual([app.name]);

    // The app has it once, as an optional normal dependency that only the feature `updater` turns on, and the default
    // features do not reach that feature.
    const entries = app.dependencies.filter((d) => d.name === plugin);
    expect(entries.map(({ kind, optional }) => ({ kind, optional }))).toEqual([{ kind: null, optional: true }]);
    const enables = (value: string) =>
      value === `dep:${plugin}` || value === plugin || value.startsWith(`${plugin}/`) || value.startsWith(`${plugin}?/`);
    expect(Object.entries(app.features).flatMap(([name, values]) => (values.some(enables) ? [name] : []))).toEqual(["updater"]);
    const byDefault = new Set<string>();
    const turnOn = (name: string) => {
      if (byDefault.has(name)) return;
      byDefault.add(name);
      for (const value of app.features[name] ?? []) if (value in app.features) turnOn(value);
    };
    turnOn("default");
    expect(byDefault).not.toContain("updater");

    // Its platform condition, evaluated against the cfg rustc reports for each target.
    const condition = entries[0]?.target ?? "";
    expect(condition).toBe('cfg(not(any(target_os = "android", target_os = "ios")))');
    const holds = (target: string) => {
      const cfg = run("rustc", ["--print", "cfg", "--target", target]).split("\n").filter(Boolean);
      const tokens = condition.match(/[A-Za-z_][A-Za-z0-9_]*|"[^"]*"|[()=,]/g) ?? [];
      let at = 0;
      const next = () => tokens[at++] ?? "";
      const parse = (): boolean => {
        const word = next();
        if (["cfg", "all", "any", "not"].includes(word) && tokens[at] === "(") {
          next();
          const parts: boolean[] = [];
          while (at < tokens.length && tokens[at] !== ")") {
            parts.push(parse());
            if (tokens[at] === ",") next();
          }
          next();
          if (word === "all") return parts.every(Boolean);
          if (word === "any") return parts.some(Boolean);
          if (word === "not") return !parts[0];
          return parts[0] ?? false;
        }
        if (tokens[at] === "=") {
          next();
          return cfg.includes(`${word}=${next()}`);
        }
        return cfg.includes(word);
      };
      return parse();
    };
    for (const phone of ["aarch64-apple-ios", "aarch64-apple-ios-sim", "aarch64-linux-android", "x86_64-linux-android"]) {
      expect([phone, holds(phone)]).toEqual([phone, false]);
    }
    for (const computer of ["aarch64-apple-darwin", "x86_64-pc-windows-msvc", "x86_64-unknown-linux-gnu"]) {
      expect([computer, holds(computer)]).toEqual([computer, true]);
    }
  });

  it("is never built into the Mac App Store's, the phones' or the simulator's builds", () => {
    for (const name of ["build-macos-appstore", "build-ios-appstore", "build-ios-simulator", "build-android"]) {
      expect([name, asksForUpdater(workflow.jobs[name] as Job)]).toEqual([name, false]);
    }
  });

  it("stays out of every release build while its public key is the placeholder (#511)", () => {
    expect(placeholder).toBe(true);
    for (const [name, job] of Object.entries(workflow.jobs)) expect([name, asksForUpdater(job)]).toEqual([name, false]);
    // And a release build with it does not compile (build.rs, src-tauri/src/updates/key.rs).
    expect(read("src-tauri/build.rs")).toContain('env::var("PROFILE").as_deref() != Ok("release")');
  });

  it("asks GitHub's latest release for a manifest whose signatures carry their version", () => {
    const { updater } = conf.plugins;
    expect(updater.endpoints).toEqual(["https://github.com/peoples-chat/client/releases/latest/download/latest.json"]);
    expect(updater.requireSignedVersion).toBe(true);
    expect(Object.keys(updater).sort()).toEqual(["endpoints", "pubkey", "requireSignedVersion", "windows"]);
    expect(updater.windows).toEqual({ installMode: "passive" });
  });

  it("has its configuration in its own file, and the page cannot reach the plugin", () => {
    const base = JSON.parse(read("src-tauri/tauri.conf.json")) as { plugins: object; bundle: object };
    expect(base.plugins).not.toHaveProperty("updater");
    expect(base.bundle).not.toHaveProperty("createUpdaterArtifacts");
    expect(read("src-tauri/capabilities/main.json")).not.toContain("updater");
  });
});
