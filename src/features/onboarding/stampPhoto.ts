// SPDX-License-Identifier: AGPL-3.0-only
// Not translated: White Noise suggests no picture. A chosen stamp as a profile photo, drawn from the masks the app shows it with.
import burst from "../../styles/print/pattern-burst.webp";
import comb from "../../styles/print/pattern-comb.webp";
import dots from "../../styles/print/pattern-dots.webp";
import gems from "../../styles/print/pattern-gems.webp";
import moons from "../../styles/print/pattern-moons.webp";
import ripple from "../../styles/print/pattern-ripple.webp";
import seeds from "../../styles/print/pattern-seeds.webp";
import weave from "../../styles/print/pattern-weave.webp";
import { type Ink, patterns, pickableInks, type Stamp } from "../../ui/stamp";
import { drawnPhoto, loadImage } from "./photo";
import type { ProfilePhoto } from "./service";

const masks: Record<Stamp["pattern"], string> = { moons, seeds, burst, weave, gems, ripple, dots, comb };
/** The inks of src/styles/tokens.css by day: a picture is the same in both themes, and what is cut out of each. */
const colours: Record<Ink, [ink: string, print: string]> = {
  leaf: ["#2f7d3b", "#fcf6e8"],
  hello: ["#cd3436", "#fcf6e8"],
  plum: ["#6a2c4f", "#fcf6e8"],
  sun: ["#f2cf2a", "#6a2c4f"],
  coal: ["#231a1b", "#fcf6e8"],
  ember: ["#e8813a", "#6a2c4f"],
};
const side = 512;

const any = <Item>(items: readonly Item[], fallback: Item): Item =>
  items[Math.floor(Math.random() * items.length)] ?? fallback;

/** The one a new person starts with. Not yellow, which means radio wherever nobody chose it (UI spec U15). */
export const suggestedStamp = (): Stamp => ({
  pattern: any(patterns, "weave"),
  ink: any(pickableInks.filter((ink) => ink !== "sun"), "leaf"),
});

export async function stampPhoto({ pattern, ink }: Stamp): Promise<ProfilePhoto> {
  const mask = await loadImage(masks[pattern]);
  const [ground, print] = colours[ink];
  // As in src/styles/print.css, where the seal itself is 4 % inside its box.
  const inset = ((18 - 4) / 92) * side;
  return drawnPhoto(side, (context) => {
    context.drawImage(mask, inset, inset, side - 2 * inset, side - 2 * inset);
    context.globalCompositeOperation = "source-in";
    context.fillStyle = print;
    context.fillRect(0, 0, side, side);
    context.globalCompositeOperation = "destination-over";
    context.fillStyle = ground;
    context.fillRect(0, 0, side, side);
  });
}
