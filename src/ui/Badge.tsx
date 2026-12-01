// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/Components/WNBadge.swift and UnreadCountBadge.swift
import { t } from "../i18n";
import { classes } from "./classes";
import { Icon, type IconName } from "./Icon";

/** `prominent` is a count that should pull the eye, `neutral` a word for a row's state. */
export type BadgeEmphasis = "prominent" | "neutral";

export function Badge({
  text,
  icon,
  emphasis = "prominent",
  label,
}: {
  text?: string;
  icon?: IconName;
  emphasis?: BadgeEmphasis;
  label?: string;
}) {
  return (
    <span
      className={classes("ui-badge", `ui-badge-${emphasis}`, icon && "ui-badge-icon")}
      {...(label ? { role: "img", "aria-label": label } : {})}
    >
      {icon ? <Icon name={icon} size={14} stroke={2.4} /> : text}
    </span>
  );
}

const decimal = (value: number) => new Intl.NumberFormat("en", { useGrouping: false }).format(value);

/** Capped, so that the badge stays small however many messages are unread. */
export function unreadLabel(count: number): string {
  return count > 99 ? t("ui.count-over", { count: decimal(99) }) : decimal(count);
}

/** A chat marked unread by hand has no unread messages; it shows a dot. */
export function UnreadBadge({ count }: { count: number }) {
  if (count === 0) return <span className="ui-badge ui-badge-dot" role="img" aria-label={t("ui.unread")} />;
  const label = t(count === 1 ? "ui.unread-one" : "ui.unread-other", { count: decimal(count) });
  return <Badge text={unreadLabel(count)} label={label} />;
}
