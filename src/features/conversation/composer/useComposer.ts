// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Conversation/ConversationView.swift (the composer's lifetime and when
// rows are marked as read) and ComposerMentionSupport.swift (who can be mentioned)
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useNavigation } from "../../../app/context";
import { useBackend } from "../../../backend/context";
import { useDistinctions } from "../../people/useDistinctions";
import { outgoingOf, type OutgoingStore } from "../attach/outgoing";
import type { OpenConversation } from "../timeline/useConversationWindow";
import { type Availability, availabilityOf } from "./availability";
import { discardSend, retrySend } from "./failedSend";
import type { MentionCandidate } from "./mentions";
import { type ComposerModel, composerOf, type ComposerOutline } from "./model";

export interface Composing {
  model: ComposerModel;
  /** Without the text, which `model.state()` has and the composer follows by itself. */
  state: ComposerOutline;
  /** Null for an invitation: there is no composer then. */
  availability: Availability | null;
  candidates: readonly MentionCandidate[];
  /** For the timeline, in place of the conversation's: with the messages MDK does not show yet. */
  open: OpenConversation;
  /** For the timeline: what is on the screen is read. */
  onVisible: (messageIds: string[]) => void;
  /** The scope's media messages on their way (#1080). */
  outgoing: OutgoingStore;
  /** A message whose `delivery` is `failed`, by its id in `open`. */
  retry: (messageIdHex: string) => Promise<void>;
  /** `deleteForMe` hides it here when it turns out to be no failed send any more. */
  discard: (messageIdHex: string, deleteForMe: (messageIdHex: string) => void) => Promise<void>;
}

/** The composer of an open conversation, and how far it is read. */
export function useComposer({
  open,
  scopeId,
  accountIdHex,
  groupIdHex,
}: {
  open: OpenConversation;
  scopeId: string;
  accountIdHex: string;
  groupIdHex: string;
}): Composing {
  const backend = useBackend();
  const { conversation, state: opened } = open;
  const { window } = opened;
  // The messages on their way (#1080), which the back end sends: what is written joins them.
  const outgoingStore = useMemo(() => outgoingOf(backend, scopeId, accountIdHex), [backend, scopeId, accountIdHex]);
  const model = useMemo(() => composerOf({ backend, scopeId, groupIdHex }), [backend, scopeId, groupIdHex]);
  // Not the text: only the composer follows that (`Entry`), so typing does not redraw the conversation and its timeline.
  const state = useSyncExternalStore(model.subscribe, model.outline);
  const onVisible = useReadMarker({ scopeId, groupIdHex });
  const distinctionOf = useDistinctions(scopeId);
  const candidates = useMemo(
    () => state.members.map((member) => ({ ...member, distinction: distinctionOf(member.accountIdHex) })),
    [state.members, distinctionOf],
  );
  // Members come and go with the epochs: opened again, the core reads them again, and the draft too.
  const epoch = opened.window?.header.epoch ?? null;
  useEffect(() => model.follow(), [model, epoch]);

  useEffect(() => {
    // The web view can be gone before it is shown again.
    const leave = () => {
      if (document.visibilityState === "hidden") void model.flush();
    };
    document.addEventListener("visibilitychange", leave);
    return () => {
      document.removeEventListener("visibilitychange", leave);
      void model.flush();
    };
  }, [model]);

  useEffect(() => outgoingStore.follow(groupIdHex), [outgoingStore, groupIdHex]);

  const availability = useMemo(() => availabilityOf(window), [window]);
  const shown = useMemo((): OpenConversation => ({ conversation, state: opened }), [conversation, opened]);

  const place = {
    backend,
    scopeId,
    groupIdHex,
    outgoing: outgoingStore,
    messages: () => conversation.state().window?.messages ?? [],
    canSend: () => availabilityOf(conversation.state().window)?.canSend ?? false,
  };
  return {
    model,
    state,
    availability,
    candidates,
    open: shown,
    outgoing: outgoingStore,
    onVisible,
    retry: (id) => retrySend(place, id),
    discard: (id, deleteForMe) => discardSend(place, id, deleteForMe),
  };
}

/** Tells the core what is on the screen while the app is in front, and nothing while it is not; the core marks it read. */
function useReadMarker({ scopeId, groupIdHex }: { scopeId: string; groupIdHex: string }) {
  const { commands } = useBackend();
  const { appActive } = useNavigation();
  const [onScreen, setOnScreen] = useState(() => document.visibilityState === "visible");
  const [visible, setVisible] = useState<readonly string[]>([]);
  const active = appActive && onScreen;
  const seen = active ? visible : nothing;
  /** What the core was told last: a chat that showed nothing yet, as an invitation, tells it nothing. */
  const told = useRef<readonly string[]>([]);

  useEffect(() => {
    const changed = () => setOnScreen(document.visibilityState === "visible");
    document.addEventListener("visibilitychange", changed);
    return () => document.removeEventListener("visibilitychange", changed);
  }, []);
  useEffect(() => {
    if (seen.length === told.current.length && seen.every((id, index) => id === told.current[index])) return;
    told.current = seen;
    void commands.markSeen(scopeId, groupIdHex, [...seen]);
  }, [commands, scopeId, groupIdHex, seen]);
  return useCallback((ids: string[]) => setVisible(ids), []);
}

const nothing: readonly string[] = [];
