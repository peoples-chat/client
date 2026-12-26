// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: the sheets and alerts of whitenoise-ios/RootView.swift, with the rules of docs/ios-design.md
// and whitenoise-ios/Components/WNProfileFailureAlert.swift
import { type ReactNode, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { t } from "../i18n";
import { useBackStep } from "../shell/useHistoryDepth";
import { twoColumnsFrom, useWindowWidth } from "../shell/layout";
import { BackButton, Button, IconButton } from "./Button";
import { classes } from "./classes";

/** Marks an overlay that stays usable while a sheet is open, as toasts do. */
export const aboveModals = { "data-above-modals": "" };

const open: HTMLElement[] = [];

/** Only the top one of the open sheets and dialogs can be used, and toasts. */
function settleInert() {
  const top = open.at(-1);
  for (const element of document.body.children) {
    if (element.hasAttribute("data-above-modals") || element.tagName === "SCRIPT") continue;
    element.toggleAttribute("inert", top !== undefined && element !== top);
  }
}

const focusable =
  'a[href], button:not(:disabled), input:not(:disabled), textarea:not(:disabled), select:not(:disabled), [tabindex]:not([tabindex="-1"])';

function trapTab(event: KeyboardEvent, panel: HTMLElement) {
  const stops = [...panel.querySelectorAll<HTMLElement>(focusable)].filter((stop) => stop.offsetParent !== null);
  const first = stops[0];
  const last = stops.at(-1);
  const active = document.activeElement;
  const outside = !panel.contains(active) || active === panel;
  // A toast is above the sheet and reached on purpose; leave it alone.
  if (active?.closest("[data-above-modals]")) return;
  if (!first || !last) event.preventDefault();
  else if (event.shiftKey && (active === first || outside)) {
    event.preventDefault();
    last.focus();
  } else if (!event.shiftKey && (active === last || !panel.contains(active))) {
    event.preventDefault();
    first.focus();
  }
}

/** Dragging the handle this far down closes the sheet. */
const dismissDistance = 80;

export interface ModalProps {
  title: string;
  /** Below the title. */
  subtitle?: string;
  /** For a step of several: to the one before. */
  onBack?: () => void;
  onClose: () => void;
  children?: ReactNode;
  /** False while leaving would strand work the sheet started. */
  dismissible?: boolean;
  /**
   * False: no Close button, for a later step drawn with Back alone. Escape and a press outside then step back as well.
   * Needs `onBack`.
   */
  closable?: boolean;
  /** Opened from the call screen, which is over the other sheets: this one goes over it (the screen picker, #1068). */
  aboveCalls?: boolean;
  /** On a phone it is a page of its own, with Back where the others have Close. */
  page?: boolean;
  "data-testid"?: string;
}

function Modal({
  title,
  subtitle,
  onBack,
  onClose,
  children,
  dismissible = true,
  closable = true,
  aboveCalls = false,
  page = false,
  kind,
  describedBy,
  ...rest
}: ModalProps & { kind: "sheet" | "dialog" | "alert"; describedBy?: string }) {
  const titleId = useId();
  const layer = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const [drag, setDrag] = useState<{ start: number; by: number } | null>(null);
  const narrow = useWindowWidth() < twoColumnsFrom;
  const leave = closable ? onClose : (onBack ?? onClose);

  const latest = useRef({ onClose: leave, dismissible });
  useEffect(() => {
    latest.current = { onClose: leave, dismissible };
  });

  useLayoutEffect(() => {
    const element = layer.current;
    const inside = panel.current;
    if (!element || !inside) return;
    const before = document.activeElement;
    open.push(element);
    settleInert();
    (inside.querySelector<HTMLElement>('[data-autofocus="true"]') ?? inside).focus();

    const onKeyDown = (event: KeyboardEvent) => {
      if (open.at(-1) !== element || event.defaultPrevented || event.isComposing) return;
      if (event.key === "Tab") trapTab(event, inside);
      else if (event.key === "Escape" && latest.current.dismissible) latest.current.onClose();
    };
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      open.splice(open.indexOf(element), 1);
      settleInert();
      if (before instanceof HTMLElement && before.isConnected) before.focus();
    };
  }, []);

  const pressedScrim = useRef(false);
  const close = () => {
    if (dismissible) leave();
  };
  // The system's back steps back in a sheet of several steps, and closes it from the first; an alert's back is Cancel.
  useBackStep(onBack ?? onClose, dismissible);

  return createPortal(
    <div
      ref={layer}
      className={classes("ui-scrim", `ui-scrim-${kind}`, aboveCalls && "ui-scrim-above-calls", page && "ui-scrim-page")}
      data-testid={rest["data-testid"] && `${rest["data-testid"]}-scrim`}
      // A press that starts on the panel, such as a text selection, and ends on the scrim does not close it.
      onPointerDown={(event) => {
        pressedScrim.current = event.target === event.currentTarget;
      }}
      // Nor does it take the focus out of the panel.
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) event.preventDefault();
      }}
      onClick={(event) => {
        // Nothing pressed in here is a press on what opened it.
        event.stopPropagation();
        if (event.target === event.currentTarget && pressedScrim.current && kind !== "alert") close();
      }}
    >
      <div
        ref={panel}
        role={kind === "alert" ? "alertdialog" : "dialog"}
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={describedBy}
        tabIndex={-1}
        className={classes("ui-modal", `ui-modal-${kind}`, page && "ui-modal-page")}
        style={drag ? { transform: `translateY(${drag.by}px)`, transition: "none" } : undefined}
        data-testid={rest["data-testid"]}
      >
        {kind === "sheet" && (
          <button
            type="button"
            className="ui-sheet-handle"
            aria-label={t("ui.close")}
            disabled={!dismissible}
            onClick={close}
            onPointerDown={(event) => {
              event.currentTarget.setPointerCapture?.(event.pointerId);
              setDrag({ start: event.clientY, by: 0 });
            }}
            onPointerMove={(event) => {
              const y = event.clientY;
              setDrag((current) => current && { ...current, by: Math.max(0, y - current.start) });
            }}
            onPointerUp={() => {
              if (drag && drag.by >= dismissDistance) close();
              setDrag(null);
            }}
            onPointerCancel={() => setDrag(null)}
          />
        )}
        <div className="ui-modal-header">
          {onBack && <BackButton disabled={!dismissible} data-testid="sheet-back" onClick={onBack} />}
          <div className="ui-modal-titles">
            <h2 id={titleId}>{title}</h2>
            {subtitle && <p role="status">{subtitle}</p>}
          </div>
          {kind !== "alert" && closable && (
            <span className="ui-modal-close">
              <IconButton
                icon={page && narrow ? "chevron-left" : "close"}
                size={page && narrow ? 26 : undefined}
                label={t("ui.close")}
                disabled={!dismissible}
                data-testid="sheet-close"
                onClick={close}
              />
            </span>
          )}
        </div>
        <div className="ui-modal-body">{children}</div>
      </div>
    </div>,
    document.body,
  );
}

/** From the bottom on a phone; on a desktop a dialog in the middle, as the design does (m-new-chat, d-new-chat). */
export function Sheet(props: ModalProps) {
  return <Modal {...props} kind="sheet" />;
}

/** In the middle at every width. */
export function Dialog(props: ModalProps) {
  return <Modal {...props} kind="dialog" />;
}

/**
 * An alert with buttons of its own (`children`), in a column: a press outside does nothing, and Escape is `onClose`. For
 * one action and Cancel, `ConfirmDialog`.
 */
export function AlertDialog({
  title,
  message,
  onClose,
  children,
  ...rest
}: {
  title: string;
  message?: ReactNode;
  onClose: () => void;
  children: ReactNode;
  "data-testid"?: string;
}) {
  const messageId = useId();
  return (
    <Modal {...rest} kind="alert" title={title} onClose={onClose} describedBy={message ? messageId : undefined}>
      {message && (
        <p id={messageId} className="ui-alert-message" data-testid={rest["data-testid"] && `${rest["data-testid"]}-message`}>
          {message}
        </p>
      )}
      <div className="ui-alert-actions">{children}</div>
    </Modal>
  );
}

/**
 * A question that needs an answer. It closes as soon as it is answered, and only then: a press outside does nothing, and
 * Escape is the cancel button.
 */
export function ConfirmDialog({
  title,
  message,
  action,
  cancelLabel = t("ui.cancel"),
  onConfirm,
  onClose,
  ...rest
}: {
  title: string;
  message?: ReactNode;
  /** Without one, the alert only informs. */
  action?: { label: string; destructive?: boolean; disabled?: boolean };
  cancelLabel?: string;
  onConfirm?: () => void;
  onClose: () => void;
  "data-testid"?: string;
}) {
  const messageId = useId();
  return (
    <Modal {...rest} kind="alert" title={title} onClose={onClose} describedBy={message ? messageId : undefined}>
      {message && (
        <p id={messageId} className="ui-alert-message">
          {message}
        </p>
      )}
      <div className="ui-alert-actions">
        {action && (
          <Button
            size="standard"
            emphasis={action.destructive ? "danger" : "primary"}
            disabled={action.disabled}
            data-autofocus={!action.destructive && !action.disabled}
            data-testid="confirm"
            onClick={() => {
              onClose();
              onConfirm?.();
            }}
          >
            {action.label}
          </Button>
        )}
        <Button
          size="standard"
          emphasis="secondary"
          data-autofocus={!action || action.destructive || action.disabled}
          data-testid="cancel"
          onClick={onClose}
        >
          {cancelLabel}
        </Button>
      </div>
    </Modal>
  );
}
