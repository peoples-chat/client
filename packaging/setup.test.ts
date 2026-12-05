// @vitest-environment node
// SPDX-License-Identifier: AGPL-3.0-only
// scripts/setup.sh on Windows, with stand-ins for the programs it calls: uname, curl, sha256sum, cygpath and PowerShell.
import { spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const CHECKSUM = "b6b2e426a8b6f147b74ec7e18bef8df27cf40fe16193159df7ca09a0cc0c2011";

describe.skipIf(process.platform === "win32")("scripts/setup.sh in Git Bash", () => {
  let root: string;
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "peoples-chat-setup-"));
    for (const folder of ["scripts", "bin"]) mkdirSync(join(root, folder));
    copyFileSync("scripts/setup.sh", join(root, "scripts/setup.sh"));
    chmodSync(join(root, "scripts/setup.sh"), 0o755);
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  function program(name: string, body: string) {
    writeFileSync(join(root, "bin", name), `#!/bin/bash\n${body}\n`);
    chmodSync(join(root, "bin", name), 0o755);
  }

  function setup({ machine = "x86_64", checksum = CHECKSUM, odin = "dev-2026-10:84bc3fc" } = {}) {
    program("uname", `[[ "$1" == -m ]] && echo ${machine} || echo MINGW64_NT-10.0-26100`);
    program(
      "curl",
      `printf '%s\\n' "$@" >> "${root}/curl.log"; while (( $# )); do [[ "$1" == --output ]] && echo zip > "$2"; shift; done`,
    );
    program("sha256sum", `echo "${checksum}  $1"`);
    program("cygpath", 'echo "$2"');
    program(
      "powershell.exe",
      `printf '#!/bin/bash\\necho "odin version ${odin}"\\n' > "$ODIN_UNPACK/odin.exe"; chmod +x "$ODIN_UNPACK/odin.exe"; touch "${root}/unpacked"`,
    );
    return spawnSync("/bin/bash", [join(root, "scripts/setup.sh")], {
      encoding: "utf8",
      env: { ...process.env, PATH: `${join(root, "bin")}:/usr/bin:/bin` },
    });
  }

  it("installs the pinned Windows Odin, and does nothing the second time", () => {
    const first = setup();
    expect(first.stderr).toBe("");
    expect(first.status).toBe(0);
    expect(existsSync(join(root, ".tools/odin/odin.exe"))).toBe(true);
    const log = readFileSync(join(root, "curl.log"), "utf8").split("\n");
    expect(log).toContain(
      "https://github.com/odin-lang/Odin/releases/download/dev-2026-10/odin-windows-amd64-dev-2026-10.zip",
    );
    expect(log).toContain("--ssl-revoke-best-effort");

    const second = setup();
    expect(second.stdout).toContain("is installed");
    expect(readFileSync(join(root, "curl.log"), "utf8").split("\n")).toEqual(log);
  });

  it("refuses an archive with another checksum before unpacking it", () => {
    const result = setup({ checksum: "0".repeat(64) });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(`expected ${CHECKSUM}`);
    expect(existsSync(join(root, "unpacked"))).toBe(false);
    expect(existsSync(join(root, ".tools/odin"))).toBe(false);
  });

  it("refuses a compiler of another version", () => {
    const result = setup({ odin: "dev-2026-09:0000000" });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("is not Odin dev-2026-10 at 84bc3fc");
    expect(existsSync(join(root, ".tools/odin"))).toBe(false);
  });

  it("refuses Windows on ARM, for which MDK pins no Odin", () => {
    const result = setup({ machine: "aarch64" });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("MDK pins no Odin build");
    expect(existsSync(join(root, "curl.log"))).toBe(false);
  });
});
