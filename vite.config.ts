// SPDX-License-Identifier: AGPL-3.0-only
import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

// `bunx tauri ios dev` and `android dev` set this to the address a phone can reach.
const host = process.env.TAURI_DEV_HOST;

export default defineConfig({
  plugins: [react()],
  clearScreen: false,
  server: { port: 1420, strictPort: true, host: host || false, watch: { ignored: ["**/src-tauri/**"] } },
  build: { target: "es2022" },
  test: {
    environment: "jsdom",
    include: ["{src,packaging}/**/*.test.{ts,tsx}"],
    setupFiles: ["tests/setup.ts"],
    // Several agents build at the same time, and some tests start programs: five seconds is not always enough. No test
    // measures how fast something is.
    testTimeout: 60_000,
    hookTimeout: 60_000,
    // As `findBy` and `waitFor` in tests/setup.ts. `vi.waitFor` has no such setting: use `expect.poll`.
    expect: { poll: { timeout: 10_000 } },
  },
});
