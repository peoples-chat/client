// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-linux/app/threads.odin (thread_bar, thread_root_plate, the placement texts) and
// chatpane.odin (a thread's rows under its root, one composer under them)
// An open thread: the bar that leads back, the message it answers, its answers, and the composer that answers in it.
import { type ReactNode, useEffect, useLayoutEffect, useMemo, useRef } from "react";
import type { ConversationIdentity, ConversationMessage } from "../../../backend/backend";
import { userFacingError, useT } from "../../../i18n";
import { BackButton, EmptyState, ErrorState, Icon, LoadingState } from "../../../ui";
import { singleLine } from "../../chats/text";
import { Composer } from "../composer/Composer";
import type { GroundKind } from "../page/ground";
import { usePage } from "../page/usePage";
import { isMine, mediaLabel, nameOf } from "../messages/rules";
import type { TimelineRow } from "../timeline/Timeline";
import type { OpenConversation } from "../timeline/useConversationWindow";
import { inThread, placementText, threadMessages } from "./rules";
import type { Threads } from "./useThreads";

const alone = { startsCluster: true, endsCluster: true };
const nobody: ReadonlySet<string> = new Set();
const noIdentities: ReadonlyMap<string, ConversationIdentity> = new Map();

export interface ThreadViewProps {
  threads: Threads & { current: string };
  /** The account that looks: the bar names its own root "You". */
  ownAccountIdHex: string;
  /** The messages as the timeline shows them. */
  open: OpenConversation;
  renderMessage: (row: TimelineRow) => ReactNode;
  /** The root, without the menu: its Reply would answer outside the thread, and Reply in thread is where the reader is. */
  renderRoot: (row: TimelineRow) => ReactNode;
  blockedAuthors?: ReadonlySet<string>;
  ground?: GroundKind;
}

export function ThreadView({ threads, ownAccountIdHex: own, open, renderMessage, renderRoot, blockedAuthors = nobody, ground = "direct" }: ThreadViewProps) {
  const t = useT();
  const { current, placement, depth } = threads;
  const { window } = open.state;
  const identities = window?.identities ?? noIdentities;
  const all = window?.messages;
  const found = all?.find(({ timeline }) => timeline.messageIdHex === current);
  const root = found ? inThread(found) : null;
  const replies = useMemo(() => threadMessages(all ?? [], current), [all, current]);
  const scroller = useRef<HTMLElement>(null);
  const { sheet, canvas } = usePage(scroller, ground);

  // A thread opens at its newest answer, and follows the ones that come while the reader is there.
  const end = useRef(true);
  useLayoutEffect(() => {
    const element = scroller.current;
    if (element && end.current) element.scrollTop = element.scrollHeight;
  }, [replies.length, current]);
  useEffect(() => threads.heading.current?.focus({ preventScroll: true }), [current, threads.heading]);

  const row = (message: ConversationMessage): TimelineRow => ({
    message,
    cluster: alone,
    identities,
    blockedAuthors,
    showMessage: (target) =>
      scroller.current?.querySelector(`[data-message-id="${target}"]`)?.scrollIntoView({ block: "center" }),
  });

  let body: ReactNode;
  // The composer says why nothing can be sent; the thread says what it waits for.
  if (root === null && placement === "checking") body = <LoadingState />;
  else if (root === null && placement === "error") {
    body = (
      <ErrorState
        title={t("timeline.load-failed")}
        message={userFacingError(open.state.error)}
        onRetry={open.conversation.retry}
        data-testid="thread-failed"
      />
    );
  } else if (root === null && placement === "unavailable") {
    body = <EmptyState icon="message" title={t("threads.unavailable")} />;
  } else {
    body = (
      <ol className="timeline-rows thread-rows">
        {root && (
          <li className="thread-root" data-testid="thread-root">
            <div className="timeline-row" data-message-id={root.timeline.messageIdHex}>
              {renderRoot(row(root))}
            </div>
            <p className="thread-rule" role="separator" aria-label={t("threads.thread")}>
              <span aria-hidden="true">{t("threads.root-rule")}</span>
            </p>
          </li>
        )}
        {replies.length === 0 ? (
          <li className="thread-empty" data-testid="thread-empty">
            {t("threads.empty")}
          </li>
        ) : (
          replies.map((message) => {
            const shown = row(message);
            return (
              <li key={message.timeline.messageIdHex}>
                <div className="timeline-row" data-message-id={message.timeline.messageIdHex} data-testid="thread-row">
                  {renderMessage(shown)}
                  {/* An answer can have a thread of its own. */}
                  {threads.chip(shown)}
                </div>
              </li>
            );
          })
        )}
      </ol>
    );
  }

  return (
    <div className="timeline thread" data-testid="thread-view" onKeyDown={threads.onKeyDown}>
      <div className="thread-bar" data-testid="thread-bar">
        <BackButton onClick={threads.back} data-testid="thread-back" />
        <Icon name="message" size={18} />
        <h2 ref={threads.heading} tabIndex={-1} className="thread-title" data-testid="thread-title">
          {depth > 1 ? t("threads.thread-depth", { depth }) : t("threads.thread")}
        </h2>
        {root && (
          <span className="thread-summary" data-testid="thread-summary">
            {summary(root, identities, own, t)}
          </span>
        )}
      </div>
      <section
        ref={scroller}
        className="timeline-scroller thread-scroller"
        aria-label={t("threads.thread")}
        tabIndex={0}
        data-testid="thread-scroller"
        onScroll={(event) => {
          const element = event.currentTarget;
          end.current = element.scrollHeight - element.scrollTop - element.clientHeight < 24;
        }}
      >
        <div className="timeline-content">
          <div ref={sheet} className="timeline-sheet">
            <canvas ref={canvas} className="timeline-ground" data-kind={ground} aria-hidden="true" />
            {body}
          </div>
        </div>
      </section>
    </div>
  );
}

/** The root's sender and first line, as the bar says them. */
function summary(
  root: ConversationMessage,
  identities: ReadonlyMap<string, ConversationIdentity>,
  own: string,
  t: ReturnType<typeof useT>,
) {
  const { timeline } = root;
  const name = isMine(timeline, own) ? t("chats.you") : nameOf(timeline.sender, identities, t);
  if (timeline.deleted) return `${name}: ${t("messages.deleted")}`;
  const text = singleLine(timeline.plaintext.split(/[\n\r]/u).find((line) => line.trim() !== "") ?? "", 120);
  return `${name}: ${text || mediaLabel(timeline.media, t)}`;
}

/** The composer of a thread, with what keeps it from sending above it. */
export function ThreadComposer({ threads, trailing }: { threads: Threads; trailing?: ReactNode }) {
  const t = useT();
  const paused = placementText(threads.placement);
  return (
    <div className="thread-composer" onKeyDown={threads.onKeyDown}>
      {paused && (
        <p className="composer-notice thread-placement" role="status" data-testid="thread-placement">
          <Icon name="info" size={18} />
          <span>{t(paused)}</span>
        </p>
      )}
      <Composer composing={threads.composer} trailing={trailing} />
    </div>
  );
}
