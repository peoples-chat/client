// SPDX-License-Identifier: AGPL-3.0-only
import { type FakeArea, type FakeContext, fail, ok } from "../context";

export const subscriptions = (({ subscriptions: state, accounts }: FakeContext) => ({
  activateAccountScope: async (accountRef: string) => {
    const account = accounts.find(accountRef);
    if (account?.unlinked) return fail({ code: "AccountUnlinked", accountRef });
    if (!account || account.signedOut) return fail({ code: "UnknownAccount", accountRef });
    return ok(state.activate(account.accountIdHex));
  },
  deactivateAccountScope: async () => {
    state.deactivate();
    return ok(null);
  },
  closeSubscription: async (subId: string) => {
    state.close(subId);
    return ok(null);
  },
  ackSubscription: async (subId: string) => state.acknowledge(subId),
})) satisfies FakeArea;
