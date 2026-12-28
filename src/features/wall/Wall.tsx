// SPDX-License-Identifier: AGPL-3.0-only
// No White Noise source. The things somebody loves, hung on their profile. A press brings one up to the eye.
import { type ReactNode, useLayoutEffect, useRef, useState } from "react";
import type { WallPiece } from "../../backend/wall";
import { useT } from "../../i18n";
import { calm, eased, run } from "../conversation/page/motion";
import { askForPhoneTilt } from "../conversation/page/phoneTilt";
import { aspectOf } from "./covers";
import { LookAt } from "./LookAt";
import { useNight } from "./night";
import { Thing, type ThingHandle } from "./Thing";
import { hang, type Hung } from "./things";
import { useThings } from "./useThings";

export function Wall({
  pieces,
  words,
  justGlued = null,
}: {
  pieces: readonly WallPiece[];
  /** What to do with the one that is held up. `leave` puts it back, or `off` the wall, and then runs what comes after. */
  words: (piece: WallPiece, leave: (then?: () => void, off?: boolean) => void) => ReactNode;
  /** The one that was glued on last comes down on the wall. */
  justGlued?: string | null;
}) {
  const t = useT();
  const [root, setRoot] = useState<HTMLDivElement | null>(null);
  const [width, setWidth] = useState(0);
  const [near, setNear] = useState<{ hung: Hung; from: HTMLElement } | null>(null);
  const night = useNight(root);
  const ready = useThings(pieces);
  useLayoutEffect(() => {
    if (!root) return;
    const measure = () => setWidth(root.clientWidth);
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(root);
    return () => observer.disconnect();
  }, [root]);

  const { hung, height } = ready && width > 0 ? hang(pieces, width, aspectOf) : { hung: [], height: pieces.length > 0 ? 420 : 0 };
  return (
    <div ref={setRoot} className="wall" style={{ height }} aria-busy={!ready || undefined} data-testid="wall">
      {hung.map((one) => (
        <figure key={one.piece.id} className="wall-hung" style={{ left: one.x, top: one.y, width: one.width }}>
          <Hanging
            hung={one}
            night={night}
            lands={one.piece.id === justGlued}
            hidden={near?.hung.piece.id === one.piece.id}
            label={t("wall.look-closer", { title: one.piece.title })}
            onPress={(from) => {
              askForPhoneTilt();
              setNear({ hung: one, from });
            }}
          />
          <figcaption>
            <b>{one.piece.title}</b>
            <span>{one.piece.by}</span>
          </figcaption>
        </figure>
      ))}
      {near && (
        <LookAt piece={near.hung.piece} scale={near.hung.scale} lean={near.hung.lean} from={near.from} night={night} onClose={() => setNear(null)}>
          {(leave) => words(near.hung.piece, leave)}
        </LookAt>
      )}
    </div>
  );
}

function Hanging({
  hung: { piece, scale, height, lean },
  night,
  lands,
  hidden,
  label,
  onPress,
}: {
  hung: Hung;
  night: boolean;
  lands: boolean;
  hidden: boolean;
  label: string;
  onPress: (from: HTMLElement) => void;
}) {
  const button = useRef<HTMLButtonElement>(null);
  const thing = useRef<ThingHandle>(null);
  useLayoutEffect(() => {
    if (lands && button.current && thing.current) return putDown(button.current, thing.current, lean, 1);
  }, [lands]);
  return (
    <button
      ref={button}
      type="button"
      className="wall-look"
      style={{ height, transform: `rotate(${lean}deg)`, visibility: hidden ? "hidden" : undefined }}
      aria-label={label}
      data-testid="wall-piece"
      onClick={(event) => onPress(event.currentTarget)}
    >
      <Thing ref={thing} piece={piece} scale={scale} night={night} />
    </button>
  );
}

/** It comes down one edge first and is pressed flat, from the side `side`. Returns how to stop it. */
export function putDown(element: HTMLElement, thing: ThingHandle, lean: number, side: 1 | -1): () => void {
  if (calm()) return () => {};
  let stopped = false;
  const rest = `rotate(${lean}deg)`;
  const end = () => {
    element.style.transform = rest;
    element.style.zIndex = "";
    thing.hold(false);
    thing.show(0, 0, 0);
  };
  element.scrollIntoView({ block: "nearest" });
  element.style.zIndex = "2";
  thing.hold(true);
  run((ms) => {
    if (stopped) return true;
    const t = Math.min(1, ms / 620);
    const up = 1 - Math.min(1, t / 0.78);
    const far = up ** 2;
    const edge = t < 0.78 ? 1 - (0.5 * t) / 0.78 : 0.5 * (1 - eased((t - 0.78) / 0.22));
    element.style.transform = `translate(${70 * side * far}px,${120 * far}px) rotate(${lean + 9 * side * far}deg) scale(${1 + 0.42 * up})`;
    thing.show(16 * edge, -14 * side * edge, up);
    if (t < 1) return false;
    end();
    return true;
  });
  return () => {
    stopped = true;
    end();
  };
}
