// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-mac/whitenoise-mac/Views/MessengerShellView.swift (the poll sheet),
// MessageMediaViews.swift (ConversationMessageRow: who can vote) and ComposerAttachmentMenu.swift, and
// whitenoise-ios/whitenoise-ios/Conversation/ConversationView.swift (when the sheet closes)
// The polls of an open conversation, for the screen. See docs/polls.md.
import { type ReactNode, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { PollProjection, TimelineMessageRecord } from "../../backend/backend";
import { useBackend } from "../../backend/context";
import { useT } from "../../i18n";
import type { ExtraAction } from "../conversation/actions/useActing";
import type { Composing } from "../conversation/composer/useComposer";
import { createPollModel } from "./model";
import { PollCard } from "./PollCard";
import { PollComposer } from "./PollComposer";
import { PollIcon } from "./PollIcon";
import { PollVotesSheet } from "./PollVotesSheet";
import { offersVotes, type PollSubmission, reached } from "./rules";

export interface PollsOptions {
  composing: Composing;
  scopeId: string;
  accountIdHex: string;
  groupIdHex: string;
  /** A sent message is being edited: nothing else is written then. */
  editing?: boolean;
  /** The people the account blocked, in lower case. */
  blocked?: ReadonlySet<string>;
  /** After a poll was sent, as for `timeline.showLatest()`. */
  onSent?: () => void;
}

export interface Polls {
  /** For the bubbles' `parts`. */
  part: (row: TimelineMessageRecord) => ReactNode;
  /** For `useActing`. */
  extraActions: (row: TimelineMessageRecord) => ExtraAction[];
  /** Whether a poll can be asked here now. */
  canCreate: boolean;
  openComposer: () => void;
  /** The sheets. */
  layer: ReactNode;
}

type Open = { type: "composer" } | { type: "votes"; messageIdHex: string; poll: PollProjection };

const nobody: ReadonlySet<string> = new Set();

export function usePolls(options: PollsOptions): Polls {
  const { composing, scopeId, accountIdHex, groupIdHex, editing = false, blocked = nobody, onSent } = options;
  const t = useT();
  const backend = useBackend();
  const { conversation } = composing.open;
  const canSend = composing.availability?.canSend ?? false;
  const latest = useRef({ composing, canSend });
  useLayoutEffect(() => {
    latest.current = { composing, canSend };
  });
  const model = useMemo(
    () =>
      createPollModel({
        backend,
        scopeId,
        groupIdHex,
        ownAccountIdHex: accountIdHex,
        messages: () => conversation.state().window?.messages ?? [],
        canSend: () => latest.current.canSend,
      }),
    [backend, scopeId, groupIdHex, accountIdHex, conversation],
  );
  const pending = useSyncExternalStore(model.subscribe, model.pending);
  const messages = composing.open.state.window?.messages;
  useEffect(() => {
    if (messages) model.observe(messages);
  }, [model, messages]);

  const [open, setOpen] = useState<Open | null>(null);
  // Another conversation starts with none of this.
  useEffect(() => () => setOpen(null), [model]);

  // Where nothing can be written any more, nothing can be asked.
  const isClosed = composing.availability === null || composing.availability.inactive !== null;
  useEffect(() => {
    if (isClosed) setOpen((before) => (before?.type === "composer" ? null : before));
  }, [isClosed]);

  const send = async (poll: PollSubmission) => {
    const { model: composer } = latest.current.composing;
    const replyTo = composer.state().replyTo;
    await model.create(poll, replyTo);
    // The reader may have chosen another message to answer, or left.
    if (replyTo !== null && composer.state().replyTo === replyTo) composer.setReply(null);
    if (latest.current.composing.model !== composer) return;
    setOpen(null);
    onSent?.();
  };

  const showVotes = (row: TimelineMessageRecord) => {
    if (row.poll) setOpen({ type: "votes", messageIdHex: row.messageIdHex, poll: row.poll });
  };

  return {
    part: (row) =>
      row.poll && (
        <PollCard
          poll={row.poll}
          members={composing.open.state.window?.header.memberCount ?? null}
          pending={pending.get(row.messageIdHex) ?? null}
          onVote={canSend && reached(row, accountIdHex) ? (optionId) => void model.vote(row.messageIdHex, optionId) : undefined}
          onViewVotes={offersVotes(row) ? () => showVotes(row) : undefined}
        />
      ),
    extraActions: (row) =>
      offersVotes(row)
        ? [{ id: "votes", label: t("polls.view-votes"), icon: "users", place: "middle", onSelect: () => showVotes(row) }]
        : [],
    canCreate: canSend && !editing,
    openComposer: () => {
      if (canSend && !editing) setOpen({ type: "composer" });
    },
    layer: (
      <>
        {open?.type === "composer" && <PollComposer onSend={send} onClose={() => setOpen(null)} />}
        {open?.type === "votes" && (
          <PollVotesSheet
            key={open.messageIdHex}
            composing={composing}
            scopeId={scopeId}
            groupIdHex={groupIdHex}
            ownAccountIdHex={accountIdHex}
            messageIdHex={open.messageIdHex}
            poll={open.poll}
            blocked={blocked}
            onClose={() => setOpen(null)}
          />
        )}
      </>
    ),
  };
}

/** Before the composer's text, until the menu of attachments (#236) has the entry. Nothing where no poll can be asked. */
export function PollButton({ polls }: { polls: Pick<Polls, "canCreate" | "openComposer"> }) {
  const t = useT();
  if (!polls.canCreate) return null;
  return (
    <button
      type="button"
      className="ui-icon-button ui-icon-button-text"
      aria-label={t("polls.new")}
      aria-haspopup="dialog"
      data-testid="new-poll"
      onClick={polls.openComposer}
    >
      <PollIcon size={24} />
    </button>
  );
}
