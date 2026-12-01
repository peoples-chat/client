// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/Core/ToastState.swift and the model in whitenoise-ios/Core/Toast.swift

export type ToastStyle = "success" | "warning" | "error";

export interface Toast {
  id: number;
  style: ToastStyle;
  title: string;
  message?: string;
  /** For support; only shown when the user opens it. Never the text of a raw error. */
  diagnostic?: string;
  /** Seconds. */
  duration: number;
}

const defaultDuration: Record<ToastStyle, number> = { success: 3, warning: 3.5, error: 4 };

/** A timer cannot wait longer than this many milliseconds. */
const longest = 2 ** 31 - 1;

/** How long to wait for a duration in seconds; null is for ever. */
export function waitMs(duration: number): number | null {
  if (Number.isNaN(duration) || duration <= 0) return 0;
  const milliseconds = duration * 1000;
  return milliseconds > longest ? null : milliseconds;
}

export type ToastInput = Omit<Toast, "id" | "duration" | "style"> & { duration?: number };

/** One toast at a time; a new one takes the place of the last. */
export function createToastStore() {
  let active: Toast | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let lastId = 0;
  const listeners = new Set<() => void>();

  function set(toast: Toast | null) {
    active = toast;
    for (const listener of listeners) listener();
  }

  function schedule(toast: Toast) {
    const wait = waitMs(toast.duration);
    if (wait === null) return;
    timer = setTimeout(() => {
      if (active?.id === toast.id) set(null);
    }, wait);
  }

  function present(style: ToastStyle, input: ToastInput) {
    clearTimeout(timer);
    const toast: Toast = { duration: defaultDuration[style], ...input, style, id: ++lastId };
    set(toast);
    schedule(toast);
  }

  return {
    active: () => active,
    success: (input: Omit<ToastInput, "diagnostic">) => present("success", input),
    warning: (input: Omit<ToastInput, "diagnostic">) => present("warning", input),
    error: (input: ToastInput) => present("error", input),
    /** An opened toast stays; closed again, it has its whole time once more. */
    setExpanded(expanded: boolean, id: number) {
      if (!active || active.id !== id) return;
      clearTimeout(timer);
      if (!expanded) schedule(active);
    },
    dismiss() {
      clearTimeout(timer);
      if (active) set(null);
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

export type ToastStore = ReturnType<typeof createToastStore>;

/** An upward swipe that went far enough, or is going to. Distances in px, down is positive. */
export function shouldDismissSwipe(translation: number, predicted: number): boolean {
  return translation <= -28 || predicted <= -60;
}

/** The app's toasts. Show them with <ToastHost>. */
export const toasts = createToastStore();
