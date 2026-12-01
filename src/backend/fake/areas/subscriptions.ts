// SPDX-License-Identifier: AGPL-3.0-only
import { type FakeArea, type FakeContext, fail, ok } from "../context";
import { findPerson } from "./people";

/** Everybody in `fakePeople` has an account. */
export const subscriptions = (({ subscriptions: state }: FakeContext) => ({
  activateAccountScope: async (accountRef: string) => {
    const account = findPerson(accountRef);
    return account ? ok(state.activate(account.accountIdHex)) : fail({ code: "UnknownAccount", accountRef });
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
