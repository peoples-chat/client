// SPDX-License-Identifier: AGPL-3.0-only
// The icons, cut in lino: solid shapes in the current text colour, with their detail cut out (design/print/icons.ts).
import { iconShapes } from "./iconShapes";

export const icons = iconShapes;

export type IconName = keyof typeof icons;

export function Icon({
  name,
  size = 24,
  label,
}: {
  name: IconName;
  size?: number;
  /** What the icon says, when no text beside it says the same. */
  label?: string;
}) {
  return (
    <svg
      className="ui-icon"
      {...(label ? { role: "img", "aria-label": label } : { "aria-hidden": true })}
      width={size}
      height={size}
      viewBox="0 0 100 100"
      fill="currentColor"
    >
      <path fillRule="evenodd" d={icons[name]} />
    </svg>
  );
}
