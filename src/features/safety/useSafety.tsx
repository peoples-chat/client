// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-mac/whitenoise-mac/Features/Safety/GroupSafetyViewModel.swift
// (moderationEligibility, report), ReportMessageViewModel.swift (ReportMessageDependencies.live) and
// Views/MessageModerationActions.swift, and whitenoise-ios/whitenoise-ios/Group/ModerationReport.swift
// Report in the menu of an open conversation's messages, for `useActing`, and what it opens. Block is in the person's
// details (5.2.s), not in this menu.
import { type ReactNode, useState } from "react";
import type { TimelineMessageRecord } from "../../backend/backend";
import { unwrap } from "../../backend/call";
import { useBackend } from "../../backend/context";
import { useT } from "../../i18n";
import type { ExtraAction } from "../conversation/actions/useActing";
import { isBubble } from "../conversation/actions/rules";
import { useBlockList, useTeamReporting } from "./blockList";
import { ReportSheet, type Send } from "./ReportSheet";
import { eligibility } from "./rules";

export interface SafetyOptions {
  scopeId: string;
  accountIdHex: string;
  groupIdHex: string;
  /** False in a chat of two: nothing is reported to the group there. */
  group: boolean;
}

export interface Safety {
  /** For `useActing`. */
  extraActions: (row: TimelineMessageRecord) => ExtraAction[];
  /** The people the account blocked, in lower case, for the polls' voters and the like. */
  blocked: ReadonlySet<string>;
  /** The report sheet. */
  layer: ReactNode;
}

interface Reporting {
  messageIdHex: string;
  author: string;
  toGroup: boolean;
  toTeam: boolean;
}

export function useSafety({ scopeId, accountIdHex, groupIdHex, group }: SafetyOptions): Safety {
  const t = useT();
  const { commands } = useBackend();
  const { state } = useBlockList(scopeId);
  const team = useTeamReporting();
  const [report, setReport] = useState<Reporting | null>(null);

  const extraActions = (row: TimelineMessageRecord): ExtraAction[] => {
    const can = eligibility(row, { own: accountIdHex, group, bubble: isBubble(row, t), teamAvailable: team });
    const { author } = can;
    if (author === null || !(can.toGroup || can.toTeam)) return [];
    return [
      {
        id: "report",
        label: t("safety.report"),
        icon: "flag",
        place: "end",
        onSelect: () => setReport({ messageIdHex: row.messageIdHex, author, toGroup: can.toGroup, toTeam: can.toTeam }),
      },
    ];
  };

  const toGroupSend: Send = async (reason, explanation) =>
    (await unwrap(commands.reportMessage(scopeId, groupIdHex, report?.messageIdHex ?? "", reason, explanation)))
      .acceptDisposition;
  const toTeamSend: Send = async (reason, explanation) =>
    (await unwrap(commands.submitModerationReport(scopeId, report?.author ?? "", reason, explanation, "report")))
      .acceptDisposition;

  return {
    extraActions,
    blocked: new Set(state.users.map(({ publicKey }) => publicKey.toLowerCase())),
    layer: report && (
      <ReportSheet
        key={report.messageIdHex}
        toGroup={report.toGroup}
        toGroupSend={toGroupSend}
        toTeamSend={report.toTeam ? toTeamSend : null}
        onClose={() => setReport(null)}
      />
    ),
  };
}
