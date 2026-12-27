// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Settings/ProfileShareCard.swift and the sharing of
// ShareAndConnectView.swift
// The own link and a picture of the own code, to the system's share sheet, or the clipboard where there is none.
import { t } from "../../i18n";
import { toasts } from "../../ui";
import { reportShare, type ShareResult } from "../share/shareOut";
import { stampSize, stripes, threeOnAStamp, trimSize } from "./Letter";
import { qrPathOf } from "./useQrPath";
import { profileLink } from "./rules";

const wasCancelled = (error: unknown) => error instanceof DOMException && error.name === "AbortError";

/** The own profile link, or an invite link. */
export async function copyLink(link: string) {
  try {
    await navigator.clipboard.writeText(link);
    toasts.success({ title: t("profile.link-copied") });
  } catch {
    toasts.error({ title: t("profile.share-failed") });
  }
}

/** `native`: the system's share sheet, where the app has one (Android's web view has no `navigator.share`). */
export async function shareLink(link: string, native?: (text: string) => Promise<ShareResult>) {
  if (native) {
    reportShare(await native(link));
    return;
  }
  if (typeof navigator.share === "function") {
    try {
      await navigator.share({ text: link });
      return;
    } catch (error) {
      if (wasCancelled(error)) return;
    }
  }
  await copyLink(link);
}

export const copyProfileLink = (npub: string) => copyLink(profileLink(npub));

export const shareProfileLink = (npub: string, native?: (text: string) => Promise<ShareResult>) =>
  shareLink(profileLink(npub), native);

/**
 * What goes with a one-time invite link (#393): "I am on peoples.chat now. Tap to chat with me:", with "Hi Mikkel, " before
 * it when the invite is for somebody. White Noise's "Invite" shares a fixed text without a link.
 */
export function inviteText(link: string, name: string | null = null): string {
  const named = name?.trim();
  const words = named ? t("people.invite-text-named", { name: named }) : t("people.invite-text");
  return `${words} ${link}`;
}

/** A text to the system's share sheet; the clipboard where there is none. Whether it was handed on. */
export async function shareInviteText(text: string, native?: (text: string) => Promise<ShareResult>): Promise<boolean> {
  if (native) {
    const result = await native(text);
    // A sheet closed without choosing where it went is no share (iOS; Android cannot tell, and says it was).
    return reportShare(result) && result.type === "shared" && result.completed;
  }
  if (typeof navigator.share === "function") {
    try {
      await navigator.share({ text });
      return true;
    } catch (error) {
      if (wasCancelled(error)) return false;
    }
  }
  try {
    await navigator.clipboard.writeText(text);
    toasts.success({ title: t("people.invite-copied") });
    return true;
  } catch {
    toasts.error({ title: t("people.invite-share-failed") });
    return false;
  }
}

/**
 * The link of an invite that is still being made, to the clipboard. The clipboard item waits for it, so that the
 * press that asked for it still counts where the system wants one (Safari's web view).
 */
export async function copyInviteLink(making: Promise<{ link: string }>) {
  try {
    if (typeof ClipboardItem === "function" && typeof navigator.clipboard.write === "function") {
      const blob = making.then(({ link }) => new Blob([link], { type: "text/plain" }));
      await navigator.clipboard.write([new ClipboardItem({ "text/plain": blob })]);
    } else {
      await navigator.clipboard.writeText((await making).link);
    }
    toasts.success({ title: t("people.invite-link-copied") });
  } catch {
    // No invite: the dialog it is shown in says so. Otherwise the clipboard refused.
    if (await making.then(() => true, () => false)) toasts.error({ title: t("people.invite-share-failed") });
  }
}

export interface ShareCard {
  name: string;
  npub: string;
}

/** Points, as White Noise draws it, and how many pixels one is. */
const card = { width: 480, height: 660, scale: 3 };
/** The letter's own colours: the picture is the same for every theme and text size. */
const letterInks = { paper: "#fcf6e8", plum: "#6a2c4f", raspberry: "#bf2f55", orange: "#e8813a", yellow: "#f2cf2a" };

/** `text` on two lines as even as its words allow; on one where it has no words to part. */
function inTwo(text: string, widthOf: (text: string) => number): string[] {
  const words = text.split(" ");
  const cuts = words.slice(1).map((_, cut) => [words.slice(0, cut + 1).join(" "), words.slice(cut + 1).join(" ")]);
  const longest = (lines: string[]) => Math.max(...lines.map(widthOf));
  return cuts.reduce((best, lines) => (best.length === 1 || longest(lines) < longest(best) ? lines : best), [text]);
}

/** The letter of the app (Letter.tsx) as a picture: whom it is from over the code, the stamp and our name under it. */
export async function renderShareCard({ name, npub }: ShareCard): Promise<Blob> {
  const code = qrPathOf(profileLink(npub));
  const canvas = document.createElement("canvas");
  canvas.width = card.width * card.scale;
  canvas.height = card.height * card.scale;
  const context = canvas.getContext("2d");
  if (!code || !context) throw new Error("the picture cannot be drawn");
  const title = (size: number) => {
    context.font = `700 ${size}px "Peoples Cut", "Peoples Text", "Albert Sans Variable", "Helvetica Neue", Arial, sans-serif`;
  };
  title(34);
  // A canvas does not wait for a font.
  await document.fonts?.load(context.font, name).catch(() => {});
  const fill = (path: string, colour: string, x: number, y: number, scale: number, rule: CanvasFillRule = "nonzero") => {
    context.save();
    context.translate(x, y);
    context.scale(scale, scale);
    context.fillStyle = colour;
    context.fill(new Path2D(path), rule);
    context.restore();
  };
  const centre = card.width / 2;
  context.scale(card.scale, card.scale);
  context.fillStyle = letterInks.paper;
  context.fillRect(0, 0, card.width, card.height);
  const trim = card.width / trimSize.width;
  for (const { path, first } of stripes) fill(path, first ? letterInks.orange : letterInks.raspberry, 0, 4, trim);
  context.save();
  context.translate(card.width, card.height);
  context.rotate(Math.PI);
  for (const { path, first } of stripes) fill(path, first ? letterInks.orange : letterInks.raspberry, 0, 4, trim);
  context.restore();

  context.textBaseline = "middle";
  context.textAlign = "center";
  context.fillStyle = letterInks.plum;
  const width = card.width - 64;
  // Over the code, on two lines: a long name is cut short, not the words after it.
  let shown = name;
  let lines: string[] = [];
  for (const size of [32, 27, 23]) {
    title(size);
    lines = inTwo(t("profile.letter-title", { name: shown }), (text) => context.measureText(text).width);
    if (lines.every((line) => context.measureText(line).width <= width)) break;
  }
  const letters = [...name];
  while (letters.length > 1 && lines.some((line) => context.measureText(line).width > width)) {
    letters.pop();
    shown = `${letters.join("")}…`;
    lines = inTwo(t("profile.letter-title", { name: shown }), (text) => context.measureText(text).width);
  }
  lines.forEach((line, row) => context.fillText(line, centre, lines.length === 1 ? 98 : 79 + row * 36));

  const side = 390 / code.size;
  fill(code.marks, letterInks.plum, centre - 195, 112, side);
  fill(code.rings, letterInks.raspberry, centre - 195, 112, side, "evenodd");

  const at = [centre - stampSize.width / 2, 488, 1] as const;
  fill(threeOnAStamp.paper, letterInks.yellow, ...at);
  fill(threeOnAStamp.ground, letterInks.raspberry, ...at);
  for (const path of threeOnAStamp.people) fill(path, letterInks.paper, ...at);
  title(20);
  context.fillStyle = letterInks.plum;
  context.fillText("peoples.chat", centre, 602);

  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error("the picture cannot be written"))), "image/png");
  });
}

/** Throws when there is no picture to share. */
export async function shareProfilePicture(of: ShareCard, render = renderShareCard) {
  const rendered = render(of);
  // It is told of below; but the clipboard can refuse before it looks.
  rendered.catch(() => {});
  if (typeof navigator.canShare === "function") {
    const file = new File([await rendered], "peoples-chat-profile.png", { type: "image/png" });
    if (navigator.canShare({ files: [file] })) {
      try {
        await navigator.share({ files: [file] });
        return;
      } catch (error) {
        if (wasCancelled(error)) return;
      }
    }
  }
  await navigator.clipboard.write([new ClipboardItem({ "image/png": rendered })]);
  toasts.success({ title: t("profile.picture-copied") });
}
