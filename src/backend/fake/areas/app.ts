// SPDX-License-Identifier: AGPL-3.0-only
import type { FakeArea } from "../context";

/** The core's (`limits`): `src/backend/accounts.test.ts` holds them against it. */
export const fakeLimits = { keyPasswordMinimum: 12, pollOptionsMinimum: 2, pollOptionsMaximum: 10, messageLengthMaximum: 8000 };

export const app = (() => ({
  appInfo: async () => ({ version: "0.1.0", mdkVersion: "0.24.0", mdkCommit: "0".repeat(40) }),
  limits: async () => fakeLimits,
})) satisfies FakeArea;
