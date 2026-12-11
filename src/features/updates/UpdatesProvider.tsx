// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-android/app/src/main/java/dev/ipf/whitenoise/android/state/AppStateAppUpdates.kt
// and ui/WhiteNoiseApp.kt (one update state for the whole app, and the dialog at its root, over every screen).
import { createContext, type ReactNode, useContext, useEffect, useMemo, useState } from "react";
import { bandOf } from "./rules";
import { type Updates, useUpdates } from "./useUpdates";

interface UpdatesContext extends Updates {
  dialogOpen: boolean;
  openDialog: () => void;
  closeDialog: () => void;
}

const Context = createContext<UpdatesContext | null>(null);

export function UpdatesProvider({ children }: { children: ReactNode }) {
  const updates = useUpdates();
  const [dialogOpen, setDialogOpen] = useState(false);
  // A dialog has nothing to show once the update is gone (a check, a restart): it does not come back by itself later.
  const phase = updates.status?.phase;
  const nothingToShow = !phase || bandOf(phase) === null;
  useEffect(() => {
    if (nothingToShow) setDialogOpen(false);
  }, [nothingToShow]);
  const value = useMemo(
    () => ({ ...updates, dialogOpen, openDialog: () => setDialogOpen(true), closeDialog: () => setDialogOpen(false) }),
    [updates, dialogOpen],
  );
  return <Context.Provider value={value}>{children}</Context.Provider>;
}

export function useUpdatesContext(): UpdatesContext {
  const context = useContext(Context);
  if (!context) throw new Error("useUpdatesContext outside UpdatesProvider");
  return context;
}
