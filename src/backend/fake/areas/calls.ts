// SPDX-License-Identifier: AGPL-3.0-only
// The rules are those of src-tauri/src/calls/machine.rs (docs/calls.md), translated from Pika's call_control.rs. White
// Noise has no calls. Nobody answers in the fake: a call rings until it is hung up or 30 seconds have passed.
import type { Call, CallList, CallProblem, CallSignal, ChannelId } from "../../backend";
import { type FakeArea, type FakeContext, fail, ok } from "../context";
import { scopedCommands } from "../scoped";

/** As `RING_TIMEOUT_MS` in src-tauri/src/calls/machine.rs: Pika's offer timeout. */
export const RING_TIMEOUT_MS = 30_000;

interface Entry {
  call: Call;
  sentDescription: boolean;
  candidateMessages: number;
}

const refuse = (problem: CallProblem) => fail({ code: "Call", problem });
const live = (call: Call) => call.state.type !== "ended";

export const calls = ((context: FakeContext) => {
  const { subscriptions } = context;
  const { inScope, inChat } = scopedCommands(context);
  const byAccount = new Map<string, Entry[]>();
  const followers = new Map<string, string>();

  const entriesOf = (accountIdHex: string) => {
    let entries = byAccount.get(accountIdHex);
    if (!entries) byAccount.set(accountIdHex, (entries = []));
    return entries;
  };
  const listOf = (accountIdHex: string): CallList => ({ calls: entriesOf(accountIdHex).map(({ call }) => call) });
  const changed = (accountIdHex: string) => {
    for (const [subId, account] of followers) {
      if (account === accountIdHex) subscriptions.sendUpdate(subId, { latest: () => listOf(accountIdHex) });
    }
  };
  const end = (accountIdHex: string, entry: Entry, reason: string) => {
    entry.call = { ...entry.call, state: { type: "ended", reason } };
    changed(accountIdHex);
  };
  const liveCall = (accountIdHex: string, callId: string) =>
    entriesOf(accountIdHex).find(({ call }) => call.callId === callId && live(call));

  return {
    async startCall(scopeId: string, groupIdHex: string, video: boolean) {
      return inChat<Call>(scopeId, groupIdHex, true, (accountIdHex, group, known) => {
        if (!known) return fail({ code: "UnknownGroup", groupIdHex: group });
        const peer = known.presentation.peerId;
        if (!peer) return refuse("notOneToOne");
        const entries = entriesOf(accountIdHex);
        if (entries.some(({ call }) => live(call))) return refuse("busy");
        const call: Call = {
          callId: crypto.randomUUID(),
          groupIdHex: group,
          peerAccountIdHex: peer,
          direction: "outgoing",
          video,
          state: { type: "offering" },
          invitedAtMs: Date.now(),
          remote: { sdp: null, candidates: [] },
        };
        const entry = { call, sentDescription: false, candidateMessages: 0 };
        entries.push(entry);
        changed(accountIdHex);
        setTimeout(() => {
          if (entry.call.state.type === "offering") end(accountIdHex, entry, "timeout");
        }, RING_TIMEOUT_MS);
        return ok(call);
      });
    },

    async acceptCall(scopeId: string, callId: string) {
      return inScope<null>(scopeId, true, (accountIdHex) => {
        const entry = liveCall(accountIdHex, callId);
        if (!entry) return refuse("notFound");
        if (entry.call.state.type !== "ringing") return refuse("wrongState");
        entry.call = { ...entry.call, state: { type: "connecting" } };
        changed(accountIdHex);
        return ok(null);
      });
    },

    async declineCall(scopeId: string, callId: string) {
      return inScope<null>(scopeId, true, (accountIdHex) => {
        const entry = liveCall(accountIdHex, callId);
        if (!entry) return refuse("notFound");
        if (entry.call.state.type !== "ringing") return refuse("wrongState");
        end(accountIdHex, entry, "declined");
        return ok(null);
      });
    },

    async endCall(scopeId: string, callId: string) {
      return inScope<null>(scopeId, true, (accountIdHex) => {
        const entry = liveCall(accountIdHex, callId);
        if (!entry) return refuse("notFound");
        end(accountIdHex, entry, "user_hangup");
        return ok(null);
      });
    },

    async sendCallSignal(scopeId: string, callId: string, signal: CallSignal) {
      return inScope<null>(scopeId, true, (accountIdHex) => {
        const entry = liveCall(accountIdHex, callId);
        if (!entry) return refuse("notFound");
        if (entry.call.state.type !== "connecting") return refuse("wrongState");
        const outgoing = entry.call.direction === "outgoing";
        if (signal.type === "offer" && outgoing && !entry.sentDescription) entry.sentDescription = true;
        else if (signal.type === "answer" && !outgoing && !entry.sentDescription) entry.sentDescription = true;
        else if (signal.type === "candidates" && entry.sentDescription && entry.candidateMessages < 1) entry.candidateMessages += 1;
        else return refuse("wrongState");
        return ok(null);
      });
    },

    async openCallChanges(scopeId: string, channel: ChannelId) {
      const accountIdHex = subscriptions.accountOf(scopeId);
      const snapshot = accountIdHex === undefined ? { calls: [] } : listOf(accountIdHex);
      // As `CallChanges::IN_FLIGHT`: one at a time, the latest list.
      const opened = subscriptions.openSubscription(scopeId, channel, snapshot, 1);
      if (opened.status === "ok" && accountIdHex !== undefined) followers.set(opened.data.subId, accountIdHex);
      return opened;
    },
  };
}) satisfies FakeArea;
