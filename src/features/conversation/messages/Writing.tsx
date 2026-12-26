// SPDX-License-Identifier: AGPL-3.0-only
// Not translated: White Noise draws three dots. Three cut seeds that swell in turn: somebody is writing. Shown beside an
// agent that thinks, the only one who says so today; nothing tells the app that a person is writing
// (docs/presence-protocol.md).
export function Writing({ label }: { label?: string }) {
  return (
    <span className="message-writing" {...(label ? { role: "img", "aria-label": label } : { "aria-hidden": true })}>
      <svg viewBox="0 0 48 18" width={48} height={18} fill="currentColor">
        {[8, 24, 40].map((x) => (
          <path key={x} d={`M${x} 0.6Q${x + 4.4} 4.500 ${x + 3.900} 9.400Q${x + 3.400} 14.800 ${x - 0.4} 17.400Q${x - 4.300} 13.800 ${x - 4} 8.800Q${x - 3.700} 3.800 ${x} 0.6Z`} />
        ))}
      </svg>
    </span>
  );
}
