// SPDX-License-Identifier: AGPL-3.0-only
// After White Noise: whitenoise-android/gradle/local-notices.gradle, which writes the notices of the software the app
// ships into its resources for "Open source licenses" (ui/settings/OpenSourceNotice.kt).
// Writes src/features/settings/about/licenses.json: every crate the app links and every npm package its pages load, with
// the licence notices each one ships. Run it after a dependency changes: `npm run licenses`. The test in
// src/features/settings/about/licenses.test.ts fails while the file is behind Cargo.lock or package-lock.json.
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

const root = join(import.meta.dirname, "..");
export const output = join(root, "src/features/settings/about/licenses.json");

export interface ThirdParty {
  name: string;
  version: string;
  /** The SPDX expression the package states. */
  license: string;
  ecosystem: "cargo" | "npm";
  repository?: string;
  /** Indexes into `texts`. */
  notices: number[];
}

export interface Licenses {
  packages: ThirdParty[];
  /** Each notice once: most crates ship the same Apache text. */
  texts: string[];
}

/** The files in a package's folder that hold its licence or its notice. */
const noticeFile = /^(licen[cs]e|copying|notice|unlicense|copyright)([-._].*)?$/i;

function noticeFiles(folder: string): string[] {
  if (!existsSync(folder)) return [];
  return readdirSync(folder)
    .filter((name) => noticeFile.test(name) && statSync(join(folder, name)).isFile())
    .sort()
    .map((name) => join(folder, name));
}

interface CargoPackage {
  id: string;
  name: string;
  version: string;
  license: string | null;
  license_file: string | null;
  repository: string | null;
  source: string | null;
  manifest_path: string;
}
interface CargoNode {
  id: string;
  deps: { pkg: string; dep_kinds: { kind: string | null }[] }[];
}
interface CargoMetadata {
  packages: CargoPackage[];
  resolve: { root: string; nodes: CargoNode[] };
}

/** The crates the app links: what the root reaches through normal dependencies, for every target. */
export function linkedCrates(metadata: CargoMetadata): CargoPackage[] {
  const packages = new Map(metadata.packages.map((p) => [p.id, p]));
  const nodes = new Map(metadata.resolve.nodes.map((n) => [n.id, n]));
  const seen = new Set<string>();
  const queue = [metadata.resolve.root];
  while (queue.length > 0) {
    const id = queue.pop() as string;
    if (seen.has(id)) continue;
    seen.add(id);
    for (const dep of nodes.get(id)?.deps ?? []) {
      if (dep.dep_kinds.some((k) => k.kind === null)) queue.push(dep.pkg);
    }
  }
  // Our own crates (the app and its plugins) have no source.
  return [...seen].map((id) => packages.get(id) as CargoPackage).filter((p) => p.source !== null);
}

/** A crate from a git checkout keeps its licence at the top of the repository. */
function crateNotices(pkg: CargoPackage): string[] {
  const folder = dirname(pkg.manifest_path);
  const own = pkg.license_file ? [join(folder, pkg.license_file)] : noticeFiles(folder);
  if (own.length > 0 || !pkg.source?.startsWith("git+")) return own;
  // Cargo checks a repository out to …/git/checkouts/<repository>-<hash>/<revision>/.
  const checkout = /^(.*\/git\/checkouts\/[^/]+\/[^/]+)\//.exec(folder)?.[1];
  if (!checkout) return [];
  for (let up = dirname(folder); up.startsWith(checkout); up = dirname(up)) {
    const found = noticeFiles(up);
    if (found.length > 0) return found;
  }
  return [];
}

/** The npm packages the pages load: package.json's dependencies and theirs, as node_modules resolves them. */
export function loadedPackages(base: string): { folder: string; manifest: Record<string, unknown> }[] {
  const found = new Map<string, { folder: string; manifest: Record<string, unknown> }>();
  const visit = (name: string, from: string) => {
    for (let at = from; ; at = dirname(at)) {
      const folder = join(at, "node_modules", name);
      if (existsSync(join(folder, "package.json"))) {
        if (found.has(folder)) return;
        const manifest = JSON.parse(readFileSync(join(folder, "package.json"), "utf8"));
        found.set(folder, { folder, manifest });
        for (const dep of Object.keys(manifest.dependencies ?? {})) visit(dep, folder);
        return;
      }
      if (at === base || at === dirname(at)) throw new Error(`${name} is not installed: run npm install`);
    }
  };
  const own = JSON.parse(readFileSync(join(base, "package.json"), "utf8"));
  for (const dep of Object.keys(own.dependencies ?? {})) visit(dep, base);
  return [...found.values()];
}

const repositoryOf = (value: unknown): string | undefined => {
  const url = typeof value === "string" ? value : (value as { url?: string } | undefined)?.url;
  if (!url) return undefined;
  const cleaned = url.replace(/^git\+/, "").replace(/\.git$/, "").replace(/^git:\/\//, "https://");
  return /^https:\/\//.test(cleaned) ? cleaned : undefined;
};

export function collect(metadata: CargoMetadata, base: string): Licenses {
  const texts: string[] = [];
  const index = new Map<string, number>();
  const notices = (files: string[]) =>
    files.map((file) => {
      const text = readFileSync(file, "utf8").replace(/\r\n/g, "\n").trim();
      let at = index.get(text);
      if (at === undefined) {
        at = texts.push(text) - 1;
        index.set(text, at);
      }
      return at;
    });

  const crates: ThirdParty[] = linkedCrates(metadata).map((pkg) => ({
    name: pkg.name,
    version: pkg.version,
    license: pkg.license ?? "",
    ecosystem: "cargo",
    repository: repositoryOf(pkg.repository ?? undefined),
    notices: notices(crateNotices(pkg)),
  }));
  const npm: ThirdParty[] = loadedPackages(base).map(({ folder, manifest }) => ({
    name: manifest.name as string,
    version: manifest.version as string,
    license: (manifest.license as string | undefined) ?? "",
    ecosystem: "npm",
    repository: repositoryOf(manifest.repository),
    notices: notices(noticeFiles(folder)),
  }));
  const packages = [...crates, ...npm].sort(
    (a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase()) || a.version.localeCompare(b.version),
  );
  // Renumber the texts in the order the list shows them, so a new crate changes little of the file.
  const order: number[] = [];
  const renumber = new Map<number, number>();
  for (const p of packages) {
    p.notices = p.notices.map((old) => {
      let now = renumber.get(old);
      if (now === undefined) {
        now = order.push(old) - 1;
        renumber.set(old, now);
      }
      return now;
    });
  }
  return { packages, texts: order.map((old) => texts[old] as string) };
}

if (import.meta.main) {
  const cargo = spawnSync(
    "cargo",
    ["metadata", "--format-version", "1", "--locked", "--manifest-path", join(root, "src-tauri/Cargo.toml")],
    { encoding: "utf8", maxBuffer: 256 * 1024 * 1024 },
  );
  if (cargo.status !== 0) {
    process.stderr.write(cargo.stderr);
    process.exit(1);
  }
  const licenses = collect(JSON.parse(cargo.stdout), root);
  writeFileSync(output, `${JSON.stringify(licenses, null, 1)}\n`);
  const missing = licenses.packages.filter((p) => p.notices.length === 0).map((p) => `${p.name} ${p.version}`);
  console.log(`${licenses.packages.length} packages, ${licenses.texts.length} notices`);
  if (missing.length > 0) console.log(`without a notice file (their licence is named): ${missing.join(", ")}`);
}
