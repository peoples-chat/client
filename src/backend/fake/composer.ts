// SPDX-License-Identifier: AGPL-3.0-only
// The composers of core/crates/domain/src/conversation/composer/keeper.rs, with the files of attach.rs, over the fake's own
// commands for drafts, the roster and the outbox, so that what a test makes them refuse is refused here too; and those of
// text.rs, of an answer in a thread and of an edit.
import type {
  AttachmentCandidate,
  AttachmentRejection,
  AttachmentSource,
  ChannelId,
  CommandError,
  ComposerEdit,
  ComposerState,
  DraftAttachmentStaging,
  MediaAttachmentKind,
  MediaQuality,
  OpenError,
  OpenResult,
  SelectedMessageDraft,
  SelectedMessageDraftAttachment,
  StagingTile,
  TextComposerPurpose,
  VoiceOutcome,
  VoiceRecording,
  TextComposerState,
} from "../backend";
import { personName } from "../../features/chats/text";
import type { MentionCandidate } from "../../features/conversation/composer/mentions";
import { maxMessageLength, textOverage } from "../../features/conversation/composer/sizeLimit";
import { kindOf } from "../../features/media/rules";
import { admit } from "./admission";
import { FAKE_UPLOAD_LIMITS } from "./areas/media_write";
import { viewed } from "./content";
import { type FakeContext, ok } from "./context";
import { canonical, displayed, type MentionText, picked, reconciled, trimmed } from "./mentions";
import { refused, runtimeError } from "./scoped";

/** As `short_key` in mdk.rs. */
const shortKey = (npub: string) => (npub.length > 20 ? `${npub.slice(0, 12)}…${npub.slice(-6)}` : npub);

/** As `SAVE_DELAY` and `LOAD_DELAYS` in keeper.rs. */
export const saveDelay = 250;
export const loadDelays = [250, 500, 1000, 2000];
/** As `PROGRESS_EVERY` in attach.rs. */
const progressEvery = 250;

/** A tile as attach.rs keeps it. */
interface Tile {
  shown: StagingTile;
  /** What it may take of the message's bound. */
  cost: number;
  /** Taken out before its file came: it is not added. */
  withdrawn: boolean;
  mediaType: string;
}

const isAudio = ({ mediaType, fileName }: SelectedMessageDraftAttachment) => kindOf(mediaType, fileName) === "audio";

interface Contents {
  text: string;
  replyTo: string | null;
}

const blank = ({ text, replyTo }: Contents) => text.trim() === "" && replyTo === null;
const same = (a: Contents, b: Contents) => a.text === b.text && a.replyTo === b.replyTo;
const storedOf = ({ draft }: SelectedMessageDraft): Contents => ({ text: draft?.content ?? "", replyTo: draft?.replyToMessageIdHex ?? null });
const codeOf = (error: unknown) => (typeof error === "object" && error !== null && "code" in error ? String(error.code) : "");
const newName = () => [...crypto.getRandomValues(new Uint8Array(16))].map((byte) => byte.toString(16).padStart(2, "0")).join("");

/** An answer of a fake command, or what it refused with. */
async function answer<T>(result: Promise<{ status: "ok"; data: T } | { status: "error"; error: unknown }>): Promise<T> {
  const done = await result;
  if (done.status === "error") throw done.error;
  return done.data;
}

export function createFakeComposer(context: FakeContext, scopeId: string, groupIdHex: string, owner: string) {
  const commands = () => context.commands();
  let shown: MentionText = { text: "", mentions: [] };
  let replyTo: string | null = null;
  let draft: ComposerState["draft"] = "loading";
  let loadError: OpenError | null = null;
  let conflicted = false;
  let attachments: ComposerState["attachments"] = [];
  let textRevision = 0;
  let sequence = 0;
  let selected: SelectedMessageDraft | null = null;
  let dirty = false;
  let loading = false;
  const claimed = new Set<string>();
  let members: MentionCandidate[] | null = null;
  let saves = 0;
  /** One read or save at a time. */
  let queue: Promise<unknown> = Promise.resolve();
  const leases = new Map<string, () => void>();
  let leaseCount = 0;
  const listeners = new Set<() => void>();
  let staging: Tile[] = [];
  /** What the composer had when a hold on the microphone began, as voice.rs keeps it. */
  let hold: string | null = null;
  let rejections: AttachmentRejection[] = [];
  let settleMembers = () => {};
  const membersSettled = new Promise<void>((resolve) => (settleMembers = resolve));

  const contents = (): Contents => ({ text: canonical(shown, members), replyTo });
  const state = (): ComposerState => ({
    text: shown.text,
    textRevision,
    sequence: String(sequence),
    replyToMessageIdHex: replyTo,
    draft,
    loadError,
    conflicted,
    attachments,
    revision: selected?.revision ?? null,
    overage: textOverage(canonical(trimmed(shown), members)),
    members: members && members.map(({ accountIdHex, npub, displayName }) => ({ accountIdHex, npub, displayName })),
    staging: staging.map(({ shown }) => ({ ...shown })),
    rejections,
    room: Math.max(1, FAKE_UPLOAD_LIMITS.maxAttachmentCount - attachments.length - staging.length),
  });
  const publish = () => {
    for (const listener of [...listeners]) listener();
  };
  function show(next: Contents) {
    shown = displayed(next.text, (npub) => members?.find((member) => member.npub === npub)?.displayName);
    replyTo = next.replyTo;
    textRevision += 1;
  }
  function adopt(next: SelectedMessageDraft) {
    selected = next;
    const all = next.draft?.mediaAttachments ?? [];
    for (const id of claimed) if (!all.some((attachment) => attachment.id === id)) claimed.delete(id);
    attachments = all.filter(({ id }) => !claimed.has(id));
    publish();
  }
  function scheduleSave() {
    saves += 1;
    const wanted = saves;
    setTimeout(() => {
      if (saves === wanted) void save();
    }, saveDelay);
  }
  function edited() {
    dirty = true;
    publish();
    scheduleSave();
  }
  /** Runs `work` after what is queued, and holds the queue until it ends. */
  function queued<T>(work: () => Promise<T>): Promise<T> {
    const done = queue.then(work, work);
    queue = done.catch(() => undefined);
    return done;
  }
  async function read() {
    selected = null;
    const next = await answer(commands().selectedMessageDraft(scopeId, groupIdHex));
    adopt(next);
    return next;
  }
  async function store(next: Contents) {
    const current = selected ?? (await read());
    if (same(storedOf(current), next)) return current;
    const holdsFiles = (current.draft?.mediaAttachments.length ?? 0) > 0;
    if (blank(next) && !holdsFiles) {
      if (current.draft === null) return current;
      const cleared = await answer(commands().clearMessageDraftIfRevision(scopeId, current.revision));
      adopt(cleared);
      return cleared;
    }
    const saved = await answer(commands().saveMessageDraftInputsIfRevision(scopeId, current.revision, next.text, next.replyTo, []));
    adopt(saved);
    return saved;
  }
  const save = () =>
    queued(async () => {
      if (!dirty || conflicted || draft === "loading") return;
      const now = contents();
      dirty = false;
      try {
        await store(now);
      } catch (error) {
        dirty = true;
        if (codeOf(error) === "MessageDraftRevisionConflict") conflicted = true;
        publish();
      }
    });
  async function readPatiently(): Promise<SelectedMessageDraft | null> {
    for (const delay of [...loadDelays, null]) {
      try {
        return await read();
      } catch (error) {
        if (codeOf(error) === "scopeClosed") return null;
        if (delay === null || codeOf(error) !== "runtimeUnavailable") {
          if (draft === "loading") loadError = error as OpenError;
          return null;
        }
        await new Promise((resolve) => setTimeout(resolve, delay));
      }
    }
    return null;
  }
  function load() {
    if (loading) return;
    loading = true;
    void queued(async () => {
      if (!(dirty && draft === "ready")) {
        const before = contents();
        const next = await readPatiently();
        if (next?.draft?.content.includes("@npub1")) await membersSettled;
        if (next === null) {
          if (draft === "loading") draft = "failed";
        } else {
          const untouched = same(contents(), before) && !dirty;
          draft = "ready";
          loadError = null;
          if (untouched && !same(storedOf(next), before)) show(storedOf(next));
        }
        publish();
      }
      loading = false;
      if (dirty) scheduleSave();
    });
  }
  function refreshMembers() {
    void answer(commands().groupRoster(scopeId, groupIdHex)).then(
      (roster) => {
        const names = context.kept.names.get(owner.toLowerCase());
        members = roster.members
          .filter(({ isSelf }) => !isSelf)
          .map(({ memberIdHex, npub, displayName }) => ({
            accountIdHex: memberIdHex,
            npub,
            displayName: personName(names?.get(memberIdHex)) ?? personName(displayName) ?? shortKey(npub),
          }));
        settleMembers();
        publish();
      },
      () => settleMembers(),
    );
  }
  function giveBack(taken: Contents, ids: readonly string[]) {
    for (const id of ids) claimed.delete(id);
    if (selected) adopt(selected);
    if (shown.text === "" && replyTo === null && !blank(taken)) {
      show(taken);
      edited();
    } else publish();
  }
  const tooLong = (): CommandError => ({ code: "MessageTooLong", maximum: maxMessageLength });

  async function beginChange(): Promise<{ lease: string; draft: SelectedMessageDraft }> {
    saves += 1;
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    let begun: (value: SelectedMessageDraft) => void = () => {};
    let refused: (error: unknown) => void = () => {};
    const current = new Promise<SelectedMessageDraft>((resolve, reject) => {
      begun = resolve;
      refused = reject;
    });
    void queued(async () => {
      try {
        if (dirty && !conflicted && draft !== "loading") {
          dirty = false;
          try {
            begun(await store(contents()));
          } catch (error) {
            dirty = true;
            if (codeOf(error) === "MessageDraftRevisionConflict") conflicted = true;
            publish();
            throw error;
          }
        } else begun(selected ?? (await read()));
      } catch (error) {
        refused(error);
        if (dirty) scheduleSave();
        return;
      }
      await held;
    });
    const draftNow = await current;
    leaseCount += 1;
    const lease = String(leaseCount);
    leases.set(lease, release);
    return { lease, draft: draftNow };
  }
  async function endChange(lease: string) {
    const release = leases.get(lease);
    if (!release) return;
    leases.delete(lease);
    await read().catch(() => undefined);
    release();
    if (dirty) scheduleSave();
  }

  /** A refusal of a file, as `Inner::rejection`. */
  const rejection = (name: string | null, kind: MediaAttachmentKind, reason: AttachmentRejection["reason"]): AttachmentRejection => ({
    id: newName(),
    name,
    kind,
    reason,
  });

  function reserve(kinds: readonly MediaAttachmentKind[]): string[] {
    const ids = kinds.map(() => newName());
    ids.forEach((id, index) => {
      const kind = kinds[index] as MediaAttachmentKind;
      staging.push({ shown: { id, name: null, kind, progress: null, copying: true }, cost: 0, withdrawn: false, mediaType: "" });
    });
    publish();
    return ids;
  }

  function add(candidates: readonly AttachmentCandidate[], inline: boolean, replacing: readonly string[]): (string | null)[] {
    const reserved = (id: string) => staging.some(({ shown }) => shown.copying && shown.id === id);
    const wanted = candidates.map((_, index) => {
      const tile = replacing[index];
      return tile === undefined || reserved(tile);
    });
    staging = staging.filter(({ shown }) => !(shown.copying && replacing.includes(shown.id)));
    const answers: (string | null)[] = candidates.map(() => null);
    const places = wanted.flatMap((taken, index) => (taken ? [index] : []));
    if (places.length === 0) {
      publish();
      return answers;
    }
    const taken = places.map((index) => candidates[index] as AttachmentCandidate);
    const kindOfCandidate = ({ name, mediaType }: AttachmentCandidate) => (name ? kindOf(mediaType, name) : "image");
    // New sound is measured beside what stays: not the sound it replaces.
    const addingAudio = taken.some((candidate) => candidate.name && kindOfCandidate(candidate) === "audio");
    const adding = staging.filter(({ shown }) => !addingAudio || shown.kind !== "audio").map(({ cost }) => cost);
    const existing = attachments.filter((attachment) => !addingAudio || !isAudio(attachment)).map(({ plaintextSize }) => plaintextSize);
    const admitted = admit(taken, FAKE_UPLOAD_LIMITS, existing, adding, inline);
    const refused: AttachmentRejection[] = [];
    let sound = false;
    places.forEach((place, index) => {
      const candidate = taken[index] as AttachmentCandidate;
      const answer = admitted[index];
      const kind = kindOfCandidate(candidate);
      const name = candidate.name ?? null;
      if (!answer || "reason" in answer) {
        if (answer) refused.push(rejection(name, kind, answer.reason));
        return;
      }
      const id = newName();
      sound ||= kind === "audio";
      staging.push({ shown: { id, name, kind, progress: null, copying: false }, cost: answer.cost, withdrawn: false, mediaType: candidate.mediaType });
      answers[place] = id;
    });
    rejections = refused;
    if (sound && shown.text !== "") {
      // Sound goes alone: the text goes, as for a voice note.
      shown = { text: "", mentions: [] };
      textRevision += 1;
      edited();
    } else publish();
    return answers;
  }

  /** Before sound goes into the draft: the earlier sound and the text leave it. */
  async function clearedForAudio(current: SelectedMessageDraft): Promise<SelectedMessageDraft> {
    const now = current.draft;
    if (!now) return current;
    const sounds = now.mediaAttachments.filter(isAudio).map(({ id }) => id);
    if (sounds.length === 0 && now.content === "") return current;
    const removed = sounds.map((id) => ({ type: "removed" as const, id }));
    const cleared = await answer(commands().saveMessageDraftInputsIfRevision(scopeId, current.revision, "", now.replyToMessageIdHex, removed));
    adopt(cleared);
    return cleared;
  }

  const tileOf = (id: string) => staging.find(({ shown }) => shown.id === id);

  /** Asks how far the copy of tile `id` is until the tile is gone. */
  function followProgress(id: string) {
    let last: number | null = null;
    const timer = setInterval(() => {
      if (!tileOf(id)) return clearInterval(timer);
      void commands()
        .draftTransferProgress(scopeId, id)
        .then((answered) => {
          const fraction = answered.status === "ok" ? (answered.data?.fraction ?? null) : null;
          const tile = tileOf(id);
          if (fraction === null || fraction === last || !tile) return;
          last = fraction;
          tile.shown.progress = fraction;
          publish();
        });
    }, progressEvery);
  }

  /** The tile goes as its file comes into the draft, or with what refused it. */
  function settle(tile: Tile, outcome: DraftAttachmentStaging | { type: "failed"; error: OpenError }) {
    staging = staging.filter(({ shown }) => shown.id !== tile.shown.id);
    if (outcome.type === "staged") return adopt(outcome.draft);
    if (outcome.type === "refused") rejections = [...rejections, rejection(tile.shown.name, tile.shown.kind, { type: "refused", refusal: outcome.refusal })];
    if (outcome.type === "failed") rejections = [...rejections, rejection(tile.shown.name, tile.shown.kind, { type: "failed", error: outcome.error })];
    publish();
  }

  async function stage(id: string, source: AttachmentSource, quality: MediaQuality): Promise<void> {
    const tile = staging.find(({ shown }) => shown.id === id && !shown.copying);
    if (!tile) return;
    let change: { lease: string; draft: SelectedMessageDraft };
    try {
      change = await beginChange();
    } catch (error) {
      return settle(tile, { type: "failed", error: error as OpenError });
    }
    let outcome: DraftAttachmentStaging | { type: "failed"; error: OpenError };
    try {
      if (tileOf(id)?.withdrawn !== false) outcome = { type: "cancelled" };
      else {
        const draftNow = tile.shown.kind === "audio" ? await clearedForAudio(change.draft) : change.draft;
        const request = {
          attachmentId: newName(),
          source,
          fileName: tile.shown.name,
          mediaType: tile.mediaType || null,
          quality,
          voice: false,
          durationSeconds: null,
          waveformSamples: [],
        };
        followProgress(id);
        outcome = await answer(commands().stageDraftAttachment(scopeId, draftNow.revision, request, id));
      }
    } catch (error) {
      outcome = { type: "failed", error: error as OpenError };
    }
    settle(tile, outcome);
    await endChange(change.lease);
  }

  const snapshot = () => JSON.stringify([shown.text, attachments.map(({ id }) => id), replyTo]);

  /** As `voice_file_name`. */
  function voiceFileName(mediaType: string): string {
    const subtype = mediaType.split(";")[0]?.split("/")[1]?.trim() ?? "";
    const extension = ["", "mp4", "x-m4a", "aac"].includes(subtype) ? "m4a" : subtype;
    return `voice-${Math.floor(Date.now() / 1000)}.${extension}`;
  }

  /** As `add_voice`. */
  async function addVoice(recording: VoiceRecording, sendsWhenReady: boolean, editing: boolean, quality: MediaQuality): Promise<VoiceOutcome> {
    const atHoldStart = hold;
    hold = null;
    const most = FAKE_UPLOAD_LIMITS.maxAttachmentCount;
    if (attachments.filter((attachment) => !isAudio(attachment)).length >= most) return { type: "limitReached", maxCount: most };
    const sends = sendsWhenReady && !editing && atHoldStart === snapshot();
    if (shown.text === "") publish();
    else {
      // A voice note goes alone: the text goes.
      shown = { text: "", mentions: [] };
      textRevision += 1;
      edited();
    }
    const { lease, draft: current } = await beginChange();
    const attachmentId = crypto.randomUUID();
    try {
      const draftNow = await clearedForAudio(current);
      const request = {
        attachmentId,
        source: recording.source,
        fileName: voiceFileName(recording.mediaType),
        mediaType: recording.mediaType,
        quality,
        voice: true,
        durationSeconds: recording.durationSeconds,
        waveformSamples: recording.waveformSamples,
      };
      const staged = await answer(commands().stageDraftAttachment(scopeId, draftNow.revision, request, newName()));
      if (staged.type === "staged") {
        adopt(staged.draft);
        return { type: "added", attachmentId, sends };
      }
      return staged;
    } finally {
      await endChange(lease);
    }
  }

  async function removeAttachment(id: string): Promise<void> {
    const tile = tileOf(id);
    if (tile?.shown.copying) {
      staging = staging.filter(({ shown }) => shown.id !== id);
      return publish();
    }
    if (tile) {
      tile.withdrawn = true;
      await commands().cancelDraftTransfer(scopeId, id);
      return;
    }
    const { lease, draft: current } = await beginChange();
    try {
      const now = current.draft;
      if (now) {
        const removed = [{ type: "removed" as const, id }];
        await answer(commands().saveMessageDraftInputsIfRevision(scopeId, current.revision, now.content, now.replyToMessageIdHex, removed));
      }
    } finally {
      await endChange(lease);
    }
  }

  refreshMembers();
  load();

  return {
    state,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    opened() {
      const failed = draft === "failed";
      if (failed) {
        draft = "loading";
        loadError = null;
        publish();
      }
      refreshMembers();
      if (failed || (!dirty && !conflicted)) load();
    },
    runtimeRunning() {
      if (draft === "failed") {
        draft = "loading";
        loadError = null;
        publish();
        load();
      } else if (dirty) void save();
    },
    flush: () => (dirty ? save() : Promise.resolve()),
    edit(next: number, change: { type: "text"; text: string } | { type: "mention"; accountIdHex: string } | { type: "reply"; messageIdHex: string | null }) {
      if (next <= sequence) return;
      sequence = next;
      if (change.type === "text") {
        if (change.text === shown.text) return publish();
        shown = { text: change.text, mentions: reconciled(shown.mentions, shown.text, change.text) };
      } else if (change.type === "mention") {
        const member = members?.find(({ accountIdHex }) => accountIdHex === change.accountIdHex);
        if (!member) return publish();
        shown = picked({ text: shown.text, mentions: [...shown.mentions] }, member);
        textRevision += 1;
      } else {
        const reply = change.messageIdHex?.toLowerCase() ?? null;
        if (reply === replyTo) return publish();
        replyTo = reply;
      }
      edited();
    },
    async send(next: number): Promise<boolean> {
      sequence = Math.max(sequence, next);
      const text = canonical(trimmed(shown), members);
      const ids = attachments.map(({ id }) => id);
      if (draft === "loading" || textOverage(text) !== null || (text === "" && ids.length === 0)) {
        publish();
        if (draft !== "loading" && textOverage(text) !== null) throw tooLong();
        return false;
      }
      const taken = { text, replyTo };
      shown = { text: "", mentions: [] };
      replyTo = null;
      textRevision += 1;
      if (ids.length === 0) {
        edited();
        try {
          await answer(commands().sendOutgoingText(scopeId, groupIdHex, taken.text, taken.replyTo, newName(), newName()));
          return true;
        } catch (error) {
          giveBack(taken, []);
          throw error;
        }
      }
      saves += 1;
      dirty = false;
      for (const id of ids) claimed.add(id);
      attachments = attachments.filter(({ id }) => !claimed.has(id));
      rejections = [];
      publish();
      try {
        await queued(async () => {
          try {
            const current = selected ?? (await read());
            const saved = await answer(commands().saveMessageDraftInputsIfRevision(scopeId, current.revision, taken.text, taken.replyTo, []));
            await answer(commands().sendDraftMedia(scopeId, saved.revision, ids, newName(), newName()));
          } finally {
            await read().catch(() => undefined);
          }
        });
        if (!blank(contents())) edited();
        return true;
      } catch (error) {
        giveBack(taken, ids);
        throw error;
      }
    },
    async sendPrepared(next: number, text: string): Promise<boolean> {
      sequence = Math.max(sequence, next);
      if (draft === "loading" || text.trim() === "" || textOverage(text) !== null) {
        publish();
        if (textOverage(text) !== null) throw tooLong();
        return false;
      }
      const reply = replyTo;
      if (reply !== null) {
        replyTo = null;
        edited();
      } else publish();
      await answer(commands().sendOutgoingText(scopeId, groupIdHex, text, reply, newName(), newName()));
      return true;
    },
    resolveConflict: (keepsOwn: boolean) =>
      queued(async () => {
        const fresh = await read();
        if (keepsOwn) {
          dirty = true;
          scheduleSave();
        } else {
          saves += 1;
          dirty = false;
          show(storedOf(fresh));
        }
        conflicted = false;
        publish();
      }),
    beginChange,
    endChange,
    reserve,
    add,
    stage,
    removeAttachment,
    addVoice,
    holdBegan() {
      hold = snapshot();
    },
    dismiss(id: string) {
      rejections = rejections.filter((rejection) => rejection.id !== id);
      publish();
    },
  };
}

export type FakeComposer = ReturnType<typeof createFakeComposer>;

/** A text composer of core/crates/domain/src/conversation/composer/text.rs, with the members of the chat's composer. */
function createFakeTextComposer(
  context: FakeContext,
  scopeId: string,
  groupIdHex: string,
  owner: string,
  purpose: TextComposerPurpose,
  chat: FakeComposer,
) {
  const commands = () => context.commands();
  const editing = purpose.type === "edit";
  let shown: MentionText = { text: "", mentions: [] };
  let textRevision = 0;
  let sequence = 0;
  let replyTo: string | null = null;
  /** An edit's text as it is stored, once it is read. */
  let original: string | null = null;
  let missing = false;
  let sending = false;
  const listeners = new Set<() => void>();
  const members = () => chat.state().members;
  const nameOf = (npub: string) => members()?.find((member) => member.npub === npub)?.displayName;
  const outgoing = () => canonical(trimmed(shown), members());
  const publish = () => {
    for (const listener of [...listeners]) listener();
  };
  function show(stored: string) {
    shown = displayed(stored, nameOf);
    textRevision += 1;
  }
  const state = (): TextComposerState => {
    const sent = outgoing();
    const changes = !editing || (original !== null && original !== sent);
    return {
      text: shown.text,
      textRevision,
      sequence: String(sequence),
      original: original === null ? null : displayed(original, nameOf).text,
      missing,
      canSend: sent !== "" && changes && !missing,
      overage: textOverage(sent),
      sending,
    };
  };

  /** As `MdkText::editable`: the row of an edit while it can be edited. */
  function editable() {
    if (purpose.type !== "edit") return undefined;
    const row = context.conversations.of(owner, groupIdHex)?.messages.find(({ timeline }) => timeline.messageIdHex === purpose.messageIdHex);
    const said = row && viewed(row.timeline, owner);
    return said?.actions.edit ? said : undefined;
  }

  if (editing) {
    const row = editable();
    if (row) {
      original = row.plaintext;
      show(row.plaintext);
    } else missing = true;
  }
  let known = JSON.stringify(members());
  const stopMembers = chat.subscribe(() => {
    const now = JSON.stringify(members());
    if (now === known) return;
    known = now;
    if (original !== null && sequence === 0) show(original);
    publish();
  });

  async function deliver(text: string): Promise<void> {
    if (purpose.type === "thread") {
      if (replyTo === null) throw { code: "Runtime", details: "thread parent is unavailable" };
      await answer(commands().sendThreadMessage(scopeId, groupIdHex, replyTo, text, []));
      return;
    }
    const row = editable();
    if (!row) throw { code: "InvalidEditTarget" };
    // A message that may not be published yet: MDK publishes the edit after it.
    if (row.clientToken !== null && row.delivery === "sending") {
      await answer(commands().editLocalMessageWithClientToken(scopeId, groupIdHex, row.clientToken, text, [], newName()));
    } else await answer(commands().editMessage(scopeId, groupIdHex, purpose.messageIdHex, text));
  }

  return {
    state,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    close: stopMembers,
    edit(next: number, change: ComposerEdit) {
      if (next <= sequence || (editing && sending)) return;
      sequence = next;
      if (change.type === "text") {
        if (change.text !== shown.text) shown = { text: change.text, mentions: reconciled(shown.mentions, shown.text, change.text) };
      } else if (change.type === "mention") {
        const member = members()?.find(({ accountIdHex }) => accountIdHex === change.accountIdHex);
        if (member) {
          shown = picked(shown, member);
          textRevision += 1;
        }
      } else if (purpose.type === "thread") replyTo = change.messageIdHex ?? null;
      publish();
    },
    async send(next: number): Promise<boolean> {
      // The page shows what is here from its Send on, also when nothing is sent.
      sequence = Math.max(sequence, next);
      if (sending || !state().canSend || (purpose.type === "thread" && replyTo === null)) {
        publish();
        return false;
      }
      const sent = outgoing();
      if (textOverage(sent) !== null) {
        publish();
        throw { code: "MessageTooLong", maximum: maxMessageLength };
      }
      sending = true;
      const typed = shown;
      if (!editing) {
        shown = { text: "", mentions: [] };
        textRevision += 1;
      }
      publish();
      try {
        await deliver(sent);
        if (editing) original = sent;
        return true;
      } catch (error) {
        if (!editing && sequence === next && shown.text === "") {
          shown = typed;
          textRevision += 1;
        }
        throw error;
      } finally {
        sending = false;
        publish();
      }
    },
  };
}

type FakeTextComposer = ReturnType<typeof createFakeTextComposer>;

/** The composers of the open scope, by chat, as `AccountScope::composers`: another scope has its own. */
const composersByContext = new WeakMap<FakeContext, { scopeId: string; byChat: Map<string, FakeComposer> }>();

/** The commands of core/crates/domain/src/api/messages.rs that are a composer's. */
export function composerCommands(context: FakeContext) {
  const { subscriptions, runtime } = context;
  // As `follow_runtime`: what waited for the runtime is done when it runs again.
  runtime.onRunning(() => {
    for (const composer of composersByContext.get(context)?.byChat.values() ?? []) composer.runtimeRunning();
  });

  /** The text composers that are open, by their subscription. */
  const textComposers = new Map<string, FakeTextComposer>();
  const openText = (subId: string) =>
    subscriptions.openSubscriptions().some((open) => open.subId === subId) ? textComposers.get(subId) : undefined;

  /** The chat's composer, made when there is none; `work` gets it, or the refusal is answered. */
  async function withComposer<Data>(
    scopeId: string,
    groupIdHex: string,
    work: (composer: FakeComposer, made: boolean) => Promise<Data> | Data,
  ): Promise<{ status: "ok"; data: Data } | { status: "error"; error: OpenError }> {
    const owner = subscriptions.accountOf(scopeId);
    if (owner === undefined) return refused({ code: "scopeClosed" });
    const group = groupIdHex.trim().toLowerCase();
    if (!/^([0-9a-f]{2}){1,1024}$/.test(group)) return refused({ code: "InvalidHex", details: "invalid hex" });
    let known = composersByContext.get(context);
    if (known?.scopeId !== scopeId) {
      known = { scopeId, byChat: new Map() };
      composersByContext.set(context, known);
    }
    let composer = known.byChat.get(group);
    const made = composer === undefined;
    if (!composer) {
      composer = createFakeComposer(context, scopeId, group, owner);
      known.byChat.set(group, composer);
    }
    try {
      return ok(await work(composer, made));
    } catch (error) {
      return refused(error as OpenError);
    }
  }

  return {
    async openComposer(scopeId: string, groupIdHex: string, channel: ChannelId) {
      let opened: OpenResult<ComposerState> = refused({ code: "scopeClosed" });
      const result = await withComposer(scopeId, groupIdHex, (composer, made) => {
        if (!made) composer.opened();
        // As `ComposerChanges::IN_FLIGHT`: one at a time, the latest state.
        opened = subscriptions.openSubscription(scopeId, channel, composer.state(), 1);
        if (opened.status === "ok") {
          const { subId } = opened.data;
          const stop = composer.subscribe(() => {
            if (subscriptions.openSubscriptions().some((open) => open.subId === subId)) {
              subscriptions.sendUpdate(subId, { latest: composer.state });
            } else stop();
          });
        }
      });
      return result.status === "error" ? result : opened;
    },
    async openTextComposer(scopeId: string, groupIdHex: string, purpose: TextComposerPurpose, channel: ChannelId) {
      let opened: OpenResult<TextComposerState> = refused({ code: "scopeClosed" });
      const result = await withComposer(scopeId, groupIdHex, (chat, made) => {
        if (made) chat.opened();
        const owner = subscriptions.accountOf(scopeId) ?? "";
        const composer = createFakeTextComposer(context, scopeId, groupIdHex.trim().toLowerCase(), owner, purpose, chat);
        opened = subscriptions.openSubscription(scopeId, channel, composer.state(), 1);
        if (opened.status !== "ok") return composer.close();
        const { subId } = opened.data;
        textComposers.set(subId, composer);
        const stop = composer.subscribe(() => {
          if (subscriptions.openSubscriptions().some((open) => open.subId === subId)) {
            subscriptions.sendUpdate(subId, { latest: composer.state });
          } else {
            stop();
            composer.close();
            textComposers.delete(subId);
          }
        });
      });
      return result.status === "error" ? result : opened;
    },
    async editTextComposer(subId: string, sequence: string, edit: ComposerEdit) {
      const composer = openText(subId);
      if (!composer) return runtimeError("the composer is not open");
      composer.edit(Number(sequence), edit);
      return ok(null);
    },
    async sendTextComposer(subId: string, sequence: string) {
      const composer = openText(subId);
      if (!composer) return runtimeError("the composer is not open");
      try {
        return ok(await composer.send(Number(sequence)));
      } catch (error) {
        return refused(error as OpenError);
      }
    },
    async editComposer(scopeId: string, groupIdHex: string, sequence: string, edit: ComposerEdit) {
      return withComposer(scopeId, groupIdHex, (composer) => {
        composer.edit(Number(sequence), {
          ...edit,
          ...(edit.type === "reply" ? { messageIdHex: edit.messageIdHex ?? null } : {}),
        } as Parameters<FakeComposer["edit"]>[1]);
        return null;
      });
    },
    async sendComposer(scopeId: string, groupIdHex: string, sequence: string) {
      return withComposer(scopeId, groupIdHex, (composer) => composer.send(Number(sequence)));
    },
    async sendPreparedText(scopeId: string, groupIdHex: string, sequence: string, text: string) {
      return withComposer(scopeId, groupIdHex, (composer) => composer.sendPrepared(Number(sequence), text));
    },
    async resolveComposerConflict(scopeId: string, groupIdHex: string, keepsOwn: boolean) {
      return withComposer(scopeId, groupIdHex, async (composer) => {
        await composer.resolveConflict(keepsOwn);
        return null;
      });
    },
    async flushComposer(scopeId: string, groupIdHex: string) {
      return withComposer(scopeId, groupIdHex, async (composer) => {
        await composer.flush();
        return null;
      });
    },
    async addComposerAttachments(scopeId: string, groupIdHex: string, files: AttachmentCandidate[], inline: boolean, replacing: string[]) {
      return withComposer(scopeId, groupIdHex, (composer) => composer.add(files, inline, replacing));
    },
    async stageComposerAttachment(scopeId: string, groupIdHex: string, id: string, source: AttachmentSource, quality: MediaQuality) {
      return withComposer(scopeId, groupIdHex, async (composer) => {
        await composer.stage(id, source, quality);
        return null;
      });
    },
    async reserveComposerAttachments(scopeId: string, groupIdHex: string, kinds: MediaAttachmentKind[]) {
      return withComposer(scopeId, groupIdHex, (composer) => composer.reserve(kinds));
    },
    async removeComposerAttachment(scopeId: string, groupIdHex: string, id: string) {
      return withComposer(scopeId, groupIdHex, async (composer) => {
        await composer.removeAttachment(id);
        return null;
      });
    },
    async beginComposerVoiceHold(scopeId: string, groupIdHex: string) {
      return withComposer(scopeId, groupIdHex, (composer) => {
        composer.holdBegan();
        return null;
      });
    },
    async addComposerVoiceNote(
      scopeId: string,
      groupIdHex: string,
      recording: VoiceRecording,
      sendsWhenReady: boolean,
      editing: boolean,
      quality: MediaQuality,
    ) {
      return withComposer(scopeId, groupIdHex, (composer) => composer.addVoice(recording, sendsWhenReady, editing, quality));
    },
    async dismissComposerRejection(scopeId: string, groupIdHex: string, id: string) {
      return withComposer(scopeId, groupIdHex, (composer) => {
        composer.dismiss(id);
        return null;
      });
    },
  };
}
