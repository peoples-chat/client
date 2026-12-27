// SPDX-License-Identifier: AGPL-3.0-only
// No White Noise source. A polaroid seen from close by, over the chat. A press puts it back; the whole picture, uncut, is one
// more press away, in the viewer, where it can be zoomed, saved, forwarded and deleted.
import { type KeyboardEvent, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useT } from "../../../i18n";
import { useBackStep } from "../../../shell/useHistoryDepth";
import { Button } from "../../../ui";
import { bringCloser, type Closer } from "./closer";
import { frontOf } from "./pile";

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
  const closer = useRef<Closer | null>(null);
  const leaving = useRef(false);
  const [front, setFront] = useState(() => frontOf(id));
  const [hasButtons, setHasButtons] = useState(true);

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
    const stop = own?.pile.listen(element);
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

  const putBack = () => {
    if (leaving.current) return;
    leaving.current = true;
    setHasButtons(false);
    if (closer.current) closer.current.putBack(onClose);
    else onClose();
  };
  useBackStep(putBack);
  useEffect(() => {
    if (gone) onClose();
  }, [gone]);

  const flip = (by: number) => closer.current?.pile.flip(by);
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey) return;
    if (event.key === "Escape") putBack();
    else if (count > 1 && event.key === "ArrowRight") flip(1);
    else if (count > 1 && event.key === "ArrowLeft") flip(-1);
    else if (event.key === "Tab") {
      // It stays among this one's buttons.
      const stops = [...(layer.current?.querySelectorAll<HTMLElement>(":scope > button, .look-foot button") ?? [])];
      const at = stops.indexOf(document.activeElement as HTMLElement);
      stops[(at + (event.shiftKey ? -1 : 1) + stops.length) % stops.length]?.focus();
    } else return;
    event.preventDefault();
  };

  return createPortal(
    <div
      ref={layer}
      className="look"
      role="dialog"
      aria-modal="true"
      aria-label={count > 1 ? `${t("media.image")}, ${t("media.page-of", { page: front + 1, total: count })}` : t("media.image")}
      tabIndex={-1}
      data-testid="look"
      onKeyDown={onKeyDown}
    >
      <i className="look-haze" />
      <button type="button" className="look-back" aria-label={t("media.put-back")} data-testid="look-close" onClick={putBack} />
      <div className="look-air" aria-hidden="true">
        <div className="look-near" />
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
