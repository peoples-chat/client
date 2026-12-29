// SPDX-License-Identifier: AGPL-3.0-only
// The background connection: only an Android phone has one. Its rules are those of
// core/crates/domain/src/notify/background/delivery.rs; the device allows notifications and takes the service, unless a
// test's overrides say otherwise.
import type { BackgroundConnection, BackgroundErrorCode } from "../../backend";
import type { FakeArea, FakeContext } from "../context";

const failure = (code: BackgroundErrorCode) => ({ status: "error" as const, error: { code } });
const success = (data: BackgroundConnection) => ({ status: "ok" as const, data });

export const background = (({ phone }: FakeContext) => {
  const available = phone?.system === "android";
  // On until turned off, as in White Noise.
  let enabled = true;
  const status = (): BackgroundConnection => ({ available, enabled: available && enabled, notificationsAllowed: available });
  return {
    backgroundConnection: async () => success(status()),
    setBackgroundConnectionEnabled: async (accountRef: string | null, next: boolean) => {
      if (!available) return failure("backgroundUnavailable");
      if (!accountRef) return failure("noActiveAccount");
      enabled = next;
      return success(status());
    },
  };
}) satisfies FakeArea;
