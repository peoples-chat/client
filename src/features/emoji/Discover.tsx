// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Conversation/StickerViews.swift and EmojiSetViews.swift
// (reloadDiscovered and the Discover section of both browsers)
// What the relays have, searched: read the relays once, then what is known here, again 250 ms after the search changed.
import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { useT, userFacingError } from "../../i18n";
import { Button, ConfirmDialog, Spinner } from "../../ui";
import { type Discovery, discovery } from "./rules";

export const searchDelayMs = 250;

export function useDiscovery<Item>(
  sync: (force: boolean, search: string) => Promise<void>,
  find: (search: string) => Promise<Item[]>,
) {
  const [search, setSearch] = useState("");
  const [items, setItems] = useState<Item[]>([]);
  const [loading, setLoading] = useState(true);
  const [syncError, setSyncError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [forced, setForced] = useState(0);
  const latest = useRef({ sync, find });
  latest.current = { sync, find };
  const lastForced = useRef(0);

  useEffect(() => {
    let current = true;
    const force = forced !== lastForced.current;
    lastForced.current = forced;
    const run = async () => {
      setLoading(true);
      try {
        try {
          await latest.current.sync(force, search);
          if (current) setSyncError(null);
        } catch (failure) {
          if (current) setSyncError(userFacingError(failure));
        }
        const found = await latest.current.find(search);
        if (current) setItems(found);
      } catch (failure) {
        if (current) setError(userFacingError(failure));
      } finally {
        if (current) setLoading(false);
      }
    };
    const timer = setTimeout(() => void run(), search === "" || force ? 0 : searchDelayMs);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [search, forced]);

  return {
    search,
    setSearch,
    items,
    error,
    clearError: () => setError(null),
    state: (count: number): Discovery => discovery(loading, count, search, syncError),
    retry: useCallback(() => setForced((count) => count + 1), []),
  };
}

export function Discover({
  state,
  none,
  noMatches,
  unreachable,
  onRetry,
  error,
  onErrorClose,
  errorTitle,
  children,
}: {
  state: Discovery;
  none: string;
  noMatches: string;
  unreachable: string;
  onRetry: () => void;
  error?: string | null;
  onErrorClose?: () => void;
  errorTitle?: string;
  children: ReactNode;
}) {
  const t = useT();
  return (
    <div className="discover" data-testid="discover" data-state={state.type}>
      {state.type === "found" && children}
      {state.type === "loading" && (
        <div className="discover-loading" role="status" aria-label={t("ui.loading")}>
          <Spinner />
        </div>
      )}
      {state.type === "none" && <p className="browser-empty">{none}</p>}
      {state.type === "noMatches" && <p className="browser-empty">{noMatches}</p>}
      {state.type === "unreachable" && (
        <div className="discover-failed" role="alert" data-testid="discover-failed">
          <p>{unreachable}</p>
          <p className="browser-note">{state.message}</p>
          <Button size="compact" emphasis="secondary" data-testid="discover-retry" onClick={onRetry}>
            {t("emoji.try-again")}
          </Button>
        </div>
      )}
      {error && onErrorClose && (
        <ConfirmDialog title={errorTitle ?? ""} message={error} cancelLabel={t("emoji.ok")} onClose={onErrorClose} />
      )}
    </div>
  );
}
