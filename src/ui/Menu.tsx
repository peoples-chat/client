// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/Components/WNDropdown.swift
import { type KeyboardEvent, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { BackStep } from "../shell/useHistoryDepth";
import { IconButton } from "./Button";
import { classes } from "./classes";
import { Icon, type IconName } from "./Icon";

export interface MenuItem<Id extends string> {
  id: Id;
  label: string;
  icon?: IconName;
  danger?: boolean;
}

const gap = 4;
const edge = 8;

/** An icon button with a list of actions, in the order given wherever it opens. */
export function Menu<Id extends string>({
  label,
  icon = "more",
  items,
  onSelect,
  align = "end",
  ...rest
}: {
  label: string;
  icon?: IconName;
  items: MenuItem<Id>[];
  onSelect: (id: Id) => void;
  /** The edge it shares with its button: `start` for a button that has its room to the right. */
  align?: "start" | "end";
  "data-testid"?: string;
}) {
  const trigger = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const [shown, setShown] = useState(false);
  const [place, setPlace] = useState<{ left: number; top: number }>();

  const close = () => {
    setShown(false);
    setPlace(undefined);
    trigger.current?.focus();
  };

  useLayoutEffect(() => {
    if (!shown || !trigger.current || !list.current) return;
    const button = trigger.current.getBoundingClientRect();
    const menu = list.current.getBoundingClientRect();
    const below = button.bottom + gap;
    const left = Math.min(Math.max(edge, align === "start" ? button.left : button.right - menu.width), window.innerWidth - menu.width - edge);
    const top = below + menu.height + edge <= window.innerHeight ? below : Math.max(edge, button.top - gap - menu.height);
    setPlace({ left, top });
    list.current.querySelector<HTMLElement>("[role=menuitem]")?.focus();
  }, [shown, align]);

  useEffect(() => {
    if (!shown) return;
    const dismiss = () => {
      setShown(false);
      setPlace(undefined);
    };
    const outside = (event: Event) => {
      const target = event.target as Node;
      if (!list.current?.contains(target) && !trigger.current?.contains(target)) dismiss();
    };
    // Only a scroll that takes the button away: the one that brought it into view can still be reported after the press.
    const start = trigger.current?.getBoundingClientRect().top ?? 0;
    const scrolled = () => {
      if (Math.abs((trigger.current?.getBoundingClientRect().top ?? 0) - start) > 1) dismiss();
    };
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("scroll", scrolled, true);
    window.addEventListener("resize", dismiss);
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("scroll", scrolled, true);
      window.removeEventListener("resize", dismiss);
    };
  }, [shown]);

  const onKeyDown = (event: KeyboardEvent) => {
    const rows = [...(list.current?.querySelectorAll<HTMLElement>("[role=menuitem]") ?? [])];
    const at = rows.indexOf(document.activeElement as HTMLElement);
    const next = {
      ArrowDown: (at + 1) % rows.length,
      ArrowUp: (at - 1 + rows.length) % rows.length,
      Home: 0,
      End: rows.length - 1,
    }[event.key];
    if (next !== undefined) {
      event.preventDefault();
      rows[next]?.focus();
    } else if (event.key === "Escape" || event.key === "Tab") {
      // Prevented, so that a sheet the menu is in stays open.
      event.preventDefault();
      close();
    }
  };

  return (
    <>
      <IconButton
        ref={trigger}
        icon={icon}
        label={label}
        popup="menu"
        expanded={shown}
        data-testid={rest["data-testid"]}
        onClick={() => (shown ? close() : setShown(true))}
      />
      {shown && <BackStep onBack={close} />}
      {shown &&
        createPortal(
          <div
            ref={list}
            role="menu"
            aria-label={label}
            className="ui-menu"
            // Measured and focused before it is placed, so it is see-through then, not hidden.
            style={place ?? { left: 0, top: 0, opacity: 0 }}
            onKeyDown={onKeyDown}
            onClick={(event) => event.stopPropagation()}
          >
            {items.map((item) => (
              <button
                key={item.id}
                type="button"
                role="menuitem"
                tabIndex={-1}
                className={classes("ui-menu-item", item.danger && "ui-menu-danger")}
                data-testid={`menu-item-${item.id}`}
                onClick={() => {
                  close();
                  onSelect(item.id);
                }}
              >
                <span>{item.label}</span>
                {item.icon && <Icon name={item.icon} size={20} />}
              </button>
            ))}
          </div>,
          document.body,
        )}
    </>
  );
}
