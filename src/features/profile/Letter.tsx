// SPDX-License-Identifier: AGPL-3.0-only
// An invitation is a letter: an airmail edge above and below, whom it is from over the code, and a stamp under it.
import type { ReactNode } from "react";
import { useT } from "../../i18n";
import { Avatar } from "../../ui";
import { frayed, logoWave, pathOf, person, type Point, seeded } from "../../ui/art/cut";
import { torn } from "./qrArt";

/** The stripes and the stamp in their own boxes; the picture that is shared (share.ts) draws the same. */
export const trimSize = { width: 342, height: 28 };
export const stampSize = { width: 134, height: 96 };

/** Whole stripes only, a little inside the paper's edge, all four sides cut like the code's. */
export const stripes: readonly { path: string; first: boolean }[] = (() => {
  const { width, height } = trimSize;
  const random = seeded(9);
  const off = () => (random() - 0.5) * 1.6;
  const slant = height * 0.6;
  const step = (width - 28 - slant) / 9;
  return Array.from({ length: 10 }, (_, i) => {
    const x = 4.5 + slant + i * step;
    const corners: Point[] = [
      [x + off(), 5 + off() / 2],
      [x + 19 + off(), 5 + off() / 2],
      [x + 19 - slant + off(), height - 1 + off() / 2],
      [x - slant + off(), height - 1 + off() / 2],
    ];
    const cut = torn(corners, 2, 0, random).map(([u, v]) => frayed(u, v, 0.72, 1.25));
    return { path: pathOf([torn(cut, 0.94, 0.58, random)], 2), first: i % 2 === 0 };
  });
})();

/** Three people holding hands, on a stamp with a bitten edge. */
export const threeOnAStamp = (() => {
  const { width, height } = stampSize;
  const side = (count: number, length: number, dx: number, dy: number) => {
    const tooth = length / count;
    const bite = tooth * 0.27;
    const gap = (tooth - 2 * bite) / 2;
    return `l${dx * gap} ${dy * gap}a${bite} ${bite} 0 0 0 ${dx * 2 * bite} ${dy * 2 * bite}l${dx * gap} ${dy * gap}`.repeat(count);
  };
  const margin = 9;
  const apart = (width - 2 * margin) / 3.35;
  const random = seeded(3);
  const ground: Point[] = [
    [margin, margin],
    [width - margin, margin],
    [width - margin, height - margin],
    [margin, height - margin],
  ];
  return {
    paper: `M0 0${side(11, width, 1, 0)}${side(8, height, 0, 1)}${side(11, width, -1, 0)}${side(8, height, 0, -1)}Z`,
    ground: pathOf([torn(torn(ground, 2, 0, random), 0.9, 0.9, random)], 2),
    people: [0, 1, 2].map((i) =>
      pathOf(person(i, width / 2 + (i - 1) * apart, height / 2 - apart * 0.17, apart, logoWave, 0.4), 2),
    ),
  };
})();

const Trim = () => (
  <svg className="qr-letter-trim" viewBox={`0 0 ${trimSize.width} ${trimSize.height}`} aria-hidden="true">
    {stripes.map(({ path, first }) => (
      <path key={path} className={first ? "letter-spark" : "letter-hello"} d={path} />
    ))}
  </svg>
);

export interface Sender {
  name: string;
  publicKey: string;
  src: string | null;
}

/**
 * `from`: whose it is, with their picture, in the letter itself, as it may be passed on without the page around it. `theirs`:
 * somebody else's code, which says nothing in their name.
 */
export function Letter({ from, theirs = false, children }: { from: Sender; theirs?: boolean; children: ReactNode }) {
  const { name, publicKey, src } = from;
  const t = useT();
  return (
    <div className="qr-letter" data-testid="letter">
      <Trim />
      <div className="qr-letter-picture">
        <Avatar name={name} publicKey={publicKey} src={src} size={72} />
      </div>
      <p className="qr-letter-title title-cut">{t(theirs ? "profile.letter-theirs" : "profile.letter-title", { name })}</p>
      {children}
      <svg className="qr-letter-stamp" viewBox={`0 0 ${stampSize.width} ${stampSize.height}`} aria-hidden="true">
        <path className="letter-stamp" d={threeOnAStamp.paper} />
        <path className="letter-hello" d={threeOnAStamp.ground} />
        {threeOnAStamp.people.map((path) => (
          <path key={path} className="letter-paper" d={path} />
        ))}
      </svg>
      <Trim />
    </div>
  );
}
