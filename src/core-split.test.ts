// SPDX-License-Identifier: AGPL-3.0-only
// No White Noise source. The guards of the core library's plan (docs/core-split/README.md, section 7): business logic is
// on its way out of the front end and the app's shell, into a Rust library that people review. Each guard here holds
// what is already out, so that none of it comes back while the rest moves.
//
// The numbers and lists are in core-split.ratchet.json. Each is a ratchet: it goes down in the pull request that moves
// something out, and it never goes up. When a guard fails because of new code, the answer is in the plan: a rule belongs
// in Rust, and the front end shows what Rust sends (section 4.6). Do not add to a list to make the test pass.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import ratchet from "./core-split.ratchet.json";

function walk(folder: string, out: string[] = []): string[] {
  for (const name of readdirSync(folder)) {
    const path = join(folder, name);
    if (statSync(path).isDirectory()) walk(path, out);
    else out.push(path.replaceAll("\\", "/"));
  }
  return out;
}

const isTest = (path: string) => /\.test\.tsx?$/.test(path);
const lineCount = (paths: string[]) =>
  paths.reduce((sum, path) => sum + (readFileSync(path, "utf8").match(/\n/g)?.length ?? 0), 0);

/** The front end's own code: not its tests, not the generated bindings, not the fake (G5 has that). */
const frontEnd = walk("src").filter(
  (path) =>
    /\.tsx?$/.test(path) && !isTest(path) && path !== "src/backend/bindings.ts" && !path.startsWith("src/backend/fake/"),
);

/** The lines of a file that are code: a line that is only a comment may name anything. */
function codeLines(path: string): string[] {
  return readFileSync(path, "utf8")
    .split("\n")
    .filter((line) => !/^\s*(\/\/|\*|\/\*)/.test(line));
}

const filesWith = (pattern: RegExp, among = frontEnd) =>
  among.filter((path) => codeLines(path).some((line) => pattern.test(line))).sort();

/** A list that may only shrink: what is found is what is listed, no more and no less. */
function expectListed(found: string[], listed: string[], added: string, gone: string) {
  expect(found.filter((path) => !listed.includes(path)), added).toEqual([]);
  expect(listed.filter((path) => !found.includes(path)), gone).toEqual([]);
}

describe("G1: a crate of the core names only what the plan allows", () => {
  // Section 4.2 of the plan. A crate cannot name what its manifest does not list, so the manifests are what is checked.
  /** `pc-domain` and what it may name. */
  const below = ["pc-wire", "pc-rules", "pc-meshcore", "pc-calls", "pc-linking", "pc-media", "pc-marmot", "pc-domain"];
  const ours: Record<string, string[]> = {
    wire: [],
    rules: ["pc-wire"],
    meshcore: ["pc-wire", "pc-rules"],
    calls: ["pc-wire", "pc-rules"],
    linking: ["pc-rules"],
    media: ["pc-wire", "pc-rules"],
    marmot: ["pc-wire", "pc-rules"],
    domain: below.filter((name) => name !== "pc-domain"),
    tauri: ["pc-wire", "pc-domain"],
    testkit: below,
    // The test kit too: a world's relay is the tests' relay.
    devhost: [...below, "pc-testkit"],
  };
  const mdk = ["marmot-app", "marmot-account", "cgka-traits", "storage-sqlite", "transport-nostr-adapter"];
  /** The MDK crates a crate may name besides `marmot`, `domain` and the test crates, which may name all. */
  const mdkAllowed: Record<string, string[]> = { meshcore: ["cgka-traits"], linking: ["transport-nostr-adapter"] };
  const allOfMdk = ["marmot", "domain", "devhost", "testkit"];

  /** The names under a manifest's dependency tables, target tables included. */
  function listed(manifest: string, table: "dependencies" | "dev-dependencies"): string[] {
    const names = new Set<string>();
    let inside = false;
    for (const line of manifest.split("\n")) {
      const header = /^\[(.+)\]$/.exec(line.trim());
      if (header) inside = header[1] === table || (header[1] ?? "").endsWith(`.${table}`);
      else if (inside) {
        const name = /^([A-Za-z0-9_-]+)\s*=/.exec(line)?.[1];
        if (name) names.add(name);
      }
    }
    return [...names].sort();
  }

  const crates = readdirSync("core/crates").filter((name) => statSync(join("core/crates", name)).isDirectory());

  it("has a list for every crate, and every crate keeps to its list", () => {
    expect(crates.sort()).toEqual(Object.keys(ratchet.crates).sort());
    for (const [name, allowed] of Object.entries(ratchet.crates)) {
      const manifest = readFileSync(`core/crates/${name}/Cargo.toml`, "utf8");
      expect(listed(manifest, "dependencies"), `${name}: a new dependency is a decision, see docs/core-split/README.md, 4.2`).toEqual(
        allowed.dependencies,
      );
      expect(listed(manifest, "dev-dependencies"), `${name}: its tests' dependencies`).toEqual(allowed.devDependencies);
    }
  });

  it.each(Object.entries(ratchet.crates))("%s depends on our crates, MDK and Tauri only as allowed", (name, allowed) => {
    const names = allowed.dependencies;
    expect(names.filter((dependency) => dependency.startsWith("pc-") && !(ours[name] ?? []).includes(dependency))).toEqual([]);
    if (name !== "tauri") expect(names.filter((dependency) => dependency.startsWith("tauri"))).toEqual([]);
    if (!allOfMdk.includes(name)) {
      expect(names.filter((dependency) => mdk.includes(dependency) && !(mdkAllowed[name] ?? []).includes(dependency))).toEqual([]);
    }
    if (name === "wire" || name === "rules") expect(names).not.toContain("tokio");
    // What an area needs from one system is the shell's, behind a port (4.5).
    if (name === "domain") {
      expect(names.filter((dependency) => /^(objc2|jni|arboard|notify-rust)/.test(dependency))).toEqual([]);
    }
  });
});

describe("G9: one app's state is not in a static", () => {
  /** The core's own code: not its tests, not what only tests link. */
  const core = walk("core/crates").filter(
    (path) =>
      path.endsWith(".rs") &&
      !/^core\/crates\/(testkit|fake-radio)\//.test(path) &&
      !/(^|\/)(tests|mock)\//.test(path) &&
      !/(tests|testing)\.rs$/.test(path),
  );

  it("has every static of the core on the list, with why every core may share it", () => {
    const found: Record<string, string[]> = {};
    for (const path of core) {
      const names = [...readFileSync(path, "utf8").matchAll(/^\s*(?:pub(?:\([a-z]+\))? )?static (?:mut )?([A-Z][A-Z0-9_]*)\s*:/gm)].map(
        (match) => match[1] ?? "",
      );
      if (names.length > 0) found[path] = names.sort();
    }
    const listed = Object.fromEntries(
      Object.entries(ratchet.coreStatics as Record<string, Record<string, string>>).map(([path, names]) => [path, Object.keys(names).sort()]),
    );
    expect(
      found,
      "A static in a core crate holds only what every core in a process may share (docs/core-split/README.md, D7): " +
        "the development host runs several cores in one process. What is one app's hangs on Core. " +
        "If every core may share it, add it to coreStatics in core-split.ratchet.json with the reason.",
    ).toEqual(listed);
    for (const names of Object.values(ratchet.coreStatics as Record<string, Record<string, string>>)) {
      for (const reason of Object.values(names)) expect(reason.length).toBeGreaterThan(20);
    }
  });
});

describe("G3: the shell is thin", () => {
  const rust = walk("src-tauri/src").filter((path) => path.endsWith(".rs"));

  it("has no more Rust than its ceiling", () => {
    expect(
      lineCount(rust),
      "src-tauri/src/ grew past its ceiling. New logic goes into a crate under core/ (docs/core-split/README.md, 4.2). " +
        "Until the workspace exists (P1.1), say in the pull request why the ceiling is raised.",
    ).toBeLessThanOrEqual(ratchet.shell.rustLines);
  });

  it("names the protocol crates in no more files than its ceiling", () => {
    const naming = rust.filter((path) =>
      /\b(marmot_app|marmot_account|cgka_traits|meshcore_rs|libwebrtc)\b/.test(readFileSync(path, "utf8")),
    );
    expect(
      naming.length,
      "more files in src-tauri/src/ name MDK, meshcore-rs or libwebrtc. At the end of phase 2 none does.",
    ).toBeLessThanOrEqual(ratchet.shell.filesNamingProtocolCrates);
  });

  // A module of the app that hands on the core's names hides where the code is: the reader of `crate::radio::Store`
  // looks for it in the app. The app names the core where it uses it.
  it("gives none of the core's names a second one", () => {
    const again = rust.filter((path) => /^\s*pub(\([a-z]+\))?\s+use\s+pc_/m.test(readFileSync(path, "utf8")));
    expect(again, "these files of src-tauri/src/ export a name of a core crate again (`pub use pc_…`)").toEqual([]);
  });
});

describe("G4: the front end reads no protocol", () => {
  const rules: Record<keyof typeof ratchet.frontEndReadsProtocol, [RegExp, string]> = {
    tags: [/\.tags\b/, "reads a message's Nostr tags"],
    sourceEpoch: [/\bsourceEpoch\b/, "reads a message's MLS epoch"],
    invalidationStatus: [/\binvalidationStatus\b/, "decides from a message's invalidation"],
    errorDetails: [
      /\b(error|failure|answered|problem|caught|reason|cause)\.details\b/,
      "reads the text of an error: a code is what the front end may read (C7)",
    ],
    nostrKind: [
      /\b\w*(kind|Kind|KIND)S?s?\w*\s*(=|===|!==|:)\s*\[?\s*[1-9]\d*\b|\bcase \d+:/,
      "knows a Nostr kind by its number",
    ],
    bech32: [/\b(npub|nsec|naddr|nprofile|nevent|note|ncryptsec)1|bech32/i, "reads or writes bech32"],
  };

  it.each(Object.entries(rules))("%s: only the files still listed", (name, [pattern, what]) => {
    expectListed(
      filesWith(pattern),
      ratchet.frontEndReadsProtocol[name as keyof typeof rules],
      `a file ${what}. Rust sends it ready to show (docs/core-split/README.md, C1)`,
      `a file no longer ${what}: take it off the list "${name}" in core-split.ratchet.json`,
    );
  });

  it("asks the back end on a timer only in the files still listed", () => {
    const timers = filesWith(/\bsetInterval\(/);
    const screen = ratchet.timers.screen;
    expectListed(
      timers.filter((path) => !screen.includes(path)),
      ratchet.timers.polling,
      "a file uses setInterval. If it asks the back end, it wants a subscription (C4); if it only moves the screen, list it under timers.screen",
      'a file no longer polls: take it off "timers.polling" in core-split.ratchet.json',
    );
    expect(screen.filter((path) => !timers.includes(path)), "timers.screen lists a file without a timer").toEqual([]);
  });
});

describe("G5: the fake shrinks", () => {
  it("has no more lines than its ceiling", () => {
    const fake = walk("src/backend/fake").filter((path) => /\.tsx?$/.test(path) && !isTest(path));
    expect(
      lineCount(fake),
      "src/backend/fake/ grew past its ceiling. It copies the back end's rules by hand and goes in phase 4; " +
        "say in the pull request why the ceiling is raised.",
    ).toBeLessThanOrEqual(ratchet.fakeLines);
  });
});

describe("G6: the web view stores only looks", () => {
  const users = filesWith(/\b(localStorage|sessionStorage|indexedDB)\b|\.(getItem|setItem|removeItem)\(/);

  it("keeps something only in the files listed", () => {
    const { looks, domain } = ratchet.storage;
    expect(looks.filter((path) => !users.includes(path)), "storage.looks lists a file that stores nothing").toEqual([]);
    expectListed(
      users.filter((path) => !looks.includes(path)),
      domain,
      "a file keeps something in the web view's storage. What changes behaviour is kept by Rust (C8); only looks stay here",
      'a file no longer uses the web view\'s storage: take it off "storage.domain" in core-split.ratchet.json',
    );
  });

  it("still has each key it lists, and no key twice", () => {
    const all = frontEnd.map((path) => readFileSync(path, "utf8")).join("\n");
    const { domainKeys } = ratchet.storage;
    expect(new Set(domainKeys).size).toBe(domainKeys.length);
    expect(
      domainKeys.filter((key) => !all.includes(`"${key}"`)),
      'a key is gone from the front end: take it off "storage.domainKeys" in core-split.ratchet.json',
    ).toEqual([]);
  });
});

describe("G7: a number is defined once", () => {
  it("still has each number it lists as defined beside Rust", () => {
    const gone = ratchet.numbersKeptTwice.filter(([path, name]) => {
      const defined = new RegExp(`\\b(const|let)\\s+${name}\\b`);
      return !(path !== undefined && frontEnd.includes(path) && codeLines(path).some((line) => defined.test(line)));
    });
    expect(gone, 'a number is no longer defined here: take it off "numbersKeptTwice" in core-split.ratchet.json').toEqual(
      [],
    );
  });
});
