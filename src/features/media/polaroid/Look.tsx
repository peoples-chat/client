// SPDX-License-Identifier: AGPL-3.0-only
// No White Noise source. A polaroid seen from close by, over the chat. It can be zoomed right here with a pinch, the wheel, a
// double press or + and -; a press puts it back, and the whole picture, uncut, is one more press away in the viewer.
import { type KeyboardEvent, type PointerEvent, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useT } from "../../../i18n";
import { useBackStep } from "../../../shell/useHistoryDepth";
import { Button } from "../../../ui";
import { calm } from "../../conversation/page/motion";
import { clamped, doubleTapScale, fitted, isZoomed, type Point, type Zoom, zoomedTo } from "../zoom";
import { bringCloser, type Closer } from "./closer";
import { frontOf } from "./pile";

const doubleTapMs = 280;
const slop = 8;
const panStep = 60;

export function Look({
  id,
  count,
  gone,
  onOpen,
  onClose,
}: {
  id: string;
  count: number;
  /** The message left the chat, or was deleted: so does what is seen of it. */
  gone: boolean;
  /** The whole picture of the photo at `index`. */
  onOpen: (index: number) => void;
  onClose: () => void;
}) {
  const t = useT();
  const layer = useRef<HTMLDivElement>(null);
  const air = useRef<HTMLDivElement>(null);
  const near = useRef<HTMLDivElement>(null);
  const closer = useRef<Closer | null>(null);
  const leaving = useRef(false);
  const [front, setFront] = useState(() => frontOf(id));
  const [hasButtons, setHasButtons] = useState(true);
  const [zoom, setZoom] = useState<Zoom>(fitted);
  const zoomed = isZoomed(zoom);

  const latest = useRef({ zoom, count });
  useLayoutEffect(() => {
    latest.current = { zoom, count };
  });

  const pointers = useRef(new Map<number, Point>());
  const gesture = useRef<{ start: Point; moved: boolean; pinched: boolean; onCard: boolean }>({
    start: { x: 0, y: 0 },
    moved: false,
    pinched: false,
    onCard: false,
  });
  const suppressClick = useRef(false);
  const lastTap = useRef<{ at: number; timer: ReturnType<typeof setTimeout> } | null>(null);
  useEffect(() => () => clearTimeout(lastTap.current?.timer), []);

  const blockClick = () => {
    suppressClick.current = true;
    setTimeout(() => {
      suppressClick.current = false;
    }, 0);
  };

  const bounds = () => {
    const viewport = {
      width: layer.current?.clientWidth || window.innerWidth,
      height: layer.current?.clientHeight || window.innerHeight,
    };
    const w = near.current?.offsetWidth || viewport.width;
    const h = near.current?.offsetHeight || viewport.height;
    return { picture: { width: w, height: h }, viewport };
  };

  const fromMiddle = ({ clientX, clientY }: { clientX: number; clientY: number }): Point => {
    const box = layer.current?.getBoundingClientRect();
    return box ? { x: clientX - box.left - box.width / 2, y: clientY - box.top - box.height / 2 } : { x: 0, y: 0 };
  };

  // From the zoom as it is by then: two fingers' moves, or a burst of wheel events, can come before React draws again.
  const scaleTo = (scale: (now: Zoom) => number, at: Point) =>
    setZoom((now) => {
      const { picture, viewport } = bounds();
      return zoomedTo(now, scale(now), at, picture, viewport);
    });

  const pan = (x: number, y: number): boolean => {
    if (!isZoomed(latest.current.zoom)) return false;
    setZoom((now) => {
      const { picture, viewport } = bounds();
      return clamped({ ...now, x: now.x + x, y: now.y + y }, picture, viewport);
    });
    return true;
  };

  const toggle = (at: Point) => scaleTo((now) => (isZoomed(now) ? 1 : doubleTapScale), at);

  // Only this can be used, and the toasts. The focus goes back to where it was.
  useLayoutEffect(() => {
    const element = layer.current;
    if (!element) return;
    const before = document.activeElement;
    const others = [...document.body.children].filter(
      (other) => other !== element && !other.hasAttribute("inert") && !other.hasAttribute("data-above-modals") && other.tagName !== "SCRIPT",
    );
    for (const other of others) other.setAttribute("inert", "");
    element.focus({ preventScroll: true });
    const own = bringCloser(id, element, setFront);
    closer.current = own;
    const stop = own?.pile.listen(element, () => isZoomed(latest.current.zoom) || pointers.current.size > 1);
    if (!own) onClose();
    return () => {
      stop?.();
      own?.leave();
      closer.current = null;
      leaving.current = false;
      for (const other of others) other.removeAttribute("inert");
      if (before instanceof HTMLElement && before.isConnected) before.focus({ preventScroll: true });
    };
  }, [id]);

  // Flat while zoomed so mouse tilt does not fight the zoomed picture.
  const wasZoomed = useRef(false);
  useEffect(() => {
    // Put back, the closer holds it flat itself until it lies again.
    if (leaving.current) return;
    if (zoomed !== wasZoomed.current) {
      wasZoomed.current = zoomed;
      closer.current?.pile.hold(zoomed);
    }
  }, [zoomed]);

  // React's own listener may not prevent the page from being zoomed.
  useEffect(() => {
    const element = layer.current;
    const onWheel = (event: WheelEvent) => {
      if (leaving.current) return;
      const { zoom, count: total } = latest.current;
      if (!event.ctrlKey && total > 1 && !isZoomed(zoom)) return;
      event.preventDefault();
      const factor = Math.exp(-event.deltaY * (event.ctrlKey ? 0.01 : 0.002));
      scaleTo((now) => now.scale * factor, fromMiddle(event));
    };
    element?.addEventListener("wheel", onWheel, { passive: false });
    return () => element?.removeEventListener("wheel", onWheel);
  }, []);

  const putBack = () => {
    if (leaving.current) return;
    leaving.current = true;
    clearTimeout(lastTap.current?.timer);
    lastTap.current = null;
    setHasButtons(false);
    if (isZoomed(latest.current.zoom) && air.current && !calm()) {
      const from = getComputedStyle(air.current).transform;
      air.current.animate([{ transform: from }, { transform: "translate(0px, 0px) scale(1)" }], {
        duration: 400,
        easing: "cubic-bezier(.3,.05,.15,1)",
        fill: "both",
      });
    }
    setZoom(fitted);
    if (closer.current) closer.current.putBack(onClose);
    else onClose();
  };
  useBackStep(putBack);
  useEffect(() => {
    if (gone) onClose();
  }, [gone]);

  const onPointerDown = (event: PointerEvent) => {
    if (leaving.current || event.button !== 0) return;
    if (event.target instanceof Element && event.target.closest(".look-foot")) return;
    const box = near.current?.getBoundingClientRect();
    const onCard =
      box !== undefined &&
      box.width > 0 &&
      event.clientX >= box.left &&
      event.clientX <= box.right &&
      event.clientY >= box.top &&
      event.clientY <= box.bottom;
    const at = fromMiddle(event);
    if (pointers.current.size === 0) gesture.current = { start: at, moved: false, pinched: false, onCard };
    pointers.current.set(event.pointerId, at);
    if (pointers.current.size > 1) {
      gesture.current.pinched = true;
      blockClick();
      clearTimeout(lastTap.current?.timer);
      lastTap.current = null;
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
      const factor = distance(at) / distance(before);
      scaleTo((now) => now.scale * factor, middle);
    } else if (gesture.current.pinched || isZoomed(latest.current.zoom)) {
      if (gesture.current.moved) blockClick();
      pan(at.x - before.x, at.y - before.y);
    }
  };

  const onPointerUp = (event: PointerEvent) => {
    if (!pointers.current.delete(event.pointerId) || pointers.current.size > 0) return;
    const { moved, pinched, onCard } = gesture.current;
    const at = fromMiddle(event);
    if (pinched || (moved && isZoomed(latest.current.zoom))) {
      blockClick();
      return;
    }
    if (moved || !onCard) return;
    blockClick();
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
        if (!isZoomed(latest.current.zoom)) putBack();
      }, doubleTapMs),
    };
  };

  const onPointerCancel = (event: PointerEvent) => {
    pointers.current.delete(event.pointerId);
  };

  const flip = (by: number) => closer.current?.pile.flip(by);
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey) return;
    const steps: Record<string, [number, number]> = {
      ArrowLeft: [panStep, 0],
      ArrowRight: [-panStep, 0],
      ArrowUp: [0, panStep],
      ArrowDown: [0, -panStep],
    };
    const step = steps[event.key];
    if (event.key === "Escape") putBack();
    else if (event.key === "+" || event.key === "=") scaleTo((now) => now.scale + 1, { x: 0, y: 0 });
    else if (event.key === "-") scaleTo((now) => now.scale - 1, { x: 0, y: 0 });
    else if (step && pan(...step)) {
      // Handled by pan.
    } else if (count > 1 && event.key === "ArrowRight") flip(1);
    else if (count > 1 && event.key === "ArrowLeft") flip(-1);
    else if (event.key === "Tab") {
      // It stays among this one's buttons.
      const stops = [...(layer.current?.querySelectorAll<HTMLElement>(":scope > button, .look-foot button") ?? [])];
      const at = stops.indexOf(document.activeElement as HTMLElement);
      stops[(at + (event.shiftKey ? -1 : 1) + stops.length) % stops.length]?.focus();
    } else return;
    event.preventDefault();
  };

  const percent = Math.round(zoom.scale * 100);
  const label = zoomed ? t("media.image-zoomed", { percent }) : t("media.image");
  return createPortal(
    <div
      ref={layer}
      className="look"
      role="dialog"
      aria-modal="true"
      aria-label={count > 1 ? `${label}, ${t("media.page-of", { page: front + 1, total: count })}` : label}
      tabIndex={-1}
      data-zoomed={zoomed}
      data-scale={zoom.scale}
      data-testid="look"
      onKeyDown={onKeyDown}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerCancel}
    >
      <i className="look-haze" />
      <button
        type="button"
        className="look-back"
        aria-label={t("media.put-back")}
        data-testid="look-close"
        onClick={() => {
          if (suppressClick.current) {
            suppressClick.current = false;
            return;
          }
          putBack();
        }}
      />
      <div
        ref={air}
        className="look-air"
        aria-hidden="true"
        style={zoomed ? { transform: `translate(${zoom.x}px, ${zoom.y}px) scale(${zoom.scale})` } : undefined}
      >
        <div ref={near} className="look-near" />
      </div>
      {hasButtons && (
        <div className="look-foot">
          <Button size="compact" emphasis="secondary" data-testid="look-open" onClick={() => onOpen(frontOf(id))}>
            {t("media.whole-picture")}
          </Button>
        </div>
      )}
    </div>,
    document.body,
  );
}
