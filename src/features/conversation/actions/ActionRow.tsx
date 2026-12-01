// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Conversation/MessageActionHold.swift and ConversationView.swift
// (agentMessageBubbleRow: the hold, the accessibility actions, the selection)
// Around a message: holding it, its other mouse button or its own button open its menu, and it can be chosen.
import { type MouseEvent, type PointerEvent, type ReactNode, useEffect, useRef } from "react";
import { useT } from "../../../i18n";
import { classes, Icon, IconButton } from "../../../ui";
import { singleLine } from "../../chats/text";
import { isMine, mentionNames } from "../messages/rules";
import type { TimelineRow } from "../timeline/Timeline";
import { ActionMenu } from "./ActionMenu";
import "./actions.css";
import { copyText, hasActions, isBubble } from "./rules";
import type { Acting } from "./useActing";

const holdMs = 500;
/** How far a finger that holds may move, in pixels. */
const slop = 10;

/** A hold on a link copies the link. */
const isLink = (target: EventTarget) => target instanceof Element && target.closest("a[role=link]") !== null;
const reactionOf = (target: EventTarget) =>
  target instanceof Element ? (target.closest<HTMLElement>("[data-reaction]")?.dataset.reaction ?? null) : null;

export function ActionRow({ acting, row, children }: { acting: Acting; row: TimelineRow; children: ReactNode }) {
  const t = useT();
  const { timeline } = row.message;
  // A row that shows nothing must stay empty, so that it takes no space.
  if (!isBubble(timeline, t)) return children;
  if (acting.selected) return <ChoosableRow acting={acting} row={row}>{children}</ChoosableRow>;
  return <HoldableRow acting={acting} row={row}>{children}</HoldableRow>;
}

function ChoosableRow({ acting, row, children }: { acting: Acting; row: TimelineRow; children: ReactNode }) {
  const t = useT();
  const { timeline } = row.message;
  const { messageIdHex } = timeline;
  const chosen = acting.selected?.has(messageIdHex) ?? false;
  const label = t(chosen ? "messageActions.deselect-message" : "messageActions.select-message");
  // The message itself is not read while it is being chosen.
  const said = timeline.deleted ? null : singleLine(copyText(timeline, mentionNames(row.identities), t), 100);
  return (
    <div className="action-row action-row-choosable">
      <button
        type="button"
        role="checkbox"
        aria-checked={chosen}
        aria-label={said ? `${label}: ${said}` : label}
        className="action-choose"
        data-testid="choose-message"
        onClick={() => acting.toggleSelected(messageIdHex)}
      >
        <span className={classes("action-check", chosen && "action-check-on")}>
          {chosen && <Icon name="tick" size={14} stroke={2.6} />}
        </span>
      </button>
      <div className="action-row-content" inert>
        {children}
      </div>
    </div>
  );
}

function HoldableRow({ acting, row, children }: { acting: Acting; row: TimelineRow; children: ReactNode }) {
  const t = useT();
  const { timeline } = row.message;
  const { messageIdHex } = timeline;
  const root = useRef<HTMLDivElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const from = useRef({ x: 0, y: 0 });
  const held = useRef(false);
  useEffect(() => () => clearTimeout(timer.current), []);

  const enabled = hasActions(timeline, t);
  const isOpen = acting.menu?.messageIdHex === messageIdHex;
  const mine = isMine(timeline, acting.viewer.ownAccountIdHex);

  const open = (target: EventTarget) => {
    const emoji = reactionOf(target);
    if (emoji !== null) {
      acting.bubble.showReactions?.(messageIdHex, emoji);
      return;
    }
    const bubble = root.current?.querySelector(".message-bubble, .message-emoji");
    if (!bubble) return;
    acting.openMenu({
      messageIdHex,
      bubble: bubble.getBoundingClientRect(),
      bodyHeight: bubble.querySelector(".message-body")?.getBoundingClientRect().height ?? null,
    });
  };

  const onPointerDown = (event: PointerEvent) => {
    held.current = false;
    clearTimeout(timer.current);
    const { target } = event;
    if (event.pointerType !== "touch" || !event.isPrimary || isLink(target)) return;
    from.current = { x: event.clientX, y: event.clientY };
    timer.current = setTimeout(() => {
      held.current = true;
      open(target);
    }, holdMs);
  };
  const onPointerMove = (event: PointerEvent) => {
    const { x, y } = from.current;
    if (Math.hypot(event.clientX - x, event.clientY - y) > slop) clearTimeout(timer.current);
  };
  const release = () => clearTimeout(timer.current);

  const onContextMenu = (event: MouseEvent) => {
    // Text that is chosen with the mouse keeps the system's menu.
    const selection = getSelection();
    const keepsOwn = selection && !selection.isCollapsed && root.current?.contains(selection.anchorNode);
    if (keepsOwn && !held.current) return;
    event.preventDefault();
    clearTimeout(timer.current);
    if (held.current) return;
    held.current = "pointerType" in event.nativeEvent && event.nativeEvent.pointerType === "touch";
    open(event.target);
  };

  // The click that ends a hold presses nothing.
  const onClickCapture = (event: MouseEvent) => {
    if (!held.current || !(event.target instanceof Node) || !root.current?.contains(event.target)) return;
    held.current = false;
    if (event.detail === 0) return;
    event.preventDefault();
    event.stopPropagation();
  };

  if (!enabled) return <div className="action-row">{children}</div>;
  return (
    <div
      ref={root}
      className={classes("action-row", mine && "action-row-own", isOpen && "action-row-open")}
      data-testid="action-row"
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={release}
      onPointerCancel={release}
      onContextMenu={onContextMenu}
      onClickCapture={onClickCapture}
    >
      {children}
      <span className="action-more">
        <IconButton
          icon="more"
          size={20}
          label={t("messageActions.show-actions")}
          popup="menu"
          expanded={isOpen}
          data-testid="show-actions"
          onClick={() => root.current && open(root.current)}
        />
      </span>
      {isOpen && acting.menu && (
        <ActionMenu acting={acting} row={row} target={acting.menu}>
          {children}
        </ActionMenu>
      )}
    </div>
  );
}
