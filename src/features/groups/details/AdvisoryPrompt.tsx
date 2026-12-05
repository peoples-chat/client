// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Group/GroupChangeAdvisory.swift (groupChangeAdvisoryAlert)
// The question MDK's advisory refusal of a group change asks: continue anyway, or wait.
import { useSyncExternalStore } from "react";
import { useT } from "../../../i18n";
import { ConfirmDialog } from "../../../ui";
import { type AdvisoryPrompter, advisoryMessage, advisoryTitle } from "../lifecycle/advisory";

export function AdvisoryPrompt({ prompter }: { prompter: AdvisoryPrompter }) {
  const t = useT();
  const prompt = useSyncExternalStore(prompter.subscribe, prompter.current);
  if (!prompt) return null;
  return (
    <ConfirmDialog
      key={prompt.id}
      title={advisoryTitle(prompt.advisory)}
      message={advisoryMessage(prompt.advisory, prompt.isInvite)}
      action={{ label: t("groupDetails.advisory-continue"), destructive: true }}
      cancelLabel={t("groupDetails.advisory-wait")}
      // Answers only this question: a late close of it does not answer the next. The dialog closes before it confirms,
      // so the close waits for the confirmation to be given first.
      onConfirm={() => prompter.resolve(prompt.id, true)}
      onClose={() => queueMicrotask(() => prompter.resolve(prompt.id, false))}
      data-testid="advisory-prompt"
    />
  );
}
