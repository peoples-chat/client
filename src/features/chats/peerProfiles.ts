// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Chats/ChatsListViewModel.swift (scheduleRowEnrichment: a
// direct chat's peer has their profile warmed) and Core/ProfileStore.swift (scheduleProfileRefresh,
// runProfileFetchQueue and the negative refresh cooldown)
// The other person of a direct chat whose profile this device does not have, as on a newly linked device that brought
// the chat with it: their profile is fetched, so that MDK can name the row. One that is not found is asked for again after
// a minute, then after twice as long each time, at most an hour.
import { useEffect } from "react";
import type { Commands, PresentedChatRow } from "../../backend/backend";
import { useBackend } from "../../backend/context";

const initialCooldownMs = 60_000;
const maximumCooldownMs = 3_600_000;
const maximumCooldownEntries = 1024;

/** As `negativeRefreshCooldown(forAttempt:)`. */
export function cooldownMs(attempt: number): number {
  const shift = Math.min(Math.max(0, attempt - 1), 10);
  return Math.min(initialCooldownMs * 2 ** shift, maximumCooldownMs);
}

/** The peers whose profile a row lacks: MDK fell back for a direct chat's title. */
export function peersToWarm(rows: readonly PresentedChatRow[]): string[] {
  const peers = new Set<string>();
  for (const { row, presentation } of rows) {
    if (row.conversationKind !== "direct" || presentation.titleSource !== "peerFallback") continue;
    if (presentation.peerId) peers.add(presentation.peerId.toLowerCase());
  }
  return [...peers];
}

/** One queue for each back end: which profiles are being fetched, and which were not found and when to ask again. */
export class ProfileWarmup {
  private readonly fetching = new Set<string>();
  private readonly cooldowns = new Map<string, { attempts: number; retryAt: number }>();

  constructor(
    private readonly refresh: Commands["refreshProfile"],
    private readonly now: () => number = Date.now,
  ) {}

  warm(accountIdHex: string): void {
    const id = accountIdHex.toLowerCase();
    if (this.fetching.has(id) || this.inCooldown(id)) return;
    this.fetching.add(id);
    void this.refresh(id)
      .then(
        (answer) => {
          if (answer.status !== "ok") return;
          // Nobody could be asked: that is not a profile that was not found, so it is not held back.
          if (answer.data.profile !== null) this.cooldowns.delete(id);
          else this.recordNotFound(id);
        },
        () => {},
      )
      .finally(() => this.fetching.delete(id));
  }

  private inCooldown(id: string): boolean {
    const state = this.cooldowns.get(id);
    return state !== undefined && this.now() < state.retryAt;
  }

  private recordNotFound(id: string) {
    const now = this.now();
    const attempts = (this.cooldowns.get(id)?.attempts ?? 0) + 1;
    this.cooldowns.set(id, { attempts, retryAt: now + cooldownMs(attempts) });
    if (this.cooldowns.size <= maximumCooldownEntries) return;
    for (const [key, state] of this.cooldowns) if (state.retryAt <= now) this.cooldowns.delete(key);
    const overflow = this.cooldowns.size - maximumCooldownEntries;
    if (overflow <= 0) return;
    const oldest = [...this.cooldowns].sort(([, a], [, b]) => a.retryAt - b.retryAt).slice(0, overflow);
    for (const [key] of oldest) this.cooldowns.delete(key);
  }
}

const warmups = new WeakMap<Commands, ProfileWarmup>();

function warmupOf(commands: Commands): ProfileWarmup {
  let warmup = warmups.get(commands);
  if (!warmup) {
    warmup = new ProfileWarmup((memberRef) => commands.refreshProfile(memberRef));
    warmups.set(commands, warmup);
  }
  return warmup;
}

/**
 * Asks for the profiles the rows the list shows lack, each time the rows change: what is being fetched or was just not
 * found is not asked for again. MDK names the rows again once the profile is in its directory.
 */
export function useWarmPeerProfiles(rows: readonly PresentedChatRow[] | undefined) {
  const { commands } = useBackend();
  useEffect(() => {
    if (!rows) return;
    const warmup = warmupOf(commands);
    for (const id of peersToWarm(rows)) warmup.warm(id);
  }, [commands, rows]);
}
