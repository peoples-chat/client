// SPDX-License-Identifier: AGPL-3.0-only
// White Noise has no quick replies. Drawn as the design's m-invited-chat (UI spec P0, boards 7.1.10 and the invited side's
// first chat): a row of pills above the message field.
// Replies a tap sends as an ordinary message. The chat that shows them decides when they go.
import { useT } from "../../../i18n";
import "./composer.css";

export function QuickReplies({
  replies,
  onPick,
  disabled = false,
}: {
  replies: readonly string[];
  /** Sends the reply. */
  onPick: (reply: string) => void;
  disabled?: boolean;
}) {
  const t = useT();
  if (replies.length === 0) return null;
  return (
    <div className="quick-replies" role="group" aria-label={t("invites.quick-replies")} data-testid="quick-replies">
      {replies.map((reply) => (
        <button
          key={reply}
          type="button"
          className="quick-reply"
          disabled={disabled}
          onClick={() => onPick(reply)}
          data-testid="quick-reply"
        >
          {reply}
        </button>
      ))}
    </div>
  );
}
