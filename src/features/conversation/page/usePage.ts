// SPDX-License-Identifier: AGPL-3.0-only
// No White Noise source. The page of an open chat: its pattern, and how new messages land on it.
import { type RefObject, useLayoutEffect, useRef, useState } from "react";
import { type Arrivals, createArrivals } from "./arrivals";
import { createGround, type Ground, type GroundKind } from "./ground";
import "./page.css";
import { warmStamp } from "./stamp";

export function usePage(scroller: RefObject<HTMLElement | null>, kind: GroundKind) {
  const sheet = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const ground = useRef<Ground | null>(null);
  const [arrivals] = useState<Arrivals>(() =>
    createArrivals({ scroller: () => scroller.current, sheet: () => sheet.current, ground: () => ground.current }),
  );
  useLayoutEffect(() => {
    if (!scroller.current || !sheet.current || !canvas.current) return;
    const own = createGround(scroller.current, sheet.current, canvas.current, kind);
    ground.current = own;
    // Once the chat is there, so that opening it does not wait for the stamp.
    const warming = setTimeout(warmStamp, 600);
    return () => {
      clearTimeout(warming);
      arrivals.settle();
      own.stop();
      ground.current = null;
    };
  }, []);
  // After every rendering: what stands on the page may have moved.
  useLayoutEffect(() => ground.current?.setKind(kind));
  return { sheet, canvas, arrivals };
}
