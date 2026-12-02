// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Group/GroupModerationView.swift (ReportMessageSheet) and
// whitenoise-mac/whitenoise-mac/Features/Safety/ReportMessageViewModel.swift
// Reporting one message: the reason and the explanation, where it goes, and the submit. A report to the group is shared with
// its members; the copy to the team goes privately. When the group has it and the copy failed, the form stays as it was and
// a retry sends only the copy.
import { useRef, useState } from "react";
import type { ReportReason } from "../../backend/backend";
import { useT, userFacingError } from "../../i18n";
import { Button, RadioGroup, SectionHeading, Sheet, SwitchRow, TextField, toasts } from "../../ui";
import {
  groupOutcome,
  limitedExplanation,
  outcomeText,
  reportReasons,
  type SendAcceptDisposition,
  submissionPlan,
  teamFailure,
} from "./rules";
import "./safety.css";

export type Send = (reason: ReportReason, explanation: string) => Promise<SendAcceptDisposition>;

export function ReportSheet({
  toGroup,
  toGroupSend,
  toTeamSend,
  onClose,
}: {
  /** The group can be told: not in a chat of two. */
  toGroup: boolean;
  toGroupSend: Send;
  /** Null without a team to report to, or without somebody to report. */
  toTeamSend: Send | null;
  onClose: () => void;
}) {
  const t = useT();
  const [reason, setReason] = useState<ReportReason>("spam");
  const [explanation, setExplanation] = useState("");
  const [sendsToTeam, setSendsToTeam] = useState(true);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** The group report's outcome, once it went. */
  const [groupDone, setGroupDone] = useState<string | null>(null);
  /** What the first submit set out to do. */
  const committedToTeam = useRef<boolean | null>(null);
  const closed = useRef(false);

  const canTeam = toTeamSend !== null;
  // Without a group report, the copy is the whole report.
  const toTeam = canTeam && (sendsToTeam || !toGroup);
  const locked = sending || groupDone !== null;
  const plan = submissionPlan({ toGroup, toTeam, groupDone: groupDone !== null, committedToTeam: committedToTeam.current });

  const submit = async () => {
    if (sending || plan === null) return;
    if (groupDone === null) committedToTeam.current = plan.toTeam;
    setSending(true);
    setError(null);
    let group = groupDone;
    if (plan.toGroup) {
      try {
        group = groupOutcome(await toGroupSend(reason, explanation), t);
        if (closed.current) return;
        setGroupDone(group);
      } catch (failure) {
        if (closed.current) return;
        setSending(false);
        setError(userFacingError(failure));
        return;
      }
    }
    let team: SendAcceptDisposition | null = null;
    if (plan.toTeam && toTeamSend) {
      try {
        team = await toTeamSend(reason, explanation);
      } catch (failure) {
        if (closed.current) return;
        setSending(false);
        setError(teamFailure(group, userFacingError(failure), t));
        return;
      }
    }
    if (closed.current) return;
    toasts.success({ title: t("safety.report-submitted"), message: outcomeText(group, team, t) });
    closed.current = true;
    onClose();
  };

  return (
    <Sheet
      title={t("safety.report-message")}
      dismissible={!sending}
      onClose={() => {
        closed.current = true;
        onClose();
      }}
      data-testid="report-sheet"
    >
      <form
        className="report-form"
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <SectionHeading>{t("safety.reason")}</SectionHeading>
        <RadioGroup
          label={t("safety.reason")}
          value={reason}
          options={reportReasons.map((value) => ({ value, label: t(`safety.reason-${value}`) }))}
          disabled={locked}
          onChange={setReason}
          data-testid="report-reason"
        />
        <TextField
          label={t("safety.explanation")}
          value={explanation}
          lines={[3, 6]}
          disabled={locked}
          // Cut at the limit, as White Noise does, without a counter.
          onChange={(value) => setExplanation(limitedExplanation(value))}
          data-testid="report-explanation"
        />
        {toGroup && <p className="safety-footer">{t("safety.group-footer")}</p>}
        {canTeam && toGroup && (
          <SwitchRow
            label={t("safety.send-to-team")}
            checked={sendsToTeam}
            disabled={locked}
            onChange={setSendsToTeam}
            data-testid="report-to-team"
          />
        )}
        {toTeam && <p className="safety-footer">{t("safety.team-footer")}</p>}
        {error !== null && (
          <p className="safety-error-text" role="alert" data-testid="report-error">
            {error}
          </p>
        )}
        <Button type="submit" size="standard" disabled={plan === null} loading={sending} data-testid="report-submit">
          {t("safety.report-message")}
        </Button>
      </form>
    </Sheet>
  );
}
