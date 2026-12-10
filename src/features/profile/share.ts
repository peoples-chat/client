// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Settings/ProfileShareCard.swift and the sharing of
// ShareAndConnectView.swift
// The own link and a picture of the own code, to the system's share sheet, or the clipboard where there is none.
import { t } from "../../i18n";
import { initials, initialsSize } from "../../ui/Avatar";
import { logoShapes } from "../../ui/Logo";
import { toasts } from "../../ui";
import { reportShare, type ShareResult } from "../share/shareOut";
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
const card = { width: 480, height: 540, scale: 3 };

/** The same for every theme and text size. */
export async function renderShareCard({ name, npub }: ShareCard): Promise<Blob> {
  const code = qrPathOf(profileLink(npub));
  const canvas = document.createElement("canvas");
  canvas.width = card.width * card.scale;
  canvas.height = card.height * card.scale;
  const context = canvas.getContext("2d");
  if (!code || !context) throw new Error("the picture cannot be drawn");
  const font = (size: number, weight: number) => {
    context.font = `${weight} ${size}px "Albert Sans Variable", "Helvetica Neue", Arial, sans-serif`;
  };
  const fill = (path: string, colour: string, x: number, y: number, scale: number) => {
    context.save();
    context.translate(x, y);
    context.scale(scale, scale);
    context.fillStyle = colour;
    context.fill(new Path2D(path));
    context.restore();
  };
  const centre = card.width / 2;
  context.scale(card.scale, card.scale);
  context.fillStyle = "#f5f5f5";
  context.fillRect(0, 0, card.width, card.height);
  context.textBaseline = "middle";
  context.textAlign = "center";
  font(23, 600);
  context.fillStyle = "#666666";
  context.fillText(t("profile.card-title"), centre, 35, card.width - 64);

  // The avatar and the name, together in the middle.
  font(28, 700);
  let shown = name;
  const width = card.width - 64 - 56;
  if (context.measureText(shown).width > width) {
    font(20, 700);
    const letters = [...shown];
    while (letters.length > 1 && context.measureText(`${letters.join("")}…`).width > width) letters.pop();
    shown = letters.length < [...name].length ? `${letters.join("")}…` : name;
  }
  const left = centre - (56 + context.measureText(shown).width) / 2;
  context.fillStyle = "#1e2a22";
  context.textAlign = "left";
  context.fillText(shown, left + 56, 92);
  context.beginPath();
  context.arc(left + 22, 92, 22, 0, 2 * Math.PI);
  context.fillStyle = "#dce8dd";
  context.fill();
  font(initialsSize(44), 600);
  context.fillStyle = "#2c5237";
  context.textAlign = "center";
  context.fillText(initials(name), left + 22, 93);

  context.beginPath();
  context.roundRect(centre - 162, 130, 324, 324, 24);
  context.fillStyle = "#ffffff";
  context.fill();
  fill(code.path, "#000000", centre - 150, 142, 300 / code.size);

  const logo = [centre - 22, 464, 44 / 68] as const;
  fill(logoShapes.bubble, "#3a6647", ...logo);
  for (const shape of [logoShapes.leftEye, logoShapes.rightEye, logoShapes.wave]) fill(shape, "#d4a53a", ...logo);
  font(14, 400);
  context.fillStyle = "#666666";
  context.fillText("peoples.chat", centre, 522);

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
