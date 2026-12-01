// SPDX-License-Identifier: AGPL-3.0-only
// The back button of Android and of a browser goes back through the phone's stack: the window's history has one entry for
// each screen of it.
import { useLayoutEffect } from "react";

/** The window has one history, and a step in it can arrive when the shell that asked for it is gone. */
const stack = {
  depth: 0,
  goBack: () => {},
  /** A step back that was asked for here has not arrived yet. */
  leaving: false,
};

function depthIn(state: unknown): number {
  return typeof state === "object" && state !== null && "depth" in state && typeof state.depth === "number" ? state.depth : 0;
}

/** Makes the history as deep as the stack. */
function follow() {
  if (stack.leaving) return;
  const written = depthIn(history.state);
  for (let next = written + 1; next <= stack.depth; next += 1) history.pushState({ depth: next }, "");
  if (written > stack.depth) {
    stack.leaving = true;
    history.go(stack.depth - written);
  }
}

window.addEventListener("popstate", ({ state }) => {
  if (stack.leaving) {
    stack.leaving = false;
  } else {
    const steps = stack.depth - depthIn(state);
    for (let step = 0; step < steps; step += 1) stack.goBack();
  }
  // Once that is drawn: a step forward has nothing to go to, and the stack can have changed in the meantime.
  setTimeout(follow);
});

/** `depth` screens lie below the one shown; `goBack` leaves it. */
export function useHistoryDepth(depth: number, goBack: () => void) {
  useLayoutEffect(() => {
    stack.depth = depth;
    stack.goBack = goBack;
    follow();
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
