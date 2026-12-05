// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Components/WNZoomScrollView.swift and Conversation/ZoomableMediaImage.swift
// A picture that can be made larger: with two fingers, the wheel, a double press or the viewer's commands.
import { type PointerEvent, type Ref, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState } from "react";
import { useT } from "../../i18n";
import type { Size } from "./rules";
import { clamped, doubleTapScale, dragOutcome, fit, fitted, isZoomed, type Point, type Zoom, zoomedTo } from "./zoom";

export interface ZoomHandle {
  /** Around the middle. */
  zoomBy: (steps: number) => void;
  /** False when there is nothing to move. */
  pan: (x: number, y: number) => boolean;
}

/** Between two presses that are one double press. */
const doubleTapMs = 280;
const slop = 8;

export function ZoomImage({
  url,
  onTap,
  onZoomed,
  onDismiss,
  onPage,
  onError,
  ref,
}: {
  url: string;
  onTap: () => void;
  onZoomed: (zoomed: boolean) => void;
  onDismiss: () => void;
  onPage: (direction: "previous" | "next") => void;
  onError: () => void;
  ref?: Ref<ZoomHandle>;
}) {
  const t = useT();
  const stage = useRef<HTMLDivElement>(null);
  const [natural, setNatural] = useState<Size | null>(null);
  const [viewport, setViewport] = useState<Size>({ width: 0, height: 0 });
  const [zoom, setZoom] = useState<Zoom>(fitted);
  /** How far a picture that fits is dragged. */
  const [drag, setDrag] = useState<Point>({ x: 0, y: 0 });
  const picture = fit(natural ?? viewport, viewport);
  const zoomed = isZoomed(zoom);

  useLayoutEffect(() => {
    const element = stage.current;
    if (!element) return;
    const measure = () => setViewport({ width: element.clientWidth, height: element.clientHeight });
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const latest = useRef({ picture, viewport, zoom });
  useLayoutEffect(() => {
    latest.current = { picture, viewport, zoom };
  });
  const change = useRef(onZoomed);
  useEffect(() => {
    change.current = onZoomed;
  });
  useEffect(() => change.current(zoomed), [zoomed]);
  useEffect(() => {
    setZoom((now) => clamped(now, latest.current.picture, viewport));
  }, [viewport]);

  const scaleTo = (scale: number, at: Point) =>
    setZoom((now) => zoomedTo(now, scale, at, latest.current.picture, latest.current.viewport));
  const toggle = (at: Point) => scaleTo(isZoomed(latest.current.zoom) ? 1 : doubleTapScale, at);

  useImperativeHandle(ref, () => ({
    zoomBy: (steps) => scaleTo(latest.current.zoom.scale + steps, { x: 0, y: 0 }),
    pan(x, y) {
      if (!isZoomed(latest.current.zoom)) return false;
      setZoom((now) => clamped({ ...now, x: now.x + x, y: now.y + y }, latest.current.picture, latest.current.viewport));
      return true;
    },
  }));

  const fromMiddle = ({ clientX, clientY }: { clientX: number; clientY: number }): Point => {
    const box = stage.current?.getBoundingClientRect();
    return box ? { x: clientX - box.left - box.width / 2, y: clientY - box.top - box.height / 2 } : { x: 0, y: 0 };
  };

  // React's own listener may not prevent the page from being zoomed.
  useEffect(() => {
    const element = stage.current;
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      const { zoom: now } = latest.current;
      scaleTo(now.scale * Math.exp(-event.deltaY * (event.ctrlKey ? 0.01 : 0.002)), fromMiddle(event));
    };
    element?.addEventListener("wheel", onWheel, { passive: false });
    return () => element?.removeEventListener("wheel", onWheel);
  }, []);

  const pointers = useRef(new Map<number, Point>());
  const gesture = useRef<{ start: Point; moved: boolean; pinched: boolean }>({ start: { x: 0, y: 0 }, moved: false, pinched: false });
  const lastTap = useRef<{ at: number; timer: ReturnType<typeof setTimeout> } | null>(null);
  useEffect(() => () => clearTimeout(lastTap.current?.timer), []);

  const onPointerDown = (event: PointerEvent) => {
    if (event.button !== 0) return;
    event.currentTarget.setPointerCapture?.(event.pointerId);
    const at = fromMiddle(event);
    if (pointers.current.size === 0) gesture.current = { start: at, moved: false, pinched: false };
    pointers.current.set(event.pointerId, at);
    if (pointers.current.size > 1) {
      gesture.current.pinched = true;
      setDrag({ x: 0, y: 0 });
    }
  };

  const onPointerMove = (event: PointerEvent) => {
    const before = pointers.current.get(event.pointerId);
    if (!before) return;
    const at = fromMiddle(event);
    const others = [...pointers.current].filter(([id]) => id !== event.pointerId).map(([, point]) => point);
    pointers.current.set(event.pointerId, at);
    const { start } = gesture.current;
    if (Math.hypot(at.x - start.x, at.y - start.y) > slop) gesture.current.moved = true;
    const [other] = others;
    if (other) {
      const distance = (point: Point) => Math.hypot(point.x - other.x, point.y - other.y) || 1;
      const middle = { x: (at.x + other.x) / 2, y: (at.y + other.y) / 2 };
      scaleTo(latest.current.zoom.scale * (distance(at) / distance(before)), middle);
    } else if (gesture.current.pinched || isZoomed(latest.current.zoom)) {
      setZoom((now) =>
        clamped({ ...now, x: now.x + at.x - before.x, y: now.y + at.y - before.y }, latest.current.picture, latest.current.viewport),
      );
    } else if (gesture.current.moved) {
      setDrag({ x: at.x - start.x, y: at.y - start.y });
    }
  };

  const onPointerUp = (event: PointerEvent) => {
    if (!pointers.current.delete(event.pointerId) || pointers.current.size > 0) return;
    const { start, moved, pinched } = gesture.current;
    const at = fromMiddle(event);
    setDrag({ x: 0, y: 0 });
    if (pinched || (moved && isZoomed(latest.current.zoom))) return;
    if (moved) {
      const outcome = dragOutcome({ x: at.x - start.x, y: at.y - start.y });
      if (outcome === "dismiss") onDismiss();
      else if (outcome) onPage(outcome);
      return;
    }
    const now = event.timeStamp;
    if (lastTap.current && now - lastTap.current.at < doubleTapMs) {
      clearTimeout(lastTap.current.timer);
      lastTap.current = null;
      toggle(at);
      return;
    }
    clearTimeout(lastTap.current?.timer);
    lastTap.current = {
      at: now,
      timer: setTimeout(() => {
        lastTap.current = null;
        onTap();
      }, doubleTapMs),
    };
  };

  const onPointerCancel = (event: PointerEvent) => {
    pointers.current.delete(event.pointerId);
    setDrag({ x: 0, y: 0 });
  };

  const down = Math.max(0, drag.y);
  const percent = Math.round(zoom.scale * 100);
  return (
    <div
      ref={stage}
      className="viewer-stage"
      data-zoomed={zoomed}
      data-testid="zoom-stage"
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerCancel}
    >
      <img
        src={url}
        alt={zoomed ? t("media.image-zoomed", { percent }) : t("media.image")}
        draggable={false}
        className="viewer-image"
        style={{
          width: picture.width,
          height: picture.height,
          opacity: natural ? 1 - Math.min(down / 420, 0.35) : 0,
          transform: `translate(${zoom.x + (down > 0 ? 0 : drag.x)}px, ${zoom.y + down}px) scale(${zoom.scale})`,
        }}
        data-scale={zoom.scale}
        data-loaded={natural !== null}
        data-testid="viewer-image"
        onLoad={({ currentTarget: image }) =>
          // A drawing can have no size of its own.
          setNatural(
            image.naturalWidth > 0 ? { width: image.naturalWidth, height: image.naturalHeight } : { width: 1, height: 1 },
          )
        }
        onError={onError}
      />
    </div>
  );
}
