// SPDX-License-Identifier: AGPL-3.0-only
// `xcrun simctl list … devices … --json`, with the simulator in PC_SIMULATOR only. Called by ./xcrun.
import { spawnSync } from "node:child_process";

/** simctl's list without the other devices. */
export function only(json: string, udid: string): string {
  const list = JSON.parse(json);
  for (const runtime of Object.keys(list.devices)) {
    list.devices[runtime] = list.devices[runtime].filter((device: { udid: string }) => device.udid === udid);
  }
  return JSON.stringify(list);
}

if (process.argv[1]?.endsWith("only.ts")) {
  const { status, stdout } = spawnSync("/usr/bin/xcrun", process.argv.slice(2), {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "inherit"],
    maxBuffer: 64 * 1024 * 1024,
  });
  if (status !== 0) process.exit(status ?? 1);
  console.log(only(stdout, process.env.PC_SIMULATOR ?? ""));
}
