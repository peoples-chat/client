// SPDX-License-Identifier: AGPL-3.0-only
// The ways into a profile that is already somewhere else: the design's board 1.1.2 (m-welcome-back), revised. White Noise has
// no such screen: "I already have an account" opens the key form (whitenoise-ios/whitenoise-ios/Onboarding/WelcomeView.swift,
// ImportIdentityView.swift). The app does too until there is a second real way in; see `Onboarding`.
import { useT } from "../../i18n";
import { Icon, type IconName } from "../../ui";
import { usePhoneSystem } from "../lock/phoneSystem";
import { StepBack } from "./StepBack";

/** A way in beside the profile key, with what opens it. */
export interface OtherWayIn {
  way: "link" | "guardians";
  onOpen: () => void;
}

const looks = {
  link: { icon: "computer", title: "onboarding.way-link", text: "onboarding.way-link-text" },
  guardians: { icon: "users", title: "onboarding.way-guardians", text: "onboarding.way-guardians-text" },
  key: { icon: "key", title: "onboarding.way-key", text: "onboarding.way-key-text" },
} as const satisfies Record<string, { icon: IconName; title: string; text: string }>;

/** In the board's order: link, guardians, and the key last. */
const order = ["link", "guardians"] as const;

export function WelcomeBack({
  others,
  onKey,
  onClose,
}: {
  others: OtherWayIn[];
  onKey: () => void;
  onClose: () => void;
}) {
  const t = useT();
  const onPhone = usePhoneSystem() !== null;
  const ways = [
    ...order.flatMap((way) => others.filter((other) => other.way === way)),
    { way: "key" as const, onOpen: onKey },
  ];
  return (
    <div className="onboarding onboarding-form" data-testid="welcome-back">
      <div className="onboarding-panel">
        <header className="onboarding-header">
          <StepBack onClick={onClose} />
          <h1>{t("onboarding.welcome-back")}</h1>
        </header>
        <main className="ways-in">
          <p className="ways-in-intro">{t(onPhone ? "onboarding.ways-in" : "onboarding.ways-in-computer")}</p>
          {ways.map(({ way, onOpen }) => (
            <button key={way} type="button" className="way-in" onClick={onOpen} data-testid={`way-${way}`}>
              <span className="way-in-icon">
                <Icon name={looks[way].icon} size={24} />
              </span>
              <span className="way-in-text">
                <span className="way-in-title">{t(looks[way].title)}</span>
                <span className="way-in-subtitle">{t(looks[way].text)}</span>
              </span>
              <span className="way-in-chevron">
                <Icon name="chevron-right" size={18} />
              </span>
            </button>
          ))}
        </main>
      </div>
    </div>
  );
}
