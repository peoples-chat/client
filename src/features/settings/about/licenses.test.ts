// @vitest-environment node
// SPDX-License-Identifier: AGPL-3.0-only
// licenses.json, which "Open source licenses" shows, against what the build links: it must not fall behind Cargo.lock,
// package-lock.json or the dependencies the app names. `npm run licenses` writes it again.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { linkedCrates, type Licenses } from "../../../../scripts/licenses";
import { reflow } from "./documents";

const licenses: Licenses = JSON.parse(readFileSync("src/features/settings/about/licenses.json", "utf8"));
const cargo = licenses.packages.filter((p) => p.ecosystem === "cargo");
const npm = licenses.packages.filter((p) => p.ecosystem === "npm");

const cargoLock = new Set(
  [...readFileSync("src-tauri/Cargo.lock", "utf8").matchAll(/\[\[package\]\]\nname = "([^"]+)"\nversion = "([^"]+)"/g)].map(
    ([, name, version]) => `${name}@${version}`,
  ),
);
const npmLock: Record<string, { version?: string }> = JSON.parse(readFileSync("package-lock.json", "utf8")).packages;
const npmVersions = new Set(
  Object.entries(npmLock).map(([path, { version }]) => `${path.replace(/^.*node_modules\//, "")}@${version}`),
);

/**
 * The `[dependencies]` tables of src-tauri/Cargo.toml, every target's, without our own path crates, and without optional
 * crates: a build links those only with their feature (the call engine with `calls-media`), and the list is what the
 * app ships.
 */
function cargoDependencies(): string[] {
  const toml = readFileSync("src-tauri/Cargo.toml", "utf8");
  const tables = toml.split(/^\[/m).filter((table) => /^(target\.[^\]]*\.)?dependencies\]/.test(table));
  return tables.flatMap((table) =>
    table
      .split("\n")
      .slice(1)
      .map((line) => /^([a-z0-9_-]+)\s*=\s*(.*)$/.exec(line))
      .filter(
        (match): match is RegExpExecArray =>
          match !== null && !match[2]?.includes("path =") && !match[2]?.includes("optional = true"),
      )
      .map((match) => match[1] as string),
  );
}

describe("the third-party list", () => {
  it("lists only versions the lock files have", () => {
    expect(cargo.map((p) => `${p.name}@${p.version}`).filter((id) => !cargoLock.has(id))).toEqual([]);
    expect(npm.map((p) => `${p.name}@${p.version}`).filter((id) => !npmVersions.has(id))).toEqual([]);
  });

  it("has every crate and npm package the app names, at the locked version", () => {
    const listed = new Set(cargo.map((p) => p.name));
    expect(cargoDependencies().filter((name) => !listed.has(name))).toEqual([]);
    const dependencies = Object.keys(JSON.parse(readFileSync("package.json", "utf8")).dependencies);
    for (const name of dependencies) {
      expect(npm.find((p) => p.name === name)?.version, name).toBe(npmLock[`node_modules/${name}`]?.version);
    }
    expect(listed).toContain("marmot-app");
    expect(listed).toContain("tauri");
  });

  it("names a licence or holds a notice for each package, and a notice for most", () => {
    // marmot-markdown names no licence in its Cargo.toml; MDK's LICENSE is its notice.
    expect(licenses.packages.filter((p) => p.license === "" && p.notices.length === 0).map((p) => p.name)).toEqual([]);
    for (const p of licenses.packages) {
      for (const at of p.notices) expect(licenses.texts[at], p.name).toMatch(/\S/);
    }
    expect(licenses.packages.filter((p) => p.notices.length > 0).length / licenses.packages.length).toBeGreaterThan(0.8);
  });

  it("holds each notice once", () => {
    expect(new Set(licenses.texts).size).toBe(licenses.texts.length);
  });
});

describe("a notice's text", () => {
  it("joins the lines of a paragraph, and keeps blank lines, titles and list items", () => {
    const text = [
      "                    GNU AFFERO GENERAL PUBLIC LICENSE",
      "                       Version 3, 19 November 2007",
      "",
      " Copyright (C) 2007 Free Software Foundation, Inc.",
      " Everyone is permitted to copy",
      "",
      "  The GNU Affero General Public License is a free,",
      "copyleft license for software.",
      "",
      "  0. Definitions.",
      "  1. Source Code.",
      "- one",
      "- two",
      "  continued",
    ].join("\r\n");
    expect(reflow(text)).toBe(
      [
        "GNU AFFERO GENERAL PUBLIC LICENSE",
        "Version 3, 19 November 2007",
        "",
        "Copyright (C) 2007 Free Software Foundation, Inc. Everyone is permitted to copy",
        "",
        "The GNU Affero General Public License is a free, copyleft license for software.",
        "",
        "0. Definitions.",
        "1. Source Code.",
        "- one",
        "- two",
        "continued",
      ].join("\n"),
    );
  });
});

describe("the crates the app links", () => {
  const crate = (name: string, source: string | null = "registry+https://github.com/rust-lang/crates.io-index") => ({
    id: name,
    name,
    version: "1.0.0",
    license: "MIT",
    license_file: null,
    repository: null,
    source,
    manifest_path: `/crates/${name}/Cargo.toml`,
  });
  const edge = (pkg: string, kind: string | null) => ({ pkg, dep_kinds: [{ kind }] });

  it("are what the app reaches through normal dependencies, without its own crates", () => {
    const metadata = {
      packages: [crate("app", null), crate("plugin", null), crate("linked"), crate("deep"), crate("test-only"), crate("build-only")],
      resolve: {
        root: "app",
        nodes: [
          { id: "app", deps: [edge("plugin", null), edge("linked", null), edge("test-only", "dev"), edge("build-only", "build")] },
          { id: "plugin", deps: [edge("deep", null)] },
          { id: "linked", deps: [] },
          { id: "deep", deps: [] },
        ],
      },
    };
    expect(linkedCrates(metadata).map((p) => p.name).sort()).toEqual(["deep", "linked"]);
  });
});
