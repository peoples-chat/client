// SPDX-License-Identifier: AGPL-3.0-only
// Not translated: White Noise has no note to self. The system line at the top of the note to self (#395, board 7.1.8),
// drawn as the timer line of m-chat.
import { useT } from "../../i18n";
import { Icon } from "../../ui";

export function NoteToSelfLine() {
  const t = useT();
  return (
    <p className="conversation-timer-line" data-testid="note-to-self-line">
      <Icon name="lock" size={14} />
      <span>{t("chats.note-to-self-line")}</span>
    </p>
  );
}
