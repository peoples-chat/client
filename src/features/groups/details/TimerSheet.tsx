// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Group/GroupRetentionEditorSheet.swift, drawn as m-timer
// The admin's editor of the group's disappearing-messages timer.
import { useState } from "react";
import { useT } from "../../../i18n";
import { Button, ConfirmDialog, FilterChips, RadioGroup, Sheet, TextField } from "../../../ui";
import {
  type CustomUnit,
  customDraft,
  customSeconds,
  customUnits,
  maxCustomSeconds,
  minCustomSeconds,
  presetSeconds,
  requiresPruneConfirmation,
  timerLabel,
} from "./rules";

type Selection = `${number}` | "custom";

export function TimerSheet({
  currentSeconds,
  onSubmit,
  onClose,
}: {
  currentSeconds: number;
  /** True when it was set. */
  onSubmit: (seconds: number) => Promise<boolean>;
  onClose: () => void;
}) {
  const t = useT();
  const draft = customDraft(currentSeconds);
  const [selection, setSelection] = useState<Selection>(
    presetSeconds.includes(currentSeconds) ? `${currentSeconds}` : "custom",
  );
  const [value, setValue] = useState(draft.value);
  const [unit, setUnit] = useState<CustomUnit>(draft.unit);
  const [confirming, setConfirming] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  const draftSeconds = selection === "custom" ? customSeconds(value, unit) : Number(selection);
  const invalid = selection === "custom" && value.trim() !== "" && draftSeconds === null;

  async function submit(seconds: number) {
    if (submitting) return;
    setSubmitting(true);
    const set = await onSubmit(seconds);
    setSubmitting(false);
    if (set) onClose();
  }

  function save() {
    if (draftSeconds === null || draftSeconds === currentSeconds) return;
    if (requiresPruneConfirmation(currentSeconds, draftSeconds)) setConfirming(true);
    else void submit(draftSeconds);
  }

  return (
    <Sheet title={t("groupDetails.timer")} dismissible={!submitting} onClose={onClose} data-testid="timer-sheet">
      <div className="group-details-form">
        <RadioGroup<Selection>
          label={t("groupDetails.timer")}
          value={selection}
          disabled={submitting}
          options={[
            ...presetSeconds.map((seconds) => ({ value: `${seconds}` as Selection, label: timerLabel(seconds) })),
            { value: "custom" as const, label: t("groupDetails.timer-custom") },
          ]}
          onChange={setSelection}
          data-testid="timer-options"
        />
        <p className="group-details-note" data-testid="timer-hint">
          {t(selection === "0" ? "groupDetails.timer-off-hint" : "groupDetails.timer-hint")}
        </p>
        {selection === "custom" && (
          <div className="group-details-custom">
            <TextField
              label={t("groupDetails.duration")}
              value={value}
              onChange={(next) => setValue(next.replace(/\D/g, ""))}
              disabled={submitting}
              enterKeyHint="done"
              onSubmit={save}
              error={
                invalid
                  ? t("groupDetails.timer-bounds", {
                      min: timerLabel(minCustomSeconds),
                      max: timerLabel(maxCustomSeconds),
                    })
                  : undefined
              }
              data-testid="timer-custom-value"
            />
            <FilterChips<CustomUnit>
              label={t("groupDetails.unit")}
              value={unit}
              options={customUnits.map((option) => ({ value: option, label: t(`groupDetails.${option}`) }))}
              onChange={setUnit}
            />
          </div>
        )}
        <div className="group-details-actions">
          <Button emphasis="secondary" size="standard" disabled={submitting} data-testid="timer-cancel" onClick={onClose}>
            {t("groupDetails.cancel")}
          </Button>
          <Button
            size="standard"
            loading={submitting}
            disabled={draftSeconds === null || draftSeconds === currentSeconds}
            data-testid="timer-save"
            onClick={save}
          >
            {t("groupDetails.save")}
          </Button>
        </div>
      </div>
      {confirming && draftSeconds !== null && (
        <ConfirmDialog
          title={t("groupDetails.prune-title")}
          message={t("groupDetails.prune-message", { duration: timerLabel(draftSeconds) })}
          action={{ label: t("groupDetails.prune-confirm"), destructive: true }}
          onConfirm={() => void submit(draftSeconds)}
          onClose={() => setConfirming(false)}
          data-testid="prune-confirm"
        />
      )}
    </Sheet>
  );
}
