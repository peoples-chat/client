// SPDX-License-Identifier: AGPL-3.0-only
// The design has no icon of a poll. This one is drawn as its icons are.
import { strokeWidth } from "../../ui/Icon";

export function PollIcon({ size }: { size: number }) {
  return (
    <svg
      className="ui-icon"
      aria-hidden="true"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth(size)}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M4 20h16M7 16v-5M12 16V5M17 16V9" />
    </svg>
  );
}
