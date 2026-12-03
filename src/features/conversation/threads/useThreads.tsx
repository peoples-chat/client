// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-linux/app/threads.odin (thread_push, thread_back, thread_clear, thread_bar,
// thread_root_plate, the placement), timeline.odin (the count of replies under a message, msg_actions) and menus.odin (Reply in
// thread)
// Threads of an open conversation: the stack of open threads, what the timeline leaves to them, and the action that opens one.
import { type KeyboardEvent, type ReactNode, type RefObject, useEffect, useMemo, useRef, useState } from "react";
import type { TimelineMessageRecord } from "../../../backend/backend";
import { useBackend } from "../../../backend/context";
import { t, useT } from "../../../i18n";
import { Icon } from "../../../ui";
import type { ExtraAction } from "../actions/useActing";
import type { ComposerSource } from "../composer/Composer";
import type { Composing } from "../composer/useComposer";
import { isMine } from "../messages/rules";
import type { TimelineHandle, TimelineRow } from "../timeline/Timeline";
import type { OpenConversation } from "../timeline/useConversationWindow";
import { createThreadComposer, type ThreadComposerModel, threadOutline } from "./model";
import { mainMessages, offersThread, type Placement, placementOf, replyCounts } from "./rules";
import "./threads.css";

export interface ThreadsOptions {
  /** The conversation's composer: its reply ends where a thread opens, and its members can be mentioned in one. */
  composing: Composing;
  /** The messages as they are shown, without those of blocked people. */
  open: OpenConversation;
  scopeId: string;
  groupIdHex: string;
  accountIdHex: string;
  timeline: RefObject<TimelineHandle | null>;
}

export interface Threads {
  /** The root of the open thread; null in the conversation itself. */
  current: string | null;
  /** How many threads are open, one in the other. */
  depth: number;
  placement: Placement;
  push: (rootMessageIdHex: string) => void;
  /** One thread back, to the one it was opened from or the conversation. */
  back: () => void;
  /** The conversation without what is in a thread. */
  main: OpenConversation;
  extraActions: (row: TimelineMessageRecord) => ExtraAction[];
  /** Under a message with answers in a thread. */
  chip: (row: TimelineRow) => ReactNode;
  composer: ComposerSource & { model: ThreadComposerModel };
  /** Escape with an empty composer leaves the thread. */
  onKeyDown: (event: KeyboardEvent) => void;
  /** The thread's heading, which has the focus when a thread opens. */
  heading: RefObject<HTMLHeadingElement | null>;
}

export function useThreads({ composing, open, scopeId, groupIdHex, accountIdHex, timeline }: ThreadsOptions): Threads {
  const backend = useBackend();
  const [stack, setStack] = useState<readonly string[]>([]);
  /** The root of the thread that was left: it is shown, and its count of answers has the focus. */
  const [left, setLeft] = useState<string | null>(null);
  const current = stack.at(-1) ?? null;
  const heading = useRef<HTMLHeadingElement>(null);
  /** Each count of answers that is shown, by the id of the message it opens. */
  const chips = useRef(new Map<string, HTMLButtonElement>());
  const { window, error } = open.state;
  const messages = window?.messages;
  const counts = useMemo(() => replyCounts(messages ?? []), [messages]);
  const main = useMemo((): OpenConversation => {
    if (!window) return open;
    const kept = mainMessages(window.messages);
    return kept.length === window.messages.length ? open : { ...open, state: { ...open.state, window: { ...window, messages: kept } } };
  }, [open, window]);

  // A root that was loaded once is not checked again by the window: MDK checks it when it is sent.
  const seen = useRef(new Set<string>());
  if (current !== null && messages?.some(({ timeline: row }) => row.messageIdHex === current)) seen.current.add(current);
  const placement = current === null ? "ready" : placementOf(window, Boolean(error), current, seen.current.has(current));

  const latest = useRef({ current, placement, candidates: composing.candidates });
  useEffect(() => {
    latest.current = { current, placement, candidates: composing.candidates };
  });
  const model = useMemo(
    () =>
      createThreadComposer({
        backend,
        scopeId,
        groupIdHex,
        parent: () => latest.current.current,
        placement: () => latest.current.placement,
        members: () => latest.current.candidates,
      }),
    [backend, scopeId, groupIdHex],
  );

  // Where the reader comes back to.
  useEffect(() => {
    if (left === null) return;
    if (current === null) timeline.current?.showMessage(left);
    const chip = chips.current.get(left);
    if (chip) chip.focus({ preventScroll: current === null });
    else if (current !== null) heading.current?.focus();
    setLeft(null);
  }, [left, current, timeline]);

  const push = (root: string) => {
    if (root === current) return;
    setStack((before) => [...before, root]);
    // A reply cannot cross into a thread.
    composing.model.setReply(null);
  };

  const back = () => {
    if (current === null) return;
    setStack((before) => before.slice(0, -1));
    setLeft(current);
  };

  const canSend = composing.availability?.canSend === true;
  return {
    current,
    depth: stack.length,
    placement,
    push,
    back,
    main,
    extraActions: (row) =>
      offersThread(row, current)
        ? [{ id: "thread", label: t("threads.reply-in-thread"), icon: "message", place: "middle", onSelect: () => push(row.messageIdHex) }]
        : [],
    chip: ({ message: { timeline: row } }) => {
      const count = counts.get(row.messageIdHex) ?? 0;
      if (count === 0 || row.messageIdHex === current) return null;
      const id = row.messageIdHex;
      const register = (button: HTMLButtonElement | null) => {
        if (button) chips.current.set(id, button);
        else chips.current.delete(id);
      };
      return <RepliesChip row={row} count={count} mine={isMine(row, accountIdHex)} onOpen={() => push(id)} register={register} />;
    },
    composer: {
      model,
      state: threadOutline,
      availability: composing.availability && {
        ...composing.availability,
        canSend: canSend && placement === "ready",
        blocked: null,
      },
      candidates: composing.candidates,
      open: composing.open,
    },
    onKeyDown: (event) => {
      if (event.key !== "Escape" || event.defaultPrevented || !model.isEmpty()) return;
      event.preventDefault();
      back();
    },
    heading,
  };
}

function RepliesChip({
  row,
  count,
  mine,
  onOpen,
  register,
}: {
  row: TimelineMessageRecord;
  count: number;
  mine: boolean;
  onOpen: () => void;
  register: (button: HTMLButtonElement | null) => void;
}) {
  const t = useT();
  return (
    <div className={mine ? "thread-replies thread-replies-own" : "thread-replies"}>
      <button
        type="button"
        ref={register}
        className="message-chip"
        data-testid="thread-replies"
        data-root={row.messageIdHex}
        aria-label={`${t("threads.replies", { count })}, ${t("threads.thread")}`}
        onClick={onOpen}
      >
        <Icon name="message" size={14} stroke={2.2} />
        <span>{t("threads.replies", { count })}</span>
      </button>
    </div>
  );
}
