// SPDX-License-Identifier: AGPL-3.0-only
// The design's icons (INVENTORY.md, section 6): 24-unit outlines in the current text colour.
import type { ReactNode } from "react";

const dot = { fill: "currentColor", stroke: "none" } as const;

const handset =
  "M5 4h4l2 5-2.5 1.5a11 11 0 0 0 5 5L15 13l5 2v4a2 2 0 0 1-2 2A16 16 0 0 1 3 6a2 2 0 0 1 2-2z";

/** One icon from path data. */
const p = (...paths: string[]) => (
  <>
    {paths.map((d) => (
      <path key={d} d={d} />
    ))}
  </>
);

export const icons = {
  lock: (
    <>
      <rect x="5" y="11" width="14" height="9" rx="2" />
      <path d="M8 11V8a4 4 0 0 1 8 0v3" />
    </>
  ),
  "user-plus": (
    <>
      <circle cx="10" cy="8" r="4" />
      {p("M2 21a8 8 0 0 1 16 0", "M20 7v6M17 10h6")}
    </>
  ),
  video: (
    <>
      <rect x="3" y="6" width="12" height="12" rx="2.5" />
      <path d="M15 10.5l6-3.5v10l-6-3.5z" />
    </>
  ),
  mic: (
    <>
      <rect x="9" y="3" width="6" height="11" rx="3" />
      <path d="M5 11a7 7 0 0 0 14 0M12 18v3" />
    </>
  ),
  computer: p("M5 5h14v10H5zM3 19h18"),
  speaker: p("M4 9h4l5-4v14l-5-4H4z", "M16 9a4 4 0 0 1 0 6"),
  "call-end": (
    <g transform="rotate(135 12 12)">
      <path d={handset} />
    </g>
  ),
  message: p("M5 5h14a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-7l-5 4v-4H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2z"),
  phone: p(handset),
  sliders: (
    <>
      <path d="M4 7h9M17 7h3M4 12h3M11 12h9M4 17h11M19 17h1" />
      <circle cx="15" cy="7" r="2" />
      <circle cx="9" cy="12" r="2" />
      <circle cx="17" cy="17" r="2" />
    </>
  ),
  link: p(
    "M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1",
    "M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1",
  ),
  "chevron-right": p("M9 5l7 7-7 7"),
  "arrow-up-right": p("M7 17L17 7M9 7h8v8"),
  users: (
    <>
      <circle cx="9" cy="8" r="3.5" />
      {p("M2.5 20a6.5 6.5 0 0 1 13 0", "M16 4.6a3.5 3.5 0 0 1 0 6.8M17.5 14a6.5 6.5 0 0 1 4 6")}
    </>
  ),
  "arrow-down-left": p("M17 7L7 17M15 17H7V9"),
  pencil: p("M4 20h4L19 9l-4-4L4 16v4z"),
  search: (
    <>
      <circle cx="11" cy="11" r="6.5" />
      <path d="M16 16l4.5 4.5" />
    </>
  ),
  pin: p("M9 4h6l-1 6 3 3H7l3-3-1-6zM12 13v7"),
  radio: (
    <>
      <circle cx="12" cy="12" r="1.6" {...dot} />
      {p(
        "M8.2 8.2a5.4 5.4 0 0 0 0 7.6",
        "M15.8 8.2a5.4 5.4 0 0 1 0 7.6",
        "M5 5a9.9 9.9 0 0 0 0 14",
        "M19 5a9.9 9.9 0 0 1 0 14",
      )}
    </>
  ),
  bookmark: p("M7 4h10v16l-5-4-5 4z"),
  folder: p("M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"),
  "bell-off": p("M6 16v-5a6 6 0 1 1 12 0v5l1.5 2h-15L6 16z", "M10 20.5a2 2 0 0 0 4 0", "M4 4l16 16"),
  picture: (
    <>
      <rect x="3" y="5" width="18" height="14" rx="2.5" />
      <circle cx="8.5" cy="10" r="1.5" />
      <path d="M21 16l-5-5-8 8" />
    </>
  ),
  info: (
    <>
      <circle cx="12" cy="12" r="9" />
      {p("M12 11v6", "M12 7.5v.5")}
    </>
  ),
  timer: (
    <>
      <circle cx="12" cy="13" r="8" />
      <path d="M12 9v4l2.5 2.5M9 2h6" />
    </>
  ),
  "double-tick": p("M2 12.5l4.5 4.5L16 7.5", "M11.5 16l1 1L22 7.5"),
  plus: p("M12 5v14M5 12h14"),
  smile: (
    <>
      <circle cx="12" cy="12" r="9" />
      {p("M8.5 14.5a4.5 4.5 0 0 0 7 0", "M9 10v.5M15 10v.5")}
    </>
  ),
  "arrow-up": p("M12 19V5", "M6 11l6-6 6 6"),
  close: p("M6 6l12 12M18 6L6 18"),
  /** Not drawn by the design: delete backward in the emoji tray, as White Noise's "delete.left". */
  backspace: p("M9 5h11a1 1 0 0 1 1 1v12a1 1 0 0 1-1 1H9l-6-7z", "M12 9.5l5 5M17 9.5l-5 5"),
  "shield-check": p("M12 3l7 3v5c0 4.5-3 8-7 10-4-2-7-5.5-7-10V6l7-3z", "M9 12l2 2 4-4"),
  bell: p("M6 16v-5a6 6 0 1 1 12 0v5l1.5 2h-15L6 16z", "M10 20.5a2 2 0 0 0 4 0"),
  shield: p("M12 3l7 3v5c0 4.5-3 8-7 10-4-2-7-5.5-7-10V6l7-3z"),
  block: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M5.6 5.6l12.8 12.8" />
    </>
  ),
  "qr-code": (
    <>
      <rect x="4" y="4" width="6" height="6" rx="1" />
      <rect x="14" y="4" width="6" height="6" rx="1" />
      <rect x="4" y="14" width="6" height="6" rx="1" />
      <path d="M14 14h2v2h-2zM18 18h2v2h-2zM18 14h2M14 18.5h1.5" />
    </>
  ),
  user: (
    <>
      <circle cx="12" cy="8" r="4" />
      <path d="M4 21a8 8 0 0 1 16 0" />
    </>
  ),
  moon: p("M20 14.5A8 8 0 0 1 9.5 4 8 8 0 1 0 20 14.5z"),
  help: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M9.5 9.5a2.5 2.5 0 1 1 3.5 2.3c-.7.4-1 1-1 1.7M12 17v.5" />
    </>
  ),
  tick: p("M5 12.5l4.5 4.5L19 7.5"),
  file: p("M7 3h7l5 5v13H7z", "M14 3v5h5"),
  eye: (
    <>
      <path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z" />
      <circle cx="12" cy="12" r="3" />
    </>
  ),
  globe: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18" />
    </>
  ),
  "chevron-left": p("M15 5l-7 7 7 7"),
  key: (
    <>
      <circle cx="8" cy="15" r="4" />
      <path d="M11 12l8-8M16 7l3 3" />
    </>
  ),
  download: p("M12 4v11M7 11l5 5 5-5M5 20h14"),
  trash: p("M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13"),
  camera: (
    <>
      <path d="M4 8h3l2-3h6l2 3h3v11H4z" />
      <circle cx="12" cy="13" r="3.5" />
    </>
  ),
  // Not in the design: a video call's "Switch camera" (#998), the camera with two turning arrows inside.
  "camera-switch": p("M4 8h3l2-3h6l2 3h3v11H4z", "M9 12.5a3 3 0 0 1 5.2-2l.8.8M15 14a3 3 0 0 1-5.2 2l-.8-.8", "M15 9.5v2h-2M9 17v-2h2"),
  // d-call's Share screen (#1068): a screen on its stand.
  "screen-share": p("M5 5h14v10H5zM3 19h18"),
  location: (
    <>
      <path d="M12 21s7-6.2 7-11a7 7 0 1 0-14 0c0 4.8 7 11 7 11z" />
      <circle cx="12" cy="10" r="2.5" />
    </>
  ),
  sticker: p("M5 4h14a1 1 0 0 1 1 1v9l-6 6H5a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1z", "M20 14h-5a1 1 0 0 0-1 1v5"),
  "chevron-down": p("M5 9l7 7 7-7"),
  archive: (
    <>
      <rect x="3" y="4" width="18" height="5" rx="1" />
      <path d="M5 9v10h14V9M10 13h4" />
    </>
  ),
  clock: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 7v5l3 2" />
    </>
  ),
  play: <path d="M8 5l11 7-11 7z" {...dot} />,
  more: (
    <>
      <circle cx="5" cy="12" r="1.7" {...dot} />
      <circle cx="12" cy="12" r="1.7" {...dot} />
      <circle cx="19" cy="12" r="1.7" {...dot} />
    </>
  ),
  flag: p("M5 21V4h11l-1.5 4L16 12H5"),
  /** m-attach-more's Poll. */
  poll: p("M6 20V10M12 20V4M18 20v-7"),
  smartphone: (
    <>
      <rect x="7" y="2" width="10" height="20" rx="2.5" />
      <path d="M11 18h2" />
    </>
  ),
  share: p("M12 15V4M7 8l5-5 5 5M5 14v6h14v-6"),
  forward: p("M15 7l5 5-5 5", "M20 12H10a6 6 0 0 0-6 6v1"),
  reply: p("M9 7l-5 5 5 5", "M4 12h10a6 6 0 0 1 6 6v1"),
  copy: (
    <>
      <rect x="8" y="8" width="12" height="12" rx="2" />
      <path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2" />
    </>
  ),
  database: p(
    "M4 6c0-1.7 3.6-3 8-3s8 1.3 8 3-3.6 3-8 3-8-1.3-8-3zM4 6v12c0 1.7 3.6 3 8 3s8-1.3 8-3V6M4 12c0 1.7 3.6 3 8 3s8-1.3 8-3",
  ),
  // Not drawn by the design; in its style, so that every settings page has its own (Developer tools, Diagnostics,
  // the computer's own page).
  code: p("M8 7l-5 5 5 5", "M16 7l5 5-5 5", "M13.5 4.5l-3 15"),
  activity: p("M3 12h4l3-7 4 14 3-7h4"),
  window: (
    <>
      <rect x="3" y="4" width="18" height="16" rx="2.5" />
      <path d="M3 9h18M6.5 6.5h.5M9.5 6.5h.5" />
    </>
  ),
} satisfies Record<string, ReactNode>;

export type IconName = keyof typeof icons;

/** The design's line width for a size. */
export function strokeWidth(size: number): number {
  if (size >= 100) return 1.2;
  if (size >= 56) return 1.4;
  if (size <= 12) return 2.4;
  if (size === 14 || size === 16) return 2.2;
  return 2;
}

export function Icon({
  name,
  size = 24,
  stroke = strokeWidth(size),
  label,
}: {
  name: IconName;
  size?: number;
  stroke?: number;
  /** What the icon says, when no text beside it says the same. */
  label?: string;
}) {
  return (
    <svg
      className="ui-icon"
      {...(label ? { role: "img", "aria-label": label } : { "aria-hidden": true })}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={stroke}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {icons[name]}
    </svg>
  );
}
