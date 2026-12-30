// @vitest-environment node
// SPDX-License-Identifier: AGPL-3.0-only
// The package check: what it accepts, what it refuses, and the smoke open of a stand-in app.
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  BRIDGE_MARKER,
  bridgeProblems,
  checkPackage,
  excluded,
  HOST_MARKER,
  hostProblems,
  isolated,
  kindOf,
  launchCommand,
  layout,
  linuxProblems,
  programOf,
  reportProblems,
  smoke,
  treeProblems,
  unpackCommand,
} from "./package";

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "peoples-chat-test-"));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

function put(path: string, text = "") {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), text);
}

// Stand-ins for the app and for an AppImage are Node scripts, so this runs where nothing is built. Windows cannot start
// one by itself, and a Linux machine without a display would start the app under xvfb-run.
const canRun = process.platform !== "win32" && launchCommand("/app", process.platform, process.env).length === 1;

const good = { ok: true, os: "x", arch: "y", version: "0.1.0", failures: [] };
const script = (body: string) => `#!${process.execPath}\nconst fs = require("node:fs");\n${body}\n`;
const reports = (report: object) =>
  `const dir = process.env.PEOPLES_CHAT_SMOKE; fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(dir + "/report.json", ${JSON.stringify(JSON.stringify(report))});`;

function program(path: string, body: string) {
  put(path, script(body));
  chmodSync(join(root, path), 0o755);
  return join(root, path);
}

const entry = [
  "[Desktop Entry]",
  "Type=Application",
  "Name=peoples.chat",
  "Exec=peoples-chat",
  "Icon=peoples-chat",
  "Terminal=false",
  "Categories=Network;InstantMessaging;Chat;",
  "",
].join("\n");
const metadata = readFileSync("packaging/linux/dk.alexandra.peoples.chat.metainfo.xml", "utf8");

describe("packages", () => {
  it.each([
    ["peoples.chat_0.1.0_amd64.deb", "deb"],
    ["peoples.chat-0.1.0-1.x86_64.rpm", "rpm"],
    ["peoples.chat_0.1.0_amd64.AppImage", "appimage"],
    ["peoples.chat_0.1.0_x64-setup.exe", "nsis"],
    ["peoples.chat-windows-portable.zip", "zip"],
    ["peoples-chat", "executable"],
    ["peoples-chat.exe", "executable"],
  ])("%s is a %s", (file, kind) => expect(kindOf(file)).toBe(kind));

  it("are unpacked, and started from where their kind puts the app", () => {
    expect(unpackCommand("deb", "/a.deb", "/w")).toEqual(["dpkg-deb", "-x", "/a.deb", "/w"]);
    expect(unpackCommand("rpm", "/a.rpm", "/w")).toEqual(["bsdtar", "-xf", "/a.rpm", "-C", "/w"]);
    expect(unpackCommand("zip", "/a.zip", "/w")).toEqual(["tar", "-xf", "/a.zip", "-C", "/w"]);
    expect(unpackCommand("appimage", "/a.AppImage", "/w")).toEqual(["/a.AppImage", "--appimage-extract"]);
    // NSIS reads everything after /D= as the folder, so it is the last argument.
    expect(unpackCommand("nsis", "/a-setup.exe", "/w")?.at(-1)).toBe("/D=/w");
    expect(unpackCommand("executable", "/a", "/w")).toBeNull();
    expect(layout("deb", "/a.deb", "/w").executable).toBe(join("/w", "usr", "bin", "peoples-chat"));
    expect(layout("rpm", "/a.rpm", "/w").executable).toBe(join("/w", "usr", "bin", "peoples-chat"));
    expect(layout("appimage", "/a", "/w").executable).toBe(join("/w", "squashfs-root", "AppRun"));
    expect(layout("nsis", "/a", "/w").executable).toBe(join("/w", "peoples-chat.exe"));
    expect(layout("zip", "/a", "/w").executable).toBe(join("/w", "peoples-chat.exe"));
  });

  it("without the app in them fail", async () => {
    expect(await checkPackage(join(root, "missing"), "0.1.0")).toEqual([expect.stringContaining("not in the package")]);
  });
});

describe("the files of a package", () => {
  it("are never version control or environment files", () => {
    for (const path of [".git/config", "a/.hg", "a/.svn/x", ".env", "a/prod.env", "a\\.git\\x"]) {
      expect(excluded(path), path).toBe(true);
    }
    for (const path of ["usr/bin/peoples-chat", ".gitignore", "environment", "a.envelope"]) {
      expect(excluded(path), path).toBe(false);
    }
  });

  it("pass when they are plain", () => {
    put("usr/bin/peoples-chat");
    symlinkSync("peoples-chat", join(root, "usr/bin/pc"));
    expect(treeProblems(root)).toEqual([]);
  });

  it("fail on an excluded file, a dead link and a link to an excluded file", () => {
    put("usr/share/prod.env");
    symlinkSync("nowhere", join(root, "usr/dead"));
    symlinkSync("share/prod.env", join(root, "usr/link"));
    expect(treeProblems(root)).toEqual([
      "usr/dead: leads nowhere",
      "usr/link: leads to an excluded file",
      "usr/share/prod.env: may not be in a package",
    ]);
  });
});

describe("a Linux package", () => {
  beforeEach(() => {
    put("usr/bin/peoples-chat");
    put("usr/share/icons/hicolor/128x128/apps/peoples-chat.png");
    put("usr/share/applications/peoples.chat.desktop", entry);
    put("usr/share/metainfo/dk.alexandra.peoples.chat.metainfo.xml", metadata);
  });

  it("passes with its entry, icon and metadata", () => expect(linuxProblems(root)).toEqual([]));

  it("fails on an entry with an unfilled placeholder or the wrong program", () => {
    put("usr/share/applications/peoples.chat.desktop", entry.replace("Exec=peoples-chat", "Exec={{exec}}"));
    const problems = linuxProblems(root);
    expect(problems).toContain("peoples.chat.desktop: a placeholder is not filled in");
    expect(problems).toContain("peoples.chat.desktop: Exec names {{exec}}, which is not in usr/bin");
  });

  it("fails without its icon, its categories or its metadata", () => {
    put(
      "usr/share/applications/peoples.chat.desktop",
      entry.replace("Icon=peoples-chat", "Icon=other").replace("InstantMessaging;", ""),
    );
    rmSync(join(root, "usr/share/metainfo"), { recursive: true });
    expect(linuxProblems(root)).toEqual([
      "peoples.chat.desktop: Categories is Network;Chat;, expected Network;InstantMessaging;Chat;",
      "peoples.chat.desktop: no icon other.png in usr/share/icons/hicolor",
      "no metainfo file",
    ]);
  });

  it("fails when the metadata launches another entry, or there is not exactly one", () => {
    put("usr/share/metainfo/dk.alexandra.peoples.chat.metainfo.xml", metadata.replace("peoples.chat.desktop", "x.desktop"));
    expect(linuxProblems(root)).toEqual(["the metainfo launches x.desktop, the desktop entry is peoples.chat.desktop"]);
    put("usr/share/applications/second.desktop", entry);
    expect(linuxProblems(root)).toEqual(["expected one desktop entry, found 2"]);
  });
});

describe("the end-to-end tests' bridge", () => {
  it("is looked for in the app's own program, also in an AppImage", () => {
    expect(programOf("appimage", "/w/squashfs-root", "/w/squashfs-root/AppRun")).toBe(
      join("/w/squashfs-root", "usr", "bin", "peoples-chat"),
    );
    expect(programOf("deb", "/w", "/w/usr/bin/peoples-chat")).toBe("/w/usr/bin/peoples-chat");
  });

  it("fails a program that has it, and passes one without", () => {
    put("with", `binary ${BRIDGE_MARKER} binary`);
    put("without", "binary PEOPLES_CHAT_RELAY binary");
    expect(bridgeProblems(join(root, "with"))).toEqual(["with: has the end-to-end tests' bridge"]);
    expect(bridgeProblems(join(root, "without"))).toEqual([]);
  });

  it("is looked for by the name it read, which nothing of the app reads now", () => {
    // The bridge went with P3.9 of docs/core-split/README.md. The check stays: a program built from older code, or
    // code that brings the name back, is no release.
    expect(BRIDGE_MARKER).toBe("PEOPLES_CHAT_E2E");
    expect(existsSync("src-tauri/src/e2e.rs")).toBe(false);
    for (const file of ["src-tauri/src/lib.rs", "src-tauri/src/runtime/launch.rs", "src-tauri/src/desktop/shell.rs"]) {
      expect([file, readFileSync(file, "utf8").includes(BRIDGE_MARKER)]).toEqual([file, false]);
    }
  });
});

describe("the dev host", () => {
  it("fails a program that has it, and passes one without", () => {
    put("with", `binary ${HOST_MARKER}http://127.0.0.1:1 binary`);
    put("without", "binary pc-devhost binary");
    expect(hostProblems(join(root, "with"))).toEqual(["with: has the dev host"]);
    expect(hostProblems(join(root, "without"))).toEqual([]);
  });

  it("is what the dev host says when it listens, and only with its feature", () => {
    const host = readFileSync("core/crates/devhost/src/host/mod.rs", "utf8");
    expect(host).toContain(`pub const LISTENING: &str = "${HOST_MARKER}";`);
    expect(readFileSync("core/crates/devhost/src/lib.rs", "utf8")).toMatch(/#\[cfg\(feature = "host"\)\]\s+pub mod host;/);
  });
});

describe("the report", () => {
  it("passes when all worked", () => expect(reportProblems(JSON.stringify(good), "0.1.0")).toEqual([]));

  it("fails when missing, broken, not ok, with failures or of another version", () => {
    expect(reportProblems(null, "0.1.0")).toEqual(["the app wrote no report"]);
    expect(reportProblems("{", "0.1.0")).toEqual(["the app's report is not JSON"]);
    expect(reportProblems("null", "0.1.0")).toContain("the report has no failures list");
    expect(reportProblems(JSON.stringify({ ...good, ok: false }), "0.1.0")).toEqual(["the report is not ok"]);
    expect(reportProblems(JSON.stringify({ ...good, ok: false, failures: ["x"] }), "0.1.0")).toEqual(["x"]);
    expect(reportProblems(JSON.stringify(good), "0.2.0")).toEqual(["the app is 0.1.0, expected 0.2.0"]);
  });
});

describe("the way back to the page, in the app's smoke open", () => {
  // The app's own check (src-tauri/src/smoke.rs): its page gets a subscription's message over a channel and an event
  // under its name, which the end-to-end bridge showed for a debug build and nothing for a packaged one.
  const smokeOpen = readFileSync("src-tauri/src/smoke.rs", "utf8");
  const probe = /const CARRIED_PROBE: &str = r#"([\s\S]*?)"#;/.exec(smokeOpen)?.[1] ?? "";

  it("asks as the front end's library does", () => {
    // A channel is a callback named `__CHANNEL__:<id>`, whose messages come as `{ message, index }`.
    const library = readFileSync("node_modules/@tauri-apps/api/core.js", "utf8");
    expect(library).toContain("return `__CHANNEL__:${this.id}`");
    expect(library).toContain("const message = rawMessage.message;");
    expect(probe).toContain("`__CHANNEL__:${channel}`");
    expect(probe).toContain('sent.message.type === "update"');
    // A listener is the event plugin's.
    const events = readFileSync("node_modules/@tauri-apps/api/event.js", "utf8");
    expect(events).toContain("invoke('plugin:event|listen', {");
    expect(probe).toContain('internals.invoke("plugin:event|listen", { event: "accounts-changed", target: { kind: "Any" }, handler: heard })');
  });

  it("calls the commands and names the event as the app's bindings do", () => {
    const bindings = readFileSync("src/backend/bindings.ts", "utf8");
    expect(bindings).toContain('("accounts-changed")');
    expect(bindings).toContain('__TAURI_INVOKE("open_account_attention", { channel }');
    expect(bindings).toContain('__TAURI_INVOKE("create_identity", { profile }');
    expect(probe).toContain('internals.invoke("open_account_attention", { channel: `__CHANNEL__:${channel}` })');
    expect(probe).toContain('internals.invoke("create_identity", { profile: { name: "Smoke", displayName: "Smoke" } })');
  });

  it("is allowed by the capability of the app's window", () => {
    const { permissions } = JSON.parse(readFileSync("src-tauri/capabilities/main.json", "utf8")) as { permissions: unknown[] };
    expect(permissions).toContain("core:event:allow-listen");
  });
});

describe("the check of a whole package", () => {
  // A temporary folder of its own, because other runs on the machine use the shared one.
  let temporary: string;
  beforeEach(() => {
    temporary = join(root, "tmp");
    mkdirSync(temporary);
    for (const name of ["TMPDIR", "TMP", "TEMP"]) vi.stubEnv(name, temporary);
  });
  afterEach(() => vi.unstubAllEnvs());

  /** An AppImage that unpacks these files, and records where it did. */
  function appImage(change: Record<string, string | null> = {}) {
    const files: Record<string, string | null> = {
      AppRun: script(reports(good)),
      "usr/bin/peoples-chat": "",
      "usr/share/applications/peoples.chat.desktop": entry,
      "usr/share/icons/hicolor/128x128/apps/peoples-chat.png": "",
      "usr/share/metainfo/dk.alexandra.peoples.chat.metainfo.xml": metadata,
      ...change,
    };
    return program(
      "x.AppImage",
      `if (process.argv[2] !== "--appimage-extract") process.exit(9);
      fs.writeFileSync(${JSON.stringify(join(root, "unpacked-in"))}, process.cwd());
      for (const [path, text] of Object.entries(${JSON.stringify(files)})) {
        if (text === null) continue;
        const file = "squashfs-root/" + path;
        fs.mkdirSync(require("node:path").dirname(file), { recursive: true });
        fs.writeFileSync(file, text, { mode: 0o755 });
      }`,
    );
  }

  it.runIf(canRun)("unpacks an AppImage into a temporary folder, opens it, and removes the folder", async () => {
    expect(await checkPackage(appImage(), "0.1.0")).toEqual([]);
    const folder = relative(realpathSync(temporary), readFileSync(join(root, "unpacked-in"), "utf8"));
    expect(folder).toMatch(/^peoples-chat-smoke-[^/]+\/package$/);
    expect(readdirSync(temporary)).toEqual([]);
  });

  it.runIf(canRun)("fails on an excluded file in the package", async () => {
    const problems = await checkPackage(appImage({ "usr/share/.env": "KEY=1" }), "0.1.0");
    expect(problems).toEqual(["usr/share/.env: may not be in a package"]);
  });

  it.runIf(canRun)("fails on a Linux package without its metadata", async () => {
    const problems = await checkPackage(appImage({ "usr/share/metainfo/dk.alexandra.peoples.chat.metainfo.xml": null }), "0.1.0");
    expect(problems).toEqual(["no metainfo file"]);
  });

  it.runIf(canRun)("fails on a program with the end-to-end tests' bridge", async () => {
    const problems = await checkPackage(appImage({ "usr/bin/peoples-chat": `\0${BRIDGE_MARKER}_DATA\0` }), "0.1.0");
    expect(problems).toEqual(["peoples-chat: has the end-to-end tests' bridge"]);
  });

  it.runIf(canRun)("fails on a program with the dev host", async () => {
    const problems = await checkPackage(appImage({ "usr/bin/peoples-chat": `\0${HOST_MARKER}\0` }), "0.1.0");
    expect(problems).toEqual(["peoples-chat: has the dev host"]);
  });

  it.runIf(canRun)("fails when the app in the package does, and removes the folder", async () => {
    const problems = await checkPackage(appImage({ AppRun: script("process.exit(3);") }), "0.1.0");
    expect(problems).toEqual(["the app ended with 3", "the app wrote no report"]);
    expect(readdirSync(temporary)).toEqual([]);
  });

  // GNU tar reads no zip. Windows' tar does, but Windows cannot start the stand-in.
  it.runIf(canRun && process.platform === "darwin")("unpacks a zip and opens the program in it", async () => {
    program("zip/peoples-chat.exe", reports(good));
    const file = join(root, "peoples.chat-windows-portable.zip");
    const made = spawnSync("tar", ["--format", "zip", "-cf", file, "-C", join(root, "zip"), "peoples-chat.exe"]);
    expect(made.status).toBe(0);
    expect(readFileSync(file).subarray(0, 2).toString()).toBe("PK");
    expect(await checkPackage(file, "0.1.0")).toEqual([]);
    expect(readdirSync(temporary)).toEqual([]);
  });

  it.runIf(canRun)("fails when the unpacker ends with an error, and removes the folder", async () => {
    const file = program("x.AppImage", "process.exit(7);");
    expect(await checkPackage(file, "0.1.0")).toEqual([`${file} ended with 7`]);
    expect(readdirSync(temporary)).toEqual([]);
  });

  it.runIf(canRun)("fails when the unpacker cannot start, and removes the folder", async () => {
    put("x.AppImage", "not executable");
    const file = join(root, "x.AppImage");
    expect(await checkPackage(file, "0.1.0")).toEqual([`${file}: spawnSync ${file} EACCES`]);
    expect(readdirSync(temporary)).toEqual([]);
  });
});

describe("the smoke open", () => {
  it("uses a virtual display on Linux without one", () => {
    expect(launchCommand("/app", "linux", {})).toEqual(["xvfb-run", "-a", "/app"]);
    expect(launchCommand("/app", "linux", { DISPLAY: ":0" })).toEqual(["/app"]);
    expect(launchCommand("/app", "linux", { WAYLAND_DISPLAY: "wayland-0" })).toEqual(["/app"]);
    expect(launchCommand("/app", "win32", {})).toEqual(["/app"]);
  });

  it("gives the app a home of its own", () => {
    const folders = Object.values(isolated(root));
    expect(folders).toHaveLength(4);
    for (const folder of folders) {
      expect(folder.startsWith(root)).toBe(true);
      expect(existsSync(folder)).toBe(true);
    }
  });

  function app(body: string) {
    const work = join(root, "work");
    mkdirSync(work);
    return { file: program("app", body), work };
  }

  it.runIf(canRun)("passes when the app reports and exits with 0", async () => {
    const { file, work } = app(reports(good));
    expect(await smoke(file, "0.1.0", work)).toEqual([]);
    expect(await checkPackage(file, "0.1.0")).toEqual([]);
  });

  it.runIf(canRun)("fails when the app ends without a report, or with an error", async () => {
    const { file, work } = app("process.exit(3);");
    expect(await smoke(file, "0.1.0", work)).toEqual(["the app ended with 3", "the app wrote no report"]);
  });

  it.runIf(canRun)("fails when the app reports a failure", async () => {
    const { file, work } = app(`${reports({ ...good, ok: false, failures: ["the page drew nothing"] })} process.exit(1);`);
    expect(await smoke(file, "0.1.0", work)).toEqual(["the app ended with 1", "the page drew nothing"]);
  });

  it.runIf(canRun)("stops an app that does not exit", async () => {
    const { file, work } = app("setInterval(() => {}, 1000);");
    expect(await smoke(file, "0.1.0", work, 500)).toEqual([
      "the app did not exit within 0.5 seconds",
      "the app wrote no report",
    ]);
  });
});
