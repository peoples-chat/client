// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-mac/whitenoise-mac/Features/Safety/GroupSafetyViewModel.swift
// (moderationEligibility, report), ReportMessageViewModel.swift (ReportMessageDependencies.live) and
// Views/MessageModerationActions.swift, and whitenoise-ios/whitenoise-ios/Group/ModerationReport.swift
// Report and Block in the menu of an open conversation's messages, for `useActing`, and what they open.
import { type ReactNode, useState } from "react";
import type { TimelineMessageRecord } from "../../backend/backend";
import { unwrap } from "../../backend/call";
import { useBackend } from "../../backend/context";
import { useT } from "../../i18n";
import type { ExtraAction } from "../conversation/actions/useActing";
import { isBubble } from "../conversation/actions/rules";
import { BlockDialog } from "./Block";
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
  /** The report sheet and the question before blocking. */
  layer: ReactNode;
}

type Open =
  | { type: "report"; messageIdHex: string; author: string; toGroup: boolean; toTeam: boolean }
  | { type: "block"; author: string };

export function useSafety({ scopeId, accountIdHex, groupIdHex, group }: SafetyOptions): Safety {
  const t = useT();
  const { commands } = useBackend();
  const { list, state } = useBlockList(scopeId);
  const team = useTeamReporting();
  const [open, setOpen] = useState<Open | null>(null);

  const extraActions = (row: TimelineMessageRecord): ExtraAction[] => {
    const can = eligibility(row, {
      own: accountIdHex,
      group,
      bubble: isBubble(row, t),
      teamAvailable: team,
      canBlock: (author) => !list.isBlocked(author) && list.canMutate(author),
    });
    const { author } = can;
    if (author === null) return [];
    const actions: ExtraAction[] = [];
    if (can.toGroup || can.toTeam) {
      actions.push({
        id: "report",
        label: t("safety.report"),
        icon: "flag",
        place: "end",
        onSelect: () =>
          setOpen({ type: "report", messageIdHex: row.messageIdHex, author, toGroup: can.toGroup, toTeam: can.toTeam }),
      });
    }
    if (can.canBlock) {
      actions.push({
        id: "block",
        label: t("safety.block"),
        icon: "block",
        danger: true,
        place: "end",
        onSelect: () => setOpen({ type: "block", author }),
      });
    }
    return actions;
  };

  const report = open?.type === "report" ? open : null;
  const toGroupSend: Send = async (reason, explanation) =>
    (await unwrap(commands.reportMessage(scopeId, groupIdHex, report?.messageIdHex ?? "", reason, explanation)))
      .acceptDisposition;
  const toTeamSend: Send = async (reason, explanation) =>
    (await unwrap(commands.submitModerationReport(scopeId, report?.author ?? "", reason, explanation, "report")))
      .acceptDisposition;

  return {
    extraActions,
    blocked: new Set(state.users.map(({ publicKey }) => publicKey.toLowerCase())),
    layer: (
      <>
        {report && (
          <ReportSheet
            key={report.messageIdHex}
            toGroup={report.toGroup}
            toGroupSend={toGroupSend}
            toTeamSend={report.toTeam ? toTeamSend : null}
            onClose={() => setOpen(null)}
          />
        )}
        {open?.type === "block" && (
          <BlockDialog
            blocking
            team={team}
            onBlock={(reporting) => void list.block(open.author, reporting)}
            onClose={() => setOpen(null)}
          />
        )}
      </>
    ),
  };
}
