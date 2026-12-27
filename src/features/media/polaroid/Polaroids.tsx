// SPDX-License-Identifier: AGPL-3.0-only
// No White Noise source. The photos of a message, as polaroids on the page: a pile when there are several. The words that fit
// stand on the card; the bubble below has what does not.
import { type KeyboardEvent, type ReactNode, useLayoutEffect, useRef, useState } from "react";
import { useT } from "../../../i18n";
import { classes } from "../../../ui";
import { frontOf, layOf, Pile, poseOf } from "./pile";

/** What a message has to say on its photos. */
export interface PhotoCard {
  /** The same from the moment it is sent. */
  id: string;
  sender: ReactNode;
  caption: string | null;
  /** The time, and how it went. Null: the bubble below says it. */
  footer: ReactNode;
  /** The caption does not fit on the card. */
  onSpill: () => void;
}

/** So many below the front one are made ready: the others are not seen. */
const ready = 3;

export function Polaroids({ card, count, picture }: { card: PhotoCard; count: number; picture: (index: number, shown: boolean) => ReactNode }) {
  const t = useT();
  const { id, sender, caption, footer, onSpill } = card;
  const root = useRef<HTMLDivElement>(null);
  const words = useRef<HTMLSpanElement>(null);
  const pile = useRef<Pile | null>(null);
  const [front, setFront] = useState(() => frontOf(id) % count);
  /** Once a picture was made it stays, so that nothing is empty when the pile is gone through. */
  const made = useRef(new Set<number>());
  for (let depth = -1; depth <= ready; depth++) made.current.add((front + depth + count) % count);
  const many = count > 1;

  useLayoutEffect(() => {
    const element = root.current;
    if (!element) return;
    const own = new Pile(id, element, false, setFront);
    pile.current = own;
    const stop = own.listen(element);
    return () => {
      stop();
      own.leave();
      pile.current = null;
    };
  }, [id, count]);
  useLayoutEffect(() => {
    const element = words.current;
    if (element && element.scrollHeight > element.clientHeight + 2) onSpill();
  }, [caption]);

  const onKeyDown = (event: KeyboardEvent) => {
    const by = { ArrowRight: 1, ArrowLeft: -1 }[event.key];
    if (!many || by === undefined || event.altKey || event.ctrlKey || event.metaKey) return;
    event.preventDefault();
    pile.current?.flip(by);
  };

  return (
    <div
      ref={root}
      className={classes("polaroids", many && "polaroids-many")}
      role={many ? "group" : undefined}
      aria-label={many ? t("media.pile", { count }) : undefined}
      data-pile={id}
      data-front={front}
      data-testid={many ? "album" : "polaroid"}
      onKeyDown={onKeyDown}
    >
      <i className="polaroid-shadow polaroid-shadow-far" />
      <div className="polaroid-deck">
        {Array.from({ length: count }, (_, index) => {
          const shown = index === front;
          return (
            <div key={index} className="polaroid" style={{ transform: poseOf(layOf(id, index, count)) }} inert={!shown} data-testid="polaroid-card">
              <i className="polaroid-shadow" />
              <div className="polaroid-card">
                <i className="polaroid-shine" />
                <div className="polaroid-picture">
                  {made.current.has(index) && picture(index, shown)}
                  <i className="polaroid-shine" />
                </div>
                <div className="polaroid-caption">
                  {(sender || (caption && index === 0)) && (
                    <span ref={index === 0 ? words : undefined} className="polaroid-words">
                      {sender}
                      {index === 0 && caption && <span data-testid="message-body">{caption}</span>}
                    </span>
                  )}
                  <span className="polaroid-foot">
                    {many && <span className="polaroid-number">{t("media.page-of", { page: index + 1, total: count })}</span>}
                    {footer}
                  </span>
                </div>
                <i className="polaroid-dim" />
              </div>
            </div>
          );
        })}
      </div>
      {many && (
        // For a screen reader on a phone, where there are no arrow keys and a swipe is its own.
        <span className="ui-visually-hidden">
          <button type="button" tabIndex={-1} data-testid="pile-previous" onClick={() => pile.current?.flip(-1)}>
            {t("media.previous")}
          </button>
          <button type="button" tabIndex={-1} data-testid="pile-next" onClick={() => pile.current?.flip(1)}>
            {t("media.next")}
          </button>
        </span>
      )}
    </div>
  );
}
