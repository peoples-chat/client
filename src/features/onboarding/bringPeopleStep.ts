// SPDX-License-Identifier: AGPL-3.0-only
// Not translated: White Noise has no "Bring your people" step (#397).
export const bringPeopleKey = "onboarding.bringPeople";

/**
 * "Bring your people", step 2 of a sign-up on a phone (#397), which White Noise does not have: owed by the account the
 * sign-up made until it is shared from or put off. A restart during the step returns to it once, and not again.
 */
export interface BringPeopleStep {
  /** The account it is owed by, or `null`. */
  owed(): string | null;
  owe(accountIdHex: string): void;
  /** Shared, or put off. */
  done(): void;
}

/** Reads what an earlier run left once, now: a step that was there is owed once more, and the next start forgets it. */
export function createBringPeopleStep(
  storage: () => Pick<Storage, "getItem" | "setItem" | "removeItem"> = () => localStorage,
): BringPeopleStep {
  const write = (record: { accountIdHex: string; returned: boolean } | null) => {
    try {
      if (record) storage().setItem(bringPeopleKey, JSON.stringify(record));
      else storage().removeItem(bringPeopleKey);
    } catch {
      // A step that cannot be kept is only shown in this run.
    }
  };
  let owed: string | null = null;
  try {
    const record: unknown = JSON.parse(storage().getItem(bringPeopleKey) ?? "null");
    const { accountIdHex, returned } = (record ?? {}) as { accountIdHex?: unknown; returned?: unknown };
    if (typeof accountIdHex === "string" && returned === false) owed = accountIdHex;
  } catch {
    // Unreadable: nothing is owed.
  }
  write(owed === null ? null : { accountIdHex: owed, returned: true });
  return {
    owed: () => owed,
    owe(accountIdHex) {
      owed = accountIdHex;
      write({ accountIdHex, returned: false });
    },
    done() {
      owed = null;
      write(null);
    },
  };
}
