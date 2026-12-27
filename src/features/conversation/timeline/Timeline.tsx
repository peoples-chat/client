// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Conversation/ConversationView.swift (timeline, emptyTimeline,
// scrollToBottomButton), TimelinePinnedDate.swift and whitenoise-mac/whitenoise-mac/Views/UnreadMessagesDivider.swift, with
// whitenoise-ios/whitenoise-ios/Conversation/TimelineStore.swift (setBlockedAuthorIds, visibleTimelineItem: blocked authors)
// The messages of a conversation, in days, with the place the reader is at kept.
import {
  Component,
  type ReactNode,
  type Ref,
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import type { ConversationIdentity, ConversationMessage } from "../../../backend/backend";
import { presentError, t as translate, useLanguage, useT, userFacingError } from "../../../i18n";
import { asRuntimeError } from "../../../runtime/runtimeError";
import { EmptyState, ErrorBoundary, ErrorState, Icon, IconButton, LoadingState, Spinner, toasts } from "../../../ui";
import { type ClusterPosition, clusterPositions } from "./clusters";
import { pinnedOpacity } from "./datePinning";
import { dayHeadings, dayLabel, nextDay, startOfDay, type DayHeadings } from "./days";
import "./timeline.css";
import type { OpenConversation } from "./useConversationWindow";
import type { GroundKind } from "../page/ground";
import { usePage } from "../page/usePage";
import type { Arrivals } from "../page/arrivals";
import { createTimelineViewport, type Place, type TimelineViewport } from "./viewport";

export interface TimelineRow {
  message: ConversationMessage;
  cluster: ClusterPosition;
  /** Everybody the messages refer to, by account id. An absent one is unknown. */
  identities: ReadonlyMap<string, ConversationIdentity>;
  /** Whom the account blocked, in lower case: a quote of theirs is not shown. */
  blockedAuthors?: ReadonlySet<string>;
  /** Shows another message, such as the one this one quotes. The down arrow then leads back to this one. */
  showMessage(messageIdHex: string): void;
}

export interface TimelineHandle {
  showMessage(messageIdHex: string): void;
  /** After sending: the end of the conversation, wherever the reader was. */
  showLatest(): void;
}

export interface TimelineProps {
  open: OpenConversation;
  renderMessage: (row: TimelineRow) => ReactNode;
  /** The pattern of the page behind the messages. */
  ground?: GroundKind;
  /** In place of "No messages yet", such as an invitation. */
  empty?: ReactNode;
  /** Above the first message, once there is nothing older to load, such as the timer line of m-chat. */
  start?: ReactNode;
  /** The messages on the screen, once the opening position is reached, and whether the end is among them. */
  onVisible?: (messageIds: string[], isTail: boolean) => void;
  /**
   * Whom the account blocked, in lower case (`useBlockedAccountIds`). Their messages of every kind are left out, in a group
   * as in a direct chat, and come back on an unblock; nothing is removed from the window.
   */
  blockedAuthors?: ReadonlySet<string>;
  ref?: Ref<TimelineHandle>;
}

const nobody: ReadonlySet<string> = new Set();

/** The messages the reader sees: not those of somebody blocked. */
export function shownMessages(messages: readonly ConversationMessage[], blocked: ReadonlySet<string>): ConversationMessage[] {
  if (blocked.size === 0) return [...messages];
  return messages.filter(({ timeline }) => !blocked.has(timeline.sender.toLowerCase()));
}

/** The start of today, also after midnight. */
function useToday(): number {
  const [today, setToday] = useState(() => startOfDay(Date.now()));
  useEffect(() => {
    const timer = setTimeout(() => setToday(startOfDay(Date.now())), nextDay(today) - Date.now() + 500);
    // A device that slept is late.
    const check = () => setToday(startOfDay(Date.now()));
    document.addEventListener("visibilitychange", check);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", check);
    };
  }, [today]);
  return today;
}

interface Before {
  place: Place | null;
  landing: ReturnType<Arrivals["before"]>;
}

/** React says only to a class where things were before it changes them. */
class KeepPlace extends Component<{ viewport: TimelineViewport; arrivals: Arrivals; days: DayHeadings; children: ReactNode }, object, Before> {
  override componentDidMount() {
    this.props.viewport.committed(null, this.props.days);
  }

  override getSnapshotBeforeUpdate(): Before {
    const { viewport, arrivals } = this.props;
    const place = viewport.capture();
    const landing = arrivals.before(place?.atBottom ?? false);
    // A glide that was stopped had moved what was measured.
    return { place: landing ? place : viewport.capture(), landing };
  }

  override componentDidUpdate(_props: unknown, _state: unknown, { place, landing }: Before) {
    const { viewport, arrivals, days } = this.props;
    viewport.committed(place, days);
    arrivals.after(landing, viewport.follows());
  }

  override render() {
    return this.props.children;
  }
}

/**
 * The header and the composer stay when the messages cannot be drawn. Another conversation starts without the failure,
 * and other messages in this one are tried by themselves.
 */
export function Timeline(props: TimelineProps) {
  const { conversation, state } = props.open;
  return (
    <ErrorBoundary
      key={conversation.key}
      resetKey={state.window?.messages}
      fallback={(retry) => <TimelineFailure retry={retry} />}
    >
      <Shown {...props} />
    </ErrorBoundary>
  );
}

function TimelineFailure({ retry }: { retry: () => void }) {
  const t = useT();
  return (
    <div className="timeline timeline-without" data-testid="timeline">
      <ErrorState title={t("timeline.render-failed")} onRetry={retry} data-testid="timeline-failed" />
    </div>
  );
}

/** One message that threw while rendering: the others are still there. It is tried again when it changes. */
function RowFailure() {
  const t = useT();
  return (
    <p className="timeline-row-failed" data-testid="timeline-row-failed">
      <Icon name="info" size={16} />
      <span>{t("timeline.row-failed")}</span>
    </p>
  );
}

/** A component, so that what `render` throws is the row's and not the timeline's. */
function RowContent({ render, row }: { render: (row: TimelineRow) => ReactNode; row: TimelineRow }) {
  return render(row);
}

function Shown({ open, ...props }: TimelineProps) {
  const { conversation, state } = open;
  if (state.window === null || shownMessages(state.window.messages, props.blockedAuthors ?? nobody).length === 0) {
    return <NoMessages open={open} empty={props.empty} start={props.start} />;
  }
  // Another conversation starts with nothing of this one's place.
  return <Messages key={conversation.key} open={open} {...props} />;
}

/** The runtime is starting again, which is not a failure. */
const isConnecting = (error: unknown) => asRuntimeError(error)?.code === "runtimeUnavailable";

function NoMessages({
  open: { conversation, state },
  empty,
  start,
}: {
  open: OpenConversation;
  empty?: ReactNode;
  start?: ReactNode;
}) {
  const t = useT();
  const connecting = isConnecting(state.error);
  let content: ReactNode;
  if (state.error && !connecting) {
    content = (
      <ErrorState title={t("timeline.load-failed")} message={userFacingError(state.error)} onRetry={conversation.retry} />
    );
  } else if (state.window === null) {
    content = <LoadingState label={connecting ? t("timeline.connecting") : undefined} />;
  } else {
    content = empty ?? (
      <>
        {start}
        <EmptyState icon="message" title={t("timeline.empty")}>
          {state.window.pendingConfirmation ? undefined : t("timeline.empty-hint")}
        </EmptyState>
      </>
    );
  }
  return (
    <div className="timeline timeline-without" data-testid="timeline">
      {content}
    </div>
  );
}

const keyOf = ({ timeline }: ConversationMessage) => timeline.clientToken ?? timeline.messageIdHex;

/** The space above a message: White Noise's standard density (whitenoise-ios/Core/AppDensity.swift), which has no setting here. */
const clusterGap = 10;
const rowGap = 10;

function Messages({ open, renderMessage, onVisible, blockedAuthors = nobody, ground = "direct", start, ref }: Omit<TimelineProps, "empty">) {
  const t = useT();
  const { locale } = useLanguage();
  const today = useToday();
  const { conversation, state } = open;
  const all = state.window?.messages;
  const messages = useMemo(() => shownMessages(all ?? [], blockedAuthors), [all, blockedAuthors]);
  const scroller = useRef<HTMLElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const { sheet, canvas, arrivals } = usePage(scroller, ground);

  const visible = useRef(onVisible);
  useLayoutEffect(() => {
    visible.current = onVisible;
  });
  const [viewport] = useState(() =>
    createTimelineViewport(conversation, {
      onUnavailable: () => toasts.warning({ title: translate("timeline.original-unavailable") }),
      onJumpFailed: (error) => toasts.error(presentError(translate("timeline.jump-failed"), error)),
      onVisible: (ids, isTail) => visible.current?.(ids, isTail),
    }),
  );
  const view = useSyncExternalStore(viewport.view.subscribe, viewport.view.get);
  useImperativeHandle(
    ref,
    () => ({
      showMessage: (id) => void viewport.showMessage(id),
      showLatest: () => void viewport.showLatest(),
    }),
    [viewport],
  );

  const days = useMemo(() => dayHeadings(messages, today), [messages, today]);
  const divider = view.suppressesDivider ? null : state.firstUnread;
  const clusters = useMemo(() => clusterPositions(messages, divider), [messages, divider]);

  // It is there when KeepPlace was mounted: refs are set from the inside out.
  const attach = useCallback(
    (element: HTMLElement | null) => {
      scroller.current = element;
      if (element && content.current) return viewport.attach(element, content.current);
    },
    [viewport],
  );

  const scrollDown = () => {
    // The button goes away, and the focus would with it.
    scroller.current?.focus({ preventScroll: true });
    void viewport.scrollDown();
  };

  const label = (day: number) => dayLabel(day, Date.now(), locale, t);
  return (
    <KeepPlace viewport={viewport} arrivals={arrivals} days={days}>
      <div className="timeline" data-testid="timeline">
        <section
          ref={attach}
          className="timeline-scroller"
          aria-label={t("timeline.messages")}
          aria-busy={state.loadingOlder || state.loadingNewer || undefined}
          tabIndex={0}
          data-testid="timeline-scroller"
        >
          <div ref={content} className="timeline-content">
            <div ref={sheet} className="timeline-sheet">
            <canvas ref={canvas} className="timeline-ground" data-kind={ground} aria-hidden="true" data-testid="ground" />
            {(state.window?.hasMoreBefore || state.loadingOlder) && (
              <PageEdge loading={state.loadingOlder} label={t("timeline.loading-older")} testId="older-edge" />
            )}
            {!state.window?.hasMoreBefore && !state.loadingOlder && start}
            <ol className="timeline-rows">
              {messages.map((message, index) => {
                const id = message.timeline.messageIdHex;
                const heading = days.byMessage.get(id);
                const cluster = clusters.get(id) ?? { startsCluster: true, endsCluster: true };
                const gap = cluster.startsCluster ? clusterGap : rowGap;
                return (
                  // One that is sent keeps its place on the page when MDK's own row takes over (`clientToken`).
                  <li key={keyOf(message)} data-row={keyOf(message)} style={index === 0 || heading ? undefined : { paddingTop: gap }}>
                    {heading && (
                      <h3 className="timeline-date" data-heading-id={heading.id} data-testid="day-heading">
                        {label(heading.day)}
                      </h3>
                    )}
                    {id === divider && (
                      <h3 className="timeline-unread" data-testid="unread-divider">
                        <span>{t("timeline.new-messages")}</span>
                      </h3>
                    )}
                    <div className="timeline-row" data-message-id={id} data-testid="timeline-row">
                      <ErrorBoundary resetKey={message} fallback={() => <RowFailure />}>
                        <RowContent
                          render={renderMessage}
                          row={{
                            message,
                            cluster,
                            identities: state.window?.identities ?? new Map(),
                            blockedAuthors,
                            showMessage: (target) => void viewport.showMessage(target, id),
                          }}
                        />
                      </ErrorBoundary>
                    </div>
                  </li>
                );
              })}
            </ol>
            {(state.window?.hasMoreAfter || state.loadingNewer) && (
              <PageEdge loading={state.loadingNewer} label={t("timeline.loading-newer")} testId="newer-edge" />
            )}
            </div>
          </div>
        </section>
        <PinnedDateLabel viewport={viewport} days={days} label={label} />
        <div className="timeline-foot">
          {Boolean(state.error) && !isConnecting(state.error) && (
            <p className="timeline-error" role="status" data-testid="timeline-error">
              {userFacingError(state.error)}
            </p>
          )}
          {view.showsScrollDown && (
            <IconButton
              icon="chevron-down"
              emphasis="secondary"
              label={t("timeline.scroll-down")}
              data-testid="scroll-down"
              onClick={scrollDown}
            />
          )}
        </div>
      </div>
    </KeepPlace>
  );
}

function PageEdge({ loading, label, testId }: { loading: boolean; label: string; testId: string }) {
  return (
    <div className="timeline-edge" role="status" data-testid={testId}>
      {loading && (
        <>
          <Spinner />
          <span className="ui-visually-hidden">{label}</span>
        </>
      )}
    </div>
  );
}

/** The headings say the same to a screen reader. */
function PinnedDateLabel({
  viewport,
  days,
  label,
}: {
  viewport: TimelineViewport;
  days: DayHeadings;
  label: (day: number) => string;
}) {
  const pinned = useSyncExternalStore(viewport.pinned.subscribe, viewport.pinned.get);
  const heading = pinned && days.byMessage.get(pinned.headingId);
  return (
    <div className="timeline-pinned" aria-hidden="true">
      {pinned && heading && (
        <span
          data-testid="pinned-date"
          style={{ transform: `translateY(${pinned.offset}px)`, opacity: pinnedOpacity(pinned.offset) }}
        >
          {label(heading.day)}
        </span>
      )}
    </div>
  );
}
