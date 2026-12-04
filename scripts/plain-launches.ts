// SPDX-License-Identifier: AGPL-3.0-only
// Starts the installed app on a simulator the way a user does, again and again, and looks whether it stays up:
// `node scripts/plain-launches.ts <simulator> [times] [seconds] [--relay <address>]`. The app gets no variable except
// PEOPLES_CHAT_RELAY: from --relay, else from this script's own environment.
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { DevError, localRelay, relayVariable, simulatorRelayVariable, takeRelay } from "./dev.ts";
import { identifier } from "./tauri-config.ts";

const id = identifier(join(import.meta.dirname, ".."), "ios");
const usage = "usage: node scripts/plain-launches.ts <simulator> [times] [seconds] [--relay ws://127.0.0.1:<port>]";

export interface Launches {
  simulator: string;
  times: number;
  seconds: number;
  relay?: string;
}

/** The arguments; the relay of --relay, else the one in PEOPLES_CHAT_RELAY, checked the same way. */
export function launchArguments(args: string[], env: Record<string, string | undefined>): Launches {
  const { relay, rest } = takeRelay(args);
  const [simulator, times = "10", seconds = "5", ...more] = rest;
  if (!simulator || simulator.startsWith("-") || more.length) throw new DevError(usage);
  const count = (text: string) => {
    if (!/^\d+$/.test(text)) throw new DevError(usage);
    return Number(text);
  };
  const given = relay ?? (env[relayVariable] ? localRelay(env[relayVariable], relayVariable) : undefined);
  return { simulator, times: count(times), seconds: count(seconds), relay: given };
}

/** What simctl runs with: none of the SIMCTL_CHILD_ variables of this shell, and the relay, if there is one. */
export function simctlEnvironment(env: Record<string, string | undefined>, relay?: string): Record<string, string | undefined> {
  const result = { ...env };
  // simctl passes on what starts with SIMCTL_CHILD_, and nothing else.
  for (const name of Object.keys(result)) if (name.startsWith("SIMCTL_CHILD_")) delete result[name];
  if (relay !== undefined) result[simulatorRelayVariable] = relay;
  return result;
}

async function main() {
  const { simulator, times, seconds, relay } = launchArguments(process.argv.slice(2), process.env);
  const env = simctlEnvironment(process.env, relay);
  const simctl = (...args: string[]) => spawnSync("xcrun", ["simctl", ...args], { env, encoding: "utf8" });
  if (relay !== undefined) console.log(`relay: ${relay} only`);

  let ended = 0;
  for (let launch = 1; launch <= times; launch += 1) {
    simctl("terminate", simulator, id);
    const started = simctl("launch", simulator, id);
    const pid = /: (\d+)\s*$/.exec(started.stdout ?? "")?.[1];
    await wait(seconds * 1000);
    // A simulator's processes are this Mac's.
    const up = pid !== undefined && spawnSync("ps", ["-p", pid, "-o", "pid="]).status === 0;
    if (!up) ended += 1;
    console.log(`launch ${launch}: process ${pid ?? `not started: ${(started.stderr ?? "").trim()}`}, after ${seconds} s ${up ? "up" : "ENDED"}`);
  }
  simctl("terminate", simulator, id);
  console.log(`${times - ended} of ${times} stayed up`);
  process.exit(ended ? 1 : 0);
}

if (process.argv[1]?.endsWith("scripts/plain-launches.ts")) {
  main().catch((error) => {
    if (!(error instanceof DevError)) throw error;
    console.error(`plain-launches: ${error.message}`);
    process.exit(2);
  });
}
