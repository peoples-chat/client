// SPDX-License-Identifier: AGPL-3.0-only
// Imports White Noise's catalogue into the language files:
//   node src/i18n/locales/run-import.ts <whitenoise-ios>/Shared/Localizable.xcstrings
// Node runs this file; Vite loads import.ts, whose imports name no extension, as the app's build does.
import { join } from "node:path";
import { runnerImport } from "vite";

const path = process.argv[2];
if (!path) {
  console.error("usage: node src/i18n/locales/run-import.ts <Localizable.xcstrings>");
  process.exit(2);
}
const importer = join(import.meta.dirname, "import.ts");
const { module } = await runnerImport<typeof import("./import.ts")>(importer, { configFile: false, logLevel: "error" });
console.log(module.run(path, import.meta.dirname));
