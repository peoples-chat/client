// SPDX-License-Identifier: AGPL-3.0-only
// The rules are those of core/crates/domain/src/conversation/forward/, over MDK v0.19.0's `upload_media_with_client_token`.
import type { ForwardedAttachment } from "../../backend";
import { FAKE_ATTACHMENT_BYTES } from "../attachments";
import { type FakeArea, type FakeContext, fail } from "../context";
import { scopedCommands } from "../scoped";
import { ownSends } from "./messages";

export const forward = ((context: FakeContext) => {
  const { inChat } = scopedCommands(context);
  const { sendOwn } = ownSends(context);
  /** Forwards so far: each is an upload of its own. */
  let uploads = 0;

  return {
    /**
     * The bytes kept here, uploaded anew into the other chat. Each call uploads again, so a token that was used once is
     * refused; `localSendStatus` says what it sent.
     */
    async forwardAttachments(
      scopeId: string,
      sourceGroupIdHex: string,
      forwarded: ForwardedAttachment[],
      destinationGroupIdHex: string,
      caption: string | null,
      clientToken: string,
    ) {
      const invalid = (details: string) => fail({ code: "InvalidMediaReference", details });
      if (forwarded.length === 0) return invalid("no attachments to forward");
      if (forwarded.length > 10) return invalid("too many attachments to forward");
      return inChat(scopeId, sourceGroupIdHex, true, (accountIdHex, source) => {
        const kept = forwarded.every(({ target }) => context.attachments.status(accountIdHex, source, target).state === "ready");
        if (!kept) return invalid("attachment is not kept here");
        if (forwarded.length * FAKE_ATTACHMENT_BYTES > 50 * 1024 * 1024) return invalid("attachments are too large to forward");
        uploads += 1;
        const media = forwarded.map(({ fileName, mediaType, dim, thumbhash }, attachmentIndex) => ({
          type: "accepted" as const,
          attachmentIndex,
          reference: {
            locators: [],
            ciphertextSha256: uploads.toString(16).padStart(64, "0"),
            plaintextSha256: uploads.toString(16).padStart(64, "0"),
            nonceHex: "44".repeat(12),
            fileName,
            mediaType,
            version: "v2" as const,
            sourceEpoch: "1",
            sourceEpochIdentity: null,
            dim: dim ?? null,
            thumbhash: thumbhash ?? null,
          },
        }));
        const text = caption?.trim() ? caption : "";
        return inChat(scopeId, destinationGroupIdHex, true, (_, destination) =>
          sendOwn(accountIdHex, destination, { upload: uploads }, () => ({ text, tags: [], clientToken, replyTo: null }), clientToken, media),
        );
      });
    },
  };
}) satisfies FakeArea;
