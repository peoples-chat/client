// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Group/GroupDetailsView.swift (DetailsActionButton with its
// circular appearance), drawn as the round buttons of m-contact and m-group-details
// A round button under a chat's name, as Mute and Search.
import { Icon, type IconName, Spinner } from "../../../ui";
import "../../profile/profile.css";

export function RoundButton({
  icon,
  label,
  busy = false,
  disabled = false,
  onClick,
  ...rest
}: {
  icon: IconName;
  label: string;
  busy?: boolean;
  disabled?: boolean;
  onClick: () => void;
  "data-testid": string;
}) {
  return (
    <button
      type="button"
      className="profile-round"
      aria-busy={busy || undefined}
      disabled={disabled}
      data-testid={rest["data-testid"]}
      onClick={() => !busy && onClick()}
    >
      <span className="profile-round-icon">{busy ? <Spinner /> : <Icon name={icon} size={22} />}</span>
      <span>{label}</span>
    </button>
  );
}
