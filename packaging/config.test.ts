// @vitest-environment node
// SPDX-License-Identifier: AGPL-3.0-only
// What the Windows and Linux builds are told: the Tauri files, the desktop entry, the metadata and the waiting CI jobs.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const read = (path: string) => readFileSync(path, "utf8");
const json = (path: string) => JSON.parse(read(path));
const linux = json("src-tauri/tauri.linux.conf.json");
const windows = json("src-tauri/tauri.windows.conf.json");

type Schema = { $ref?: string; allOf?: Schema[]; anyOf?: Schema[]; oneOf?: Schema[]; properties?: Record<string, Schema> };

/** The settings Tauri's own schema does not know. Tauri refuses them, but only when it builds for that system. */
function unknown(value: unknown, schema: Schema, definitions: Record<string, Schema>, path = ""): string[] {
  const objects: Schema[] = [];
  const collect = (part: Schema | undefined) => {
    if (!part) return;
    if (part.$ref) collect(definitions[part.$ref.replace("#/definitions/", "")]);
    if (part.properties) objects.push(part);
    for (const inner of [...(part.allOf ?? []), ...(part.anyOf ?? []), ...(part.oneOf ?? [])]) collect(inner);
  };
  collect(schema);
  if (typeof value !== "object" || value === null || Array.isArray(value) || objects.length === 0) return [];
  return Object.entries(value).flatMap(([key, inner]) => {
    const next = objects.map((object) => object.properties?.[key]).find(Boolean);
    return next ? unknown(inner, next, definitions, `${path}/${key}`) : [`${path}/${key}`];
  });
}

describe("the Tauri files", () => {
  const schema = json("node_modules/@tauri-apps/cli/config.schema.json");

  it.each([
    ["Linux", linux],
    ["Windows", windows],
  ])("for %s have only settings Tauri knows", (_, config) => {
    expect(unknown(config, schema, schema.definitions)).toEqual([]);
  });

  it("notice a setting Tauri does not know", () => {
    const typo = { bundle: { linux: { deb: { sectoin: "net" } } } };
    expect(unknown(typo, schema, schema.definitions)).toEqual(["/bundle/linux/deb/sectoin"]);
  });

  it("build deb, rpm and AppImage on Linux, and the installer on Windows", () => {
    expect(linux.bundle.targets).toEqual(["deb", "rpm", "appimage"]);
    expect(windows.bundle.targets).toEqual(["nsis"]);
  });

  it("install on Windows without an administrator, and fetch WebView2 when it is missing", () => {
    expect(windows.bundle.windows.nsis.installMode).toBe("currentUser");
    expect(windows.bundle.windows.webviewInstallMode.type).toBe("downloadBootstrapper");
  });

  it("hold no signing settings", () => {
    expect(JSON.stringify([linux, windows])).not.toMatch(/sign|certificate|thumbprint|password/i);
  });

  it("point at files that exist", () => {
    const { deb, rpm, appimage } = linux.bundle.linux;
    const sources = [deb, rpm, appimage].flatMap((part) => Object.values<string>(part.files));
    sources.push(deb.desktopTemplate, rpm.desktopTemplate, ...Object.keys(windows.bundle.resources));
    expect(sources.filter((source) => !existsSync(join("src-tauri", source)))).toEqual([]);
  });

  it("put the licence, the notice and the metadata into every Linux package", () => {
    for (const part of ["deb", "rpm", "appimage"]) {
      const sources = Object.values(linux.bundle.linux[part].files);
      expect(sources, part).toEqual(
        expect.arrayContaining(["../LICENSE", "../NOTICE.md", "../packaging/linux/dk.alexandra.peoples.chat.metainfo.xml"]),
      );
    }
    expect(Object.keys(windows.bundle.resources)).toEqual(["../LICENSE", "../NOTICE.md"]);
  });

  it("recommend a Secret Service, where MDK keeps the keys on Linux", () => {
    expect(linux.bundle.linux.deb.recommends).toEqual(["gnome-keyring | keepassxc"]);
    expect(linux.bundle.linux.rpm.recommends).toEqual(["gnome-keyring"]);
  });
});

describe("the desktop entry and the metadata", () => {
  const entry = read("packaging/linux/peoples-chat.desktop");
  const metadata = read("packaging/linux/dk.alexandra.peoples.chat.metainfo.xml");

  it("show the app as White Noise Linux shows its own, and take links once the app declares schemes", () => {
    expect(entry).toContain("GenericName=Secure Messenger");
    expect(entry).toContain("Categories=Network;InstantMessaging;Chat;");
    expect(entry).toContain("Terminal=false");
    expect(entry).toContain("Exec={{exec}}{{exec_arg}}");
    expect(entry).toContain("MimeType={{mime_type}}");
  });

  it("name this app", () => {
    const conf = json("src-tauri/tauri.conf.json");
    expect(metadata).toContain(`<id>${conf.identifier}</id>`);
    // AppStream wants the file named after the component id, which is the app's (#1041).
    const file = `${conf.identifier}.metainfo.xml`;
    for (const part of ["deb", "rpm", "appimage"]) {
      expect(linux.bundle.linux[part].files[`/usr/share/metainfo/${file}`], part).toBe(`../packaging/linux/${file}`);
    }
    expect(metadata).toContain(`<name>${conf.productName}</name>`);
    expect(metadata).toContain(`<launchable type="desktop-id">${conf.productName}.desktop</launchable>`);
    expect(metadata).toContain("<project_license>AGPL-3.0-only</project_license>");
    expect(read("src-tauri/Cargo.toml")).toContain('default-run = "peoples-chat"');
    expect(metadata).toContain("<binary>peoples-chat</binary>");
  });

  it("start with the licence and their White Noise source, in comments", () => {
    // Handlebars comments in the template, so that they are not rendered into the installed entry.
    expect(entry.split("\n").slice(0, 3)).toEqual([
      "{{! SPDX-License-Identifier: AGPL-3.0-only }}",
      "{{! Translated from White Noise Linux: assets/whitenoise-linux.desktop }}",
      "[Desktop Entry]",
    ]);
    expect(metadata.split("\n").slice(1, 3)).toEqual([
      "<!-- SPDX-License-Identifier: AGPL-3.0-only -->",
      "<!-- Translated from White Noise Linux: assets/whitenoise-linux.metainfo.xml -->",
    ]);
  });

  it("use no White Noise name", () => {
    const shown = entry.replace(/\{\{!.*?\}\}/gs, "") + metadata.replace(/<!--.*?-->/gs, "");
    expect(shown).not.toMatch(/white ?noise/i);
  });
});

describe("the waiting CI jobs", () => {
  const jobs = read("docs/release/desktop-builds.yml");
  const active = read(".github/workflows/verify-noise.yml");

  it("run on native runners for every system MDK pins an Odin compiler for", () => {
    const runners = [...jobs.matchAll(/runner: (\S+) \}|runs-on: (windows\S+)/g)].map((match) => match[1] ?? match[2]);
    expect(runners).toEqual(["ubuntu-24.04", "ubuntu-24.04-arm", "windows-latest"]);
  });

  it("use the Node of .node-version and the Linux packages of the active workflow", () => {
    const node = (text: string) => [...text.matchAll(/node-version\S*: (\S+)/g)].map((match) => match[1]);
    expect(read(".node-version")).toMatch(/^\d+\.\d+\.\d+\n$/);
    expect(jobs.match(/uses: actions\/setup-node@/g)).toHaveLength(2);
    expect(node(jobs)).toEqual([".node-version", ".node-version"]);
    // The active workflow is the foreman's: wherever it names a Node, it is this one.
    expect(new Set([...node(jobs), ...node(active)])).toEqual(new Set([".node-version"]));
    const packages = active.match(/apt-get install -y (.*)/)?.[1];
    expect(packages).toBeTruthy();
    expect(jobs).toContain(`apt-get install -y ${packages}`);
  });

  it("verify, build and open the packages in each job, and hold no secret", () => {
    expect(jobs.match(/npm ci$/gm)).toHaveLength(2);
    expect(jobs.match(/npm run verify$/gm)).toHaveLength(2);
    expect(jobs.match(/npm run tauri -- build --ci/g)).toHaveLength(2);
    expect(jobs.match(/node packaging\/smoke\.ts/g)).toHaveLength(2);
    expect(jobs).toMatch(/^permissions:\n {2}contents: read$/m);
    expect(jobs).not.toContain("secrets.");
  });

  it("hand out checksums with the packages, and fail when a package is missing", () => {
    expect(jobs.match(/> SHA256SUMS\.txt/g)).toHaveLength(2);
    expect(jobs.match(/if-no-files-found: error/g)).toHaveLength(2);
  });

  it("give OpenSSL's build a whole perl on Windows", () => {
    expect(jobs).toContain("OPENSSL_SRC_PERL: C:\\Strawberry\\perl\\bin\\perl.exe");
  });

  it("are not active", () => expect(existsSync(".github/workflows/desktop-builds.yml")).toBe(false));
});
