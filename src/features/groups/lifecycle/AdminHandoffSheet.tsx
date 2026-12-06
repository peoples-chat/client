// SPDX-License-Identifier: AGPL-3.0-only
// Translated from whitenoise-mac/whitenoise-mac/Views/ChatAdminHandoffSheet.swift
// The successor a sole admin picks on the way out: the promotion and the leave run together.
import { useState } from "react";
import type { GroupMemberDetails } from "../../../backend/backend";
import { useT } from "../../../i18n";
import { Button, RadioGroup, Sheet } from "../../../ui";
import { memberName } from "../details/rules";
import { type ConfirmationSubject, handoffExplanation, preselectedSuccessor, successorSubtitles } from "./presentation";
import "./lifecycle.css";

export function AdminHandoffSheet({
  subject,
  candidates,
  disabled,
  onConfirm,
  onClose,
}: {
  subject: ConfirmationSubject;
  /** Never empty. */
  candidates: GroupMemberDetails[];
  /** Another change of the group is on its way. */
  disabled: boolean;
  onConfirm: (successor: GroupMemberDetails) => void;
  onClose: () => void;
}) {
  const t = useT();
  const [selected, setSelected] = useState(() => preselectedSuccessor(candidates));
  const successor = candidates.find((candidate) => candidate.memberIdHex === selected);
  const subtitles = successorSubtitles(candidates, (candidate) => memberName(candidate));
  return (
    <Sheet title={t("groupLifecycle.handoff-title")} onClose={onClose} data-testid="admin-handoff">
      <div className="lifecycle-sheet">
        <p>{handoffExplanation(subject)}</p>
        <div className="lifecycle-sheet-candidates">
          <RadioGroup
            label={t("groupLifecycle.handoff-title")}
            value={selected}
            options={candidates.map((candidate, index) => ({
              value: candidate.memberIdHex,
              label: memberName(candidate),
              subtitle: subtitles[index],
            }))}
            onChange={setSelected}
            data-testid="admin-handoff-candidates"
          />
        </div>
        <div className="lifecycle-sheet-actions">
          <Button emphasis="secondary" size="standard" data-testid="admin-handoff-cancel" onClick={onClose}>
            {t("ui.cancel")}
          </Button>
          <Button
            size="standard"
            disabled={!successor || disabled}
            data-testid="admin-handoff-confirm"
            onClick={() => successor && onConfirm(successor)}
          >
            {t("groupLifecycle.handoff-confirm")}
          </Button>
        </div>
      </div>
    </Sheet>
  );
}
