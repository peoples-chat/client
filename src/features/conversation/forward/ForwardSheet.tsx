// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-mac/whitenoise-mac/Features/Forwarding/MessageForwardSheet.swift and
// MessageForwardViewModel.swift (the phases: choosing, preparing, confirming unavailable files, sending), and
// whitenoise-ios/whitenoise-ios/Conversation/MessageMutationSheets.swift (ForwardMessageSheet: several chats, loading, retry,
// "Send failed" keeping the chats that failed). The design draws no forward sheet: it is made of the design's sheet, search
// field and check rows.
// The "Forward To" sheet: which chats, and the forward.
import { useEffect, useRef, useState } from "react";
import type { PresentedChatRow, TimelineMessageRecord } from "../../../backend/backend";
import { useBackend } from "../../../backend/context";
import { useLanguage, useT } from "../../../i18n";
import { Button, CheckboxRow, ConfirmDialog, EmptyState, ErrorState, LoadingState, SearchField, Sheet } from "../../../ui";
import { ChatAvatar } from "../../chats/ChatAvatar";
import { titleOf } from "../../chats/preview";
import "./forward.css";
import { loadDestinations, makePlan, sendPlan, tokenBook } from "./model";
import { type ForwardPlan, forwardable, hasContent, matching, maxDestinationCount, toggled, unavailableMessage } from "./rules";

type Destinations = { type: "loading" } | { type: "failed" } | { type: "ready"; chats: PresentedChatRow[] };
type Phase = { type: "choosing" } | { type: "preparing" } | { type: "confirming"; plan: ForwardPlan } | { type: "sending" };

export interface ForwardSheetProps {
  scopeId: string;
  /** The chat the messages are in. */
  groupIdHex: string;
  /** In the order of the conversation. Those that cannot be forwarded are left out. */
  rows: readonly TimelineMessageRecord[];
  onClose: () => void;
}

export function ForwardSheet({ scopeId, groupIdHex, rows, onClose }: ForwardSheetProps) {
  const t = useT();
  const { locale } = useLanguage();
  const backend = useBackend();
  const [messages] = useState(() => forwardable(rows));
  const [destinations, setDestinations] = useState<Destinations>({ type: "loading" });
  const [attempt, setAttempt] = useState(0);
  const [query, setQuery] = useState("");
  const [chosen, setChosen] = useState<string[]>([]);
  const [phase, setPhase] = useState<Phase>({ type: "choosing" });
  const [failed, setFailed] = useState(false);
  const [tokenOf] = useState(() => tokenBook());
  const preparing = useRef<AbortController | null>(null);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      preparing.current?.abort();
    };
  }, []);

  useEffect(() => {
    let current = true;
    setDestinations({ type: "loading" });
    loadDestinations(backend, scopeId).then(
      (chats) => current && setDestinations({ type: "ready", chats }),
      () => current && setDestinations({ type: "failed" }),
    );
    return () => {
      current = false;
    };
  }, [backend, scopeId, attempt]);

  const sending = phase.type === "sending";
  const busy = sending || phase.type === "preparing";

  async function send(plan: ForwardPlan, to: string[]) {
    setPhase({ type: "sending" });
    const result = await sendPlan(backend, scopeId, groupIdHex, plan, to, tokenOf);
    if (!mounted.current) return;
    if (result.failed.length === 0) {
      onClose();
      return;
    }
    // What went is no longer chosen, so that sending again does not repeat it.
    setChosen(result.failed);
    setFailed(true);
    setPhase({ type: "choosing" });
  }

  async function start() {
    if (busy || chosen.length === 0 || messages.length === 0) return;
    setFailed(false);
    setPhase({ type: "preparing" });
    const controller = new AbortController();
    preparing.current = controller;
    let plan: ForwardPlan;
    try {
      plan = await makePlan(backend, scopeId, groupIdHex, messages, t, controller.signal);
    } catch {
      if (mounted.current && !controller.signal.aborted) setPhase({ type: "choosing" });
      return;
    }
    if (!mounted.current || controller.signal.aborted) return;
    if (plan.unavailable.length === 0) await send(plan, chosen);
    else setPhase({ type: "confirming", plan });
  }

  const close = () => {
    if (sending) return;
    preparing.current?.abort();
    onClose();
  };

  const shown = destinations.type === "ready" ? matching(destinations.chats, query, (chat) => titleOf(chat, t), locale) : [];
  const full = chosen.length >= maxDestinationCount;

  let list;
  if (destinations.type === "loading") list = <LoadingState />;
  else if (destinations.type === "failed") {
    list = <ErrorState title={t("forward.load-failed")} onRetry={() => setAttempt((count) => count + 1)} />;
  } else if (destinations.chats.length === 0) list = <EmptyState icon="message" title={t("forward.no-chats")} />;
  else if (shown.length === 0) list = <EmptyState icon="search" title={t("forward.no-matches")} />;
  else {
    list = (
      <div className="forward-chats" role="group" aria-label={t("forward.title")} data-testid="forward-chats">
        {shown.map((chat) => {
          const id = chat.row.groupIdHex;
          const checked = chosen.includes(id);
          return (
            <CheckboxRow
              key={id}
              label={titleOf(chat, t)}
              avatar={<ChatAvatar chat={chat} size={40} />}
              checked={checked}
              disabled={busy || (full && !checked)}
              data-testid="forward-chat"
              onChange={() => {
                setFailed(false);
                setChosen((before) => toggled(before, id));
              }}
            />
          );
        })}
      </div>
    );
  }

  return (
    <Sheet title={t("forward.title")} onClose={close} dismissible={!sending} data-testid="forward-sheet">
      <div className="forward-sheet">
        <div className="forward-search">
          <SearchField prompt={t("forward.search")} query={query} onChange={setQuery} focusesOnAppear data-testid="forward-search" />
        </div>
        <div className="forward-list">{list}</div>
        <div className="forward-actions">
          {failed && (
            <p className="forward-error" role="alert" data-testid="forward-error">
              {t("forward.send-failed")}
            </p>
          )}
          <Button
            loading={busy}
            disabled={chosen.length === 0 || destinations.type !== "ready" || messages.length === 0}
            data-testid="forward-send"
            onClick={() => void start()}
          >
            {t("forward.forward")}
          </Button>
        </div>
      </div>
      {phase.type === "confirming" && (
        <ConfirmDialog
          title={t("forward.files-unavailable")}
          message={<span className="forward-files">{unavailableMessage(phase.plan, t)}</span>}
          action={hasContent(phase.plan) ? { label: t("forward.forward-anyway") } : undefined}
          cancelLabel={hasContent(phase.plan) ? t("ui.cancel") : t("forward.ok")}
          // It closes before it confirms: the forward starts from the plan it was asked about.
          onClose={() => setPhase((now) => (now.type === "confirming" ? { type: "choosing" } : now))}
          onConfirm={() => void send(phase.plan, chosen)}
          data-testid="forward-unavailable"
        />
      )}
    </Sheet>
  );
}
