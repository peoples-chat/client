// SPDX-License-Identifier: AGPL-3.0-only
// No White Noise source: White Noise has no keyless linking. The parts that both devices of a link by code show
// (docs/device-linking-protocol.md, sections 6.4 and 9): the code, the three pictures, the rows, and why it ended. Layout:
// the code tile of d-link and the symbol strip of m-device-link and m-link-new.
import type { CodeLinkEmoji, CodeLinkEndReason } from "../../backend/backend";
import { useT } from "../../i18n";
import { Button, Spinner } from "../../ui";
import { QrCode } from "../profile/ShareProfile";
import { type CodeLinkSide, endingOf } from "./codeLink";
import "./codeLink.css";

/** The code to scan. Secret in flow B: it is drawn, never written out, copied or offered to share (6.6). */
export function LinkCode({ code, label }: { code: string | null; label: string }) {
  const t = useT();
  // No code yet: the session's relays still connect (#465). The tile stands where the code will be, with a spinner as
  // whitenoise-ios/whitenoise-ios/Components/WNQRCodeCard.swift shows one while it has no image, and says why.
  if (code === null) {
    return (
      <div className="link-code link-code-pending" data-testid="link-code-pending">
        <p className="link-code-progress" role="status">
          <Spinner />
          <span>{t("app.connecting")}</span>
        </p>
      </div>
    );
  }
  return (
    <div className="link-code" data-testid="link-code">
      <QrCode text={code} label={label} />
    </div>
  );
}

/** The new device's three pictures with their names (6.4): the user finds them among the old device's rows. */
export function CheckEmoji({ emoji, label }: { emoji: readonly CodeLinkEmoji[]; label: string }) {
  return (
    <ol className="link-emoji" aria-label={label} data-testid="check-emoji">
      {emoji.map((item, index) => (
        <li key={index} className="link-emoji-item">
          <span className="link-emoji-picture" aria-hidden="true">
            {item.emoji}
          </span>
          <span className="link-emoji-name">{item.description}</span>
        </li>
      ))}
    </ol>
  );
}

/** One of the old device's rows: three pictures, read out by their names. */
export function EmojiRow({
  emoji,
  position,
  disabled,
  onPick,
}: {
  emoji: readonly CodeLinkEmoji[];
  position: number;
  disabled: boolean;
  onPick: () => void;
}) {
  const t = useT();
  const names = emoji.map(({ description }) => description).join(", ");
  return (
    <button
      type="button"
      className="link-row"
      disabled={disabled}
      aria-label={t("devices.code-row", { position, names })}
      onClick={onPick}
      data-testid={`link-row-${position - 1}`}
    >
      {emoji.map((item, index) => (
        <span key={index} className="link-row-picture" aria-hidden="true">
          {item.emoji}
        </span>
      ))}
    </button>
  );
}

/** A step that the devices take by themselves. */
export function LinkWaiting({ text }: { text: string }) {
  return (
    <p className="link-waiting" role="status" data-testid="link-waiting">
      <Spinner />
      <span>{text}</span>
    </p>
  );
}

/** Why the link ended, and the way to start again where there is one. */
export function LinkEnded({
  reason,
  side,
  onRetry,
}: {
  reason: CodeLinkEndReason;
  side: CodeLinkSide;
  onRetry?: () => void;
}) {
  const t = useT();
  const { title, text, retry } = endingOf(reason, side);
  return (
    <div className="link-ended" role="alert" data-testid={`link-ended-${reason}`}>
      <h2 className="link-title">{t(title)}</h2>
      <p className="link-text">{t(text)}</p>
      {retry && onRetry && (
        <Button emphasis="secondary" data-testid="link-retry" onClick={onRetry}>
          {t("devices.code-try-again")}
        </Button>
      )}
    </div>
  );
}
