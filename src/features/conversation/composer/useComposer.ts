// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Conversation/ConversationView.swift (the composer's lifetime and when
// rows are marked as read) and ComposerMentionSupport.swift (who can be mentioned)
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useNavigation } from "../../../app/context";
import { unwrap } from "../../../backend/call";
import { useBackend } from "../../../backend/context";
import { useBackendEvent } from "../../../backend/hooks";
import { personName } from "../../chats/text";
import { useDistinctions } from "../../people/useDistinctions";
import { outgoingOf, type OutgoingStore } from "../attach/outgoing";
import type { OpenConversation } from "../timeline/useConversationWindow";
import { type Availability, availabilityOf } from "./availability";
import { discardSend, retrySend } from "./failedSend";
import type { MentionCandidate } from "./mentions";
import { type ComposerModel, composerOf, type ComposerOutline, releaseComposer } from "./model";
import { maxPending, withDeliveries, withPending } from "./optimistic";
import { createReadMarker } from "./readMarker";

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
  /** A message whose `sendStatus` is `failed`, by its id in `open`. */
  retry: (messageIdHex: string) => Promise<void>;
  /** `deleteForMe` hides it here when it turns out to be no failed send any more. */
  discard: (messageIdHex: string, deleteForMe: (messageIdHex: string) => void) => Promise<void>;
}

const shortKey = (npub: string) => (npub.length > 20 ? `${npub.slice(0, 12)}…${npub.slice(-6)}` : npub);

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
  const model = useMemo(() => composerOf({ backend, scopeId, groupIdHex }), [backend, scopeId, groupIdHex]);
  // Not the text: only the composer follows that (`Entry`), so typing does not redraw the conversation and its timeline.
  const state = useSyncExternalStore(model.subscribe, model.outline);
  const onVisible = useReadMarker({ open, scopeId, groupIdHex });
  const candidates = useCandidates({ open, scopeId, groupIdHex, model });

  useEffect(() => {
    model.opened();
    // The web view can be gone before it is shown again.
    const leave = () => {
      if (document.visibilityState === "hidden") void model.flush();
    };
    document.addEventListener("visibilitychange", leave);
    return () => {
      document.removeEventListener("visibilitychange", leave);
      // Once saved, an idle composer goes; one that is shown again by then, or still busy, stays.
      void model.flush().then(() => releaseComposer({ backend, scopeId, groupIdHex }, model));
    };
  }, [model, backend, scopeId, groupIdHex]);
  useBackendEvent("runtimeStateChanged", ({ state: runtime }) => {
    if (runtime.phase === "running") model.runtimeRunning();
  });

  const messages = window?.messages;
  useEffect(() => {
    if (messages) model.observe(messages);
  }, [model, messages]);

  // The media messages on their way (#1080), which the back end sends.
  const outgoingStore = useMemo(() => outgoingOf(backend, scopeId, accountIdHex), [backend, scopeId, accountIdHex]);
  const outgoing = useSyncExternalStore(outgoingStore.subscribe, () => outgoingStore.list(groupIdHex));
  useEffect(() => outgoingStore.follow(groupIdHex), [outgoingStore, groupIdHex]);

  const waiting = state.pending.filter(({ phase }) => phase !== "failed").length;
  const availability = useMemo(() => availabilityOf(window, waiting < maxPending), [window, waiting]);
  const shown = useMemo((): OpenConversation => {
    if (!window) return { conversation, state: opened };
    const rows = withDeliveries(withPending(window, state.pending, accountIdHex, groupIdHex, outgoing), state.deliveries);
    return { conversation, state: { ...opened, window: rows } };
  }, [conversation, opened, window, state.pending, state.deliveries, accountIdHex, groupIdHex, outgoing]);

  const place = {
    backend,
    scopeId,
    groupIdHex,
    model,
    outgoing: outgoingStore,
    messages: () => conversation.state().window?.messages ?? [],
    canSend() {
      const inFlight = model.state().pending.filter(({ phase }) => phase !== "failed").length;
      return availabilityOf(conversation.state().window, inFlight < maxPending)?.canSend ?? false;
    },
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

/** The other members, by the names the conversation shows. */
function useCandidates({
  open,
  scopeId,
  groupIdHex,
  model,
}: {
  open: OpenConversation;
  scopeId: string;
  groupIdHex: string;
  model: ComposerModel;
}): readonly MentionCandidate[] {
  const { commands } = useBackend();
  const { window } = open.state;
  const [roster, setRoster] = useState<{ model: ComposerModel; members: MentionCandidate[] }>();
  const isOpen = window !== null;
  // Members come and go with the epochs.
  const epoch = window?.header.epoch ?? null;
  const identities = useRef(window?.identities);
  useEffect(() => {
    identities.current = window?.identities;
  });

  useEffect(() => {
    if (!isOpen) return;
    let current = true;
    unwrap(commands.groupRoster(scopeId, groupIdHex)).then(
      ({ members }) => {
        if (!current) return;
        const others = members
          .filter(({ isSelf }) => !isSelf)
          .map(({ memberIdHex, npub, displayName }) => ({
            accountIdHex: memberIdHex,
            npub,
            displayName:
              personName(displayName) ?? personName(identities.current?.get(memberIdHex)?.displayName) ?? shortKey(npub),
          }));
        setRoster({ model, members: others });
        model.setMembers(others);
      },
      () => {
        if (current) model.setMembers(null);
      },
    );
    return () => {
      current = false;
    };
  }, [commands, scopeId, groupIdHex, model, isOpen, epoch]);
  const members = roster?.model === model ? roster.members : none;
  const distinctionOf = useDistinctions(scopeId);
  return useMemo(
    () => members.map((member) => ({ ...member, distinction: distinctionOf(member.accountIdHex) })),
    [members, distinctionOf],
  );
}

const none: readonly MentionCandidate[] = [];

/** Marks what is on the screen as read while the app is in front. */
function useReadMarker({ open, scopeId, groupIdHex }: { open: OpenConversation; scopeId: string; groupIdHex: string }) {
  const backend = useBackend();
  const { appActive } = useNavigation();
  const [onScreen, setOnScreen] = useState(() => document.visibilityState === "visible");
  const marker = useMemo(() => createReadMarker({ backend, scopeId, groupIdHex }), [backend, scopeId, groupIdHex]);
  const { window } = open.state;

  useEffect(() => {
    const changed = () => setOnScreen(document.visibilityState === "visible");
    document.addEventListener("visibilitychange", changed);
    return () => document.removeEventListener("visibilitychange", changed);
  }, []);
  useEffect(() => {
    marker.start();
    return () => marker.stop();
  }, [marker]);
  const active = appActive && onScreen;
  useEffect(() => marker.setActive(active), [marker, active]);
  useEffect(() => marker.update(window), [marker, window]);
  useBackendEvent("runtimeStateChanged", ({ state }) => {
    if (state.phase === "running") marker.resume();
  });
  return marker.setVisible;
}
