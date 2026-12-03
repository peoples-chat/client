// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Conversation/MessageActionsMenu.swift and ConversationView.swift
// (messageActionsOverlay, actionsMenu). Drawn as m-message-actions.
// The message, lifted, with the reactions above it and what can be done below.
import { type CSSProperties, type KeyboardEvent, type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useT } from "../../../i18n";
import { useBackStep } from "../../../shell/useHistoryDepth";
import { classes, Icon, type IconName } from "../../../ui";
import { isMine } from "../messages/rules";
import { elided, reactionEmoji } from "../messages/sanitize";
import type { TimelineRow } from "../timeline/Timeline";
import { type MenuLayout, menuLayout } from "./menuLayout";
import { quickReactions } from "./quickReactions";
import { ownEmojis } from "./reactions";
import { type ActionId, availableActions } from "./rules";
import type { Acting, MenuTarget } from "./useActing";

const icons: Record<ActionId, IconName> = {
  retry: "arrow-up",
  reply: "reply",
  edit: "pencil",
  history: "clock",
  copy: "copy",
  select: "tick",
  info: "info",
  delete: "trash",
};

const labels = {
  retry: "messageActions.retry",
  reply: "messageActions.reply",
  edit: "messageActions.edit",
  history: "messageActions.view-history",
  copy: "messageActions.copy",
  select: "messageActions.select",
  info: "messageActions.info",
  delete: "messageActions.delete",
} as const;

interface Item {
  id: string;
  label: string;
  icon: IconName;
  danger: boolean;
  onSelect: () => void;
}

export function ActionMenu({
  acting,
  row,
  target,
  children,
}: {
  acting: Acting;
  row: TimelineRow;
  target: MenuTarget;
  children: ReactNode;
}) {
  const t = useT();
  const { timeline, references } = row.message;
  const { viewer, closeMenu } = acting;
  const layer = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const [layout, setLayout] = useState<MenuLayout | null>(null);

  const own = ownEmojis(references.reactions);
  const [quick] = useState(() => quickReactions());
  const emojis = [...quick, ...own.slice(0, 1).filter((emoji) => !quick.includes(emoji))];
  const picker = acting.options.emojiPicker !== undefined;
  const reactionCount = viewer.canSend ? emojis.length + (picker ? 1 : 0) : 0;
  const mine = isMine(timeline, viewer.ownAccountIdHex);

  const extra = acting.options.extraActions?.(timeline) ?? [];
  const more = (place: "middle" | "end") =>
    extra
      .filter((action) => action.place === place)
      .map((action): Item => ({
        id: action.id,
        label: action.label,
        icon: action.icon,
        danger: action.danger ?? false,
        onSelect: () => {
          closeMenu();
          action.onSelect();
        },
      }));
  const toItem = (id: ActionId): Item => ({
    id,
    label: t(labels[id]),
    icon: icons[id],
    danger: id === "delete",
    onSelect: () => acting.act(id, row),
  });
  const actions = availableActions(timeline, viewer);
  const afterHistory = actions.findIndex((id) => id === "copy" || id === "select");
  const items = [
    ...actions.slice(0, afterHistory).map(toItem),
    ...more("middle"),
    ...actions.slice(afterHistory).filter((id) => id !== "delete").map(toItem),
    ...more("end"),
    ...actions.filter((id) => id === "delete").map(toItem),
  ];

  // Only the menu can be used, and the toasts. The focus goes back to where it was.
  useLayoutEffect(() => {
    const element = layer.current;
    if (!element) return;
    const before = document.activeElement;
    const others = [...document.body.children].filter(
      (other) => other !== element && !other.hasAttribute("inert") && !other.hasAttribute("data-above-modals"),
    );
    for (const other of others) other.setAttribute("inert", "");
    list.current?.querySelector<HTMLElement>("[role=menuitem]")?.focus({ preventScroll: true });
    return () => {
      for (const other of others) other.removeAttribute("inert");
      if (before instanceof HTMLElement && before.isConnected) before.focus({ preventScroll: true });
    };
  }, []);

  const itemCount = items.length;
  useLayoutEffect(() => {
    const place = () => {
      const { width, height, left, top } = target.bubble;
      setLayout(
        menuLayout({
          width: window.innerWidth,
          height: window.innerHeight,
          bubble: { width, height, left, top },
          bodyHeight: target.bodyHeight,
          menuHeight: (list.current?.scrollHeight ?? 0) + 2,
          reactions: reactionCount,
          alignsRight: mine !== (getComputedStyle(document.documentElement).direction === "rtl"),
        }),
      );
    };
    place();
  }, [target, itemCount, reactionCount, mine]);

  // It is where the bubble was before the lift.
  const close = useRef(closeMenu);
  useEffect(() => {
    close.current = closeMenu;
  });
  useBackStep(closeMenu);
  useEffect(() => {
    const { innerWidth } = window;
    const resized = () => {
      if (window.innerWidth !== innerWidth) close.current();
    };
    window.addEventListener("resize", resized);
    return () => window.removeEventListener("resize", resized);
  }, []);

  const onKeyDown = (event: KeyboardEvent) => {
    const rows = [...(list.current?.querySelectorAll<HTMLElement>("[role=menuitem]") ?? [])];
    const stops = [...(layer.current?.querySelectorAll<HTMLElement>(".action-emoji") ?? [])];
    const active = document.activeElement as HTMLElement;
    const at = rows.indexOf(active);
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      closeMenu();
    } else if (event.key === "Tab") {
      event.preventDefault();
      // The reactions one by one, and the menu as one.
      const order = [...stops, rows[Math.max(at, 0)]].filter((stop) => stop !== undefined);
      const next = order[(order.indexOf(active) + (event.shiftKey ? -1 : 1) + order.length) % order.length];
      next?.focus();
    } else if (at >= 0) {
      const next = {
        ArrowDown: (at + 1) % rows.length,
        ArrowUp: (at - 1 + rows.length) % rows.length,
        Home: 0,
        End: rows.length - 1,
      }[event.key];
      if (next === undefined) return;
      event.preventDefault();
      rows[next]?.focus();
    } else {
      const step = { ArrowRight: 1, ArrowLeft: -1 }[event.key];
      if (step === undefined || stops.length === 0) return;
      event.preventDefault();
      stops[(stops.indexOf(active) + step + stops.length) % stops.length]?.focus();
    }
  };

  const pressed = useRef(false);
  const top = layout?.top ?? 0;
  const previewTop = top + (reactionCount > 0 ? 62 : 0);
  const previewStyle: CSSProperties & { "--action-excerpt"?: string } = {
    top: previewTop,
    left: target.bubble.left,
    width: target.bubble.width,
    height: layout?.previewHeight,
    ...(layout?.excerptHeight != null && { "--action-excerpt": `${layout.excerptHeight}px` }),
  };
  return createPortal(
    <div
      ref={layer}
      className="action-layer"
      // Measured and focused before it is placed, so it is see-through then, not hidden.
      style={layout ? undefined : { opacity: 0 }}
      role="dialog"
      aria-modal="true"
      aria-label={t("messageActions.title")}
      data-testid="action-menu"
      onKeyDown={onKeyDown}
      onPointerDown={(event) => {
        pressed.current = event.target === event.currentTarget;
        event.stopPropagation();
      }}
      // The finger that opened it is not a press beside it.
      onClickCapture={(event) => {
        if (event.target === event.currentTarget && !pressed.current) event.stopPropagation();
      }}
      onContextMenu={(event) => {
        event.preventDefault();
        event.stopPropagation();
      }}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) event.preventDefault();
      }}
      onClick={(event) => {
        event.stopPropagation();
        if (event.target === event.currentTarget && pressed.current) closeMenu();
      }}
    >
      {reactionCount > 0 && (
        <div
          className={classes("action-group", mine && "action-group-own")}
          style={{ top, left: layout?.left, width: layout?.width }}
        >
          <div className="action-emojis" role="group" aria-label={t("messageActions.reactions")}>
            {emojis.map((emoji) => (
              <button
                key={emoji}
                type="button"
                className={classes("action-emoji", own.includes(emoji) && "action-emoji-own")}
                aria-label={t("messageActions.react", { emoji: reactionEmoji(emoji) })}
                aria-pressed={own.includes(emoji)}
                data-testid="quick-reaction"
                onClick={() => {
                  closeMenu();
                  acting.react(timeline.messageIdHex, emoji);
                }}
              >
                {elided(reactionEmoji(emoji), 8)}
              </button>
            ))}
            {picker && (
              <button
                type="button"
                className="action-emoji action-emoji-more"
                aria-label={t("messageActions.more-reactions")}
                data-testid="more-reactions"
                onClick={() => {
                  closeMenu();
                  acting.showSheet({ type: "emoji", messageIdHex: timeline.messageIdHex });
                }}
              >
                <Icon name="plus" size={24} />
              </button>
            )}
          </div>
        </div>
      )}
      <div
        className={classes("action-preview", layout?.excerptHeight != null && "action-preview-excerpt")}
        style={previewStyle}
        aria-hidden="true"
        inert
        data-testid="action-preview"
      >
        {children}
      </div>
      <div
        className={classes("action-group", mine && "action-group-own")}
        style={{ top: previewTop + (layout?.previewHeight ?? 0) + 10, left: layout?.left, width: layout?.width }}
      >
        <div
          ref={list}
          className="ui-menu action-menu"
          role="menu"
          aria-label={t("messageActions.title")}
          style={{ maxHeight: layout?.menuHeight }}
        >
          {items.map((item) => (
            <button
              key={item.id}
              type="button"
              role="menuitem"
              tabIndex={-1}
              className={classes("ui-menu-item", item.danger && "ui-menu-danger")}
              data-testid={`action-${item.id}`}
              onClick={item.onSelect}
            >
              <span>{item.label}</span>
              <Icon name={item.icon} size={20} />
            </button>
          ))}
        </div>
      </div>
    </div>,
    document.body,
  );
}
