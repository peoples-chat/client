// SPDX-License-Identifier: AGPL-3.0-only
// How many columns the window has room for. The design draws 390 and 1280 px; its columns' widths give the rest.
import { createContext, useContext, useSyncExternalStore } from "react";

/** One column below it; rail, list and pane from it. base.css and tokens.css use the same. */
export const twoColumnsFrom = 900;
export const railWidth = 68;
export const paneMinimum = 520;
export const detailsWidth = 280;

export interface Layout {
  /** 1 is a phone's stack. */
  columns: 1 | 2;
  /** Whether the details have a column of their own; else they take the pane's place. */
  detailsBeside: boolean;
}

/** `listWidth` is 0 when the list is hidden. */
export function layoutFor(windowWidth: number, listWidth: number): Layout {
  const columns = windowWidth >= twoColumnsFrom ? 2 : 1;
  const room = windowWidth - railWidth - listWidth - detailsWidth;
  return { columns, detailsBeside: columns === 2 && room >= paneMinimum };
}

function subscribe(listener: () => void) {
  window.addEventListener("resize", listener);
  return () => window.removeEventListener("resize", listener);
}

export const useWindowWidth = () => useSyncExternalStore(subscribe, () => window.innerWidth);

export const LayoutContext = createContext<Layout>({ columns: 1, detailsBeside: false });
export const useLayout = () => useContext(LayoutContext);
