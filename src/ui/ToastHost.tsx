// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: the views in whitenoise-ios/Core/Toast.swift
import { type PointerEvent, useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { t } from "../i18n";
import { classes } from "./classes";
import { CopyButton } from "./Copy";
import { Icon, type IconName } from "./Icon";
import { aboveModals } from "./Modal";
import { shouldDismissSwipe, type Toast, type ToastStore, type ToastStyle, toasts } from "./toasts";

const icons: Record<ToastStyle, IconName> = { success: "tick", warning: "info", error: "block" };

/** A swipe starts after this many px, so that a press is still a press. */
const minimumDrag = 8;

/** How far a swipe would go on: its speed for a quarter of a second, about what iOS predicts. */
const predictionMs = 250;

/**
 * A toast slides out as it came in. React takes the real one away at once, so that nobody is told about it any longer; what
 * slides is a picture of it, from where a swipe left it.
 */
function slideOut(toast: HTMLElement) {
  const host = toast.closest(".ui-toasts");
  if (!host || !toast.animate || !matchMedia("(prefers-reduced-motion: no-preference)").matches) return;
  const picture = toast.cloneNode(true) as HTMLElement;
  for (const element of [picture, ...picture.querySelectorAll("*")]) {
    element.removeAttribute("id");
    element.removeAttribute("data-testid");
  }
  picture.setAttribute("aria-hidden", "true");
  picture.inert = true;
  picture.classList.add("ui-toast-leaving");
  const from = getComputedStyle(toast).transform;
  host.prepend(picture);
  const slide = picture.animate(
    [{ transform: from }, { transform: `translateY(${-(toast.offsetHeight + host.getBoundingClientRect().top + 24)}px)` }],
    { duration: 300, easing: "cubic-bezier(0.5, 0, 0.6, 1)", fill: "forwards" },
  );
  slide.onfinish = () => picture.remove();
}

/** Put it once at the root. Toasts show above sheets and dialogs, and stay usable there. */
export function ToastHost({ store = toasts }: { store?: ToastStore }) {
  const toast = useSyncExternalStore(store.subscribe, store.active);
  return createPortal(
    <section {...aboveModals} className="ui-toasts" aria-label={t("ui.notifications")}>
      {/* Both are always there: a screen reader only speaks what comes into a region it knows. */}
      {(["polite", "assertive"] as const).map((urgency) => (
        <div key={urgency} aria-live={urgency}>
          {toast && (toast.style === "success") === (urgency === "polite") && (
            <ToastView key={toast.id} toast={toast} store={store} />
          )}
        </div>
      ))}
    </section>,
    document.body,
  );
}

function ToastView({ toast, store }: { toast: Toast; store: ToastStore }) {
  const detailsId = useId();
  const [expanded, setExpanded] = useState(false);
  const [offset, setOffset] = useState(0);
  const drag = useRef<{ y: number; lastY: number; lastTime: number; speed: number; moved: boolean } | null>(null);
  const swiped = useRef(false);
  const element = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const shown = element.current;
    return () => {
      if (shown) slideOut(shown);
    };
  }, []);

  useEffect(() => () => store.setExpanded(false, toast.id), [store, toast.id]);

  const toggle = () => {
    if (!toast.diagnostic || swiped.current) return;
    setExpanded(!expanded);
    store.setExpanded(!expanded, toast.id);
  };

  const onPointerDown = (event: PointerEvent) => {
    swiped.current = false;
    // Text in the details can be selected instead.
    if ((event.target as Element).closest(".ui-toast-details")) return;
    drag.current = { y: event.clientY, lastY: event.clientY, lastTime: event.timeStamp, speed: 0, moved: false };
  };
  const onPointerMove = (event: PointerEvent) => {
    const state = drag.current;
    if (!state) return;
    const by = event.clientY - state.y;
    if (!state.moved) {
      if (Math.abs(by) < minimumDrag) return;
      state.moved = true;
      swiped.current = true;
      event.currentTarget.setPointerCapture?.(event.pointerId);
    }
    const elapsed = event.timeStamp - state.lastTime;
    if (elapsed > 0) state.speed = (event.clientY - state.lastY) / elapsed;
    state.lastY = event.clientY;
    state.lastTime = event.timeStamp;
    setOffset(Math.min(0, by));
  };
  const onPointerUp = (event: PointerEvent) => {
    const state = drag.current;
    drag.current = null;
    if (!state?.moved) return;
    const by = event.clientY - state.y;
    if (shouldDismissSwipe(by, by + state.speed * predictionMs)) store.dismiss();
    else setOffset(0);
  };

  const text = (
    <>
      <span className="ui-toast-icon">
        <Icon name={icons[toast.style]} size={20} />
      </span>
      <span className="ui-toast-text">
        <span className="ui-toast-title">{toast.title}</span>
        {toast.message && <span className="ui-toast-message">{toast.message}</span>}
      </span>
    </>
  );

  return (
    <div
      ref={element}
      className={classes("ui-toast", `ui-toast-${toast.style}`)}
      style={offset ? { transform: `translateY(${offset}px)`, transition: "none" } : undefined}
      data-testid="toast"
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={() => {
        drag.current = null;
        setOffset(0);
      }}
      onKeyDown={(event) => {
        if (event.key !== "Escape") return;
        // Prevented, so that a sheet below stays open.
        event.preventDefault();
        store.dismiss();
      }}
    >
      {toast.diagnostic ? (
        <button
          type="button"
          className="ui-toast-main"
          aria-expanded={expanded}
          aria-controls={detailsId}
          data-testid="toast-expand"
          onClick={toggle}
        >
          {text}
          <span className={classes("ui-toast-chevron", expanded && "ui-toast-chevron-up")}>
            <Icon name="chevron-down" size={18} />
          </span>
        </button>
      ) : (
        <div className="ui-toast-main">{text}</div>
      )}
      {expanded && toast.diagnostic && (
        <div id={detailsId} className="ui-toast-details" role="group" aria-label={t("ui.toast-details")}>
          <span className="ui-mono">{toast.diagnostic}</span>
          <CopyButton value={toast.diagnostic} />
        </div>
      )}
    </div>
  );
}
