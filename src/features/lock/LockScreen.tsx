// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Core/AppLockOverlay.swift. Drawn from the design's start screen
// The cover over the whole app, and what opens it. While it is there nothing else on the page is visible or can be reached.
import { useEffect, useLayoutEffect, useRef, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { useBackend } from "../../backend/context";
import { useBackendEvent } from "../../backend/hooks";
import { useT } from "../../i18n";
import { Button, classes, Logo } from "../../ui";
import { aboveModals } from "../../ui/Modal";
import { type AppLock, appLockOf, shieldOf } from "./appLock";
import "./lock.css";

export function useAppLock() {
  const lock = appLockOf(useBackend());
  return { lock, state: useSyncExternalStore(lock.subscribe, lock.state) };
}

/** After what React drew is on the screen; also when nothing is drawn, as in a window that is not shown. */
function afterPaint(then: () => void) {
  let done = false;
  const once = () => {
    if (!done) then();
    done = true;
  };
  requestAnimationFrame(() => requestAnimationFrame(once));
  setTimeout(once, 300);
}

export function LockScreen() {
  const { commands } = useBackend();
  const { lock, state } = useAppLock();
  const shield = shieldOf(state);

  useEffect(() => lock.start(), [lock]);

  // Events that are waiting come in order, so the last of them decides what is drawn.
  useBackendEvent("scenePhaseChanged", ({ change }) => {
    lock.sceneChanged(change);
    if (change.phase === "active") afterPaint(() => void commands.releaseCover(change.cover).catch(() => {}));
  });

  useLayoutEffect(() => {
    const root = document.documentElement;
    if (shield === "hidden") return;
    root.dataset.shield = shield;
    return () => {
      delete root.dataset.shield;
    };
  }, [shield]);

  if (shield === "hidden") return null;
  return createPortal(<Cover lock={lock} locked={shield === "locked"} authenticating={state.authenticating} />, document.body);
}

function Cover({ lock, locked, authenticating }: { lock: AppLock; locked: boolean; authenticating: boolean }) {
  const t = useT();
  const panel = useRef<HTMLDivElement>(null);
  const before = useRef<Element | null>(null);

  // What had the focus is hidden, and gets it back.
  useLayoutEffect(() => {
    before.current = document.activeElement;
    return () => {
      const element = before.current;
      if (element instanceof HTMLElement && element.isConnected) element.focus();
    };
  }, []);
  useLayoutEffect(() => {
    panel.current?.focus();
  }, []);

  return (
    <div
      ref={panel}
      {...aboveModals}
      className="shield"
      role="dialog"
      aria-modal="true"
      aria-label={t(locked ? "lock.locked" : "app.starting")}
      tabIndex={-1}
      data-testid={locked ? "lock-screen" : "privacy-cover"}
      // No key reaches what is behind it.
      onKeyDown={(event) => event.stopPropagation()}
    >
      <div className="shield-logo" aria-hidden="true">
        <Logo />
      </div>
      {locked && (
        <div className={classes("shield-unlock", authenticating && "shield-authenticating")}>
          <p>{t("lock.locked")}</p>
          <Button disabled={authenticating} data-testid="unlock" onClick={() => void lock.requestUnlock()}>
            {t("lock.unlock")}
          </Button>
        </div>
      )}
    </div>
  );
}
