// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Core/AppLockOverlay.swift. Drawn from the design's start screen
// The cover over the whole app, and what opens it. While it is there nothing else on the page is visible or can be reached.
import { useEffect, useLayoutEffect, useRef, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { useBackend } from "../../backend/context";
import { useBackendEvent } from "../../backend/hooks";
import { useLanguage, useT } from "../../i18n";
import { Button, classes, Logo } from "../../ui";
import { aboveModals } from "../../ui/Modal";
import { type AppLock, appLockOf } from "./appLock";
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
  const { shield } = state;
  const { locale } = useLanguage();

  // Again with another language: the system's prompt is in the user's words.
  useEffect(() => void lock.start(), [lock, locale]);

  // The core has told the lock of the change before it tells the page: what is drawn is the lock as it is after it. A
  // lock that could not be asked at the start is asked again.
  useBackendEvent("scenePhaseChanged", ({ change }) => {
    if (change.phase !== "active") return;
    if (lock.state().revision < 0) void lock.start();
    afterPaint(() => void commands.releaseCover(change.cover).catch(() => {}));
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

  // What had the focus is hidden, and gets it back. When nothing had it, the keys start at the top of the page again:
  // a browser goes on from where the focus was, which is the cover at the end of the page, and the next Tab would
  // leave the page.
  useLayoutEffect(() => {
    const before = document.activeElement;
    const cover = panel.current;
    cover?.focus();
    return () => {
      const { body } = document;
      if (before instanceof HTMLElement && before.isConnected && before !== body) return before.focus();
      if (!cover?.contains(document.activeElement)) return;
      body.tabIndex = -1;
      body.focus({ preventScroll: true });
      body.removeAttribute("tabindex");
    };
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
