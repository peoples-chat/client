// SPDX-License-Identifier: AGPL-3.0-only
// The call log of boards 1.7.1 and 2.1.6, read from the back end's `callLog` (core/crates/domain/src/calls/history.rs) page by page,
// and read again whenever `callLogChanged` says signals were stored. White Noise has no calls: the rows' rules are those of
// the signals, Pika's (crates/pika-marmot-runtime/src/call.rs at dd226e2).
import { useCallback, useEffect, useRef, useState } from "react";
import type { CallLogCursor, CallLogEntry, CallLogRevision } from "../../../backend/backend";
import { unwrap } from "../../../backend/call";
import { useBackend } from "../../../backend/context";
import { followSubscription } from "../../../backend/subscription";

/** Rows asked for at once. */
export const CALL_LOG_PAGE = 50;

export interface CallLogFilter {
  /** The Missed chip. */
  missedOnly?: boolean;
  /** One chat's calls: the desktop's Recent calls. */
  groupIdHex?: string;
  /** Rows of the first page; `CALL_LOG_PAGE` unless said. */
  pageSize?: number;
}

export type CallLogState =
  | { status: "loading" }
  | { status: "failed"; error: unknown }
  | { status: "ready"; rows: CallLogEntry[]; more: boolean; loadingMore: boolean };

export interface UseCallLog {
  state: CallLogState;
  /** The next page, at the end of the list. Nothing while one is read or there is none. */
  loadMore(): void;
  retry(): void;
}

interface Loaded {
  rows: CallLogEntry[];
  next: CallLogCursor | null;
}

/** The log of the account of `scopeId`, newest first. Changes read again as many rows as are shown. */
export function useCallLog(scopeId: string, { missedOnly = false, groupIdHex, pageSize = CALL_LOG_PAGE }: CallLogFilter = {}): UseCallLog {
  const backend = useBackend();
  const { commands } = backend;
  const [state, setState] = useState<CallLogState>({ status: "loading" });
  const [attempt, setAttempt] = useState(0);
  /** What is shown, for reading it again; and the read that is the latest. */
  const shown = useRef<Loaded | null>(null);
  const generation = useRef(0);
  const reading = useRef(false);

  const read = useCallback(
    (after: CallLogCursor | null, limit: number) =>
      unwrap(commands.callLog(scopeId, { missedOnly, groupIdHex: groupIdHex ?? null, after, limit })),
    [commands, scopeId, missedOnly, groupIdHex],
  );

  useEffect(() => {
    shown.current = null;
    setState({ status: "loading" });
    let stopped = false;
    const reload = () => {
      const turn = ++generation.current;
      const limit = Math.min(Math.max(shown.current?.rows.length ?? 0, pageSize), 200);
      read(null, limit).then(
        ({ entries, next }) => {
          if (stopped || turn !== generation.current) return;
          shown.current = { rows: entries, next: next ?? null };
          reading.current = false;
          setState({ status: "ready", rows: entries, more: next != null, loadingMore: false });
        },
        (error: unknown) => {
          if (stopped || turn !== generation.current) return;
          // A failed read again keeps what is shown; only the first one says so.
          if (shown.current === null) setState({ status: "failed", error });
        },
      );
    };
    // The snapshot reads the first page; every update reads again.
    const stop = followSubscription<CallLogRevision>(backend, (channel) => commands.openCallLogChanges(scopeId, channel), {
      onSnapshot: reload,
      onUpdate: reload,
      onError: (error) => {
        if (shown.current === null) setState({ status: "failed", error });
      },
    });
    return () => {
      stopped = true;
      stop();
    };
  }, [backend, commands, scopeId, read, pageSize, attempt]);

  const loadMore = useCallback(() => {
    const loaded = shown.current;
    if (!loaded?.next || reading.current) return;
    reading.current = true;
    const turn = generation.current;
    setState({ status: "ready", rows: loaded.rows, more: true, loadingMore: true });
    read(loaded.next, CALL_LOG_PAGE).then(
      ({ entries, next }) => {
        reading.current = false;
        // A change read everything again meanwhile: that is newer.
        if (turn !== generation.current || shown.current !== loaded) return;
        const known = new Set(loaded.rows.map((row) => `${row.groupIdHex}/${row.callId}`));
        const rows = [...loaded.rows, ...entries.filter((row) => !known.has(`${row.groupIdHex}/${row.callId}`))];
        shown.current = { rows, next: next ?? null };
        setState({ status: "ready", rows, more: next != null, loadingMore: false });
      },
      () => {
        reading.current = false;
        if (turn !== generation.current || shown.current !== loaded) return;
        setState({ status: "ready", rows: loaded.rows, more: true, loadingMore: false });
      },
    );
  }, [read]);

  return { state, loadMore, retry: () => setAttempt((count) => count + 1) };
}
