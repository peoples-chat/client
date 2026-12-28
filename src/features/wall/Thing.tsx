// SPDX-License-Identifier: AGPL-3.0-only
// No White Noise source. One thing with its shadow, on a wall, in a chat or held up to the eye.
import { type Ref, useEffect, useImperativeHandle, useRef } from "react";
import type { WallPiece } from "../../backend/wall";
import "../../styles/wall.css";
import { useLatest } from "../../ui";
import { aspectOf } from "./covers";
import { canTurn, draw, looksOf, room } from "./renderer";
import { shadowOf } from "./shadows";
import { dimensions } from "./things";
import { turnable } from "./turning";

/** Never sharper than anyone can see. */
const sharpness = () => Math.min(3, window.devicePixelRatio || 1);

export interface ThingHandle {
  /** Draws it turned, in degrees, and lifted off what it lies on: 0 is on it, 1 is up at the eye. */
  show(x: number, y: number, lifted: number): void;
  /** How a mouse or the phone has turned it. */
  at(): [number, number];
  /** While it moves by itself nothing else turns it. */
  hold(held: boolean): void;
}

export function Thing({
  piece,
  scale,
  night,
  near = false,
  still = false,
  ref,
}: {
  piece: WallPiece;
  /** CSS pixels per cm. */
  scale: number;
  night: boolean;
  /** Up at the eye, where one can take hold of it. */
  near?: boolean;
  /** Only a picture: it has no shadow and does not turn. */
  still?: boolean;
  ref?: Ref<ThingHandle>;
}) {
  const root = useRef<HTMLSpanElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const turned = useRef<[number, number]>([0, 0]);
  const held = useRef(false);
  const size = dimensions(piece, aspectOf(piece));
  const { name, shape, width, height } = size;
  const lifted = useRef(near ? 1 : 0);

  const show = (x: number, y: number, up: number) => {
    turned.current = [x, y];
    lifted.current = up;
    if (canvas.current) draw(canvas.current, piece, { scale: scale * sharpness(), x, y, night });
    const [close, far] = [...(root.current?.querySelectorAll<HTMLElement>(".wall-shadow") ?? [])];
    if (!close || !far) return;
    // The side that comes up throws a longer shadow.
    const reach = near ? 0.8 : 0.5;
    const [dx, dy] = [-y * reach, -x * reach];
    close.style.opacity = String(0.78 * (1 - up));
    close.style.transform = up > 0 ? "" : `translate(${(dx / 2).toFixed(1)}px,${(dy / 2).toFixed(1)}px)`;
    far.style.opacity = String(0.6 * up);
    far.style.transform = `translate(${(18 * up + dx).toFixed(1)}px,${(32 * up + dy).toFixed(1)}px)`;
  };
  const latest = useLatest(show);
  useImperativeHandle(ref, () => ({
    show: (x, y, up) => latest.current(x, y, up),
    at: () => turned.current,
    hold: (value) => {
      held.current = value;
    },
  }));

  useEffect(() => {
    const [x, y] = still ? [-8, 14] : turned.current;
    show(x, y, lifted.current);
  }, [looksOf(piece), scale, night]);

  useEffect(() => {
    if (still || !root.current) return;
    return turnable(root.current, (x, y) => !held.current && canTurn() && latest.current(x, y, lifted.current), near).stop;
  }, [still, near]);

  const edges = [
    (-shape.margin * scale * width) / (shape.hi[0] - shape.lo[0]),
    (-shape.margin * scale * height) / (shape.hi[1] - shape.lo[1]),
  ] as const;
  return (
    <span ref={root} className="wall-thing" style={{ width: width * scale, height: height * scale }}>
      {!still &&
        [false, true].map((far) => (
          <i
            key={String(far)}
            className="wall-shadow"
            style={{ inset: `${edges[1]}px ${edges[0]}px`, backgroundImage: `url("${shadowOf(name, far, night)}")`, opacity: far ? lifted.current * 0.6 : (1 - lifted.current) * 0.78 }}
          />
        ))}
      <canvas
        ref={canvas}
        aria-hidden="true"
        style={{ left: -room * scale, top: -room * scale, width: (width + 2 * room) * scale, height: (height + 2 * room) * scale }}
      />
    </span>
  );
}
