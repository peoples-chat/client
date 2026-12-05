// SPDX-License-Identifier: AGPL-3.0-only
// `node packaging/smoke.ts <package or executable>...`: unpacks each package, looks at its files and opens the app.
// Exits with 1 when something did not work.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { checkPackage } from "./package.ts";

const packages = process.argv.slice(2);
if (packages.length === 0) {
  console.error("usage: node packaging/smoke.ts <package or executable>...");
  process.exit(2);
}
const { version } = JSON.parse(readFileSync(join(import.meta.dirname, "../package.json"), "utf8"));
for (const file of packages) {
  const problems = await checkPackage(file, version);
  console.log(`smoke: ${file}: ${problems.length === 0 ? "opened" : "failed"}`);
  for (const problem of problems) console.error(`  ${problem}`);
  if (problems.length > 0) process.exitCode = 1;
}
