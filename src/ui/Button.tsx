// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/Components/WNButton.swift, WNIconButton.swift, WNGrayButton.swift
import type { MouseEvent, ReactNode, Ref } from "react";
import { t } from "../i18n";
import { classes } from "./classes";
import { Icon, type IconName } from "./Icon";
import { Spinner } from "./Spinner";

/** `danger` destroys data; `text` and `danger-text` have no surface. */
export type ButtonEmphasis = "primary" | "secondary" | "danger" | "text" | "danger-text";

/**
 * `large` is the full-width action at the bottom of a screen, `standard` a lower one inside a section, and `compact` is as
 * wide as its label.
 */
export type ButtonSize = "large" | "standard" | "compact";

interface Shared {
  emphasis?: ButtonEmphasis;
  disabled?: boolean;
  /** Shows progress in the button's place, at its size, and takes no presses. */
  loading?: boolean;
  type?: "button" | "submit";
  onClick?: () => void;
  ref?: Ref<HTMLButtonElement>;
  "data-testid"?: string;
  "data-autofocus"?: boolean;
}

/** A loading button keeps its focus and its look, so it is not `disabled`; it only ignores presses. */
function press({ loading, onClick }: Shared) {
  return (event: MouseEvent) => {
    if (loading) event.preventDefault();
    else onClick?.();
  };
}

export function Button(
  props: Shared & { children: ReactNode; icon?: IconName; size?: ButtonSize },
) {
  const { children, icon, size = "large", emphasis = "primary", disabled, loading, type = "button", ref } = props;
  return (
    <button
      ref={ref}
      type={type}
      className={classes("ui-button", `ui-button-${emphasis}`, `ui-button-${size}`, loading && "ui-loading")}
      disabled={disabled}
      aria-disabled={loading || undefined}
      aria-busy={loading || undefined}
      data-testid={props["data-testid"]}
      data-autofocus={props["data-autofocus"]}
      onClick={press(props)}
    >
      <span className="ui-button-label">
        {icon && <Icon name={icon} size={20} stroke={2.2} />}
        <span>{children}</span>
      </span>
      {loading && <Spinner />}
    </button>
  );
}

export function IconButton(
  props: Shared & { icon: IconName; label: string; size?: number; expanded?: boolean; popup?: "menu" | "dialog" },
) {
  const { icon, label, emphasis = "text", size, disabled, loading, type = "button", ref, expanded, popup } = props;
  return (
    <button
      ref={ref}
      type={type}
      className={classes("ui-icon-button", `ui-icon-button-${emphasis}`, loading && "ui-loading")}
      aria-label={label}
      aria-expanded={expanded}
      aria-haspopup={popup}
      disabled={disabled}
      aria-disabled={loading || undefined}
      aria-busy={loading || undefined}
      data-testid={props["data-testid"]}
      data-autofocus={props["data-autofocus"]}
      onClick={press(props)}
    >
      <span className="ui-button-label">
        <Icon name={icon} size={size ?? (emphasis === "primary" || emphasis === "danger" ? 22 : 24)} />
      </span>
      {loading && <Spinner />}
    </button>
  );
}

/** White Noise's WNBackButton. */
export function BackButton(props: Pick<Shared, "disabled" | "onClick" | "data-testid">) {
  return <IconButton icon="chevron-left" label={t("nav.back")} {...props} />;
}
