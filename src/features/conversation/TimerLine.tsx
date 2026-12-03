// SPDX-License-Identifier: AGPL-3.0-only
// After whitenoise-ios/whitenoise-ios/Group/GroupRetentionPresentation.swift (the timer as a duration), drawn as the line at the
// top of m-chat
// The standing line at the top of a chat whose messages disappear: "Messages disappear after 1 week".
import { useT } from "../../i18n";
import { Icon } from "../../ui";
import { timerLabel } from "../groups/details/rules";

/** Nothing while the chat keeps its messages. */
export function TimerLine({ seconds }: { seconds: number }) {
  const t = useT();
  if (seconds <= 0) return null;
  return (
    <p className="conversation-timer-line" data-testid="timer-line">
      <Icon name="timer" size={14} />
      <span>{t("timeline.disappear-after", { duration: timerLabel(seconds) })}</span>
    </p>
  );
}
