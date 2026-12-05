// SPDX-License-Identifier: AGPL-3.0-only
// Translated from whitenoise-mac/whitenoise-mac/Core/GroupChangeAdvisory.swift
// MDK's advisory refusals of a group change (inviting, removing, admins, profile, picture, timer, ending), and the loop of
// consent and another attempt that every group change runs through. Messages and leaving are never refused this way.
import type { Backend } from "../../../backend/backend";
import { hasCode, unwrap } from "../../../backend/call";
import { t } from "../../../i18n";

export type GroupChangeAdvisory =
  /** This device may be behind its group: a change from here could split it. */
  | "catchingUp"
  /** The group's last change is still owed to one of its relays, or refused by one. */
  | "commitUndelivered";

export function advisoryOf(error: unknown): GroupChangeAdvisory | null {
  if (hasCode(error, "GroupCatchingUp")) return "catchingUp";
  return hasCode(error, "GroupCommitUndelivered") ? "commitUndelivered" : null;
}

export const advisoryTitle = (advisory: GroupChangeAdvisory) =>
  advisory === "catchingUp" ? t("groupLifecycle.catching-up-title") : t("groupLifecycle.undelivered-title");

/** Invitations have the strongest wording: one onto a branch that loses no longer works for who was invited. */
export function advisoryMessage(advisory: GroupChangeAdvisory, isInvite: boolean): string {
  if (advisory === "commitUndelivered") return t("groupLifecycle.undelivered-message");
  return isInvite ? t("groupLifecycle.catching-up-invite") : t("groupLifecycle.catching-up-message");
}

/** A note about the group, shown in place of an error. */
export const advisoryDeclinedMessage = (advisory: GroupChangeAdvisory) =>
  advisory === "catchingUp" ? t("groupLifecycle.catching-up-declined") : t("groupLifecycle.undelivered-declined");

/** The user chose to wait. Nothing was published. */
export class GroupChangeAdvisoryDeclined extends Error {
  readonly advisory: GroupChangeAdvisory;

  constructor(advisory: GroupChangeAdvisory) {
    super(advisory);
    this.name = "GroupChangeAdvisoryDeclined";
    this.advisory = advisory;
  }
}

/** Who asked is gone: nothing is to be shown. */
export class Cancelled extends Error {
  constructor() {
    super("cancelled");
    this.name = "Cancelled";
  }
}

/** Throws when who asked is gone. */
export function checkCancelled(signal: AbortSignal | undefined) {
  if (signal?.aborted) throw new Cancelled();
}

export interface AdvisoryRetry {
  consent(advisory: GroupChangeAdvisory): Promise<boolean>;
  acknowledge(advisory: GroupChangeAdvisory): Promise<unknown>;
  signal?: AbortSignal | undefined;
}

/**
 * Runs `change`, which throws when it fails. After an advisory refusal it asks, acknowledges and runs it again. A change
 * can need both acknowledgements, and each is asked for at most once: a refusal that comes again is thrown.
 */
export async function retryAdvised<Data>(
  change: () => Promise<Data>,
  { consent, acknowledge, signal }: AdvisoryRetry,
): Promise<Data> {
  const acknowledged = new Set<GroupChangeAdvisory>();
  for (;;) {
    try {
      return await change();
    } catch (error) {
      const advisory = advisoryOf(error);
      if (advisory === null || acknowledged.has(advisory)) throw error;
      if (!(await consent(advisory))) throw new GroupChangeAdvisoryDeclined(advisory);
      checkCancelled(signal);
      await acknowledge(advisory);
      acknowledged.add(advisory);
    }
  }
}

/**
 * Consent given during one action of the user that makes several changes, so that they are asked once. Each change is
 * still acknowledged on its own.
 */
export type GroupChangeConsents = Set<GroupChangeAdvisory>;

export interface GroupChangeOptions {
  /** Without one there is nobody to ask: a refusal is as if declined, and never acknowledged for the user. */
  prompter: AdvisoryPrompter | null;
  consents?: GroupChangeConsents | undefined;
  isInvite?: boolean;
  signal?: AbortSignal | undefined;
}

/** What every change of a group runs in. `change` throws when it fails: `() => unwrap(backend.commands.…)`. */
export function performGroupChange<Data>(
  { commands }: Pick<Backend, "commands">,
  scopeId: string,
  groupIdHex: string,
  { prompter, consents, isInvite = false, signal }: GroupChangeOptions,
  change: () => Promise<Data>,
): Promise<Data> {
  return retryAdvised(change, {
    signal,
    async consent(advisory) {
      if (consents?.has(advisory)) return true;
      const approved = (await prompter?.requestConsent(advisory, isInvite, signal)) ?? false;
      if (approved) consents?.add(advisory);
      return approved;
    },
    acknowledge: (advisory) =>
      unwrap(
        advisory === "catchingUp"
          ? commands.acknowledgeGroupCatchingUp(scopeId, groupIdHex)
          : commands.acknowledgeGroupCommitUndelivered(scopeId, groupIdHex),
      ),
  });
}

export interface AdvisoryPrompt {
  id: number;
  advisory: GroupChangeAdvisory;
  isInvite: boolean;
}

/**
 * Holds the one question that waits for an answer; a screen shows it (`subscribe` and `current` are for
 * `useSyncExternalStore`). Belongs to one account's scope: call `cancelPending` when that ends.
 */
export class AdvisoryPrompter {
  #prompt: AdvisoryPrompt | null = null;
  #answer: ((approved: boolean) => void) | null = null;
  #lastId = 0;
  readonly #listeners = new Set<() => void>();

  readonly subscribe = (listener: () => void) => {
    this.#listeners.add(listener);
    return () => void this.#listeners.delete(listener);
  };

  readonly current = () => this.#prompt;

  requestConsent(advisory: GroupChangeAdvisory, isInvite: boolean, signal?: AbortSignal): Promise<boolean> {
    if (signal?.aborted) return Promise.resolve(false);
    // A newer question never leaves an older one waiting.
    this.cancelPending();
    const id = ++this.#lastId;
    return new Promise((resolve) => {
      const cancel = () => this.resolve(id, false);
      signal?.addEventListener("abort", cancel, { once: true });
      this.#answer = (approved) => {
        signal?.removeEventListener("abort", cancel);
        resolve(approved);
      };
      this.#show({ id, advisory, isInvite });
    });
  }

  /** Answers only the question it was shown for: a late dismissal of one does not answer the next. */
  resolve(id: number, approved: boolean) {
    const answer = this.#answer;
    if (this.#prompt?.id !== id || !answer) return;
    this.#answer = null;
    this.#show(null);
    answer(approved);
  }

  cancelPending() {
    if (this.#prompt) this.resolve(this.#prompt.id, false);
  }

  #show(prompt: AdvisoryPrompt | null) {
    this.#prompt = prompt;
    for (const listener of [...this.#listeners]) listener();
  }
}
