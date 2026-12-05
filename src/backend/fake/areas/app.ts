// SPDX-License-Identifier: AGPL-3.0-only
import type { FakeArea } from "../context";

export const app = (() => ({
  appInfo: async () => ({ version: "0.1.0", mdkVersion: "0.19.0", mdkCommit: "0".repeat(40) }),
})) satisfies FakeArea;
