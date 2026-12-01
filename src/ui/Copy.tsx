// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/Components/WNCopyButton.swift, CopyableValueChip.swift and
// CopyableValueRow.swift
import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import { t } from "../i18n";
import { Icon } from "./Icon";

export const copyFeedbackMs = 2000;

/** Copies `value`, and says so for two seconds. A new value takes the confirmation back. */
export function useCopy(value: string) {
  const [copied, setCopied] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const latest = useRef(value);
  useEffect(() => {
    latest.current = value;
    return () => clearTimeout(timer.current);
  }, [value]);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value);
    } catch {
      // The web view can refuse; then nothing was copied and nothing is confirmed.
      return;
    }
    if (latest.current !== value) return;
    clearTimeout(timer.current);
    setCopied(value);
    timer.current = setTimeout(() => setCopied(null), copyFeedbackMs);
  };

  return { copied: copied === value, copy };
}

/** The button of all three: it says what it copies, and on it that it was copied. */
function CopyControl({
  value,
  label,
  display,
  className,
  iconSize,
  children,
}: {
  value: string;
  label: string;
  display?: string;
  className: string;
  iconSize: number;
  children?: (copied: boolean, describedBy: string) => ReactNode;
}) {
  const id = useId();
  const { copied, copy } = useCopy(value);
  return (
    <>
      <button
        type="button"
        className={className}
        aria-label={copied ? t("ui.copied") : label}
        aria-describedby={display === undefined ? undefined : id}
        onClick={copy}
      >
        {children?.(copied, id)}
        {/* Both glyphs take the same space. */}
        <Icon name={copied ? "tick" : "copy"} size={iconSize} />
      </button>
      <span className="ui-visually-hidden" role="status">
        {copied ? t("ui.copied") : ""}
      </span>
    </>
  );
}

export function CopyButton({ value, label = t("ui.copy") }: { value: string; label?: string }) {
  return <CopyControl value={value} label={label} className="ui-icon-button ui-icon-button-text" iconSize={20} />;
}

/** A value in a pill, such as an address; the pill copies it. */
export function CopyChip({ value, display = value, name }: { value: string; display?: string; name: string }) {
  return (
    <CopyControl
      value={value}
      label={t("ui.copy-named", { name })}
      display={display}
      className="ui-copy-chip"
      iconSize={16}
    >
      {(_, id) => (
        <span id={id} className="ui-mono">
          {display}
        </span>
      )}
    </CopyControl>
  );
}

/** A labelled value; the row copies it. */
export function CopyRow({ label, value, display = value }: { label: string; value: string; display?: string }) {
  return (
    <CopyControl
      value={value}
      label={t("ui.copy-named", { name: label })}
      display={display}
      className="ui-row"
      iconSize={18}
    >
      {(copied, id) => (
        <>
          <span className="ui-row-text ui-row-label">{label}</span>
          <span id={id} className="ui-row-value ui-mono">
            {copied ? t("ui.copied") : display}
          </span>
        </>
      )}
    </CopyControl>
  );
}
