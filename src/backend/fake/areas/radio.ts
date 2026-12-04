// SPDX-License-Identifier: AGPL-3.0-only
// The rules are those of src-tauri/src/radio/ (docs/radio.md, "Reach, path and confirmation"). White Noise has no radio.
// The fake has no radio until pairing comes (#1031): every chat goes by the internet, nothing travelled by radio, and the
// radio's changes say only `radio` when opened.
import type { ChannelId, ChatReachView, MessageRadio, RadioChange, RadioState } from "../../backend";
import { type FakeArea, type FakeContext, ok } from "../context";
import { scopedCommands } from "../scoped";

/** The airtime the app may use for the user's messages in any hour, as `HOURLY_AIRTIME` in src-tauri/src/radio/airtime.rs. */
export const HOURLY_AIRTIME_MS = 36_000;
/** As `RadioChanges::IN_FLIGHT` in src-tauri/src/radio/scope.rs. */
const CHANGES_IN_FLIGHT = 16;

export const radio = ((context: FakeContext) => {
  const { subscriptions } = context;
  const { inScope, inChat } = scopedCommands(context);

  return {
    async radioState(scopeId: string) {
      return inScope<RadioState>(scopeId, false, () =>
        ok({
          radio: null,
          airtime: { usedMs: 0, capMs: HOURLY_AIRTIME_MS, left: true, freesAtMs: null },
          transmissions: [],
        }),
      );
    },
    async chatReach(scopeId: string, groupIdHex: string) {
      return inChat<ChatReachView>(scopeId, groupIdHex, false, () => ok({ reach: "internet", radioIssue: null }));
    },
    async radioMessages(scopeId: string, groupIdHex: string) {
      return inChat<MessageRadio[]>(scopeId, groupIdHex, false, () => ok([]));
    },
    async openRadioChanges(scopeId: string, channel: ChannelId) {
      const snapshot: RadioChange = { kind: "radio" };
      return subscriptions.openSubscription(scopeId, channel, snapshot, CHANGES_IN_FLIGHT);
    },
  };
}) satisfies FakeArea;
