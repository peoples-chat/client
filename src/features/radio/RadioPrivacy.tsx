// SPDX-License-Identifier: AGPL-3.0-only
// Adapted from the earlier peoples.chat client (origin/main): src/screens/RadioNotice.tsx and RadioNotice.module.css. Brian
// allowed taking the radio code from main (2026-12-03). White Noise has no radio, and the design has no board for it.
// Radio and privacy (#1032): what radio protects, and what it doesn't, in plain words. A page under Radio in the settings,
// and a sheet over a chat whose messages go by radio or wait.
import { useT } from "../../i18n";
import type { MessageKey } from "../../i18n";
import { Icon, type IconName, Sheet } from "../../ui";
import "./radio.css";

export const radioPrivacyPageId = "radio-privacy";

const points: { icon: IconName; title: MessageKey; text: MessageKey }[] = [
  { icon: "lock", title: "radio.privacy-encrypted-title", text: "radio.privacy-encrypted-text" },
  { icon: "user", title: "radio.privacy-sender-title", text: "radio.privacy-sender-text" },
  { icon: "key", title: "radio.privacy-keys-title", text: "radio.privacy-keys-text" },
  { icon: "radio", title: "radio.privacy-range-title", text: "radio.privacy-range-text" },
  { icon: "info", title: "radio.privacy-delivery-title", text: "radio.privacy-delivery-text" },
];

function RadioPrivacy() {
  const t = useT();
  return (
    <div className="radio-privacy" data-testid="radio-privacy">
      <p className="radio-privacy-intro">{t("radio.privacy-intro")}</p>
      <ul className="radio-privacy-points">
        {points.map((point) => (
          <li key={point.title} className="radio-privacy-point">
            <Icon name={point.icon} size={22} />
            <span>
              <b>{t(point.title)}</b>
              <span>{t(point.text)}</span>
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** The settings page, under Radio. */
export function RadioPrivacyPage() {
  return <RadioPrivacy />;
}

/** Over a chat. */
export function RadioPrivacySheet({ onClose }: { onClose: () => void }) {
  const t = useT();
  return (
    <Sheet title={t("radio.privacy-title")} onClose={onClose} data-testid="radio-privacy-sheet">
      <RadioPrivacy />
    </Sheet>
  );
}
