// SPDX-License-Identifier: AGPL-3.0-only
// Which of the fake's attachments are kept here, and how far the downloads of the others are.
import type { AttachmentLocalTarget, AttachmentTransferStatus, MediaAttachmentReference } from "../backend";
import type { FakeConversationState } from "./conversations";
import { fakeAvatarUrl } from "./people";
import type { FakeSubscriptionState } from "./subscriptions";

/** What tests do with attachments. They are in the messages: `receiveEvent` takes a `timeline.media`. */
export interface FakeAttachments {
  /** The download of one of the active account's attachments is in this state now. */
  setAttachment(groupIdHex: string, target: AttachmentLocalTarget, status: Partial<AttachmentTransferStatus>): void;
  /** While they are held, downloads stay under way. They finish when they are no longer held. */
  holdDownloads(held: boolean): void;
}

export interface FakeAttachmentState extends FakeAttachments {
  /** An attachment the account can see, or undefined. */
  find(accountIdHex: string, groupIdHex: string, target: AttachmentLocalTarget): MediaAttachmentReference | undefined;
  status(accountIdHex: string, groupIdHex: string, target: AttachmentLocalTarget): AttachmentTransferStatus;
  change(accountIdHex: string, groupIdHex: string, target: AttachmentLocalTarget, status: Partial<AttachmentTransferStatus>): void;
  download(accountIdHex: string, groupIdHex: string, target: AttachmentLocalTarget): void;
  /** Whose attachment a reference is. */
  ofReference(accountIdHex: string, reference: string): { groupIdHex: string; target: AttachmentLocalTarget } | undefined;
  onChange(handler: () => void): void;
}

/** How long every attachment of the fake is. */
export const FAKE_ATTACHMENT_BYTES = 48_000;

const keyOf = (accountIdHex: string, groupIdHex: string, { messageIdHex, sourceMessageIdHex, attachmentIndex }: AttachmentLocalTarget) =>
  [accountIdHex, groupIdHex, messageIdHex, sourceMessageIdHex, attachmentIndex].join(" ");

const unavailable: AttachmentTransferStatus = {
  reference: null,
  state: "unavailable",
  attempt: 0,
  received: 0,
  total: null,
  retryAt: null,
};

export function createFakeAttachments(
  subscriptions: FakeSubscriptionState,
  conversations: FakeConversationState,
): FakeAttachmentState {
  const statuses = new Map<string, AttachmentTransferStatus>();
  const references = new Map<string, { accountIdHex: string; groupIdHex: string; target: AttachmentLocalTarget }>();
  const handlers: (() => void)[] = [];
  const waiting: (() => void)[] = [];
  let held = false;

  const find: FakeAttachmentState["find"] = (accountIdHex, groupIdHex, target) => {
    const messages = conversations.of(accountIdHex, groupIdHex)?.messages ?? [];
    const row = messages.find(({ timeline }) => timeline.messageIdHex === target.messageIdHex)?.timeline;
    if (!row || row.deleted || row.sourceMessageIdHex !== target.sourceMessageIdHex) return undefined;
    const media = row.media.find(({ attachmentIndex }) => attachmentIndex === target.attachmentIndex);
    return media?.type === "accepted" ? media.reference : undefined;
  };

  const referenceOf = (accountIdHex: string, groupIdHex: string, target: AttachmentLocalTarget) => {
    const reference = `1:${target.messageIdHex}:${target.attachmentIndex}`;
    references.set(reference, { accountIdHex, groupIdHex, target });
    return reference;
  };

  const status: FakeAttachmentState["status"] = (accountIdHex, groupIdHex, target) => {
    if (!find(accountIdHex, groupIdHex, target)) return unavailable;
    const known = statuses.get(keyOf(accountIdHex, groupIdHex, target));
    if (known) return known;
    // What was sent from here is kept.
    const messages = conversations.of(accountIdHex, groupIdHex)?.messages ?? [];
    const sent = messages.find(({ timeline }) => timeline.messageIdHex === target.messageIdHex)?.timeline.sender === accountIdHex;
    if (!sent) return { ...unavailable, state: "notRequested" };
    return { ...unavailable, state: "ready", reference: referenceOf(accountIdHex, groupIdHex, target) };
  };

  const change: FakeAttachmentState["change"] = (accountIdHex, groupIdHex, target, changed) => {
    const now = { ...status(accountIdHex, groupIdHex, target), ...changed };
    // These have no download to control.
    const none = ["unavailable", "notRequested", "removed", "cleanedBySetting"].includes(now.state);
    const reference = none ? null : referenceOf(accountIdHex, groupIdHex, target);
    statuses.set(keyOf(accountIdHex, groupIdHex, target), { ...now, reference });
    for (const handler of handlers) handler();
  };

  return {
    find,
    status,
    change,
    onChange: (handler) => void handlers.push(handler),
    ofReference(accountIdHex, reference) {
      const known = references.get(reference);
      return known?.accountIdHex === accountIdHex ? known : undefined;
    },
    download(accountIdHex, groupIdHex, target) {
      const { attempt } = status(accountIdHex, groupIdHex, target);
      const total = FAKE_ATTACHMENT_BYTES;
      change(accountIdHex, groupIdHex, target, { state: "downloading", attempt: attempt + 1, received: total / 4, total });
      const finish = () => {
        // Not when it was cancelled or removed meanwhile.
        if (status(accountIdHex, groupIdHex, target).state === "downloading") {
          change(accountIdHex, groupIdHex, target, { state: "ready", received: total });
        }
      };
      if (held) waiting.push(finish);
      else setTimeout(finish, 0);
    },
    setAttachment(groupIdHex, target, changed) {
      const accountIdHex = subscriptions.active()?.accountIdHex;
      if (accountIdHex === undefined || !find(accountIdHex, groupIdHex, target)) {
        throw new Error("the active account has no such attachment");
      }
      change(accountIdHex, groupIdHex, target, changed);
    },
    holdDownloads(hold) {
      held = hold;
      if (!hold) for (const finish of waiting.splice(0)) finish();
    },
  };
}

/** Something to see or to hear, in the place of Rust's scheme. A film has nothing in it. */
export function fakeAttachmentUrl(
  _scopeId: string,
  _groupIdHex: string,
  target: AttachmentLocalTarget,
  _reference: string,
  mediaType: string,
): string {
  if (mediaType.startsWith("image/")) return fakeAvatarUrl(`${target.messageIdHex}/${target.attachmentIndex}`);
  if (mediaType.startsWith("audio/")) return silence();
  return `data:${mediaType},`;
}

/** A second of it, as a WAV file of 8 bits at 8 kHz. */
function silence(): string {
  const samples = 8000;
  const bytes = new Uint8Array(44 + samples).fill(128);
  const view = new DataView(bytes.buffer);
  const text = (at: number, value: string) => [...value].forEach((letter, index) => view.setUint8(at + index, letter.charCodeAt(0)));
  text(0, "RIFF");
  view.setUint32(4, 36 + samples, true);
  text(8, "WAVEfmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, samples, true);
  view.setUint32(28, samples, true);
  view.setUint16(32, 1, true);
  view.setUint16(34, 8, true);
  text(36, "data");
  view.setUint32(40, samples, true);
  return `data:audio/wav;base64,${btoa([...bytes].map((byte) => String.fromCharCode(byte)).join(""))}`;
}
