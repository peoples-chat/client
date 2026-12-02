// SPDX-License-Identifier: AGPL-3.0-only
// Messages with stickers and custom emoji, for tests. Take the fake's packs: `stickerPacks(scopeId, false, null, null)`.
import type { StickerPack, StickerRef } from "../../backend/backend";
import type { FakeEvent } from "../../backend/fake/conversations";
import { ana, ben, fakeReference, self, withMedia } from "../media/fixtures";

export const refOf = (pack: StickerPack, index = 0): StickerRef => {
  const sticker = pack.stickers[index];
  return { packCoordinate: pack.coordinate, shortcode: sticker?.shortcode ?? "", plaintextSha256: sticker?.plaintextSha256 ?? "" };
};

const sticker = (sender: string, ref: StickerRef): FakeEvent => {
  const { timeline } = withMedia(sender, "");
  return { timeline: { ...timeline, sticker: ref } };
};

/** A text with two custom emoji whose pictures it carries, and one it names without a picture. */
export function customEmojiEvent(sender = ana): FakeEvent {
  const party = fakeReference("party.png", "image/png", { dim: "64x64" });
  const wave = fakeReference("wave.png", "image/png", { dim: "64x64" });
  const text = "Ready :party: see you :wave: :ghost:";
  const { timeline } = withMedia(sender, text, party, wave);
  const tag = (shortcode: string, url: string) => ({ values: ["emoji", shortcode, url] });
  return {
    timeline: {
      ...timeline,
      tags: [
        tag("party", party.locators[0]?.value ?? ""),
        tag("wave", wave.locators[0]?.value ?? ""),
        tag("ghost", "https://media.example/none"),
      ],
    },
  };
}

/** From a pack that is installed, one that is not, and the user's own. */
export const stickerEvents = ([installed, other]: readonly StickerPack[]): FakeEvent[] =>
  installed && other
    ? [
        withMedia(ana, "Look what I found."),
        sticker(ana, refOf(installed, 1)),
        sticker(ben, refOf(other, 0)),
        sticker(self, refOf(installed, 2)),
        customEmojiEvent(),
      ]
    : [];
