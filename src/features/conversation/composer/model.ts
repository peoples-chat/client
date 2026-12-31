// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Conversation/ComposerModel.swift (staging and submitting)
// and ConversationView.swift (the Send tap, a refused size)
// What the screen shows of one chat's composer, which the core keeps (core/crates/domain/src/conversation/composer/): it
// saves the draft, keeps who is mentioned and sends. The field's text is the page's, for each keystroke; every change goes
// to the core with a sequence, and what the core says back is shown once it has all of them.
import type {
  AttachmentRejection,
  Backend,
  ComposerEdit,
  ComposerState as Kept,
  MentionMember,
  SelectedMessageDraft,
  SelectedMessageDraftAttachment,
  StagingTile,
} from "../../../backend/backend";
import { answeredError } from "../../../backend/backend";
import { hasCode, unwrap } from "../../../backend/call";
import { followSubscription } from "../../../backend/subscription";
import { presentError, t } from "../../../i18n";
import { toasts } from "../../../ui";
import { sharedOrSent } from "../../notifications/question";
import type { MentionCandidate } from "./mentions";
import { admitsText, sizeNotice } from "./sizeLimit";

export interface ComposerState {
  text: string;
  replyTo: string | null;
  /** Until it is read nothing is sent: what was saved would be lost. */
  draft: "loading" | "ready" | "failed";
  /** The saved draft is another one than the composer's. The user chooses. */
  conflicted: boolean;
  /** The draft's attachments, in its order (#236). */
  attachments: readonly SelectedMessageDraftAttachment[];
  /** Who can be mentioned, by the names the account knows them by; empty while they are not known. */
  members: readonly MentionMember[];
  /** The files on their way into the draft, and those refused, as the core keeps them (`attach.rs`). */
  staging: readonly StagingTile[];
  rejections: readonly AttachmentRejection[];
  /** How many more the message can take, at least one: what the photo picker is opened for. */
  room: number;
}

/**
 * The state without what is typed. The screen around the composer follows only this, so that a keystroke redraws the composer
 * and not the timeline (MessageBubble.swift: a bubble is redrawn only when it changed).
 */
export type ComposerOutline = Omit<ComposerState, "text">;

const outlineOf = ({ text: _, ...outline }: ComposerState): ComposerOutline => outline;

const sameOutline = (a: ComposerOutline, b: ComposerOutline) =>
  (Object.keys(a) as (keyof ComposerOutline)[]).every((key) => a[key] === b[key]);

/** A token for each send. `randomUUID` is not there on a page without a secure origin, as in development on a phone. */
export function newToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

export const isScopeClosed = (error: unknown) => {
  const answer = answeredError(error);
  return typeof answer === "object" && answer !== null && "code" in answer && answer.code === "scopeClosed";
};

/**
 * The page's changes, in order, for all composers: a composer outlives the page that told it, and a page loaded again
 * starts after what it told before.
 */
let lastSequence = Date.now() * 1000;
export const nextSequence = () => {
  lastSequence = Math.max(lastSequence + 1, Date.now() * 1000);
  return lastSequence;
};

const none: readonly never[] = [];

/** `next`, or `previous` when it holds the same: what the screen follows changes only when it changed. */
const steady = <T>(previous: readonly T[], next: readonly T[]): readonly T[] =>
  previous.length === next.length && JSON.stringify(previous) === JSON.stringify(next) ? previous : next;

export interface ComposerOptions {
  backend: Backend;
  scopeId: string;
  groupIdHex: string;
}

export function createComposer({ backend, scopeId, groupIdHex }: ComposerOptions) {
  const { commands } = backend;
  let state: ComposerState = {
    text: "",
    replyTo: null,
    draft: "loading",
    conflicted: false,
    attachments: none,
    members: none,
    staging: none,
    rejections: none,
    room: 1,
  };
  let outline = outlineOf(state);
  /** What the core said last. */
  let core: Kept | null = null;
  /** The page's last change; the core's state is shown once it has it. */
  let told = 0;
  /** The commands to the core, one after the other: a change before a Send is had at the Send. */
  let queue: Promise<unknown> = Promise.resolve();
  /** A text change not sent yet, which a later one takes the place of. */
  let waitingText: { sequence: number; text: string } | null = null;
  /** The attachments a Send took, until the core says what the draft has after it. */
  let taken = false;
  const listeners = new Set<() => void>();

  function set(change: Partial<ComposerState>) {
    state = { ...state, ...change };
    const next = outlineOf(state);
    if (!sameOutline(next, outline)) outline = next;
    for (const listener of [...listeners]) listener();
  }

  /** After what was told before; a text change after this one goes after it too. */
  function queued<T>(work: () => Promise<T>): Promise<T> {
    waitingText = null;
    const done = queue.then(work, work);
    queue = done.catch(() => undefined);
    return done;
  }

  /** Tells the core a change; it was made here already. */
  function tell(edit: ComposerEdit) {
    const sequence = nextSequence();
    told = sequence;
    if (edit.type === "text" && waitingText) {
      waitingText.sequence = sequence;
      waitingText.text = edit.text;
      return;
    }
    if (edit.type !== "text") {
      void queued(() => commands.editComposer(scopeId, groupIdHex, String(sequence), edit));
      return;
    }
    const slot = { sequence, text: edit.text };
    void queued(() => {
      if (waitingText === slot) waitingText = null;
      return commands.editComposer(scopeId, groupIdHex, String(slot.sequence), { type: "text", text: slot.text });
    });
    waitingText = slot;
  }

  function heard(next: Kept) {
    const failed = next.loadError && !core?.loadError;
    core = next;
    if (failed && next.draft !== "ready") toasts.error(presentError(t("composer.draft-load-failed"), next.loadError));
    const current = Number(next.sequence) >= told;
    if (current) taken = false;
    set({
      ...(current ? { text: next.text, replyTo: next.replyToMessageIdHex } : {}),
      draft: next.draft,
      conflicted: next.conflicted,
      attachments: taken ? none : steady(state.attachments, next.attachments),
      members: steady(state.members, next.members ?? none),
      staging: steady(state.staging, next.staging),
      rejections: taken ? none : steady(state.rejections, next.rejections),
      room: next.room,
    });
  }

  /** A send the core refused: what is shown is the core's, which has what was taken again when nothing was written since. */
  function refused(error: unknown) {
    toasts.error(hasCode(error, "MessageTooLong") ? sizeNotice(t) : presentError(t("composer.send-failed"), error));
  }

  return {
    groupIdHex,
    state: () => state,
    /** The same object until something but the text changes. */
    outline: () => outline,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },

    /** Shows the core's composer until the returned function is called; opened again, it reads its draft again. */
    follow(): () => void {
      return followSubscription<Kept>(backend, (channel) => commands.openComposer(scopeId, groupIdHex, channel), {
        onSnapshot: heard,
        onUpdate: heard,
      });
    },
    /** Saves now, as when the reader leaves. */
    flush: () => queued(() => commands.flushComposer(scopeId, groupIdHex)).then(() => undefined),

    setText(text: string) {
      if (text === state.text) return;
      set({ text });
      tell({ type: "text", text });
    },
    /** The member picked for what is typed after the "@" at the end; the core puts their name in the text. */
    pickMention(candidate: MentionCandidate) {
      tell({ type: "mention", accountIdHex: candidate.accountIdHex });
    },
    /** The message to answer, or null for none. */
    setReply(messageIdHex: string | null) {
      if (messageIdHex === state.replyTo) return;
      set({ replyTo: messageIdHex });
      tell({ type: "reply", messageIdHex });
    },
    /** By how much the text is too long as it would be sent, as the core counted it last. */
    overage: () => core?.overage ?? null,

    /**
     * Sends what is written, with the draft's attachments when it has some, through the core: the composer is empty when it
     * returns true, and the core shows the message as on its way. `canSend`: whether MDK allows it now.
     */
    send(canSend: boolean): boolean {
      if (!canSend || state.draft === "loading") return false;
      if (state.text.trim() === "" && state.attachments.length === 0) return false;
      if (Number(core?.sequence ?? -1) >= told && (core?.overage ?? null) !== null) {
        toasts.error(sizeNotice(t));
        return false;
      }
      const sequence = nextSequence();
      told = sequence;
      taken = state.attachments.length > 0;
      const before = { text: state.text, replyTo: state.replyTo };
      set({ text: "", replyTo: null, attachments: taken ? none : state.attachments, rejections: taken ? none : state.rejections });
      void queued(async () => {
        try {
          if (await unwrap(commands.sendComposer(scopeId, groupIdHex, String(sequence)))) {
            // A new account's first message is the moment it is asked to allow notifications (#397).
            sharedOrSent();
          }
        } catch (error) {
          // The core gives back what it refused; a call that did not reach it, nothing. Unless something was written since,
          // it is put back here, and the core told so.
          if (told === sequence && Number(core?.sequence ?? -1) < sequence) {
            set({ text: before.text, replyTo: before.replyTo });
            tell({ type: "text", text: before.text });
            tell({ type: "reply", messageIdHex: before.replyTo });
          }
          refused(error);
        }
      });
      return true;
    },

    /**
     * Sends a text another feature made, as an answer to the message being answered, as White Noise's
     * `sendPreparedComposerText` does for a shared location. What is typed stays in the composer. False when nothing was sent.
     */
    sendText(text: string, canSend: boolean): boolean {
      if (!canSend || state.draft === "loading" || text.trim() === "" || !admitsText(text)) return false;
      const sequence = nextSequence();
      told = sequence;
      if (state.replyTo !== null) set({ replyTo: null });
      void queued(async () => {
        try {
          if (await unwrap(commands.sendPreparedText(scopeId, groupIdHex, String(sequence), text))) sharedOrSent();
        } catch (error) {
          refused(error);
        }
      });
      return true;
    },

    /**
     * Changes the draft's attachments (#236): what is typed is saved first, so `work` gets the draft as the composer has it,
     * and nothing else changes the draft until it is done. The core reads it again after.
     */
    async changeDraft<T>(work: (current: SelectedMessageDraft) => Promise<T>): Promise<T> {
      const { lease, draft } = await queued(() => unwrap(commands.beginDraftChange(scopeId, groupIdHex)));
      try {
        return await work(draft);
      } finally {
        await commands.endDraftChange(scopeId, groupIdHex, lease);
      }
    },
    /** The draft's revision as known, for reading its attachments. */
    revision: () => core?.revision ?? null,
    /** Tells the core something after the changes told before, as `files` that empty the text for sound. */
    inTurn: <T>(work: () => Promise<T>): Promise<T> => queued(work),

    /** Ends a conflict: the composer's text is saved over the other one, or the other one is shown. */
    async resolveConflict(keepsOwn: boolean): Promise<void> {
      try {
        await queued(() => unwrap(commands.resolveComposerConflict(scopeId, groupIdHex, keepsOwn)));
      } catch (error) {
        toasts.error(presentError(t("composer.conflict-title"), error));
      }
    },
  };
}

export type ComposerModel = ReturnType<typeof createComposer>;

const composers = new WeakMap<Backend, { scopeId: string; byGroup: Map<string, ComposerModel> }>();

/**
 * The chat's composer in this scope; the same one each time, as the attachments and the voice notes are kept by it. The
 * core keeps what is written: a composer that nobody shows holds nothing that would be lost.
 */
export function composerOf(options: ComposerOptions): ComposerModel {
  const { backend, scopeId, groupIdHex } = options;
  let known = composers.get(backend);
  if (known?.scopeId !== scopeId) {
    known = { scopeId, byGroup: new Map() };
    composers.set(backend, known);
  }
  let composer = known.byGroup.get(groupIdHex);
  if (!composer) {
    composer = createComposer(options);
    known.byGroup.set(groupIdHex, composer);
  }
  return composer;
}
