// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-mac/whitenoise-mac/Views/PollMessageViews.swift (PollMessageCard, PollOptionRow,
// PollResultProgressStyle). Looks after the linocut design: a card of its own, and people for votes.
// A poll. Who sent it and when is the bubble's, and stands on the card's last line (messages.css).
import { useEffect, useMemo, useRef, useState } from "react";
import type { PollProjection } from "../../backend/backend";
import { useT } from "../../i18n";
import { Icon, LiveArt, Spinner } from "../../ui";
import { voting } from "../../ui/art/LiveArt";
import { useDisplayLocale } from "../conversation/messages/useMarkdown";
import { PollIcon } from "./PollIcon";
import "./polls.css";
import { closesIn, footerText, fraction, isOpen, optionState, pollText } from "./rules";

/** A timer cannot wait longer, in milliseconds. A poll can. */
const longest = 2 ** 31 - 1;

/** Whether it can still be voted in: until its deadline, also while it stays on the screen. */
function useOpen(poll: PollProjection): boolean {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const run = () => {
      clearTimeout(timer);
      const at = Date.now();
      setNow(at);
      const wait = closesIn(poll, at);
      if (wait !== null) timer = setTimeout(run, Math.min(wait, longest));
    };
    run();
    // A device that slept is late.
    document.addEventListener("visibilitychange", run);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", run);
    };
  }, [poll]);
  return isOpen(poll, now);
}

export function PollCard({
  poll,
  pending,
  members = null,
  onVote,
  onViewVotes,
}: {
  poll: PollProjection;
  /** A vote on its way. */
  pending: readonly string[] | null;
  /** How many people are in the group, with the user; null until that is known. */
  members?: number | null;
  /** Without it the account cannot vote here. */
  onVote?: (optionId: string) => void;
  onViewVotes?: () => void;
}) {
  const t = useT();
  const locale = useDisplayLocale();
  const open = useOpen(poll);
  const question = pollText(poll.question);
  const everyone = Math.min(most, Math.max(members ?? 0, poll.participants, 1));
  return (
    <div className="poll" role="group" aria-label={`${t("polls.poll")}: ${question}`} data-testid="poll">
      <div className="poll-head">
        <PollIcon size={27} />
        <p className="poll-question title-cut" data-testid="poll-question">
          {question}
        </p>
      </div>
      <ul className="poll-options">
        {poll.options.map((option, index) => (
          <li key={option.id} className={`poll-ink-${index % inks}`}>
            <Option
              option={option}
              places={everyone}
              share={fraction(option.votes, poll.participants)}
              {...optionState(option.id, poll, pending, open)}
              onVote={open && onVote ? () => onVote(option.id) : undefined}
            />
          </li>
        ))}
      </ul>
      <p className="poll-footer" data-testid="poll-footer">
        {open && pending && (
          <span className="poll-sending" role="status" data-testid="poll-sending">
            <Spinner size={14} />
            <span className="ui-visually-hidden">{t("polls.sending")}</span>
          </span>
        )}
        {footerText(poll, open, locale, t, { members, canVote: !!onVote })}
      </p>
      {onViewVotes && poll.participants > 0 && (
        <button type="button" className="poll-view" data-testid="view-votes" onClick={onViewVotes}>
          {t("polls.view-votes")}
        </button>
      )}
    </div>
  );
}

/** How many can stand side by side and still be seen. Of more people than that, they stand for shares. */
const most = 24;
/** The colours an answer's people come in, one after the other (polls.css). */
const inks = 5;

/** A mark for everybody who may still come, and each vote grows its mark into a person, hand in hand with the last one. */
function People({ votes, share, places }: { votes: number; share: number; places: number }) {
  // The share is of who voted, so that many votes fill the row.
  const count = share > 0 && votes / share > places ? Math.max(1, Math.round(share * places)) : Math.min(votes, places);
  const grown = useRef<number[]>([]);
  const draw = useMemo(() => voting(count, places, "poll", grown.current), [count, places]);
  return (
    <span className="poll-people" aria-hidden="true" data-testid="poll-people" data-count={count}>
      <LiveArt draw={draw} />
    </span>
  );
}

function Option({
  option,
  places,
  share,
  selected,
  changing,
  onVote,
}: {
  option: PollProjection["options"][number];
  places: number;
  share: number;
  selected: boolean;
  changing: boolean;
  onVote?: () => void;
}) {
  const t = useT();
  const label = pollText(option.label);
  const votes = t("polls.votes", { count: option.votes });
  const content = (
    <>
      <span className="poll-option-line" aria-hidden="true">
        <span className="poll-label">{label}</span>
        {changing && <Spinner size={14} />}
        {selected && (
          <span className="poll-mine" data-testid="poll-mine">
            <Icon name="tick" size={14} />
            {t("polls.you")}
          </span>
        )}
        <span className="poll-count" data-testid="poll-count">
          {new Intl.NumberFormat().format(option.votes)}
        </span>
      </span>
      <People votes={option.votes} share={share} places={places} />
    </>
  );
  const said = [label, votes, changing && t("polls.sending")].filter(Boolean).join(", ");
  if (!onVote) {
    return (
      <div className="poll-option" data-testid="poll-option" data-selected={selected}>
        {content}
        <span className="ui-visually-hidden">{selected ? `${said}, ${t("polls.selected")}` : said}</span>
      </div>
    );
  }
  return (
    <button
      type="button"
      className="poll-option"
      aria-label={said}
      aria-pressed={selected}
      data-testid="poll-option"
      data-selected={selected}
      onClick={onVote}
    >
      {content}
    </button>
  );
}
