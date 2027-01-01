// SPDX-License-Identifier: AGPL-3.0-only
// A media message on its way as a row of its chat's window, as core/crates/domain/src/conversation/outgoing.rs lays it:
// the account's text, at the Send, that left nothing yet, with its attachments and how far its upload is beside it.
import type { ConversationMessage, OutgoingMedia } from "../backend";
import { sayIn } from "./content";
import { message, quote } from "./conversations";
import { described } from "./kinds";

/** A message on its way, and how far its upload is (0 to 1); null when that is not said. */
export interface FakeOnTheWay {
  media: OutgoingMedia;
  progress: number | null;
}

export const outgoingRowId = (id: string) => `outgoing:${id}`;

export function onTheWayRow({ media, progress }: FakeOnTheWay, own: string, target?: ConversationMessage): ConversationMessage {
  const row = message(outgoingRowId(media.id), media.groupIdHex, own, own, media.text, media.sentAt);
  const timeline = sayIn(
    {
      ...row.timeline,
      clientToken: media.clientToken,
      sourceMessageIdHex: null,
      sourceEpoch: null,
      retentionSeconds: null,
      receivedAt: media.sentAt,
      invalidationStatus: media.state.type === "failed" ? "local_publish_failed" : null,
      replyToMessageIdHex: media.replyToMessageIdHex,
      replyPreview: target ? quote(target) : null,
      // As they will be sent, with nowhere to read them from yet: the bubble reads them from the outbox.
      media: media.attachments.map((attachment, attachmentIndex) => ({
        type: "accepted" as const,
        attachmentIndex,
        reference: described({
          locators: [],
          ciphertextSha256: "",
          plaintextSha256: "",
          nonceHex: "",
          fileName: attachment.fileName,
          mediaType: attachment.mediaType,
          version: "v2" as const,
          sourceEpoch: "0",
          sourceEpochIdentity: null,
          dim: attachment.dim,
          thumbhash: attachment.thumbhash,
        }),
      })),
    },
    own,
  );
  const uploading = media.state.type === "sending" && !media.handingOver;
  return {
    ...row,
    timeline,
    references: { ...row.references, replyAuthor: target?.timeline.sender ?? null },
    outgoing: {
      id: media.id,
      attachments: media.attachments,
      handingOver: media.handingOver,
      progress: uploading && progress !== null ? Math.round(Math.min(1, Math.max(0, progress)) * 1000) : null,
    },
  };
}
