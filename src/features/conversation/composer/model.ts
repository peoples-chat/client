// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Conversation/ComposerModel.swift (staging and submitting),
// whitenoise-ios/whitenoise-ios/Core/ConversationDraftStore.swift, whitenoise-ios/whitenoise-ios/Conversation/ConversationView.swift
// (restoring the draft, the Send tap, a refused size) and OutgoingSendSizeRejection.swift (ConversationSendRecovery)
// What is written in one conversation, its draft in MDK, and the messages on their way. It outlives the screen: what was
// sent is still sent when the reader leaves.
import type {
  Backend,
  ConversationMessage,
  MessageContent,
  SelectedMessageDraft,
  SelectedMessageDraftAttachment,
} from "../../../backend/backend";
import { answeredError } from "../../../backend/backend";
import { hasCode, unwrap } from "../../../backend/call";
import { presentError, t, userFacingError } from "../../../i18n";
import { asRuntimeError } from "../../../runtime/runtimeError";
import { sharedOrSent } from "../../notifications/question";
import { toasts } from "../../../ui";
import { canonical, displayed, type MentionCandidate, type MentionSelection, picked, reconciled, trimmed } from "./mentions";
import { type Deliveries, maxPending, nextOrder, type PendingSend, unclaimed, undelivered } from "./optimistic";
import { createSendQueue } from "./sendQueue";
import { admitsText, isSizeRejection, sizeNotice, textOverage } from "./sizeLimit";

export const saveDelay = 250;
/** How long a draft that could not be read is waited for, while the runtime says it runs. */
export const loadDelays = [250, 500, 1000, 2000];
/** How often a retry looks whether the runtime has started, and how long it waits in between. */
export const warmUpChecks = 10;
export const warmUpDelay = 500;

export interface ComposerState {
  text: string;
  mentions: readonly MentionSelection[];
  replyTo: string | null;
  /** Until it is read nothing is sent: what was saved would be lost. */
  draft: "loading" | "ready" | "failed";
  /** The saved draft is another one than the composer's. The user chooses. */
  conflicted: boolean;
  pending: readonly PendingSend[];
  /** MDK's rows that are tried again, or were delivered and do not show it yet. */
  deliveries: Deliveries;
  /** The draft's attachments, in its order (#236). */
  attachments: readonly SelectedMessageDraftAttachment[];
}

/**
 * The state without what is typed. The screen around the composer follows only this, so that a keystroke redraws the composer
 * and not the timeline (MessageBubble.swift: a bubble is redrawn only when it changed).
 */
export type ComposerOutline = Omit<ComposerState, "text" | "mentions">;

const outlineOf = ({ replyTo, draft, conflicted, pending, deliveries, attachments }: ComposerState): ComposerOutline => ({
  replyTo,
  draft,
  conflicted,
  pending,
  deliveries,
  attachments,
});

const sameOutline = (a: ComposerOutline, b: ComposerOutline) =>
  (Object.keys(a) as (keyof ComposerOutline)[]).every((key) => a[key] === b[key]);

/** What a draft holds. The text is canonical. */
interface Contents {
  text: string;
  replyTo: string | null;
}

const sameContents = (a: Contents, b: Contents) => a.text === b.text && a.replyTo === b.replyTo;
const isBlank = ({ text, replyTo }: Contents) => text.trim() === "" && replyTo === null;

/** A token for each send. `randomUUID` is not there on a page without a secure origin, as in development on a phone. */
export function newToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

const isUnavailable = (error: unknown) => asRuntimeError(answeredError(error))?.code === "runtimeUnavailable";
export const isScopeClosed = (error: unknown) => {
  const answer = answeredError(error);
  return typeof answer === "object" && answer !== null && "code" in answer && answer.code === "scopeClosed";
};
const wait = (milliseconds: number) => new Promise((resolve) => setTimeout(resolve, milliseconds));

export interface ComposerOptions {
  backend: Backend;
  scopeId: string;
  groupIdHex: string;
}

export function createComposer({ backend, scopeId, groupIdHex }: ComposerOptions) {
  const { commands } = backend;
  let state: ComposerState = {
    text: "",
    mentions: [],
    replyTo: null,
    draft: "loading",
    conflicted: false,
    pending: [],
    deliveries: new Map(),
    attachments: [],
  };
  let outline = outlineOf(state);
  const listeners = new Set<() => void>();
  /** Saves and sends, one at a time: each needs the revision the one before it made. */
  const queue = createSendQueue();
  /** Null until it is read, and when it may have changed behind what is known. */
  let selected: SelectedMessageDraft | null = null;
  /** Changed since it was saved. */
  let dirty = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  /** Sends that have not taken their draft yet. It must stay until then, whatever the composer holds now. */
  let queuedSends = 0;
  /** The send whose text the draft did not take, because another one was saved. */
  let conflictedSend: string | null = null;
  let loading = false;
  /** The draft's attachments a media message took at its Send; the draft lets go of them a moment later (#1080). */
  const claimed = new Set<string>();
  /** Texts sent while a media message before them is on its way wait here, so that they are admitted after it. */
  const textLine = createSendQueue();
  /** Settles once the media messages sent so far are no longer on their way. */
  let mediaSettled: Promise<void> = Promise.resolve();
  let mediaOnTheWay = 0;
  let members: readonly MentionCandidate[] | null = null;
  /** Settles when the members are known, or will not be. */
  let settleMembers = () => {};
  const membersSettled = new Promise<void>((resolve) => {
    settleMembers = resolve;
  });

  function set(change: Partial<ComposerState>) {
    state = { ...state, ...change };
    const next = outlineOf(state);
    if (!sameOutline(next, outline)) outline = next;
    for (const listener of [...listeners]) listener();
  }

  const contents = (): Contents => ({ text: canonical({ text: state.text, mentions: [...state.mentions] }, members), replyTo: state.replyTo });
  const stored = ({ draft }: SelectedMessageDraft): Contents => ({
    text: draft?.content ?? "",
    replyTo: draft?.replyToMessageIdHex ?? null,
  });
  const nameOf = (npub: string) => members?.find((member) => member.npub === npub)?.displayName;

  function show({ text, replyTo }: Contents) {
    set({ ...displayed(text, nameOf), replyTo });
  }

  function edited(change: Partial<ComposerState>) {
    set(change);
    dirty = true;
    scheduleSave();
  }

  function scheduleSave() {
    clearTimeout(timer);
    timer = setTimeout(() => void save(), saveDelay);
  }

  /** Takes MDK's draft as the known one, with its attachments but those a media message took (#1080). */
  function adopt(draft: SelectedMessageDraft): SelectedMessageDraft {
    selected = draft;
    const all = draft.draft?.mediaAttachments ?? [];
    const held = new Set(all.map(({ id }) => id));
    // Once the draft let go of them, they are no longer kept out of it.
    for (const id of claimed) if (!held.has(id)) claimed.delete(id);
    const attachments = all.filter(({ id }) => !claimed.has(id));
    const same =
      attachments.length === state.attachments.length && attachments.every((item, index) => item.id === state.attachments[index]?.id);
    if (!same) set({ attachments });
    return draft;
  }

  const read = async () => {
    selected = null;
    return adopt(await unwrap(commands.selectedMessageDraft(scopeId, groupIdHex)));
  };

  /** Makes MDK's draft hold this, in the queue. */
  async function store(next: Contents): Promise<SelectedMessageDraft> {
    const current = selected ?? (await read());
    if (sameContents(stored(current), next)) return current;
    const holdsFiles = (current.draft?.mediaAttachments.length ?? 0) > 0;
    if (isBlank(next) && !holdsFiles) {
      return adopt(current.draft === null ? current : await unwrap(commands.clearMessageDraftIfRevision(scopeId, current.revision)));
    }
    return adopt(await unwrap(commands.saveMessageDraftInputsIfRevision(scopeId, current.revision, next.text, next.replyTo, [])));
  }

  function save(): Promise<void> {
    clearTimeout(timer);
    return queue.enqueue(async () => {
      if (!dirty || state.conflicted || state.draft === "loading" || queuedSends > 0) return;
      const now = contents();
      dirty = false;
      try {
        if (isBlank(now) && holdsFailedSend(selected ?? (await read()))) return;
        await store(now);
      } catch (error) {
        dirty = true;
        if (hasCode(error, "MessageDraftRevisionConflict")) set({ conflicted: true });
      }
    });
  }

  /** A send that was refused left its text in the draft, where it survives the app, until something else is saved. */
  function holdsFailedSend(draft: SelectedMessageDraft): boolean {
    const saved = stored(draft);
    return state.pending.some((send) => send.phase === "failed" && sameContents(send, saved));
  }

  /** Reads the saved draft. What was typed meanwhile stays. */
  function load(): Promise<void> {
    if (loading) return Promise.resolve();
    loading = true;
    return queue.enqueue(async () => {
      try {
        if (dirty && state.draft === "ready") return;
        const before = contents();
        const draft = await readPatiently();
        if (draft?.draft?.content.includes("@npub1")) await membersSettled;
        const saved = draft ? stored(draft) : null;
        if (draft === null || saved === null) {
          if (state.draft === "loading") set({ draft: "failed" });
        } else if (sameContents(contents(), before) && !dirty) {
          set({ draft: "ready" });
          if (!sameContents(saved, before)) show(saved);
          // It is in the composer again.
          const isBack = (send: PendingSend) => send.phase === "failed" && !isBlank(saved) && sameContents(send, saved);
          if (state.pending.some(isBack)) set({ pending: state.pending.filter((send) => !isBack(send)) });
        } else {
          set({ draft: "ready" });
        }
      } finally {
        loading = false;
        if (dirty) scheduleSave();
      }
    });
  }

  /** Null when it failed, which was said. */
  async function readPatiently(): Promise<SelectedMessageDraft | null> {
    for (const delay of [...loadDelays, null]) {
      try {
        return await read();
      } catch (error) {
        if (isScopeClosed(error)) return null;
        if (delay === null || !isUnavailable(error)) {
          if (state.draft === "loading") toasts.error(presentError(t("composer.draft-load-failed"), error));
          return null;
        }
        await wait(delay);
      }
    }
    return null;
  }

  const sendOf = (id: string) => state.pending.find((send) => send.id === id);

  function changeSend(id: string, change: Partial<PendingSend>) {
    set({ pending: state.pending.map((send) => (send.id === id ? { ...send, ...change } : send)) });
  }

  function dropSend(id: string) {
    set({ pending: state.pending.filter((send) => send.id !== id) });
  }

  /** Whether a send that failed may have been admitted all the same. */
  async function mayBeAdmitted(send: PendingSend, error: unknown): Promise<"admitted" | "unknown" | "refused"> {
    // Those come before MDK was asked.
    if (isUnavailable(error) || isScopeClosed(error)) return "refused";
    try {
      const status = await unwrap(commands.localSendStatus(scopeId, groupIdHex, send.clientToken));
      if (status === null) return hasCode(error, "AccountWorkerResponseTimedOut") ? "unknown" : "refused";
      return status.type === "rejected" ? "refused" : "admitted";
    } catch {
      // That nobody knows is no evidence that it failed.
      return "unknown";
    }
  }

  function refused(send: PendingSend, error: unknown, restores: boolean) {
    if (isScopeClosed(error)) {
      changeSend(send.id, { phase: "failed" });
      return;
    }
    if (restores && isSizeRejection(error)) {
      const isFree = state.text === "" && state.replyTo === null;
      if (isFree) {
        dropSend(send.id);
        show(send);
        dirty = true;
      } else {
        changeSend(send.id, { phase: "failed" });
      }
      toasts.error(sizeNotice(t, isFree));
      return;
    }
    changeSend(send.id, { phase: "failed" });
    toasts.error(presentError(t("composer.send-failed"), error));
  }

  /** Text as it is, without a draft. */
  const sendDirectly = ({ text, replyTo, clientToken }: PendingSend) =>
    replyTo === null
      ? commands.sendTextWithClientToken(scopeId, groupIdHex, text, [], clientToken)
      : commands.replyToMessageWithClientToken(scopeId, groupIdHex, replyTo, text, [], clientToken);

  async function admit(send: PendingSend, restores: boolean, call: () => ReturnType<typeof sendDirectly>) {
    try {
      await unwrap(call());
      changeSend(send.id, { phase: "accepted" });
      // A new account's first message is the moment it is asked to allow notifications (#397).
      sharedOrSent();
    } catch (error) {
      const outcome = await mayBeAdmitted(send, error);
      if (outcome === "refused") return refused(send, error, restores);
      changeSend(send.id, { phase: outcome === "admitted" ? "accepted" : "unknown" });
      if (outcome === "unknown") toasts.warning({ title: userFacingError(error) });
    }
  }

  /** Sends what MDK's draft holds then, which clears it in one step. */
  async function submit(send: PendingSend) {
    try {
      let draft: SelectedMessageDraft;
      try {
        draft = await store(send);
      } catch (error) {
        if (!isUnavailable(error)) throw error;
        // Only a send brings the runtime back. What the draft still holds is cleared after it.
        await admit(send, true, () => sendDirectly(send));
        dirty = true;
        return;
      }
      await admit(send, true, () => commands.sendMessageDraftWithClientToken(scopeId, draft.revision, send.clientToken));
      await read().catch(() => undefined);
    } catch (error) {
      if (hasCode(error, "MessageDraftRevisionConflict")) {
        conflictedSend ??= send.id;
        set({ conflicted: true });
      }
      refused(send, error, true);
    } finally {
      queuedSends -= 1;
      if (dirty) scheduleSave();
    }
  }

  /** Waits for a runtime that is starting, but not for long. */
  async function warmedUp() {
    for (let check = 0; check < warmUpChecks; check += 1) {
      if ((await commands.runtimeState()).phase !== "starting") return;
      await wait(warmUpDelay);
    }
  }

  const canStage = () => state.pending.filter(({ phase }) => phase !== "failed").length < maxPending;

  function staged(text: string, shown: string, replyTo: string | null, content?: MessageContent): PendingSend {
    const token = newToken();
    return {
      ...(content && { content }),
      id: token,
      clientToken: token,
      text,
      shown,
      replyTo,
      sentAt: Math.floor(Date.now() / 1000),
      order: nextOrder(),
      phase: "pending",
    };
  }

  void load();

  return {
    state: () => state,
    /** The same object until something but the text changes. */
    outline: () => outline,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },

    /** The screen is shown: the saved draft may be a newer one. */
    opened() {
      if (state.draft === "failed") set({ draft: "loading" });
      if (!dirty && queuedSends === 0 && !state.conflicted) void load();
    },
    /** The runtime runs again: what had to wait is done. */
    runtimeRunning() {
      if (state.draft === "failed") {
        set({ draft: "loading" });
        void load();
      } else if (dirty) void save();
    },
    /** Saves now, as when the reader leaves. */
    flush: () => (dirty ? save() : Promise.resolve()),
    /**
     * Nothing of it lives only here: nobody shows it, the draft is saved, no send is on its way or failed, there is no
     * conflict, and nothing is read, saved or staged. Such a composer can go; the next one reads the draft from MDK.
     */
    idle: () =>
      listeners.size === 0 &&
      !dirty &&
      queuedSends === 0 &&
      state.pending.length === 0 &&
      !state.conflicted &&
      !loading &&
      !queue.busy() &&
      !textLine.busy(),

    /** Who can be mentioned; null when that cannot be known. */
    setMembers(known: readonly MentionCandidate[] | null) {
      members = known ?? members;
      settleMembers();
      // What the text becomes depends on them.
      set({});
    },
    setText(text: string) {
      if (text === state.text) return;
      edited({ text, mentions: reconciled(state.mentions, state.text, text) });
    },
    pickMention(candidate: MentionCandidate) {
      edited(picked({ text: state.text, mentions: [...state.mentions] }, candidate));
    },
    /** The message to answer, or null for none. */
    setReply(messageIdHex: string | null) {
      if (messageIdHex !== state.replyTo) edited({ replyTo: messageIdHex });
    },
    /** By how much the text is too long as it would be sent. */
    overage: () => textOverage(canonical(trimmed({ text: state.text, mentions: [...state.mentions] }), members)),

    /**
     * Sends what is written. The row is there and the composer empty when it returns true; else nothing changed. `canSend`:
     * whether MDK allows it now.
     */
    send(canSend: boolean): boolean {
      if (!canSend || state.draft === "loading" || !canStage()) return false;
      const outgoing = trimmed({ text: state.text, mentions: [...state.mentions] });
      const text = canonical(outgoing, members);
      if (!admitsText(text)) {
        toasts.error(sizeNotice(t, true));
        return false;
      }
      if (text === "") return false;
      const send = staged(text, outgoing.text, state.replyTo);
      clearTimeout(timer);
      if (mediaOnTheWay > 0 || textLine.busy()) {
        // After the media messages before it (OutgoingSendQueue): it goes as it is, and the draft is emptied by a save.
        set({ text: "", mentions: [], replyTo: null, pending: [...state.pending, send] });
        const before = mediaSettled;
        void textLine.enqueue(async () => {
          await before;
          await admit(send, true, () => sendDirectly(send));
        });
        dirty = true;
        scheduleSave();
        return true;
      }
      dirty = false;
      queuedSends += 1;
      set({ text: "", mentions: [], replyTo: null, pending: [...state.pending, send] });
      void queue.enqueue(() => submit(send));
      return true;
    },

    /**
     * Takes what is written and the attachments `ids` for a media message at its Send (#1080): the composer is empty at once.
     * The text is canonical, with the keys of who is mentioned.
     */
    takeForMedia(ids: readonly string[]): { text: string; shown: string; replyTo: string | null } {
      const outgoing = trimmed({ text: state.text, mentions: [...state.mentions] });
      const taken = { text: canonical(outgoing, members), shown: outgoing.text, replyTo: state.replyTo };
      for (const id of ids) claimed.add(id);
      clearTimeout(timer);
      dirty = false;
      set({ text: "", mentions: [], replyTo: null, attachments: state.attachments.filter(({ id }) => !claimed.has(id)) });
      return taken;
    },
    /** The texts sent after it wait until `settled`: the media message is then sent, or failed. */
    mediaOnItsWay(settled: Promise<void>) {
      mediaOnTheWay += 1;
      const done = settled.finally(() => {
        mediaOnTheWay -= 1;
      });
      mediaSettled = Promise.all([mediaSettled, done]).then(() => undefined);
    },
    /** The back end did not take the media message: what was taken is in the composer again, if nothing was written since. */
    giveBack(taken: { text: string; replyTo: string | null }, ids: readonly string[]) {
      for (const id of ids) claimed.delete(id);
      if (state.text === "" && state.replyTo === null && !isBlank(taken)) {
        show(taken);
        dirty = true;
        scheduleSave();
      }
      void queue.enqueue(() => read().then(
        () => undefined,
        () => undefined,
      ));
    },
    /** What is in the composer is saved again: the draft it was saved to went with a media message. */
    resave() {
      if (isBlank(contents())) return;
      dirty = true;
      scheduleSave();
    },

    /**
     * Sends a text another feature made, as an answer to the message being answered, as White Noise's
     * `sendPreparedComposerText` does for a shared location. What is typed stays in the composer. False when nothing was sent.
     */
    sendText(text: string, canSend: boolean, content?: MessageContent): boolean {
      if (!canSend || state.draft === "loading" || !canStage() || text === "" || !admitsText(text)) return false;
      const send = staged(text, text, state.replyTo, content);
      if (state.replyTo !== null) edited({ replyTo: null });
      set({ pending: [...state.pending, send] });
      void queue.enqueue(() => admit(send, false, () => sendDirectly(send)));
      return true;
    },

    /** Tries a refused send again, with a new token in the same row. */
    async retry(id: string, canSend: () => boolean): Promise<void> {
      if (sendOf(id)?.phase !== "failed") return;
      if (!navigator.onLine) {
        toasts.warning({ title: t("composer.retry-offline") });
        return;
      }
      await warmedUp();
      // It may have been tried or discarded meanwhile.
      const failed = sendOf(id);
      if (failed?.phase !== "failed") return;
      if (!canSend()) {
        toasts.error({ title: t("composer.send-failed") });
        return;
      }
      const again = { ...failed, clientToken: newToken(), phase: "pending" as const };
      changeSend(id, again);
      await queue.enqueue(() => admit(again, false, () => sendDirectly(again)));
      // The draft may hold it still.
      dirty = true;
      scheduleSave();
    },
    /** Removes a refused send, which nobody has. */
    discard(id: string) {
      if (sendOf(id)?.phase !== "failed") return;
      dropSend(id);
      dirty = true;
      scheduleSave();
    },

    /** MDK's rows: a send that is among them needs none of its own any more. */
    observe(messages: readonly ConversationMessage[]) {
      const pending = unclaimed(state.pending, messages);
      const deliveries = undelivered(state.deliveries, messages);
      if (pending !== state.pending || deliveries !== state.deliveries) set({ pending, deliveries });
    },
    /** How a message of MDK's shows, whatever its row says; null when the row is right. */
    setDelivery(messageIdHex: string, status: "sending" | "sent" | null) {
      const deliveries = new Map(state.deliveries);
      if (status === null) deliveries.delete(messageIdHex);
      else deliveries.set(messageIdHex, status);
      set({ deliveries });
    },

    /**
     * Changes the draft's attachments (#236), in the queue: what is typed is saved first, so `work` gets the draft as the composer
     * has it. `work` answers the draft it made, or null when it does not know it (it is read again then).
     */
    changeDraft<T>(work: (current: SelectedMessageDraft) => Promise<{ draft: SelectedMessageDraft | null; value: T }>): Promise<T> {
      clearTimeout(timer);
      return queue.enqueue(async () => {
        try {
          if (dirty && !state.conflicted && state.draft !== "loading") {
            dirty = false;
            await store(contents());
          }
          const { draft, value } = await work(selected ?? (await read()));
          if (draft === null) await read();
          else adopt(draft);
          return value;
        } catch (error) {
          if (hasCode(error, "MessageDraftRevisionConflict")) await read().catch(() => undefined);
          throw error;
        } finally {
          if (dirty) scheduleSave();
        }
      });
    },
    /** The draft went out with its attachments and its text: the composer is empty, as MDK's draft is now. */
    sentWithDraft() {
      clearTimeout(timer);
      dirty = false;
      set({ text: "", mentions: [], replyTo: null });
      void queue.enqueue(() => read().then(
        () => undefined,
        () => undefined,
      ));
    },
    /** The draft's revision as known, for reading its attachments. */
    revision: () => selected?.revision ?? null,

    /** Ends a conflict: the composer's text is saved over the other one, or the other one is shown. */
    async resolveConflict(keepsOwn: boolean): Promise<void> {
      try {
        await queue.enqueue(async () => {
          const fresh = await read();
          const send = conflictedSend === null ? undefined : sendOf(conflictedSend);
          if (keepsOwn && send?.phase === "failed" && isBlank(contents())) {
            // What was sent is the own draft.
            await store(send);
          } else if (keepsOwn) {
            dirty = true;
            scheduleSave();
          } else {
            clearTimeout(timer);
            dirty = false;
            show(stored(fresh));
          }
          conflictedSend = null;
          set({ conflicted: false });
        });
      } catch (error) {
        toasts.error(presentError(t("composer.conflict-title"), error));
      }
    },
  };
}

export type ComposerModel = ReturnType<typeof createComposer>;

const composers = new WeakMap<Backend, { scopeId: string; byGroup: Map<string, ComposerModel> }>();

/** The conversation's composer in this scope; the same one each time, so that nothing on its way is lost. */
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

/**
 * Forgets `composer` when its screen is gone and it is idle, so that a scope does not keep one for every chat it opened. One
 * with a send on its way or unsaved text stays: that is what `composerOf` keeps them for.
 */
export function releaseComposer({ backend, scopeId, groupIdHex }: ComposerOptions, composer: ComposerModel): boolean {
  const known = composers.get(backend);
  if (known?.scopeId !== scopeId || known.byGroup.get(groupIdHex) !== composer || !composer.idle()) return false;
  known.byGroup.delete(groupIdHex);
  return true;
}
