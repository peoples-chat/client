// SPDX-License-Identifier: AGPL-3.0-only
// A settings page's buttons beside its title, as the Edit of m-relays (s-m-relays). The page keeps their state; the pane
// keeps the place they go.
import { createContext, type ReactNode, use } from "react";
import { createPortal } from "react-dom";

export const PaneActionsSlot = createContext<HTMLElement | null>(null);

/** Puts its children beside the page's title. Nothing outside a settings pane. */
export function PaneActions({ children }: { children: ReactNode }) {
  const slot = use(PaneActionsSlot);
  return slot === null ? null : createPortal(children, slot);
}
