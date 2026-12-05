// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: the swipe actions and the long press of
// whitenoise-ios/whitenoise-ios/Chats/ChatsListView.swift (chatListRow) and Components/WNSwipeActionButton
// A row that a finger swipes aside to its actions, and holds for its menu. A mouse does neither: it has the context menu.
import { type PointerEvent, type ReactNode, useEffect, useRef, useState } from "react";
import { useT } from "../../i18n";
import { classes, Icon } from "../../ui";
import { type ChatAction, looks } from "./actions";

export type Side = "leading" | "trailing";

const actionWidth = 60;
/** How far a finger moves before it is a swipe, and no longer a press. */
const slop = 10;
const holdMs = 500;
/** The part of the row's width that makes it a full swipe, which does the first action at once. */
const fullSwipe = 0.6;

export type SwipeEnd = { do: ChatAction } | { open: Side | null };

/** Where a swipe ends. `offset` is how far the row is from its place; positive shows the leading actions. */
export function swipeEnd(offset: number, width: number, leading: ChatAction[], trailing: ChatAction[]): SwipeEnd {
  const side: Side = offset > 0 ? "leading" : "trailing";
  const actions = side === "leading" ? leading : trailing;
  const [first] = actions;
  const distance = Math.abs(offset);
  if (!first || distance === 0) return { open: null };
  if (width > 0 && distance >= width * fullSwipe) return { do: first };
  return { open: distance >= (actions.length * actionWidth) / 2 ? side : null };
}

interface Gesture {
  pointerId: number;
  x: number;
  y: number;
  /** Where the row was when the finger came down. */
  from: number;
  /** Where it is now. */
  offset: number;
  width: number;
  rightToLeft: boolean;
  swiping: boolean;
}

export function SwipeRow({
  leading,
  trailing,
  open,
  disabled,
  onOpen,
  onAction,
  onHold,
  children,
}: {
  leading: ChatAction[];
  trailing: ChatAction[];
  /** The side whose actions stay shown. */
  open: Side | null;
  disabled: boolean;
  onOpen: (side: Side | null) => void;
  onAction: (action: ChatAction) => void;
  onHold: () => void;
  children: ReactNode;
}) {
  const t = useT();
  const gesture = useRef<Gesture | null>(null);
  const hold = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  /** The press that ends a swipe or a hold is not a press on the row. */
  const swallowsClick = useRef(false);
  const [drag, setDrag] = useState<number | null>(null);

  useEffect(() => () => clearTimeout(hold.current), []);

  const resting = open === "leading" ? leading.length * actionWidth : open === "trailing" ? -trailing.length * actionWidth : 0;
  const offset = drag ?? resting;
  const side: Side | null = offset > 0 ? "leading" : offset < 0 ? "trailing" : null;
  const actions = side === "leading" ? leading : side === "trailing" ? trailing : [];

  const cancel = () => {
    clearTimeout(hold.current);
    gesture.current = null;
    setDrag(null);
  };

  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    swallowsClick.current = false;
    if (event.pointerType === "mouse" || !event.isPrimary || disabled) return;
    const row = event.currentTarget;
    gesture.current = {
      pointerId: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      from: resting,
      offset: resting,
      width: row.offsetWidth,
      rightToLeft: getComputedStyle(row).direction === "rtl",
      swiping: false,
    };
    clearTimeout(hold.current);
    hold.current = setTimeout(() => {
      if (!gesture.current || gesture.current.swiping) return;
      swallowsClick.current = true;
      cancel();
      onHold();
    }, holdMs);
  };

  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const current = gesture.current;
    if (!current || event.pointerId !== current.pointerId) return;
    const x = event.clientX - current.x;
    const y = event.clientY - current.y;
    if (!current.swiping) {
      if (Math.abs(x) < slop && Math.abs(y) < slop) return;
      clearTimeout(hold.current);
      // Along the list it is a scroll.
      if (Math.abs(x) <= Math.abs(y) || leading.length + trailing.length === 0) {
        gesture.current = null;
        return;
      }
      current.swiping = true;
      swallowsClick.current = true;
      try {
        event.currentTarget.setPointerCapture?.(event.pointerId);
      } catch {
        // The finger is up already.
      }
    }
    const moved = current.from + (current.rightToLeft ? -x : x);
    const most = leading.length > 0 ? current.width : 0;
    const least = trailing.length > 0 ? -current.width : 0;
    current.offset = Math.min(most, Math.max(least, moved));
    setDrag(current.offset);
  };

  const onPointerUp = (event: PointerEvent<HTMLDivElement>) => {
    const current = gesture.current;
    clearTimeout(hold.current);
    if (!current || event.pointerId !== current.pointerId) return;
    gesture.current = null;
    if (!current.swiping) return;
    const end = swipeEnd(current.offset, current.width, leading, trailing);
    setDrag(null);
    if ("do" in end) {
      onOpen(null);
      onAction(end.do);
    } else {
      onOpen(end.open);
    }
  };

  return (
    <div
      className="chat-swipe"
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={cancel}
      onClickCapture={(event) => {
        // The keyboard presses without a pointer, which `detail` counts.
        const swallowed = swallowsClick.current && event.detail > 0;
        swallowsClick.current = false;
        const onContent = (event.target as Element).closest(".chat-swipe-content") !== null;
        if (!swallowed && !(open !== null && onContent)) return;
        event.preventDefault();
        event.stopPropagation();
        // A press on a row that is swiped aside brings it back.
        if (!swallowed) onOpen(null);
      }}
    >
      {side !== null && (
        <div className={classes("chat-swipe-actions", `chat-swipe-${side}`)} style={{ width: Math.abs(offset) }}>
          {actions.map((action) => (
            <button
              key={action}
              type="button"
              className={classes("chat-swipe-action", `chat-swipe-${looks[action].tone}`)}
              aria-label={t(looks[action].title)}
              data-testid={`swipe-${action}`}
              onClick={() => {
                onOpen(null);
                onAction(action);
              }}
            >
              <span>
                <Icon name={looks[action].icon} size={22} />
              </span>
            </button>
          ))}
        </div>
      )}
      <div
        className={classes("chat-swipe-content", drag !== null && "chat-swiping")}
        style={offset === 0 ? undefined : { insetInlineStart: offset }}
      >
        {children}
      </div>
    </div>
  );
}
