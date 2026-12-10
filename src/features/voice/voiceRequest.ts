// SPDX-License-Identifier: AGPL-3.0-only
// "Voice message" of a call that failed (UI spec U27, board 7.8.4): the chat opens with the recorder ready. White Noise has
// no calls; the call screen asks here, and the chat's composer (useVoice.tsx) starts a recording that needs no holding,
// as a press of its mic by keyboard does.

interface VoiceRequest {
  scopeId: string;
  groupIdHex: string;
}

let pending: VoiceRequest | null = null;
const listeners = new Set<() => void>();

const settle = (next: VoiceRequest | null) => {
  pending = next;
  for (const listener of listeners) listener();
};

/** The chat `groupIdHex` of the account `scopeId` is to start a voice message when its composer is ready. One at a time. */
export function requestVoiceMessage(scopeId: string, groupIdHex: string): void {
  settle({ scopeId, groupIdHex });
}

export function subscribeVoiceRequest(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Whether a voice message is asked for in this chat. */
export const isVoiceRequested = (scopeId: string, groupIdHex: string | undefined): boolean =>
  pending !== null && pending.scopeId === scopeId && pending.groupIdHex === groupIdHex;

/** Takes the request of this chat: true once, when there was one. */
export function takeVoiceRequest(scopeId: string, groupIdHex: string | undefined): boolean {
  if (!isVoiceRequested(scopeId, groupIdHex)) return false;
  settle(null);
  return true;
}
