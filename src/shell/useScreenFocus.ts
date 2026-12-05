// SPDX-License-Identifier: AGPL-3.0-only
// The focus goes with the screens: to the one that opens, and back to what opened it.
import { type RefObject, useLayoutEffect, useRef } from "react";

/** `level` grows as screens open over each other. A change of `columns` is not navigation and moves nothing. */
export function useScreenFocus(shell: RefObject<HTMLElement | null>, level: number, screen: string, columns: number) {
  const last = useRef({ level, columns });
  const openers = useRef(new Map<number, Element | null>());

  useLayoutEffect(() => {
    const before = last.current;
    last.current = { level, columns };
    if (before.columns !== columns || before.level === level) return;
    const target = shell.current?.querySelector<HTMLElement>(`[data-screen="${screen}"]`);
    if (level > before.level) {
      openers.current.set(before.level, document.activeElement);
      target?.focus();
      return;
    }
    const opener = openers.current.get(level);
    if (opener instanceof HTMLElement && opener.isConnected && opener !== document.body) opener.focus();
    else target?.focus();
  }, [shell, level, screen, columns]);
}
