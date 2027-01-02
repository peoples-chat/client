// SPDX-License-Identifier: AGPL-3.0-only
// Where a call starts (#997, design audit P6): the voice and video buttons of a chat of two's header (m-chat 1.5.1,
// d-chats 2.1.1) and the Voice and Video round buttons of its details (m-contact 1.6.1, d-details 2.1.2). White Noise has
// no calls; the rules are those of the back end's `startCall` (core/crates/calls/src/machine.rs, Pika's call_control.rs at
// dd226e2): one live call at a time; a group's call is a mesh of up to four (#1013), started from its header (m-group-chat
// 1.5.7) and details (m-group-details). The call itself is the overlay's (CallScreen.tsx).
import { useEffect, useState } from "react";
import type { PresentedChatRow } from "../../backend/backend";
import { useBackend } from "../../backend/context";
import type { Backend } from "../../backend/backend";
import { useT } from "../../i18n";
import { IconButton } from "../../ui";
import { isDirect } from "../chats/preview";
import { RoundButton } from "../chats/details/RoundButton";
import { useCallsEnabled } from "./enabled";

export interface CallRequest {
  groupIdHex: string;
  video: boolean;
}

/** Places the call, and says whether it was placed (a refusal is the listener's to show). */
type CallListener = (request: CallRequest) => Promise<boolean>;

const listeners = new Set<CallListener>();

/**
 * Rings the other person of the chat: the account's call overlay places the call. Resolves to whether it was placed, so
 * that New call (log/NewCallSheet.tsx) stays open after a refusal.
 */
export async function requestCall(request: CallRequest): Promise<boolean> {
  const placed = await Promise.all([...listeners].map((listener) => listener(request)));
  return placed.some(Boolean);
}

export function onCallRequest(listener: CallListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Asked once per back end: whether the build has a media engine. Android has none yet (docs/calls.md). */
const availability = new WeakMap<Backend, Promise<boolean>>();

function callsAvailable(backend: Backend): Promise<boolean> {
  let known = availability.get(backend);
  if (!known) {
    known = backend.commands.callsAvailable().catch(() => false);
    availability.set(backend, known);
  }
  return known;
}

/** Whether this build can make calls; no until the back end said so. */
export function useCallsAvailable(): boolean {
  const backend = useBackend();
  const [available, setAvailable] = useState<{ backend: Backend; available: boolean } | null>(null);
  useEffect(() => {
    let current = true;
    void callsAvailable(backend).then((answer) => {
      if (current) setAvailable({ backend, available: answer });
    });
    return () => {
      current = false;
    };
  }, [backend]);
  return available?.backend === backend && available.available;
}

/**
 * Whether a call can be started here: the build can make calls and they are turned on on this device (#508). An
 * incoming call does not ask: it rings either way.
 */
export function useCallsOffered(): boolean {
  const enabled = useCallsEnabled();
  return useCallsAvailable() && enabled;
}

/**
 * Whether the chat offers calls: a chat of two with someone else, or a group (up to four in the call, a mesh: #1013),
 * that the user can write in, in a build that can make calls. Not in a note to self, an invitation not yet accepted, a
 * chat with someone blocked, or one the user left.
 */
export function offersCalls({
  chat,
  noteToSelf = false,
  ownAccountIdHex,
  available,
  blocked,
  canWrite,
}: {
  chat: PresentedChatRow | undefined;
  /** The group of the account alone (#395), as the core marks it. */
  noteToSelf?: boolean;
  ownAccountIdHex: string;
  available: boolean;
  blocked: boolean;
  canWrite: boolean;
}): boolean {
  if (!available || !chat || blocked || !canWrite || noteToSelf) return false;
  if (!isDirect(chat)) return true;
  const peer = chat.presentation.peerId;
  return peer !== null && peer !== undefined && peer.toLowerCase() !== ownAccountIdHex.toLowerCase();
}

/** From the chat's row alone, as its details know it: a member, not leaving, not ending, and the invitation taken. */
export function writableRow({ row }: PresentedChatRow): boolean {
  return row.selfMembership === "member" && !row.pendingConfirmation && !row.disbanding && !row.leaveRequestPending;
}

/** The header's buttons, video before voice (m-chat, d-chats); a group's one, "Start a group call" with video (m-group-chat). */
export function HeaderCallButtons({ groupIdHex, group = false }: { groupIdHex: string; group?: boolean }) {
  const t = useT();
  if (group) {
    return (
      <IconButton
        icon="video"
        size={29}
        label={t("calls.start-group")}
        data-testid="chat-call-group"
        onClick={() => requestCall({ groupIdHex, video: true })}
      />
    );
  }
  return (
    <>
      <IconButton
        icon="video"
        size={29}
        label={t("calls.start-video")}
        data-testid="chat-call-video"
        onClick={() => requestCall({ groupIdHex, video: true })}
      />
      <IconButton
        icon="phone"
        size={27}
        label={t("calls.start-voice")}
        data-testid="chat-call-voice"
        onClick={() => requestCall({ groupIdHex, video: false })}
      />
    </>
  );
}

/** The details' round buttons, Voice before Video (m-contact). */
export function RoundCallButtons({ groupIdHex }: { groupIdHex: string }) {
  const t = useT();
  return (
    <>
      <RoundButton
        icon="phone"
        label={t("calls.voice")}
        data-testid="chat-details-voice"
        onClick={() => requestCall({ groupIdHex, video: false })}
      />
      <RoundButton
        icon="video"
        label={t("calls.video")}
        data-testid="chat-details-video"
        onClick={() => requestCall({ groupIdHex, video: true })}
      />
    </>
  );
}
