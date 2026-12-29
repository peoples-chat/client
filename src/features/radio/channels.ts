// SPDX-License-Identifier: AGPL-3.0-only
// The connected radio's public channels in the chat list (#510), as core/crates/domain/src/api/radio.rs tells them (#509):
// `radioChannels` while a radio is connected, `radioChannelMessages` of each, read again on each `channelMessage` change
// of `openRadioChanges`, and `sendRadioChannelMessage`. White Noise has no radio. A channel is MeshCore group text, not
// Marmot: none of it is in MDK's chat list.
import { useCallback, useEffect, useRef, useState } from "react";
import { useActiveScopeId } from "../../app/context";
import type { RadioChange, RadioChannelMessageView, RadioChannelView } from "../../backend/backend";
import { unwrap } from "../../backend/call";
import { useBackend } from "../../backend/context";
import { followSubscription } from "../../backend/subscription";
import { useLatest } from "../../ui";

/** What the chats section opens for a channel: no group id is like it, as those are hex. */
const channelPrefix = "radio-channel:";

export const radioChannelId = (index: number) => `${channelPrefix}${index}`;

/** The names last read of the channels, by account and index: an open channel keeps its name while the radio is away. */
const knownNames = new Map<string, string>();
const nameKey = (scopeId: string | null, index: number) => `${scopeId}/${index}`;

/** The channel's index on the radio, when `id` names a channel; null for a chat. */
export function radioChannelIndex(id: string | null | undefined): number | null {
  if (!id?.startsWith(channelPrefix)) return null;
  const index = Number(id.slice(channelPrefix.length));
  return Number.isInteger(index) && index >= 0 ? index : null;
}

/** Follows the `channelMessage` changes of the active account's radio; each calls `onMessage` with the channel's index. */
function useChannelChanges(scopeId: string | null, onMessage: (channelIndex: number | null) => void) {
  const backend = useBackend();
  const latest = useLatest(onMessage);
  useEffect(() => {
    if (scopeId === null) return;
    return followSubscription<RadioChange>(backend, (channel) => backend.commands.openRadioChanges(scopeId, channel), {
      // A new subscription may have missed what came meanwhile: everything is read again.
      onSnapshot: () => latest.current(null),
      onUpdate: (change) => {
        if (change.kind === "channelMessage") latest.current(change.channelIndex);
      },
    });
  }, [backend, scopeId]);
}

export interface ChannelRow {
  channel: RadioChannelView;
  /** The newest message kept of it; null when there is none. */
  last: RadioChannelMessageView | null;
}

export type ChannelList =
  | { status: "loading" }
  | { status: "failed"; error: unknown; retry: () => void }
  | { status: "ready"; rows: ChannelRow[] };

/** The connected radio's channels, by index, each with its newest message; read while `connected`. */
export function useRadioChannels(connected: boolean): ChannelList {
  const backend = useBackend();
  const scopeId = useActiveScopeId();
  const [list, setList] = useState<ChannelList>({ status: "loading" });
  const [attempt, setAttempt] = useState(0);
  const reads = useRef(0);

  const read = useCallback(async () => {
    if (scopeId === null || !connected) return;
    const read = ++reads.current;
    try {
      const channels = await unwrap(backend.commands.radioChannels(scopeId));
      for (const channel of channels) knownNames.set(nameKey(scopeId, channel.index), channel.name);
      const rows = await Promise.all(
        [...channels]
          .sort((a, b) => a.index - b.index)
          .map(async (channel) => {
            const messages = await unwrap(backend.commands.radioChannelMessages(scopeId, channel.index));
            return { channel, last: messages.at(-1) ?? null };
          }),
      );
      // Only the newest read counts.
      if (read === reads.current) setList({ status: "ready", rows });
    } catch (error) {
      if (read === reads.current) setList({ status: "failed", error, retry: () => setAttempt((n) => n + 1) });
    }
  }, [backend, scopeId, connected]);

  useEffect(() => {
    void read();
    return () => {
      reads.current += 1;
    };
  }, [read, attempt]);
  useChannelChanges(connected ? scopeId : null, () => void read());
  return list;
}

export interface ChannelMessages {
  /** Oldest first; null until read. */
  messages: RadioChannelMessageView[] | null;
  error: unknown;
  /** The channel's name on the radio, as last read; null while not known. */
  name: string | null;
  send: (text: string) => Promise<void>;
}

/** The messages kept of the paired radio's channel `index`, kept up to date, and sending to it. */
export function useRadioChannel(index: number, connected: boolean): ChannelMessages {
  const backend = useBackend();
  const scopeId = useActiveScopeId();
  const [messages, setMessages] = useState<RadioChannelMessageView[] | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [name, setName] = useState<string | null>(() => knownNames.get(nameKey(scopeId, index)) ?? null);
  const reads = useRef(0);

  const read = useCallback(async () => {
    if (scopeId === null) return;
    const read = ++reads.current;
    try {
      const kept = await unwrap(backend.commands.radioChannelMessages(scopeId, index));
      if (read === reads.current) {
        setMessages(kept);
        setError(null);
      }
    } catch (failure) {
      if (read === reads.current) setError(failure);
    }
  }, [backend, scopeId, index]);

  useEffect(() => {
    void read();
    return () => {
      reads.current += 1;
    };
  }, [read]);
  useChannelChanges(scopeId, (changed) => {
    if (changed === null || changed === index) void read();
  });

  useEffect(() => {
    if (scopeId === null || !connected) return;
    let current = true;
    unwrap(backend.commands.radioChannels(scopeId))
      .then((channels) => {
        const found = channels.find((channel) => channel.index === index)?.name;
        if (found === undefined || !current) return;
        knownNames.set(nameKey(scopeId, index), found);
        setName(found);
      })
      .catch(() => {});
    return () => {
      current = false;
    };
  }, [backend, scopeId, index, connected]);

  const send = useCallback(
    async (text: string) => {
      if (scopeId === null) return;
      await unwrap(backend.commands.sendRadioChannelMessage(scopeId, index, text));
      await read();
    },
    [backend, scopeId, index, read],
  );

  return { messages, error, name, send };
}
