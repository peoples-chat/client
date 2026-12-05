// @vitest-environment node
// SPDX-License-Identifier: AGPL-3.0-only
// mise.toml (#903): its versions are those of the other files, and its tasks are the scripts of package.json. mise itself
// is not run: it is optional, and not on every computer that runs the tests.
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { expect, it } from "vitest";

const read = (path: string) => readFileSync(path, "utf8");
type Table = Record<string, string | boolean | string[]>;

/** The part of TOML that mise.toml uses: tables, and one-line values that are JSON too. Throws on anything else. */
function parse(text: string): Record<string, Table> {
  const tables: Record<string, Table> = {};
  let table: Table | undefined;
  for (const line of text.split("\n")) {
    if (!line || line.startsWith("#")) continue;
    const header = /^\[([a-z]+)(?:\.(?:([a-z]+)|"([a-z:]+)"))?\]$/.exec(line);
    const value = /^([a-z_]+) = (.+)$/.exec(line);
    if (header) {
      const name = [header[1], header[2] ?? header[3]].filter(Boolean).join(".");
      if (tables[name]) throw new Error(`${name} twice`);
      table = tables[name] = {};
    } else if (value && table && !(value[1] as string in table)) {
      table[value[1] as string] = JSON.parse(value[2] as string);
    } else {
      throw new Error(`mise.toml: ${line}`);
    }
  }
  return tables;
}

/** Every place that names a Node or Java version, and what it says. */
const versions = {
  node: () => read(".node-version").trim(),
  oldestNode: () => /^>=(\d+)$/.exec(JSON.parse(read("package.json")).engines.node)?.[1],
  documentedNode: () => /\[Node\]\(https:\/\/nodejs\.org\) (\d+) or later/.exec(read("docs/development.md"))?.[1],
  java: () => [
    ...[...read("docs/release/README.md").matchAll(/Temurin (\d+)/g)].map((match) => match[1]),
    ...[...read(".github/workflows/build.yml").matchAll(/Temurin (\d+)|JAVA_HOME_(\d+)_/g)].map((match) => match[1] ?? match[2]),
  ],
  oldestJava: () => ["docs/development.md", "src-tauri/gen/android/README.md", "scripts/dev.ts"].map((file) => /JDK (\d+) or later/.exec(read(file))?.[1]),
};

/** What is wrong with the versions of a mise.toml. */
function disagreements(text: string): string[] {
  const { node, java, ...others } = parse(text).tools as Table;
  const wrong: string[] = [];
  const same = (what: string, found: unknown, expected: unknown) => {
    if (!expected || found !== expected) wrong.push(`${what}: mise.toml ${found}, elsewhere ${expected}`);
  };
  const [major] = String(node).split(".");
  same("node", node, versions.node());
  same("oldest node", versions.documentedNode(), versions.oldestNode());
  if (!(Number(major) >= Number(versions.oldestNode()))) wrong.push(`node: ${major} is older than package.json's engines`);
  const named = versions.java();
  if (named.length < 4) wrong.push(`java: only ${named.length} places name it`);
  for (const version of named) same("java", java, `temurin-${version}`);
  for (const version of versions.oldestJava()) if (!(Number(String(java).split("-")[1]) >= Number(version))) wrong.push(`java: ${java}, but ${version} or later is needed`);
  for (const name of Object.keys(others)) wrong.push(`${name}: nothing compares it`);
  return wrong;
}

const text = read("mise.toml");
const mise = parse(text);
const tasks = Object.fromEntries(Object.entries(mise).flatMap(([name, table]) => (name.startsWith("tasks.") ? [[name.slice("tasks.".length), table]] : [])));
const { scripts } = JSON.parse(read("package.json"));

it("has the versions the other files have", () => {
  expect(disagreements(text)).toEqual([]);
});

it.each([
  ["another Node", text.replace(/node = "[^"]+"/, 'node = "24.0.0"')],
  ["a Node that is not exact", text.replace(/node = "[^"]+"/, 'node = "24"')],
  ["another Java", text.replace("temurin-17", "temurin-21")],
  ["Java of another vendor", text.replace("temurin-17", "zulu-17")],
  ["no Java", text.replace(/java = .*\n/, "")],
  ["a tool nothing compares", text.replace("[tools]\n", '[tools]\nxcodegen = "2.0.0"\n')],
])("fails with %s", (_, changed) => {
  expect(changed).not.toBe(text);
  expect(disagreements(changed)).not.toEqual([]);
});

it("leaves Rust to rust-toolchain.toml and Odin to scripts/setup.sh, also from a global configuration", () => {
  expect(mise.settings).toEqual({ disable_tools: ["rust", "odin"] });
  expect(Object.keys(mise.tools as Table)).toEqual(["node", "java"]);
  expect(Object.keys(mise).filter((name) => !name.startsWith("tasks."))).toEqual(["tools", "settings"]);
  expect(existsSync("rust-toolchain.toml")).toBe(true);
  for (const word of ["rust-toolchain.toml", "scripts/setup.sh", "disable_tools"]) expect(read("docs/development.md")).toContain(word);
});

it("has the tasks, each with a description", () => {
  const shown = Object.keys(tasks).filter((name) => !tasks[name]?.hide);
  expect(new Set(shown)).toEqual(new Set(["dev", "dev:desktop", "dev:ios", "build", "verify", "verify:quick", "test", "icons", "setup", "dev:android"]));
  for (const [name, { description }] of Object.entries(tasks)) expect([name, description]).toEqual([name, expect.stringMatching(/^[A-Z].{10,}[^.]$/)]);
});

it("defines nothing twice: a task calls the existing script", () => {
  const { setup, packages, ...others } = tasks;
  for (const [name, { run }] of Object.entries(others)) {
    expect(run).toBe(`npm run ${name} --`);
    expect(scripts).toHaveProperty([name]);
  }
  expect(setup?.run).toBe("node scripts/with-tools.ts scripts/setup.sh");
  expect(packages?.run).toBe("npm install");
});

it("installs the packages before every task, as a fresh clone has none", () => {
  for (const [name, { depends }] of Object.entries(tasks)) {
    const own = { packages: undefined, "dev:desktop": ["setup"], "dev:ios": ["setup"], "dev:android": ["setup"] };
    expect([name, depends]).toEqual([name, name in own ? own[name as keyof typeof own] : ["packages"]]);
  }
  for (const file of tasks.packages?.sources as string[]) expect(existsSync(file)).toBe(true);
});

it("passes what follows a task's name to the script, with and without a --", () => {
  for (const words of [["a phone"], ["a phone", "two"]]) {
    for (const dashes of [[], ["--"]]) {
      // npm runs the script, so a wrong number of devices is dev.ts's answer. It starts nothing.
      const { stderr } = spawnSync("npm", ["run", "--silent", "dev:desktop", "--", ...words, ...dashes, "--no-watch"], { encoding: "utf8" });
      expect(stderr).toContain(words.length > 1 ? 'needs quotes: "a phone two"' : 'the desktop takes no device, "a phone" is one too many');
    }
  }
});

it("is optional: nothing that runs names mise", () => {
  const files = execFileSync("git", ["ls-files", "package.json", "scripts", ".github", "docs/release/*.yml", "src-tauri/tauri*.json", "src-tauri/gen", "src-tauri/build.rs", "playwright.config.ts", "vite.config.ts"], { encoding: "utf8" }).trim().split("\n");
  expect(files).toContain("scripts/verify.sh");
  expect(files.filter((file) => /\bmise\b/.test(read(file)))).toEqual([]);
});

it.each(["README.md", "docs/development.md"])("%s shows the mise way first, and npm after it", (file) => {
  const docs = read(file);
  const first = docs.indexOf("mise run ");
  expect(first).toBeGreaterThan(0);
  expect(docs.indexOf("npm run")).toBeGreaterThan(first);
  expect(docs.indexOf("npm install")).toBeGreaterThan(docs.indexOf("mise install"));
  for (const [, name] of docs.matchAll(/mise run ([a-z:]+)/g)) expect(tasks).toHaveProperty([name as string]);
});

it("docs/development.md names every task", () => {
  const docs = read("docs/development.md");
  for (const name of Object.keys(tasks)) if (!tasks[name]?.hide) expect(docs).toContain(`mise run ${name}\``);
});
