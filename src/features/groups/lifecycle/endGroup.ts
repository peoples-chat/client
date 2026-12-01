// SPDX-License-Identifier: AGPL-3.0-only
// Translated from whitenoise-mac/whitenoise-mac/Features/GroupDisband/GroupDisbandViewModel.swift
// Ends one group, and clears the record of an attempt that failed. It holds only the action's own progress; what the group
// is afterwards is read again.
import type { Backend, DisbandRequest } from "../../../backend/backend";
import { unwrap } from "../../../backend/call";
import { t, userFacingError } from "../../../i18n";
import {
  type AdvisoryPrompter,
  advisoryDeclinedMessage,
  advisoryTitle,
  Cancelled,
  GroupChangeAdvisoryDeclined,
  type GroupChangeConsents,
  performGroupChange,
} from "./advisory";
import {
  blockerMessage,
  canEndGroup,
  disbandState,
  endGroupErrorMessage,
  type GroupDisbandState,
  mergingRequest,
  reportsRequest,
} from "./disband";

export interface LifecycleAlert {
  title: string;
  message: string;
}

export interface GroupEndingHooks {
  /** Another change of the group is under way: ending waits its turn. */
  isOtherChangeInFlight?: () => boolean;
  /** Reads the group again. After every attempt: making it one that can be ended may have worked when ending did not. */
  groupDidChange?: () => Promise<void>;
  /**
   * A run starts, and stops once `groupDidChange` is done. For what is outside the group's own screen (leaving several
   * chats, a row's menu): it holds its own changes meanwhile.
   */
  onEndingChanged?: (isEnding: boolean) => void;
  signal?: AbortSignal;
}

/** Where the action stands. A change replaces it. */
export interface GroupEndingProgress {
  readonly isEnding: boolean;
  readonly isDismissingFailure: boolean;
  /** Why the last action stopped. The screen clears it. */
  readonly alert: LifecycleAlert | null;
  /** What `disbandGroup` answered, until the group's own state has it. */
  readonly accepted: DisbandRequest | null;
}

/** `subscribe` and `current` are for `useSyncExternalStore`. */
export class GroupEnding {
  #progress: GroupEndingProgress = { isEnding: false, isDismissingFailure: false, alert: null, accepted: null };
  readonly #listeners = new Set<() => void>();

  readonly #backend: Pick<Backend, "commands">;
  readonly #scopeId: string;
  readonly #groupIdHex: string;
  readonly #hooks: GroupEndingHooks;

  constructor(backend: Pick<Backend, "commands">, scopeId: string, groupIdHex: string, hooks: GroupEndingHooks = {}) {
    this.#backend = backend;
    this.#scopeId = scopeId;
    this.#groupIdHex = groupIdHex;
    this.#hooks = hooks;
  }

  readonly subscribe = (listener: () => void) => {
    this.#listeners.add(listener);
    return () => void this.#listeners.delete(listener);
  };

  readonly current = () => this.#progress;

  get isBusy() {
    return this.#progress.isEnding || this.#progress.isDismissingFailure;
  }

  get alert() {
    return this.#progress.alert;
  }

  clearAlert() {
    if (this.#progress.alert) this.#update({ alert: null });
  }

  /** The state as a screen shows it. */
  reconciled(state: GroupDisbandState): GroupDisbandState {
    return mergingRequest(state, this.#progress.accepted);
  }

  /**
   * Call with every state that was read, in an effect. Held longer, the request would show again after a failure was
   * dismissed.
   */
  snapshotDidChange(state: GroupDisbandState) {
    if (this.#progress.accepted && reportsRequest(state)) this.#update({ accepted: null });
  }

  #update(change: Partial<GroupEndingProgress>) {
    this.#progress = { ...this.#progress, ...change };
    for (const listener of [...this.#listeners]) listener();
  }

  #setEnding(isEnding: boolean) {
    this.#update({ isEnding });
    this.#hooks.onEndingChanged?.(isEnding);
  }

  /**
   * Makes the group one that can be ended when it has to be, and ends it. One question covers both. True: MDK accepted it,
   * so it is ending, not ended. False: `alert` says why, unless who asked is gone.
   */
  async endGroup(state: GroupDisbandState, prompter: AdvisoryPrompter | null): Promise<boolean> {
    if (this.isBusy || this.#hooks.isOtherChangeInFlight?.()) return false;
    this.#setEnding(true);
    try {
      const accepted = await this.#end(state, prompter);
      await this.#hooks.groupDidChange?.();
      return accepted;
    } finally {
      this.#setEnding(false);
    }
  }

  async #end(state: GroupDisbandState, prompter: AdvisoryPrompter | null): Promise<boolean> {
    if (!canEndGroup(state)) return this.#cannotEnd(state);
    const { commands } = this.#backend;
    const [scopeId, groupIdHex] = [this.#scopeId, this.#groupIdHex];
    const consents: GroupChangeConsents = new Set();
    const { signal } = this.#hooks;
    const change = <Data>(run: () => Promise<Data>) =>
      performGroupChange(this.#backend, scopeId, groupIdHex, { prompter, consents, signal }, run);
    try {
      let current = state;
      if (!current.canDisband) {
        const enabled = await change(() => unwrap(commands.enableGroupDisbanding(scopeId, groupIdHex)));
        current = disbandState(enabled.managementState, enabled.details.group);
      }
      if (!current.canDisband) return this.#cannotEnd(current);
      this.#update({ accepted: await change(() => unwrap(commands.disbandGroup(scopeId, groupIdHex))) });
      return true;
    } catch (error) {
      if (error instanceof Cancelled || signal?.aborted) return false;
      // Choosing to wait is a note about the group, not a failure to end it.
      const alert =
        error instanceof GroupChangeAdvisoryDeclined
          ? { title: advisoryTitle(error.advisory), message: advisoryDeclinedMessage(error.advisory) }
          : { title: t("groupLifecycle.end-failed"), message: endGroupErrorMessage(error) };
      this.#update({ alert });
      return false;
    }
  }

  #cannotEnd(state: GroupDisbandState): false {
    const message = blockerMessage(state) ?? t("groupLifecycle.end-not-now");
    this.#update({ alert: { title: t("groupLifecycle.end-failed"), message } });
    return false;
  }

  /** Clears a failed request the user has read. Whether there was one. */
  async dismissFailure(): Promise<boolean> {
    if (this.isBusy) return false;
    this.#update({ isDismissingFailure: true });
    try {
      const { commands } = this.#backend;
      const cleared = await unwrap(commands.acknowledgeDisbandFailure(this.#scopeId, this.#groupIdHex));
      if (cleared) this.#update({ accepted: null });
      return cleared;
    } catch (error) {
      if (!this.#hooks.signal?.aborted) {
        this.#update({ alert: { title: t("groupLifecycle.end-dismiss-failed"), message: userFacingError(error) } });
      }
      return false;
    } finally {
      this.#update({ isDismissingFailure: false });
    }
  }
}
