// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/Components/WNToggle.swift and WNSectionHeader.swift
import { createContext, type KeyboardEvent, type ReactNode, use, useId, useRef } from "react";
import { Avatar } from "./Avatar";
import { classes } from "./classes";
import { Icon, type IconName } from "./Icon";

/** The level of the section headings inside: one below the title of what holds them. */
export const HeadingLevel = createContext<2 | 3 | 4>(2);

export function SectionHeading({ id, level, children }: { id?: string; level?: 2 | 3 | 4; children: ReactNode }) {
  const Heading = `h${level ?? use(HeadingLevel)}` as const;
  return (
    <Heading id={id} className="ui-section-heading">
      {children}
    </Heading>
  );
}

interface RowContent {
  label: ReactNode;
  subtitle?: ReactNode;
  icon?: IconName;
  /** `accent` is for actions such as New group, `radio` for anything about the radio. */
  iconTone?: "muted" | "accent" | "radio";
  /** In place of the icon; an avatar makes it a contact or member row. */
  avatar?: ReactNode;
  danger?: boolean;
}

function RowText({ label, subtitle, icon, iconTone = "muted", avatar, danger }: RowContent) {
  return (
    <>
      {avatar ?? (icon && (
        <span className={classes("ui-row-icon", `ui-row-icon-${danger ? "danger" : iconTone}`)}>
          <Icon name={icon} size={22} />
        </span>
      ))}
      <span className="ui-row-text">
        <span className="ui-row-label">{label}</span>
        {subtitle && <span className="ui-row-subtitle">{subtitle}</span>}
      </span>
    </>
  );
}

const rowClass = ({ avatar, danger }: RowContent, ...more: (string | false | undefined)[]) =>
  classes("ui-row", avatar ? "ui-row-person" : undefined, danger && "ui-row-danger", ...more);

export interface ListRowProps extends RowContent {
  value?: ReactNode;
  /** Badges, marks and the like, after the text. */
  trailing?: ReactNode;
  /** The row leads to another screen. */
  chevron?: boolean;
  selected?: boolean;
  disabled?: boolean;
  /** The row shows or hides what follows it, such as an Advanced row; says whether that is shown. */
  expanded?: boolean;
  /** Without it the row is not a control. */
  onClick?: () => void;
  "data-testid"?: string;
}

export function ListRow({ value, trailing, chevron, selected, disabled, expanded, onClick, ...row }: ListRowProps) {
  const content = (
    <>
      <RowText {...row} />
      {value !== undefined && <span className="ui-row-value">{value}</span>}
      {trailing}
      {chevron && (
        <span className="ui-row-chevron">
          <Icon name="chevron-right" size={18} />
        </span>
      )}
    </>
  );
  const className = rowClass(row, selected && "ui-row-selected");
  const testId = row["data-testid"];
  if (!onClick) {
    return (
      <div className={className} data-testid={testId}>
        {content}
      </div>
    );
  }
  return (
    <button
      type="button"
      className={className}
      aria-current={selected || undefined}
      aria-expanded={expanded}
      disabled={disabled}
      data-testid={testId}
      onClick={onClick}
    >
      {content}
    </button>
  );
}

export function Switch({
  label,
  labelledBy,
  describedBy,
  checked,
  disabled,
  onChange,
  ...rest
}: {
  label?: string;
  labelledBy?: string;
  describedBy?: string;
  checked: boolean;
  disabled?: boolean;
  onChange: (checked: boolean) => void;
  "data-testid"?: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      className="ui-switch"
      aria-checked={checked}
      aria-label={label}
      aria-labelledby={labelledBy}
      aria-describedby={describedBy}
      disabled={disabled}
      data-testid={rest["data-testid"]}
      onClick={() => onChange(!checked)}
    >
      <span className="ui-switch-track">
        <span className="ui-switch-knob" />
      </span>
    </button>
  );
}

/** Only the switch is the control, as in a White Noise form. */
export function SwitchRow({
  checked,
  disabled,
  onChange,
  ...row
}: RowContent & { checked: boolean; disabled?: boolean; onChange: (checked: boolean) => void; "data-testid"?: string }) {
  const id = useId();
  return (
    <div className={rowClass(row)}>
      <RowText
        {...row}
        label={<span id={`${id}-label`}>{row.label}</span>}
        subtitle={row.subtitle && <span id={`${id}-subtitle`}>{row.subtitle}</span>}
      />
      <Switch
        labelledBy={`${id}-label`}
        describedBy={row.subtitle ? `${id}-subtitle` : undefined}
        checked={checked}
        disabled={disabled}
        onChange={onChange}
        data-testid={row["data-testid"]}
      />
    </div>
  );
}

/** Round, and square where one box stands alone. */
export function CheckboxRow({
  checked,
  disabled,
  square,
  trailing,
  onChange,
  ...row
}: RowContent & {
  checked: boolean;
  disabled?: boolean;
  square?: boolean;
  /** A mark between the text and the box. */
  trailing?: ReactNode;
  onChange: (checked: boolean) => void;
  "data-testid"?: string;
}) {
  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={checked}
      className={rowClass(row, "ui-row-check")}
      disabled={disabled}
      data-testid={row["data-testid"]}
      onClick={() => onChange(!checked)}
    >
      <RowText {...row} />
      {trailing}
      <span className={classes("ui-checkbox", square && "ui-checkbox-square", checked && "ui-checked")}>
        {checked && <Icon name="tick" size={16} stroke={2.6} />}
      </span>
    </button>
  );
}

/** One Tab stop; the arrow keys move and choose, as in a native radio group. */
export function RadioGroup<Value extends string>({
  label,
  value,
  options,
  disabled,
  onChange,
  onPick,
  ...rest
}: {
  label: string;
  value: Value | null;
  /** With icons, each choice is m-key-export's row: an icon tile, and a tick at the end. */
  options: { value: Value; label: string; subtitle?: string; icon?: IconName; "data-testid"?: string }[];
  disabled?: boolean;
  onChange: (value: Value) => void;
  /** After onChange, when an option is clicked, or pressed with Space or Return; not when the arrow keys move. */
  onPick?: (value: Value) => void;
  "data-testid"?: string;
}) {
  const group = useRef<HTMLDivElement>(null);
  const current = options.findIndex((option) => option.value === value);

  const onKeyDown = (event: KeyboardEvent) => {
    const step = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }[event.key];
    if (!step) return;
    event.preventDefault();
    const next = (Math.max(current, 0) + step + options.length) % options.length;
    const option = options[next];
    if (!option) return;
    onChange(option.value);
    group.current?.querySelectorAll<HTMLElement>("[role=radio]")[next]?.focus();
  };

  return (
    <div ref={group} role="radiogroup" aria-label={label} data-testid={rest["data-testid"]} onKeyDown={onKeyDown}>
      {options.map((option, index) => {
        const checked = index === current;
        return (
          <button
            key={option.value}
            type="button"
            role="radio"
            aria-checked={checked}
            tabIndex={index === Math.max(current, 0) ? 0 : -1}
            className={classes("ui-row", option.icon && "ui-row-check ui-row-tile")}
            disabled={disabled}
            data-testid={option["data-testid"]}
            onClick={() => {
              onChange(option.value);
              onPick?.(option.value);
            }}
          >
            {option.icon ? (
              <>
                <RowText
                  label={option.label}
                  subtitle={option.subtitle}
                  avatar={<Avatar name="" icon={option.icon} tone={checked ? "green" : "neutral"} size={44} />}
                />
                <span className={classes("ui-checkbox", checked && "ui-checked")}>
                  {checked && <Icon name="tick" size={16} stroke={2.6} />}
                </span>
              </>
            ) : (
              <>
                <span className={classes("ui-radio", checked && "ui-checked")} />
                <RowText label={option.label} subtitle={option.subtitle} />
              </>
            )}
          </button>
        );
      })}
    </div>
  );
}
