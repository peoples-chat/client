// SPDX-License-Identifier: AGPL-3.0-only
// New for this app (#498). White Noise has no radio, and the design has no radio log: the page is laid out as This radio
// (ThisRadio.tsx), its lines in the app's monospace, as the design's copyable values.
// The radio log: This radio → Advanced → Radio log. What core/crates/meshcore/src/radio_log.rs keeps, the newest line first,
// read again while the page is shown; "Copy" puts it on the clipboard, "Share" hands it to the system's share sheet, so a
// person can send it to whoever helps them.
import { useEffect, useState } from "react";
import { unwrap } from "../../backend/call";
import { useBackend } from "../../backend/context";
import { useT, userFacingError } from "../../i18n";
import { Button, LoadingState, toasts } from "../../ui";
import { reportShare } from "../share/shareOut";
import { useShareText } from "../share/useShareText";
import { useRadio } from "./useRadio";
import "./radio.css";

export const radioLogPageId = "radio-log";
/** How often the page reads the log again while it is shown: a fetch or a link check changes no radio state. */
export const RADIO_LOG_REFRESH_MS = 5_000;

const wasCancelled = (error: unknown) => error instanceof DOMException && error.name === "AbortError";

/** A line's time (`2026-12-11 14:03:22.123Z`) and what happened. */
function parts(line: string): { time: string; text: string } {
  const match = /^(\S+ \S+Z) (.*)$/s.exec(line);
  return match ? { time: match[1] as string, text: match[2] as string } : { time: "", text: line };
}

export function RadioLogPage() {
  const t = useT();
  const backend = useBackend();
  // Read again on each change of the radio, and every few seconds besides.
  const { scopeId, state } = useRadio();
  const native = useShareText();
  const [lines, setLines] = useState<string[] | null>(null);
  const [error, setError] = useState<unknown>(null);

  useEffect(() => {
    if (scopeId === null) return;
    let current = true;
    const read = async () => {
      try {
        const read = await unwrap(backend.commands.radioLog(scopeId));
        if (current) {
          setLines(read);
          setError(null);
        }
      } catch (failure) {
        if (current) setError(failure);
      }
    };
    void read();
    const timer = setInterval(() => void read(), RADIO_LOG_REFRESH_MS);
    return () => {
      current = false;
      clearInterval(timer);
    };
  }, [backend, scopeId, state]);

  if (lines === null) {
    return error ? <p className="settings-error">{userFacingError(error)}</p> : <LoadingState />;
  }
  const text = lines.join("\n");

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      toasts.success({ title: t("ui.copied") });
    } catch {
      toasts.error({ title: t("radio.log-copy-failed") });
    }
  };

  const share = async () => {
    if (native) {
      reportShare(await native(text));
      return;
    }
    if (typeof navigator.share === "function") {
      try {
        await navigator.share({ title: t("radio.log-title"), text });
        return;
      } catch (failure) {
        if (wasCancelled(failure)) return;
      }
    }
    // No share sheet here: the clipboard.
    await copy();
  };

  return (
    <div className="radio-settings radio-log" data-testid="radio-log">
      <p className="settings-hint">{t("radio.log-hint")}</p>
      <div className="radio-log-buttons">
        <Button icon="copy" emphasis="secondary" size="compact" disabled={lines.length === 0} data-testid="radio-log-copy" onClick={() => void copy()}>
          {t("ui.copy")}
        </Button>
        <Button icon="share" emphasis="secondary" size="compact" disabled={lines.length === 0} data-testid="radio-log-share" onClick={() => void share()}>
          {t("share.share")}
        </Button>
      </div>
      {lines.length === 0 ? (
        <p className="settings-hint" data-testid="radio-log-empty">
          {t("radio.log-empty")}
        </p>
      ) : (
        <ol className="radio-log-lines" aria-label={t("radio.log-title")} data-testid="radio-log-lines">
          {lines.map((line, index) => {
            const { time, text } = parts(line);
            return (
              // Lines repeat; their place from the oldest is what tells them apart, as the log grows at its top.
              <li key={lines.length - index} className="radio-log-line">
                <time className="radio-log-time ui-mono">{time}</time>
                <span className="radio-log-text ui-mono">{text}</span>
              </li>
            );
          })}
        </ol>
      )}
    </div>
  );
}
