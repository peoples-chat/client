// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Conversation/ComposerAttachmentOption.swift,
// ComposerAttachmentCapabilities.swift, ComposerBar.swift (ComposerAttachmentButtonAppearance) and
// whitenoise-mac/whitenoise-mac/Views/ComposerAttachmentMenu.swift (ComposerAttachmentOption)
// What the composer's + offers, in the order it offers it. The whole decision is here, so it can be tested without a screen.
import type { IconName } from "../../../ui";

/** The destinations, in the order they are shown (iOS's declaration order). */
export const attachmentOptionOrder = [
  "camera",
  "photosAndVideos",
  "files",
  "gifs",
  "stickers",
  "customEmoji",
  "location",
  "contact",
  "poll",
] as const;

export type AttachmentOption = (typeof attachmentOptionOrder)[number];

/** What this device and conversation can do. An option without what it needs is left out, as White Noise leaves it out. */
export interface AttachmentCapabilities {
  /** A phone with a camera. iOS asks `UIImagePickerController`; the Mac has none. */
  camera: boolean;
  /** iOS and Android: a picker of the photo library. The Mac's open panel takes photos and videos as files. */
  photoLibrary: boolean;
  /** A GIPHY key in this build, and the conversation can send. */
  gifs: boolean;
  stickers: boolean;
  customEmoji: boolean;
  /** iOS offers them always; only where there is something to open. */
  location: boolean;
  contact: boolean;
  /** Whenever the composer can send and no message is edited. */
  poll: boolean;
}

/** As `ComposerAttachmentOption.available`: files always, the rest as the capabilities say. */
export function availableOptions(can: AttachmentCapabilities): AttachmentOption[] {
  return attachmentOptionOrder.filter((option) => {
    switch (option) {
      case "camera":
        return can.camera;
      case "photosAndVideos":
        return can.photoLibrary;
      case "files":
        return true;
      case "gifs":
        return can.gifs;
      case "stickers":
        return can.stickers;
      case "customEmoji":
        return can.customEmoji;
      case "location":
        return can.location;
      case "contact":
        return can.contact;
      case "poll":
        return can.poll;
    }
  });
}

/** Their titles, under `attach.option-…`. */
export const optionTitle = {
  camera: "attach.option-camera",
  photosAndVideos: "attach.option-photos",
  files: "attach.option-files",
  gifs: "attach.option-gifs",
  stickers: "attach.option-stickers",
  customEmoji: "attach.option-custom-emoji",
  location: "attach.option-location",
  contact: "attach.option-contact",
  poll: "attach.option-poll",
} as const satisfies Record<AttachmentOption, string>;

/** The design's icons for White Noise's SF Symbols. */
export const optionIcon: Record<AttachmentOption, IconName> = {
  camera: "camera",
  photosAndVideos: "picture",
  files: "file",
  gifs: "play",
  stickers: "sticker",
  customEmoji: "smile",
  location: "location",
  contact: "user",
  poll: "sliders",
};

/**
 * What a press of + does (`ComposerAttachmentButtonAppearance.mediaAvailability`): it offers the options where media can be sent,
 * and else says why not. A staged voice note owns the composer until it is sent or removed; then + does nothing.
 */
export function attachButtonBehaviour({
  mediaEnabled,
  hasVoiceDraft,
}: {
  mediaEnabled: boolean;
  hasVoiceDraft: boolean;
}): "showOptions" | "showUnavailable" | "disabled" {
  if (!mediaEnabled) return "showUnavailable";
  return hasVoiceDraft ? "disabled" : "showOptions";
}

/**
 * Whether a group can take media (ConversationViewModel.groupSupportsEncryptedMedia): it asks for encrypted media, of a
 * version this app knows, kept where this app can put it.
 */
export function supportsMedia(media: {
  required: boolean;
  version?: string | null;
  allowedLocatorKinds: readonly string[];
}): boolean {
  return media.required && (media.version ?? null) !== null && media.allowedLocatorKinds.includes("blossom-v1");
}

/** The file types the files option asks for: any. Photos and videos asks for those, the camera for a new one. */
export const pickerAccept = {
  files: undefined,
  photosAndVideos: "image/*,video/*",
  camera: "image/*,video/*",
} as const;
