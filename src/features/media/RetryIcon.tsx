// SPDX-License-Identifier: AGPL-3.0-only
// The design has no icon for trying again. This one is drawn as its icons are.
import { strokeWidth } from "../../ui/Icon";

export function RetryIcon({ size }: { size: number }) {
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
      <path d="M19 12a7 7 0 1 1-2.5-5.4" />
      <path d="M19 3v4.5h-4.5" />
    </svg>
  );
}
