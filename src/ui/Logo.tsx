// SPDX-License-Identifier: AGPL-3.0-only
// The logo: people holding hands, whose joined arms are one wave, a radio's. The same colours in light and dark.
import { t } from "../i18n";
import { logoWave, pathOf, person } from "./art/cut";

const apart = 100;
const count = 4;
/** Hand to hand, and from the highest head to the feet. */
const box = { x: -60, y: -112, width: (count - 1) * apart + 120, height: 216 };

export const logoPeople = Array.from({ length: count }, (_, i) => pathOf(person(i, i * apart, 0, apart, logoWave, 0.8)));

export function Logo({ size = 88 }: { size?: number }) {
  return (
    <svg
      className="ui-logo"
      role="img"
      aria-label={t("ui.logo")}
      width={Math.round((size * box.width) / box.height)}
      height={size}
      viewBox={`${box.x} ${box.y} ${box.width} ${box.height}`}
    >
      {logoPeople.map((path) => (
        <path key={path} d={path} />
      ))}
    </svg>
  );
}
