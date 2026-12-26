// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-mac/whitenoise-mac/Views/PollMessageViews.swift (PollMessageCard, PollOptionRow,
// PollResultProgressStyle). The design draws no poll: this is in its bubbles and tokens.
// A poll, inside its bubble. Who sent it and when is the bubble's.
import { useEffect, useMemo, useRef, useState } from "react";
import type { PollProjection } from "../../backend/backend";
import { useT } from "../../i18n";
import { classes, Icon, LiveArt, Spinner } from "../../ui";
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
  onVote,
  onViewVotes,
}: {
  poll: PollProjection;
  /** A vote on its way. */
  pending: readonly string[] | null;
  /** Without it the account cannot vote here. */
  onVote?: (optionId: string) => void;
  onViewVotes?: () => void;
}) {
  const t = useT();
  const locale = useDisplayLocale();
  const open = useOpen(poll);
  const question = pollText(poll.question);
  const many = poll.pollType === "multipleChoice";
  return (
    <div className="poll" role="group" aria-label={`${t("polls.poll")}: ${question}`} data-testid="poll">
      <div className="poll-head">
        <p className="poll-question" data-testid="poll-question">
          {question}
        </p>
        <p className="poll-kind">
          <PollIcon size={14} />
          {t(many ? "polls.select-many" : "polls.select-one")}
        </p>
      </div>
      <ul className="poll-options">
        {poll.options.map((option) => (
          <li key={option.id}>
            <Option
              option={option}
              many={many}
              share={fraction(option.votes, poll.participants)}
              {...optionState(option.id, poll, pending, open)}
              onVote={open && onVote ? () => onVote(option.id) : undefined}
            />
          </li>
        ))}
      </ul>
      {onViewVotes && poll.participants > 0 && (
        <button type="button" className="poll-view" data-testid="view-votes" onClick={onViewVotes}>
          <Icon name="users" size={18} />
          {t("polls.view-votes")}
        </button>
      )}
      <p className="poll-footer" data-testid="poll-footer">
        {open && pending && (
          <span className="poll-sending" role="status" data-testid="poll-sending">
            <Spinner size={14} />
            <span className="ui-visually-hidden">{t("polls.sending")}</span>
          </span>
        )}
        {footerText(poll, open, locale, t)}
      </p>
    </div>
  );
}

/** How many stand side by side. With more voters than that, they stand for shares. */
const places = 12;

/** A mark for everybody who may still come, and each vote grows its mark into a person, hand in hand with the last one. */
function People({ votes, share }: { votes: number; share: number }) {
  const count = share > 0 && votes / share > places ? Math.max(1, Math.round(share * places)) : Math.min(votes, places);
  const grown = useRef<number[]>([]);
  const draw = useMemo(() => voting(count, places, "poll", grown.current), [count]);
  return (
    <span className="poll-people" aria-hidden="true" data-testid="poll-people" data-count={count}>
      <LiveArt draw={draw} />
    </span>
  );
}

function Option({
  option,
  many,
  share,
  selected,
  changing,
  onVote,
}: {
  option: PollProjection["options"][number];
  many: boolean;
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
        <span className={classes("poll-mark", many && "poll-mark-many", selected && "poll-mark-on")}>
          {selected && <Icon name="tick" size={12} />}
        </span>
        <span className="poll-label">{label}</span>
        {changing && <Spinner size={14} />}
        <span className="poll-count" data-testid="poll-count">
          {new Intl.NumberFormat().format(option.votes)}
        </span>
      </span>
      <People votes={option.votes} share={share} />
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
