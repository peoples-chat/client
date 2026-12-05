// SPDX-License-Identifier: AGPL-3.0-only
// The value of the last commit, for callbacks and effects that outlive a render.
import { type RefObject, useLayoutEffect, useRef } from "react";

/**
 * A ref that holds `value` as it was last committed. It is written in a layout effect, before any passive effect or event
 * handler reads it, and never while rendering: a render that React drops must not change what callbacks see.
 */
export function useLatest<T>(value: T): Readonly<RefObject<T>> {
  const latest = useRef(value);
  useLayoutEffect(() => {
    latest.current = value;
  }, [value]);
  return latest;
}
