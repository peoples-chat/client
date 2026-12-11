// @vitest-environment node
// SPDX-License-Identifier: AGPL-3.0-only
// The version script, the release workflow (.github/workflows/build.yml) and its helper scripts.
import { execFileSync, spawnSync } from "node:child_process";
import { createPublicKey, generateKeyPairSync, verify } from "node:crypto";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { parse } from "yaml";
import { BUNDLE_SYMBOLS } from "../scripts/build";
import { exportOptions, signProject } from "../scripts/ios-signing";
import { artifactNames } from "../scripts/symbolicate";
import { identifier } from "../scripts/tauri-config";
import { setNotes, token } from "../scripts/testflight-notes";
import { checkTag, isVersion, main, readVersion, readVersions, writeVersion } from "../scripts/version";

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

/** build.yml with a patch of docs/release/ applied: a proposal for the foreman to install. */
function patchedWorkflow(patch: string): string {
  const root = mkdtempSync(join(tmpdir(), "peoples-chat-workflow-"));
  try {
    mkdirSync(join(root, ".github/workflows"), { recursive: true });
    cpSync(".github/workflows/build.yml", join(root, ".github/workflows/build.yml"));
    execFileSync("git", ["apply", join(process.cwd(), "docs/release", patch)], { cwd: root });
    return read(join(root, ".github/workflows/build.yml"));
  } finally {
    rmSync(root, { recursive: true });
  }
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

// The installed workflow keeps every release's symbols (#1098, applied by the foreman on 2026-12-08).
// play-completed.patch rolls internal-track Play uploads out at once (#378, updates plan card 2): not installed yet.
const proposals = [
  ["build.yml", read(".github/workflows/build.yml"), true, false],
  ["build.yml with play-completed.patch", patchedWorkflow("play-completed.patch"), true, true],
] as const;

describe.each(proposals)("%s", (_, source, withSymbols, playCompleted) => {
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
  it("runs on the decided triggers", () => {
    expect(workflow.on).toEqual({
      push: { tags: ["v*"] },
      workflow_dispatch: null,
    });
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
    const strip = (os: string) => (withSymbols && os !== "macOS" ? "none" : "unset") + (withSymbols && os === "Linux" ? " split=off" : "");
    const split = '{"build":{"devUrl":null,"beforeBundleCommand":"node scripts/symbols.ts split the-target"}}';
    expect(run("Windows")).toBe(`${build()} -- --no-default-features perl=C:\\Strawberry\\perl\\bin\\perl.exe strip=${strip("Windows")}`);
    expect(run("macOS")).toBe(`${build()} perl=unset strip=unset`);
    expect(run("Linux")).toBe(`${build(withSymbols ? split : undefined)} perl=unset strip=${strip("Linux")}`);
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

  it(playCompleted ? "rolls internal-track Play uploads out at once, other tracks stay drafts" : "leaves Play uploads as drafts", () => {
    const upload = job("upload-play").steps.find(({ uses }) => uses?.startsWith("r0adkll/upload-google-play@")) as Step & { with: { track: string; status: string } };
    const play = (vars: Record<string, string>) => ({ track: evaluate(upload.with.track, vars), status: evaluate(upload.with.status, vars) });
    const internal = playCompleted ? "completed" : "draft";
    expect(play({})).toEqual({ track: "internal", status: internal });
    expect(play({ PLAY_TRACK: "internal" })).toEqual({ track: "internal", status: internal });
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

  it.runIf(withSymbols)("keeps every release build's symbols as an artifact named with the version (#1098)", () => {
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
    // Android keeps them for a release build: a tag's.
    expect(uploads.at(-1)?.if).toBe("startsWith(github.ref, 'refs/tags/v')");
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
    expect(check?.if).toBe("startsWith(github.ref, 'refs/tags/v')");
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
