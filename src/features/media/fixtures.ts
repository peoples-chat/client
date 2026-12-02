// SPDX-License-Identifier: AGPL-3.0-only
// Messages with attachments of every kind, for tests.
import type { MediaAttachmentOutcome, MediaAttachmentReference } from "../../backend/backend";
import { fakePeople } from "../../backend/fake";
import type { FakeEvent } from "../../backend/fake/conversations";

const person = (index: number) => fakePeople[index]?.accountIdHex ?? "";
export const [self, ana, ben] = [person(0), person(1), person(2)];

/** A sunset, from the format's own examples. */
export const sunset = "1QcSHQRnh493V4dIh4eXh1h4kJUI";

let made = 0;

export function fakeReference(fileName: string, mediaType: string, more: Partial<MediaAttachmentReference> = {}): MediaAttachmentReference {
  made += 1;
  const hash = made.toString(16).padStart(64, "0");
  return {
    locators: [{ kind: "blossom-v1", value: `https://media.example/${hash}` }],
    ciphertextSha256: hash,
    plaintextSha256: hash,
    nonceHex: "33".repeat(12),
    fileName,
    mediaType,
    version: "v2",
    sourceEpoch: "1",
    sourceEpochIdentity: null,
    dim: null,
    thumbhash: null,
    ...more,
  };
}

export const accepted = (reference: MediaAttachmentReference, attachmentIndex = 0): MediaAttachmentOutcome => ({
  type: "accepted",
  attachmentIndex,
  reference,
});

const photo = (name: string, dim = "1600x900") => fakeReference(name, "image/jpeg", { dim, thumbhash: sunset });

export function withMedia(sender: string, plaintext: string, ...references: (MediaAttachmentReference | MediaAttachmentOutcome)[]): FakeEvent {
  return {
    timeline: {
      sender,
      direction: sender === self ? "sent" : "received",
      plaintext,
      contentTokens: {
        blocks: plaintext === "" ? [] : [{ type: "paragraph", inlines: [{ type: "text", content: plaintext }] }],
        truncated: false,
        blankLinesBefore: plaintext === "" ? [] : [0],
      },
      media: references.map((reference, index) => ("type" in reference ? reference : accepted(reference, index))),
    },
  };
}

/** A conversation with every kind. */
export const mediaEvents = (): FakeEvent[] => [
  withMedia(ana, "The mast is finally up.", photo("mast.jpg")),
  withMedia(ben, "", ...Array.from({ length: 7 }, (_, index) => photo(`summer-${index + 1}.jpg`, index % 2 ? "900x1200" : "1600x900"))),
  withMedia(self, "From the boat", photo("harbour.jpg", "1200x1600"), fakeReference("waves.mp4", "video/mp4", { dim: "1280x720" }), photo("deck.jpg")),
  withMedia(ana, "", fakeReference("sailing.mp4", "video/mp4", { dim: "1280x720", thumbhash: sunset })),
  withMedia(ben, "", fakeReference("dance.gif", "image/gif", { dim: "64x36" })),
  withMedia(ana, "https://media.giphy.com/media/abc123/giphy.gif\nvia GIPHY · Ana"),
  withMedia(
    ben,
    "The lists",
    fakeReference("shopping.txt", "text/plain"),
    fakeReference("ella.vcf", "text/vcard"),
    fakeReference("plan.pdf", "application/pdf"),
    fakeReference("song.mp3", "audio/mpeg"),
  ),
  withMedia(ana, "", { type: "rejected", attachmentIndex: 0, rejection: { kind: "unsupportedFormat", detail: "" } }, {
    type: "rejected",
    attachmentIndex: 1,
    rejection: { kind: "missingField", detail: "" },
  }),
];
