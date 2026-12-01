// SPDX-License-Identifier: AGPL-3.0-only
// Starts the installed app on a simulator the way a user does, again and again, and looks whether it stays up:
// `node scripts/plain-launches.ts <simulator> [times] [seconds]`. The app gets no variable except PEOPLES_CHAT_RELAY.
import { spawnSync } from "node:child_process";
import { setTimeout as wait } from "node:timers/promises";

const id = "chat.peoples.app";
const [simulator, times = "10", seconds = "5"] = process.argv.slice(2);
if (!simulator) {
  console.error("usage: node scripts/plain-launches.ts <simulator> [times] [seconds]");
  process.exit(2);
}

const env: Record<string, string | undefined> = { ...process.env };
// simctl passes on what starts with SIMCTL_CHILD_, and nothing else.
for (const name of Object.keys(env)) if (name.startsWith("SIMCTL_CHILD_")) delete env[name];
if (process.env.PEOPLES_CHAT_RELAY) env.SIMCTL_CHILD_PEOPLES_CHAT_RELAY = process.env.PEOPLES_CHAT_RELAY;
const simctl = (...args: string[]) => spawnSync("xcrun", ["simctl", ...args], { env, encoding: "utf8" });

let ended = 0;
for (let launch = 1; launch <= Number(times); launch += 1) {
  simctl("terminate", simulator, id);
  const started = simctl("launch", simulator, id);
  const pid = /: (\d+)\s*$/.exec(started.stdout)?.[1];
  await wait(Number(seconds) * 1000);
  // A simulator's processes are this Mac's.
  const up = pid !== undefined && spawnSync("ps", ["-p", pid, "-o", "pid="]).status === 0;
  if (!up) ended += 1;
  console.log(`launch ${launch}: process ${pid ?? `not started: ${started.stderr.trim()}`}, after ${seconds} s ${up ? "up" : "ENDED"}`);
}
simctl("terminate", simulator, id);
console.log(`${Number(times) - ended} of ${times} stayed up`);
process.exit(ended ? 1 : 0);
