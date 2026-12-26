// SPDX-License-Identifier: AGPL-3.0-only
// Not translated: White Noise suggests no picture. Who has no photo has a stamp in this app, and here they choose theirs. It
// becomes their profile picture (stampPhoto.ts), so that the others see the same one, in every Marmot app.
import { type MessageKey, useT } from "../../i18n";
import { Avatar } from "../../ui";
import { type Ink, patterns, pickableInks, type Stamp } from "../../ui/stamp";

const patternName: Record<Stamp["pattern"], MessageKey> = {
  moons: "onboarding.stamp-moons",
  seeds: "onboarding.stamp-seeds",
  burst: "onboarding.stamp-burst",
  weave: "onboarding.stamp-weave",
  gems: "onboarding.stamp-gems",
  ripple: "onboarding.stamp-ripple",
  dots: "onboarding.stamp-dots",
  comb: "onboarding.stamp-comb",
};
const inkName: Record<Ink, MessageKey> = {
  leaf: "onboarding.ink-green",
  hello: "onboarding.ink-red",
  plum: "onboarding.ink-plum",
  sun: "onboarding.ink-yellow",
  coal: "onboarding.ink-black",
  ember: "onboarding.ink-orange",
};

export function StampPicker({
  stamp,
  chosen,
  disabled = false,
  onChange,
}: {
  stamp: Stamp;
  /** False while a photo takes its place: then none is marked. */
  chosen: boolean;
  disabled?: boolean;
  onChange: (stamp: Stamp) => void;
}) {
  const t = useT();
  return (
    <div className="stamp-picker" data-testid="stamp-picker">
      <h2 className="title-cut">{t("onboarding.pick-stamp")}</h2>
      <div className="stamp-patterns" role="group" aria-label={t("onboarding.stamp-pattern")}>
        {patterns.map((pattern) => (
          <button
            key={pattern}
            type="button"
            disabled={disabled}
            aria-label={t(patternName[pattern])}
            aria-pressed={chosen && stamp.pattern === pattern}
            data-testid={`stamp-${pattern}`}
            onClick={() => onChange({ ...stamp, pattern })}
          >
            <Avatar name="" stamp={{ ...stamp, pattern }} size={62} />
          </button>
        ))}
      </div>
      <div className="stamp-inks" role="group" aria-label={t("onboarding.stamp-colour")}>
        {pickableInks.map((ink) => (
          <button
            key={ink}
            type="button"
            disabled={disabled}
            aria-label={t(inkName[ink])}
            aria-pressed={chosen && stamp.ink === ink}
            data-testid={`ink-${ink}`}
            onClick={() => onChange({ ...stamp, ink })}
          >
            <span className={`ui-avatar ui-avatar-${ink} stamp-swatch`} style={{ width: 46, height: 46 }} />
          </button>
        ))}
      </div>
    </div>
  );
}
