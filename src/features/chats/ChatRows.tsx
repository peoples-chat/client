// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Chats/ChatsListView.swift (content, windowPageButton) and
// ChatListViewport.swift
// A window's rows in a scroller that draws only those around what is on screen.
import { type KeyboardEvent, type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import type { PresentedChatRow } from "../../backend/backend";
import type { ChatListState } from "../../backend/chatList";
import { useT } from "../../i18n";
import { Button, Spinner } from "../../ui";
import type { ChatWindow } from "./useChats";
import { drawnRange, restoredScroll, type Viewport, visibleAnchor, visibleRange } from "./viewport";

/** Until a row was measured. */
const usualRowHeight = 68;
/** The scrolling stopped when nothing was heard of it for this long. */
const idleMs = 150;

const idsOf = (list: ChatListState) => list.rows.map(({ row }) => row.groupIdHex);

export function ChatRows({
  list,
  window: chats,
  label,
  heading,
  notice,
  onScroll,
  renderRow,
}: {
  list: ChatListState;
  window: ChatWindow;
  label: string;
  /** Above the first row, such as the name of a search's section. */
  heading?: ReactNode;
  /** Under the last row. */
  notice?: ReactNode;
  onScroll?: () => void;
  renderRow: (chat: PresentedChatRow) => ReactNode;
}) {
  const t = useT();
  const { paging, page, setVisibleAnchor, returnToTop } = chats;
  const scroller = useRef<HTMLDivElement>(null);
  const rows = useRef<HTMLUListElement>(null);
  const [viewport, setViewport] = useState<Viewport>({ scrollTop: 0, height: 0, rowHeight: usualRowHeight });
  const [focused, setFocused] = useState<string | null>(null);
  const before = useRef<{ ids: string[]; top: number } | null>(null);
  const topRequested = useRef(false);
  const scrolling = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const giveUp = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  /** What was last on screen. While the list is hidden there is nothing to measure, and updates move this instead. */
  const place = useRef<Viewport | null>(null);
  const away = useRef(false);
  const anchorOwed = useRef(false);

  /** A phone hides the list under an open chat: see Shell. */
  const isHidden = () => !scroller.current || scroller.current.closest("[hidden]") !== null;

  /** Not while it is hidden: everything would measure 0. */
  const measured = (): Viewport => {
    const box = scroller.current;
    const top = rows.current?.offsetTop ?? 0;
    const row = rows.current?.querySelector<HTMLElement>("li");
    return {
      scrollTop: (box?.scrollTop ?? 0) - top,
      height: box?.clientHeight || globalThis.window.innerHeight,
      rowHeight: row?.offsetHeight || usualRowHeight,
    };
  };

  const adopt = (next: Viewport) => {
    place.current = next;
    setViewport((current) =>
      current.scrollTop === next.scrollTop && current.height === next.height && current.rowHeight === next.rowHeight
        ? current
        : next,
    );
  };

  const pageAtEdges = (at: Viewport) => {
    // On the way to the top nothing of the old window counts: an anchor in it would lead back.
    if (topRequested.current) return;
    const ids = idsOf(list);
    const { start, end } = visibleRange(at, ids.length);
    const anchor = visibleAnchor(at, ids);
    if (end === ids.length && list.hasMoreAfter) page("forward", anchor);
    else if (start === 0 && list.hasMoreBefore) page("backward", anchor);
  };

  /** Whether the list can be measured. One that was hidden is first put back to where the user left it. */
  const isShown = (): boolean => {
    if (isHidden()) {
      away.current = true;
      return false;
    }
    if (!away.current) return true;
    away.current = false;
    const box = scroller.current;
    const top = rows.current?.offsetTop ?? 0;
    if (before.current) before.current.top = top;
    if (box && place.current) box.scrollTop = Math.max(0, place.current.scrollTop + top);
    const at = measured();
    adopt(at);
    if (anchorOwed.current) {
      anchorOwed.current = false;
      const anchor = visibleAnchor(at, before.current?.ids ?? []);
      if (anchor !== undefined && !topRequested.current) setVisibleAnchor(anchor);
    }
    pageAtEdges(at);
    return true;
  };
  const latest = useRef(isShown);

  useLayoutEffect(() => {
    const box = scroller.current;
    const top = rows.current?.offsetTop ?? 0;
    const ids = idsOf(list);
    const last = before.current;
    if (away.current || isHidden()) {
      away.current = true;
      before.current = { ids, top: last?.top ?? 0 };
      if (place.current && last) {
        const target = restoredScroll(place.current, last.ids, ids, list.anchor, topRequested.current);
        const toTop = list.anchor.type === "reset" || (list.anchor.type === "top" && topRequested.current);
        if (target !== null) adopt({ ...place.current, scrollTop: toTop ? -last.top : target });
      }
      if (list.anchor.type === "top") topRequested.current = false;
      return;
    }
    before.current = { ids, top };
    let at = measured();
    if (box && last) {
      // A row of a list the user is scrolling is only moved to keep it under the finger.
      const still = scrolling.current === undefined || list.anchor.type === "retained" || topRequested.current;
      const was = { ...at, scrollTop: box.scrollTop - last.top };
      const target = still ? restoredScroll(was, last.ids, ids, list.anchor, topRequested.current) : null;
      const toTop = list.anchor.type === "reset" || (list.anchor.type === "top" && topRequested.current);
      if (target !== null) box.scrollTop = toTop ? 0 : target + top;
      if (list.anchor.type === "top") topRequested.current = false;
      at = measured();
    }
    adopt(at);
    pageAtEdges(at);
    // Only for a new state of the window: a page that failed is not asked for again by itself.
  }, [list]);

  // After the above, so that it is put back among the rows of now; and before the shell gives a row the focus.
  useLayoutEffect(() => {
    latest.current = isShown;
    // What is above the rows can change between two windows: the Archived row comes when its own windows answer (#978).
    if (isShown() && before.current) before.current.top = rows.current?.offsetTop ?? 0;
  });

  useEffect(() => {
    const box = scroller.current;
    const resized = () => {
      if (latest.current()) adopt(measured());
    };
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(resized);
    if (box) observer?.observe(box);
    if (rows.current) observer?.observe(rows.current);
    return () => {
      observer?.disconnect();
      clearTimeout(scrolling.current);
      clearTimeout(giveUp.current);
    };
  }, []);

  const scrolled = () => {
    if (!isShown()) return;
    const at = measured();
    adopt(at);
    pageAtEdges(at);
    onScroll?.();
    clearTimeout(scrolling.current);
    scrolling.current = setTimeout(() => {
      scrolling.current = undefined;
      if (!latest.current()) {
        anchorOwed.current = true;
        return;
      }
      if (topRequested.current) return;
      const anchor = visibleAnchor(measured(), before.current?.ids ?? []);
      if (anchor !== undefined) setVisibleAnchor(anchor);
    }, idleMs);
  };

  const ids = idsOf(list);
  const { start, end } = drawnRange(viewport, ids.length);
  const drawn = list.rows.map((chat, index) => ({ chat, index, id: chat.row.groupIdHex }));
  // The row with the focus is drawn wherever it is, or the focus would be lost.
  const shown = drawn.filter(({ index, id }) => (index >= start && index < end) || id === focused);

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey) return;
    const at = ids.indexOf((event.target as Element).closest<HTMLElement>("li")?.dataset.id ?? "");
    const next = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: ids.length - 1 }[event.key];
    const id = next === undefined || at < 0 ? undefined : ids[next];
    if (id === undefined) return;
    event.preventDefault();
    flushSync(() => setFocused(id));
    rows.current?.querySelector<HTMLElement>(`li[data-id="${id}"] .chat-open`)?.focus();
  };

  return (
    <div
      ref={scroller}
      className="chat-scroller"
      data-testid="chat-scroller"
      onScroll={scrolled}
      onClickCapture={() => {
        // It may open a chat over the list before the browser told of the last bit of scrolling.
        if (isShown()) adopt(measured());
      }}
    >
      {heading}
      {list.hasMoreBefore && (
        <div className="chat-page">
          <PageButton testId="load-previous" label={t("chats.load-previous")} paging={paging} onClick={() => page("backward")} />
          <Button
            emphasis="text"
            size="compact"
            data-testid="return-to-newest"
            onClick={() => {
              topRequested.current = true;
              if (scroller.current) scroller.current.scrollTop = 0;
              void returnToTop().finally(() => {
                // The window at the top is drawn by then, or the command failed.
                giveUp.current = setTimeout(() => {
                  topRequested.current = false;
                }, 500);
              });
            }}
          >
            {t("chats.return-to-newest")}
          </Button>
        </div>
      )}
      <ul
        ref={rows}
        className="chat-rows"
        role="list"
        aria-label={label}
        style={{ height: ids.length * viewport.rowHeight }}
        onKeyDown={onKeyDown}
        onFocus={(event) => setFocused((event.target as Element).closest<HTMLElement>("li")?.dataset.id ?? null)}
        onBlur={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setFocused(null);
        }}
      >
        {shown.map(({ chat, index, id }) => (
          <li
            key={id}
            data-id={id}
            aria-setsize={ids.length}
            aria-posinset={index + 1}
            style={{ top: index * viewport.rowHeight }}
          >
            {renderRow(chat)}
          </li>
        ))}
      </ul>
      {list.hasMoreAfter && (
        <div className="chat-page">
          <PageButton testId="load-more" label={t("chats.load-more")} paging={paging} onClick={() => page("forward")} />
        </div>
      )}
      {notice}
    </div>
  );
}

function PageButton({
  testId,
  label,
  paging,
  onClick,
}: {
  testId: string;
  label: string;
  paging: boolean;
  onClick: () => void;
}) {
  return (
    <Button emphasis="text" size="compact" disabled={paging} data-testid={testId} onClick={onClick}>
      {label}
      {paging && <Spinner size={16} />}
    </Button>
  );
}
