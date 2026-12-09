// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/Components/WNPalettePicker.swift
import type { ReactNode } from "react";
import { classes } from "./classes";
import { Icon, type IconName } from "./Icon";

interface ChoiceProps<Value extends string> {
  label: string;
  value: Value;
  options: { value: Value; label: string; testId?: string }[];
  onChange: (value: Value) => void;
}

function choice(kind: "segments" | "chips") {
  return function Choice<Value extends string>({ label, value, options, onChange }: ChoiceProps<Value>) {
    return (
      <div role="group" aria-label={label} className={`ui-${kind}`}>
        {options.map((option) => (
          <button
            key={option.value}
            type="button"
            aria-pressed={option.value === value}
            data-testid={option.testId}
            onClick={() => onChange(option.value)}
          >
            <span>{option.label}</span>
          </button>
        ))}
      </div>
    );
  };
}

/** Equal parts of one control, such as Media, Files and Links. */
export const Segments = choice("segments");

/** The filters above a list. */
export const FilterChips = choice("chips");

/** Something to know before acting. `warning` is neutral with its icon (honey means radio), `success` green. */
export function InfoCard({
  icon,
  tone = "info",
  title,
  children,
  "data-testid": testId,
}: {
  icon?: IconName;
  tone?: "info" | "warning" | "success";
  title?: string;
  children: ReactNode;
  "data-testid"?: string;
}) {
  return (
    <div className={classes("ui-card", `ui-card-${tone}`)} data-testid={testId}>
      {icon && <Icon name={icon} size={22} />}
      <div>
        {title && <p className="ui-card-title">{title}</p>}
        <div>{children}</div>
      </div>
    </div>
  );
}
