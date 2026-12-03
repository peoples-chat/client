// SPDX-License-Identifier: AGPL-3.0-only
// The back button of Android and of a browser goes back through the phone's stack, and first closes what lies over it, as
// White Noise Android's sheets, dialogs and menus do (whitenoise-android/.../ui/onboarding/OnboardingScreen.kt and the
// Compose sheets): the window's history has one entry for each screen of the stack and one for each layer open over it.
import { useLayoutEffect, useState } from "react";
import { flushSync } from "react-dom";

/** Something open over the screens that back closes or steps back in: a sheet, dialog, menu, viewer or onboarding step. */
interface Layer {
  /** Its place in the order things were opened: a sheet opened from another is later, also when both start at once. */
  order: number;
  latest: { onBack: () => void; enabled: boolean };
}

interface Stack {
  depth: number;
  goBack: () => void;
  layers: Layer[];
  /** A step back that was asked for here has not arrived yet. */
  leaving: boolean;
  /** A `follow` is waiting for the changes of this moment to end. */
  pending: boolean;
  /** How many layers were opened so far, for their order. */
  opened: number;
  /** What the window's one listener calls: the code that was loaded last, when it is loaded again. */
  onPopState: (state: unknown) => void;
}

/**
 * The window has one history, and a step in it can arrive when the shell that asked for it is gone. So it has one stack
 * and one listener too, also when this file is loaded again (a reload of the code while it runs, or a test's new start):
 * a second stack would take the steps back the first one asks for as the user's.
 */
const key = Symbol.for("peoples.chat/back-stack");
const holder = globalThis as typeof globalThis & { [key]?: Stack };
const stack: Stack = (holder[key] ??= (() => {
  const created: Stack = {
    depth: 0,
    goBack: () => {},
    layers: [],
    leaving: false,
    pending: false,
    opened: 0,
    onPopState: () => {},
  };
  window.addEventListener("popstate", ({ state }) => created.onPopState(state));
  return created;
})());

function depthIn(state: unknown): number {
  return typeof state === "object" && state !== null && "depth" in state && typeof state.depth === "number" ? state.depth : 0;
}

function total() {
  return stack.depth + stack.layers.length;
}

/** Makes the history as deep as the stack and what lies over it. */
function follow() {
  // A step that was put off can come when the window is gone, as at the end of a test.
  if (stack.leaving || typeof history === "undefined") return;
  const written = depthIn(history.state);
  const depth = total();
  for (let next = written + 1; next <= depth; next += 1) history.pushState({ depth: next }, "");
  if (written > depth) {
    stack.leaving = true;
    history.go(depth - written);
  }
}

/** Once the changes of this moment are made: a layer that closes while a screen opens leaves the history as it is. */
function settle() {
  if (stack.pending) return;
  stack.pending = true;
  queueMicrotask(() => {
    stack.pending = false;
    follow();
  });
}

/** One step back: the top layer, or else the top screen. False when nothing changed, as with a sheet that is busy. */
function stepBack(): boolean {
  const before = total();
  const top = stack.layers.at(-1);
  if (top) {
    if (!top.latest.enabled) return false;
    flushSync(() => top.latest.onBack());
  } else {
    if (stack.depth === 0) return false;
    flushSync(() => stack.goBack());
  }
  return total() < before;
}

stack.onPopState = (state) => {
  if (stack.leaving) {
    stack.leaving = false;
  } else {
    const steps = total() - depthIn(state);
    for (let step = 0; step < steps; step += 1) if (!stepBack()) break;
  }
  // Once that is drawn: a step forward has nothing to go to, a layer that stayed takes its entry back, and the stack can
  // have changed in the meantime.
  setTimeout(follow);
};

/** `depth` screens lie below the one shown; `goBack` leaves it. */
export function useHistoryDepth(depth: number, goBack: () => void) {
  useLayoutEffect(() => {
    stack.depth = depth;
    stack.goBack = goBack;
    settle();
  }, [depth, goBack]);

  useLayoutEffect(
    () => () => {
      stack.depth = 0;
      stack.goBack = () => {};
      // Not at once: another shell can take its place.
      setTimeout(follow);
    },
    [],
  );
}

/**
 * While it is mounted, the system's back calls `onBack` instead of leaving the screen below. `enabled` false keeps the
 * entry but does nothing, as for a sheet that cannot be dismissed while it works.
 */
export function useBackStep(onBack: () => void, enabled = true) {
  const [layer] = useState<Layer>(() => ({ order: (stack.opened += 1), latest: { onBack, enabled } }));
  useLayoutEffect(() => {
    layer.latest = { onBack, enabled };
  });

  useLayoutEffect(() => {
    const at = stack.layers.findIndex(({ order }) => order > layer.order);
    stack.layers.splice(at === -1 ? stack.layers.length : at, 0, layer);
    settle();
    return () => {
      const index = stack.layers.indexOf(layer);
      if (index !== -1) stack.layers.splice(index, 1);
      settle();
    };
  }, [layer]);
}

/** `useBackStep` for a layer that is shown only now and then, such as a menu that is open. */
export function BackStep({ onBack, enabled }: { onBack: () => void; enabled?: boolean }) {
  useBackStep(onBack, enabled);
  return null;
}
