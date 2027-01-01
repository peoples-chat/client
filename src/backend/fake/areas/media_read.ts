// SPDX-License-Identifier: AGPL-3.0-only
// The rules are those of MDK v0.19.0: crates/marmot-app/src/runtime/attachment_access.rs, attachment_controls.rs,
// attachment_history.rs and attachment_permission.rs, and of core/crates/domain/src/media/read/.
import type {
  AttachmentAcquisition,
  AttachmentCategory,
  AttachmentControl,
  AttachmentDemand,
  AttachmentDownloadPolicy,
  AttachmentEntry,
  AttachmentHandoffOpening,
  AttachmentHandoffProgress,
  AttachmentHistoryVersion,
  AttachmentLocalAsset,
  AttachmentLocalTarget,
  AttachmentPageRead,
  AttachmentTransferSnapshot,
  AttachmentTransferState,
  AutomaticAttachmentRequest,
  ChannelId,
  CommandError,
  MediaAutoDownloadLevel,
  MediaAutoDownloadLevels,
  MediaAutoDownloadType,
  OpenCommandResult,
  OpenResult,
} from "../../backend";
import type { DocumentContent_Serialize as DocumentContent, DocumentFormat, RemoteGifLoad } from "../../bindings";
import { FAKE_ATTACHMENT_BYTES, fakeGif } from "../attachments";
import { type FakeArea, type FakeContext, ok } from "../context";
import { WINDOW_IN_FLIGHT } from "../subscriptions";
import { refused, runtimeError, scopedCommands } from "../scoped";
import { withheldOf } from "../withheld";

const MOST_TARGETS = 64;
const MOST_ENTRIES = 100;
/** Pages left empty that one read of the attachments reads past. */
const MAX_EMPTY_PAGES = 20;

const defaults: MediaAutoDownloadLevels = {
  image: "wifiAndCellular",
  audio: "wifiAndCellular",
  video: "wifiOnly",
  document: "wifiOnly",
};

const defaultPolicy: AttachmentDownloadPolicy = {
  automatic: true,
  retainedBytes: 2 * 1024 * 1024 * 1024,
  diskReserve: 256 * 1024 * 1024,
  transferLimit: 64 * 1024 * 1024,
};

/** What an ordinary tap joins or starts. */
/** As `AttachmentTransferState::awaitable`. */
const awaitableStates: AttachmentTransferState[] = [
  "queued",
  "downloading",
  "verifyingCiphertext",
  "decrypting",
  "verifyingPlaintext",
  "ready",
  "retryScheduled",
];
/** As `MAX_BYTES` in media/read/acquire.rs. */
const MAX_ACQUIRED_BYTES = 512 * 1024 * 1024;

const live: AttachmentTransferState[] = [
  "notRequested",
  "queued",
  "downloading",
  "verifyingCiphertext",
  "decrypting",
  "verifyingPlaintext",
  "ready",
  "retryScheduled",
  "paused",
  "storageBlocked",
];
/** What is not under way, and starts with a retry. */
const ended: AttachmentTransferState[] = ["failed", "cancelled", "retryExhausted", "storageBlocked", "paused", "policyBlocked"];
const underWay: AttachmentTransferState[] = [
  "queued",
  "downloading",
  "verifyingCiphertext",
  "decrypting",
  "verifyingPlaintext",
  "retryScheduled",
  "paused",
  "storageBlocked",
];

const invalid = (details: string): CommandError => ({ code: "InvalidMediaReference", details });

function categoryOf(mediaType: string): Exclude<AttachmentCategory, "rejected"> {
  const [kind] = mediaType.toLowerCase().split("/");
  return kind === "image" || kind === "video" || kind === "audio" ? kind : "file";
}

const typeOf: Record<Exclude<AttachmentCategory, "rejected">, MediaAutoDownloadType> = {
  image: "image",
  video: "video",
  audio: "audio",
  file: "document",
};

function badTargets(targets: AttachmentLocalTarget[], what: string): CommandError | undefined {
  if (targets.length > MOST_TARGETS) return invalid(`too many attachment ${what}`);
  const ids = targets.flatMap(({ messageIdHex, sourceMessageIdHex }) => [messageIdHex, sourceMessageIdHex]);
  return ids.every((id) => /^[0-9a-fA-F]{64}$/.test(id)) ? undefined : invalid("invalid attachment source id");
}

const lower = (target: AttachmentLocalTarget): AttachmentLocalTarget => ({
  ...target,
  messageIdHex: target.messageIdHex.toLowerCase(),
  sourceMessageIdHex: target.sourceMessageIdHex.toLowerCase(),
});

export const media_read = ((context: FakeContext) => {
  const { attachments, conversations, emit, runtime, subscriptions } = context;
  const { inScope, inChat } = scopedCommands(context);
  const levels = new Map<string, MediaAutoDownloadLevels>();
  const policies = new Map<string, AttachmentDownloadPolicy>();
  let online = false;

  interface Baseline {
    generation: number;
    chat: string;
    entries: string[];
  }
  const versions = new Map<string, Baseline>();
  const cursors = new Map<string, Baseline & { after: string }>();
  let handles = 0;
  const newHandle = () => {
    handles += 1;
    return String(handles);
  };

  const copies = new Map<string, { scopeId: string; cancelled: boolean }>();
  let leases = 0;

  interface Followed {
    accountIdHex: string;
    groupIdHex: string;
    targets: AttachmentLocalTarget[];
    sent: string;
  }
  const followed = new Map<string, Followed>();

  const snapshot = (accountIdHex: string, groupIdHex: string, targets: AttachmentLocalTarget[]): AttachmentTransferSnapshot => ({
    items: targets.map((target) => attachments.status(accountIdHex, groupIdHex, target)),
  });

  function follow() {
    const open = new Set(subscriptions.openSubscriptions().map(({ subId }) => subId));
    for (const [subId, one] of followed) {
      if (!open.has(subId)) {
        followed.delete(subId);
        continue;
      }
      const now = snapshot(one.accountIdHex, one.groupIdHex, one.targets);
      const text = JSON.stringify(now);
      if (text === one.sent) continue;
      one.sent = text;
      subscriptions.sendUpdate(subId, { latest: () => now });
    }
  }
  attachments.onChange(follow);
  conversations.onChange(follow);
  /** The acquisitions waiting for a download, woken at each change. */
  const waiters = new Set<() => void>();
  attachments.onChange(() => [...waiters].forEach((waiter) => waiter()));

  /** One attachment the user, or the screen, asks for. */
  function onTarget<Data>(
    scopeId: string,
    groupIdHex: string,
    asked: AttachmentLocalTarget,
    userAction: boolean,
    work: (accountIdHex: string, group: string, target: AttachmentLocalTarget) => OpenCommandResult<Data>,
  ): OpenCommandResult<Data> {
    return inChat<Data>(scopeId, groupIdHex, userAction, (accountIdHex, group) => {
      const bad = badTargets([asked], "targets");
      return bad ? refused(bad) : work(accountIdHex, group, lower(asked));
    });
  }

  function entriesOf(accountIdHex: string, groupIdHex: string): AttachmentEntry[] {
    const rows = (conversations.of(accountIdHex, groupIdHex)?.messages ?? [])
      .map(({ timeline }) => timeline)
      .filter(({ deleted, sourceMessageIdHex }) => !deleted && sourceMessageIdHex !== null);
    return rows.reverse().flatMap((row) => {
      const emoji = row.tags.filter(({ values: [name] }) => name === "emoji").map(({ values }) => values[2]);
      return row.media.map((attachment): AttachmentEntry => {
        const category = attachment.type === "accepted" ? categoryOf(attachment.reference.mediaType ?? "") : "rejected";
        const locators = attachment.type === "accepted" ? (attachment.reference.locators ?? []) : [];
        const inline = category === "image" && locators.some(({ value }) => emoji.includes(value));
        return {
          messageIdHex: row.messageIdHex,
          sourceMessageIdHex: row.sourceMessageIdHex ?? "",
          sender: row.sender,
          timelineAt: row.timelineAt,
          receivedAt: row.receivedAt,
          sourceEpoch: row.sourceEpoch,
          category,
          role: inline ? "inlineEmoji" : "shared",
          attachment,
        };
      });
    });
  }

  const idOf = ({ messageIdHex, attachment }: AttachmentEntry) => `${messageIdHex} ${attachment.attachmentIndex}`;

  /** What became of a collection. Anything that went asks for a new start. */
  function changeSince(before: string[], now: string[]): "unchanged" | "additions" | "restartRequired" {
    if (before.some((id) => !now.includes(id))) return "restartRequired";
    return before.length === now.length ? "unchanged" : "additions";
  }

  const chatOf = (accountIdHex: string, group: string) => `${accountIdHex} ${group}`;

  function setLevels(scopeId: string, next: (now: MediaAutoDownloadLevels) => MediaAutoDownloadLevels) {
    const accountIdHex = subscriptions.accountOf(scopeId);
    if (accountIdHex === undefined) return refused({ code: "scopeClosed" });
    const now = next(levels.get(accountIdHex) ?? defaults);
    levels.set(accountIdHex, now);
    permissionChanged();
    return ok(now);
  }

  /** The fake's connection is Wi-Fi, as a computer's. */
  const allows = (accountIdHex: string, type: MediaAutoDownloadType) =>
    online && (levels.get(accountIdHex) ?? defaults)[type] !== "never";
  context.library.readers.images = (accountIdHex) => allows(accountIdHex, "image");

  /** As the core's bridge tells it once it carried out a change: the page, and the libraries. */
  function permissionChanged() {
    emit("attachmentPermissionChanged", {});
    context.library.changed();
  }

  /** As `acquire` in media/read/acquire.rs. */
  async function acquire(
    scopeId: string,
    groupIdHex: string,
    target: AttachmentLocalTarget,
    demand: AttachmentDemand | null,
    previewByteLimit: number | null,
  ): Promise<OpenCommandResult<AttachmentAcquisition>> {
    const commands = context.commands();
    const kept = async (wasLocal: boolean): Promise<OpenCommandResult<AttachmentAcquisition | null>> => {
      const answer = await commands.attachmentLocalAssets(scopeId, groupIdHex, [target]);
      if (answer.status === "error") return answer;
      const [asset] = answer.data;
      if (!asset?.reference) return ok(null);
      const { reference, byteCount } = asset;
      if (byteCount > MAX_ACQUIRED_BYTES) return ok({ type: "tooLarge", byteCount });
      if (previewByteLimit !== null && byteCount > previewByteLimit) return ok({ type: "previewLimitExceeded", byteCount });
      return ok({ type: "kept", reference, byteCount, wasLocal });
    };
    const before = await kept(true);
    if (before.status === "error" || before.data) return before as OpenCommandResult<AttachmentAcquisition>;
    if (demand === null) return ok({ type: "notKept" });
    let awaitable: boolean;
    if (demand === "automatic") {
      const asked = await commands.requestAutomaticAttachment(scopeId, groupIdHex, target);
      if (asked.status === "error") return asked;
      const { status } = asked.data;
      if (status.keyUnavailable) return ok({ type: "noKey" });
      if (status.state === "failed" || status.state === "retryExhausted") return ok({ type: "failed" });
      awaitable = awaitableStates.includes(status.state);
    } else {
      const asked = await (demand === "explicit" ? commands.requestExplicitAttachment : commands.downloadAttachmentAgain)(
        scopeId,
        groupIdHex,
        target,
      );
      if (asked.status === "error") return asked;
      awaitable = asked.data !== null;
    }
    if (!awaitable) return ok({ type: "unavailable" });
    const ended = await new Promise<AttachmentAcquisition | null>((resolve) => {
      const judge = () => {
        const owner = subscriptions.accountOf(scopeId);
        if (owner === undefined) return resolve({ type: "unavailable" });
        const status = attachments.status(owner, groupIdHex.toLowerCase(), lower(target));
        if (status.state === "ready") resolve(null);
        else if (status.keyUnavailable) resolve({ type: "noKey" });
        else if (status.state === "storageBlocked") resolve({ type: "storageBlocked" });
        else if (status.state === "failed" || status.state === "retryExhausted") resolve({ type: "failed" });
        else if (!awaitableStates.includes(status.state)) resolve({ type: "unavailable" });
        else return;
        waiters.delete(judge);
      };
      waiters.add(judge);
      judge();
    });
    if (ended) return ok(ended);
    const after = await kept(false);
    if (after.status === "error") return after;
    return ok(after.data ?? { type: "stale" });
  }

  return {
    acquireAttachment: acquire,

    async attachmentLocalAssets(
      scopeId: string,
      groupIdHex: string,
      targets: AttachmentLocalTarget[],
    ): Promise<OpenCommandResult<AttachmentLocalAsset[]>> {
      if (targets.length > MOST_TARGETS) return refused(invalid("too many attachment asset lookups"));
      return inChat<AttachmentLocalAsset[]>(scopeId, groupIdHex, false, (accountIdHex, group) => {
        const bad = badTargets(targets, "asset lookups");
        if (bad) return refused(bad);
        return ok(
          targets.map((target) => {
            const { state, reference } = attachments.status(accountIdHex, group, lower(target));
            return state === "ready" ? { reference, byteCount: FAKE_ATTACHMENT_BYTES } : { reference: null, byteCount: 0 };
          }),
        );
      });
    },

    async requestAutomaticAttachment(
      scopeId: string,
      groupIdHex: string,
      asked: AttachmentLocalTarget,
    ): Promise<OpenCommandResult<AutomaticAttachmentRequest>> {
      return onTarget<AutomaticAttachmentRequest>(scopeId, groupIdHex, asked, false, (accountIdHex, group, target) => {
        const reference = attachments.find(accountIdHex, group, target);
        const status = attachments.status(accountIdHex, group, target);
        if (!reference || status.state !== "notRequested") return ok({ status, newlyQueued: false });
        if (!allows(accountIdHex, typeOf[categoryOf(reference.mediaType)])) {
          return ok({ status: { ...status, state: "policyBlocked" }, newlyQueued: false });
        }
        attachments.download(accountIdHex, group, target);
        return ok({ status: { ...attachments.status(accountIdHex, group, target), state: "queued" }, newlyQueued: true });
      });
    },

    async requestExplicitAttachment(scopeId: string, groupIdHex: string, asked: AttachmentLocalTarget) {
      return onTarget<string | null>(scopeId, groupIdHex, asked, true, (accountIdHex, group, target) => {
        const { state } = attachments.status(accountIdHex, group, target);
        if (!live.includes(state)) return ok(null);
        if (["notRequested", "paused", "storageBlocked"].includes(state)) attachments.download(accountIdHex, group, target);
        return ok(attachments.status(accountIdHex, group, target).reference);
      });
    },

    async downloadAttachmentAgain(scopeId: string, groupIdHex: string, asked: AttachmentLocalTarget) {
      return onTarget<string | null>(scopeId, groupIdHex, asked, true, (accountIdHex, group, target) => {
        const { state } = attachments.status(accountIdHex, group, target);
        if (state === "unavailable") return ok(null);
        if (state !== "ready" && state !== "downloading") attachments.download(accountIdHex, group, target);
        return ok(attachments.status(accountIdHex, group, target).reference);
      });
    },

    async controlAttachment(
      scopeId: string,
      reference: string,
      control: AttachmentControl,
    ): Promise<OpenCommandResult<boolean>> {
      if (!/^\d+:[0-9a-f]+:[0-9a-f]+$/.test(reference)) return runtimeError("invalid attachment asset reference");
      return inScope<boolean>(scopeId, true, (accountIdHex) => {
        const known = attachments.ofReference(accountIdHex, reference);
        if (!known) return ok(false);
        const { groupIdHex, target } = known;
        const { state } = attachments.status(accountIdHex, groupIdHex, target);
        if (control === "retry") {
          if (!ended.includes(state)) return ok(false);
          attachments.download(accountIdHex, groupIdHex, target);
          return ok(true);
        }
        if (state === "unavailable" || state === "removed") return ok(false);
        if (control === "cancel" && !underWay.includes(state)) return ok(false);
        attachments.change(accountIdHex, groupIdHex, target, { state: control === "cancel" ? "cancelled" : "removed" });
        return ok(true);
      });
    },

    async attachmentTransferSnapshot(
      scopeId: string,
      groupIdHex: string,
      targets: AttachmentLocalTarget[],
    ): Promise<OpenCommandResult<AttachmentTransferSnapshot>> {
      return inChat<AttachmentTransferSnapshot>(scopeId, groupIdHex, false, (accountIdHex, group) => {
        const bad = badTargets(targets, "targets");
        return bad ? refused(bad) : ok(snapshot(accountIdHex, group, targets.map(lower)));
      });
    },

    async openAttachmentTransfers(
      scopeId: string,
      groupIdHex: string,
      targets: AttachmentLocalTarget[],
      channel: ChannelId,
    ): Promise<OpenResult<AttachmentTransferSnapshot>> {
      const read = inChat<[string, string, AttachmentTransferSnapshot]>(scopeId, groupIdHex, false, (accountIdHex, group) => {
        const bad = badTargets(targets, "targets");
        return bad ? refused(bad) : ok([accountIdHex, group, snapshot(accountIdHex, group, targets.map(lower))]);
      });
      if (read.status === "error") return read;
      const [accountIdHex, group, first] = read.data;
      const opened = subscriptions.openSubscription(scopeId, channel, first, WINDOW_IN_FLIGHT);
      if (opened.status === "ok") {
        const sent = JSON.stringify(first);
        followed.set(opened.data.subId, { accountIdHex, groupIdHex: group, targets: targets.map(lower), sent });
      }
      return opened;
    },

    async attachmentHistoryPage(
      scopeId: string,
      groupIdHex: string,
      limit: number,
      cursor: string | null,
    ): Promise<OpenCommandResult<AttachmentPageRead>> {
      return inChat<AttachmentPageRead>(scopeId, groupIdHex, false, (accountIdHex, group) => {
        const { generation } = runtime.state();
        const chat = chatOf(accountIdHex, group);
        const from = cursor === null ? undefined : cursors.get(cursor);
        if (cursor !== null && (from?.generation !== generation || from.chat !== chat)) return ok({ type: "cursorMismatch" });
        if (limit < 1 || limit > MOST_ENTRIES) return ok({ type: "invalidLimit" });
        const all = entriesOf(accountIdHex, group);
        const ids = all.map(idOf);
        if (from && changeSince(from.entries, ids) === "restartRequired") return ok({ type: "restartRequired" });
        // Without custom emoji and those of messages the account does not see, as the core: a page left empty is read
        // past, 20 at most, and can be empty while there is more.
        const withheld = withheldOf(context.kept.hidden, context.safety, accountIdHex);
        const shown = (entry: AttachmentEntry) =>
          entry.role === "shared" && !withheld.hides(group, entry.messageIdHex, entry.sender);
        let start = from ? ids.indexOf(from.after) + 1 : 0;
        for (let hop = 0; ; hop += 1) {
          const read = all.slice(start, start + limit);
          const last = read.at(-1);
          const entries = read.filter(shown);
          const hasMore = last !== undefined && start + limit < all.length;
          if (entries.length === 0 && hasMore && hop < MAX_EMPTY_PAGES) {
            start += limit;
            continue;
          }
          const baseline = { generation, chat, entries: ids };
          const version = newHandle();
          versions.set(version, baseline);
          const nextCursor = hasMore ? newHandle() : null;
          if (nextCursor !== null && last) cursors.set(nextCursor, { ...baseline, after: idOf(last) });
          return ok({ type: "page", entries, version, nextCursor, hasMore });
        }
      });
    },

    async attachmentHistoryVersion(
      scopeId: string,
      groupIdHex: string,
      since: string | null,
    ): Promise<OpenCommandResult<AttachmentHistoryVersion>> {
      return inChat<AttachmentHistoryVersion>(scopeId, groupIdHex, false, (accountIdHex, group) => {
        const { generation } = runtime.state();
        const now = { generation, chat: chatOf(accountIdHex, group), entries: entriesOf(accountIdHex, group).map(idOf) };
        const before = since === null ? undefined : versions.get(since);
        const known = before?.generation === generation && before.chat === now.chat;
        let change: AttachmentHistoryVersion["change"] = null;
        if (since !== null) change = known ? changeSince(before.entries, now.entries) : "restartRequired";
        if (since !== null && change === "unchanged") return ok({ version: since, change });
        const version = newHandle();
        versions.set(version, now);
        return ok({ version, change });
      });
    },

    async reactionAttachment(scopeId: string, groupIdHex: string, reactionMessageIdHex: string) {
      return inChat<AttachmentEntry | null>(scopeId, groupIdHex, false, () =>
        /^[0-9a-fA-F]{64}$/.test(reactionMessageIdHex) ? ok(null) : refused(invalid("invalid reaction message id")),
      );
    },

    async openAttachmentHandoff(
      scopeId: string,
      groupIdHex: string,
      asked: AttachmentLocalTarget,
      handoffId: string,
    ): Promise<OpenCommandResult<AttachmentHandoffOpening>> {
      if (handoffId === "" || copies.has(handoffId)) return runtimeError("a handoff needs a name of its own");
      const read = onTarget<AttachmentHandoffOpening>(scopeId, groupIdHex, asked, true, (accountIdHex, group, target) => {
        const reference = attachments.find(accountIdHex, group, target);
        if (!reference || attachments.status(accountIdHex, group, target).state !== "ready") return ok({ type: "notHeld" });
        leases += 1;
        const lease = leases.toString(16).padStart(32, "0");
        const { fileName, mediaType } = reference;
        attachments.lent.set(lease, { fileName, mediaType });
        return ok({ type: "opened", handoff: { lease, byteCount: FAKE_ATTACHMENT_BYTES, mediaType, fileName } });
      });
      const copy = { scopeId, cancelled: false };
      copies.set(handoffId, copy);
      await new Promise((resolve) => setTimeout(resolve, 0));
      copies.delete(handoffId);
      const gone = copy.cancelled || (read.status === "ok" && subscriptions.accountOf(scopeId) === undefined);
      if (gone && read.status === "ok" && read.data.type === "opened") {
        attachments.lent.delete(read.data.handoff.lease);
        return ok({ type: "cancelled" });
      }
      return read;
    },

    async attachmentHandoffProgress(scopeId: string, handoffId: string): Promise<OpenCommandResult<AttachmentHandoffProgress | null>> {
      if (subscriptions.accountOf(scopeId) === undefined) return refused({ code: "scopeClosed" });
      return ok(copies.get(handoffId)?.scopeId === scopeId ? { copiedBytes: 0 } : null);
    },

    async cancelAttachmentHandoff(scopeId: string, handoffId: string): Promise<OpenCommandResult<null>> {
      if (subscriptions.accountOf(scopeId) === undefined) return refused({ code: "scopeClosed" });
      const copy = copies.get(handoffId);
      if (copy?.scopeId === scopeId) copy.cancelled = true;
      return ok(null);
    },

    async releaseAttachmentHandoff(lease: string) {
      attachments.lent.delete(lease);
      return ok(/^[0-9a-fA-F]{32}$/.test(lease) ? ("released" as const) : ("rejected" as const));
    },

    async attachmentDownloadPolicy(scopeId: string): Promise<OpenCommandResult<AttachmentDownloadPolicy>> {
      return inScope<AttachmentDownloadPolicy>(scopeId, false, (accountIdHex) => ok(policies.get(accountIdHex) ?? defaultPolicy));
    },

    async setAttachmentDownloadPolicy(scopeId: string, policy: AttachmentDownloadPolicy): Promise<OpenCommandResult<null>> {
      return inScope<null>(scopeId, true, (accountIdHex) => {
        if (policy.transferLimit < 1 || policy.retainedBytes < policy.transferLimit) {
          return refused(invalid("invalid attachment download policy"));
        }
        policies.set(accountIdHex, { ...policy, automatic: true });
        permissionChanged();
        return ok(null);
      });
    },

    async mediaAutoDownload(scopeId: string): Promise<OpenCommandResult<MediaAutoDownloadLevels>> {
      const accountIdHex = subscriptions.accountOf(scopeId);
      return accountIdHex === undefined ? refused({ code: "scopeClosed" }) : ok(levels.get(accountIdHex) ?? defaults);
    },

    async setMediaAutoDownload(scopeId: string, mediaType: MediaAutoDownloadType, level: MediaAutoDownloadLevel) {
      return setLevels(scopeId, (now) => ({ ...now, [mediaType]: level }));
    },

    async resetMediaAutoDownload(scopeId: string) {
      return setLevels(scopeId, () => defaults);
    },

    async setMediaConnectivity(connected: boolean): Promise<OpenCommandResult<null>> {
      if (online !== connected) {
        online = connected;
        permissionChanged();
      }
      return ok(null);
    },
    /** core/crates/domain/src/media/giphy.rs: a `.gif` at GIPHY's media hosts, which here is always the same small one. */
    async remoteGif(url: string) {
      let address: URL | null = null;
      try {
        address = new URL(url);
      } catch {
        // Not an address.
      }
      const gif =
        address?.protocol === "https:" &&
        address.port === "" &&
        address.username === "" &&
        address.password === "" &&
        /^(media\d*|i)\.giphy\.com$/.test(address.hostname) &&
        /\.gif$/i.test(address.pathname);
      if (!gif) return ok<RemoteGifLoad>({ type: "unavailable" });
      return ok<RemoteGifLoad>({ type: "loaded", data: btoa(String.fromCharCode(...fakeGif())), width: 64, height: 36 });
    },
    /** The fake's GIFs are all the same one, which moves. */
    async attachedGifPlays() {
      return ok(true);
    },
    /** Every text file and every contact of the fake's has the same in it. */
    async documentPreview(_scope: string, _group: string, _target: AttachmentLocalTarget, _reference: string, format: DocumentFormat) {
      const contact = { name: "Ella Stone", emails: ["ella@example.com"], phones: ["+45 12 34 56 78"] };
      return ok<DocumentContent>(format === "text" ? { format, text: "Bread\nCheese\nTea" } : { format, contact });
    },
  };
}) satisfies FakeArea;
