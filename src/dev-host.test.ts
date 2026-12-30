// @vitest-environment node
// SPDX-License-Identifier: AGPL-3.0-only
// scripts/dev-host.ts: how the dev host is built and started for `npm run dev:host` and `npm run test:host`. No test
// here builds or starts it: `npm run test:host` does.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { buildArguments, hostArguments, LISTENING, listeningPort, PROFILE } from "../scripts/dev-host";

const read = (path: string) => readFileSync(path, "utf8");
const scripts: Record<string, string> = JSON.parse(read("package.json")).scripts;

describe("the dev host's scripts", () => {
  it("are npm scripts", () => {
    expect(scripts["dev:host"]).toBe("node scripts/dev-host.ts");
    expect(scripts["test:host"]).toBe("node scripts/test-host.ts");
  });

  it("build the one crate with the feature the program is behind", () => {
    expect(buildArguments.slice(0, 7)).toEqual(["build", "--manifest-path", "src-tauri/Cargo.toml", "-p", "pc-devhost", "--features", "host"]);
    const manifest = read("core/crates/devhost/Cargo.toml");
    expect(manifest).toMatch(/\[\[bin\]\]\nname = "pc-devhost"\nrequired-features = \["host"\]/);
  });

  it("build it with a profile of its own, whose dependencies are optimized", () => {
    expect(buildArguments.slice(7)).toEqual(["--profile", PROFILE]);
    const workspace = read("src-tauri/Cargo.toml");
    expect(workspace).toContain(`[profile.${PROFILE}]\ninherits = "dev"\n`);
    expect(workspace).toContain(`[profile.${PROFILE}.package."*"]\nopt-level = 3\n`);
    // Not in `dev`: every test program's dependencies would be built again.
    expect(workspace).not.toMatch(/\[profile\.dev\.package\."\*"\]\n(?:[a-z-]+ = .+\n)*opt-level/);
  });

  it("start it on a free port, to end when what started it does", () => {
    expect(hostArguments).toEqual(["--port", "0", "--until-input-closes"]);
    const program = read("core/crates/devhost/src/main.rs");
    for (const argument of ["--port", "--until-input-closes"]) expect(program).toContain(`"${argument}"`);
  });

  it("read the port from the line the program prints", () => {
    const host = read("core/crates/devhost/src/host/mod.rs");
    const said = host.match(/pub const LISTENING: &str = "([^"]+)";/)?.[1];
    expect(said).toBeDefined();
    expect(host).toContain('writeln!(out, "{LISTENING}http://{}", listener.local_addr()?)?;');
    expect(LISTENING).toBe(`${said}http://127.0.0.1:`);

    expect(listeningPort("pc-devhost: listening on http://127.0.0.1:53811")).toBe(53811);
    expect(listeningPort("pc-devhost: listening on http://127.0.0.1:53811\r")).toBe(53811);
    expect(listeningPort("pc-devhost: listening on http://127.0.0.1:0")).toBeNull();
    expect(listeningPort("pc-devhost: listening on http://127.0.0.1:x")).toBeNull();
    expect(listeningPort("a world was made")).toBeNull();
  });
});
