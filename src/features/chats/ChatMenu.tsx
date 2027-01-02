// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-mac/whitenoise-mac/Views/SidebarViews.swift (ChatSidebarRowMenuItems) and
// whitenoise-ios/whitenoise-ios/Chats/ChatMutePicker.swift, drawn as m-chat-actions and, on a desktop, as a context menu
// The actions of one chat: a sheet on a phone, a menu at the pointer on a desktop.
import { type KeyboardEvent, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { MuteDuration } from "../../backend/backend";
import { useT } from "../../i18n";
import { useBackStep } from "../../shell/useHistoryDepth";
import { classes, Icon, ListRow, Sheet } from "../../ui";
import { type ChatAction, looks } from "./actions";

interface MenuProps {
  title: string;
  actions: ChatAction[];
  onAction: (action: ChatAction) => void;
  onClose: () => void;
}

const isDanger = (action: ChatAction) => looks[action].tone === "danger";

export function ChatActionSheet({ title, actions, onAction, onClose }: MenuProps) {
  const t = useT();
  return (
    <Sheet title={title} onClose={onClose} data-testid="chat-actions">
      {actions.map((action) => (
        <ListRow
          key={action}
          icon={looks[action].icon}
          label={t(looks[action].menuTitle ?? looks[action].title)}
          danger={isDanger(action)}
          data-testid={`action-${action}`}
          onClick={() => {
            onClose();
            onAction(action);
          }}
        />
      ))}
    </Sheet>
  );
}

const edge = 8;

/**
 * Escape, Tab, a press elsewhere, a scroll that moves its row, or a resize closes it. The focus goes back to what had it.
 * A scroll from before it opened does not: the list brought the row into view, and the browser told of it a frame late,
 * after the press (#537). The row has not moved since.
 */
export function ChatContextMenu({
  title,
  actions,
  at,
  anchor,
  onAction,
  onClose,
}: MenuProps & { at: { x: number; y: number }; anchor: Element | null }) {
  const t = useT();
  const menu = useRef<HTMLDivElement>(null);
  const [place, setPlace] = useState<{ left: number; top: number }>();
  const latest = useRef(onClose);
  useEffect(() => {
    latest.current = onClose;
  });
  useBackStep(onClose);

  useLayoutEffect(() => {
    const before = document.activeElement;
    const own = menu.current;
    if (!own) return;
    const box = own.getBoundingClientRect();
    setPlace({
      left: Math.max(edge, Math.min(at.x, window.innerWidth - box.width - edge)),
      top: at.y + box.height + edge <= window.innerHeight ? at.y : Math.max(edge, at.y - box.height),
    });
    own.querySelector<HTMLElement>("[role=menuitem]")?.focus({ preventScroll: true });
    return () => {
      // Not when a press moved it elsewhere.
      const now = document.activeElement;
      const here = now === null || now === document.body || own.contains(now);
      if (here && before instanceof HTMLElement && before.isConnected) {
        before.focus({ preventScroll: true });
      }
    };
  }, [at]);

  useEffect(() => {
    const close = () => latest.current();
    const outside = (event: Event) => {
      if (!menu.current?.contains(event.target as Node)) close();
    };
    const from = anchor?.getBoundingClientRect();
    const scrolled = (event: Event) => {
      const now = anchor?.getBoundingClientRect();
      if (from && now && now.top === from.top && now.left === from.left) return;
      outside(event);
    };
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("scroll", scrolled, true);
    window.addEventListener("resize", close);
    window.addEventListener("blur", close);
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("scroll", scrolled, true);
      window.removeEventListener("resize", close);
      window.removeEventListener("blur", close);
    };
  }, [anchor]);

  const onKeyDown = (event: KeyboardEvent) => {
    const items = [...(menu.current?.querySelectorAll<HTMLElement>("[role=menuitem]") ?? [])];
    const at = items.indexOf(document.activeElement as HTMLElement);
    const next = {
      ArrowDown: (at + 1) % items.length,
      ArrowUp: (at - 1 + items.length) % items.length,
      Home: 0,
      End: items.length - 1,
    }[event.key];
    if (next !== undefined) {
      event.preventDefault();
      items[next]?.focus();
    } else if (event.key === "Escape" || event.key === "Tab") {
      event.preventDefault();
      onClose();
    }
  };

  return createPortal(
    <div
      ref={menu}
      role="menu"
      aria-label={title}
      className="ui-menu"
      data-testid="chat-menu"
      // Measured and focused before it is placed, so it is see-through then, not hidden.
      style={place ?? { left: 0, top: 0, opacity: 0 }}
      onKeyDown={onKeyDown}
      onContextMenu={(event) => event.preventDefault()}
    >
      {actions.map((action) => (
        <button
          key={action}
          type="button"
          role="menuitem"
          tabIndex={-1}
          className={classes("ui-menu-item", isDanger(action) && "ui-menu-danger")}
          data-testid={`action-${action}`}
          onClick={() => {
            onClose();
            onAction(action);
          }}
        >
          <span>{t(looks[action].menuTitle ?? looks[action].title)}</span>
          <Icon name={looks[action].icon} size={20} />
        </button>
      ))}
    </div>,
    document.body,
  );
}

/** In the order they are offered (ChatMutePicker.swift). */
const durations: MuteDuration[] = ["oneHour", "eightHours", "oneWeek", "indefinitely"];

export function MutePicker({
  title,
  onChoose,
  onClose,
}: {
  title: string;
  onChoose: (duration: MuteDuration) => void;
  onClose: () => void;
}) {
  const t = useT();
  return (
    <Sheet title={t("chats.mute-title")} onClose={onClose} data-testid="mute-picker">
      <p className="chat-mute-message">{t("chats.mute-choose", { title })}</p>
      {durations.map((duration) => (
        <ListRow
          key={duration}
          label={t(`chats.mute-${duration}`)}
          data-testid={`mute-${duration}`}
          onClick={() => {
            onClose();
            onChoose(duration);
          }}
        />
      ))}
    </Sheet>
  );
}
