// SPDX-License-Identifier: AGPL-3.0-only
// The design has no icons for pausing and stopping. These are drawn as its icons are, filled as its play icon is.

function Filled({ size, children }: { size: number; children: React.ReactNode }) {
  return (
    <svg className="ui-icon" aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" fill="currentColor" stroke="none">
      {children}
    </svg>
  );
}

export function PauseIcon({ size }: { size: number }) {
  return (
    <Filled size={size}>
      <rect x="6.5" y="5" width="4" height="14" rx="1.2" />
      <rect x="13.5" y="5" width="4" height="14" rx="1.2" />
    </Filled>
  );
}

export function StopIcon({ size }: { size: number }) {
  return (
    <Filled size={size}>
      <rect x="6" y="6" width="12" height="12" rx="2" />
    </Filled>
  );
}
