// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/Shared/LocalNotificationProjection.swift (contentText,
// reactionContentText) and NotificationPresentationPolicy.swift (summaryPresentation): the words for what
// core/crates/domain/src/notify/ decides. The desktop and the phone plugins show them.
import { answeredError, type NotificationName, type NotificationPreview, type NotificationText, type PreferencesErrorCode } from "../../backend/backend";
import { type MessageKey, type Translate, t as current, userFacingError } from "../../i18n";

const name = (t: Translate, person: NotificationName) =>
  person.kind === "someone" ? t("notificationText.someone") : person.text;

const preview = (t: Translate, part: NotificationPreview) => {
  switch (part.kind) {
    case "text":
      return part.text;
    case "sticker":
      return t("notificationText.sticker");
    case "gif":
      return t("notificationText.gif");
    case "location":
      return t("notificationText.location");
    case "contact":
      return t("notificationText.contact");
    case "contactNamed":
      return t("notificationText.contact-named", { name: part.text });
  }
};

/** The words of a title or a body, in the language in use. */
export function notificationText(text: NotificationText, t: Translate = current): string {
  switch (text.key) {
    case "appName":
      return t("app.name");
    case "newEncryptedMessage":
      return t("notificationText.new-encrypted-message");
    case "groupInvite":
      return t("notificationText.group-invite");
    case "invitationTo":
      return t("notificationText.invitation-to", { group: text.group });
    case "openToViewInvite":
      return t("notificationText.open-to-view-invite");
    case "removedFromChat":
      return t("notificationText.removed-from-chat");
    case "nowAdmin":
      return t("notificationText.now-admin");
    case "noLongerAdmin":
      return t("notificationText.no-longer-admin");
    case "groupMessage":
      return t("notificationText.group-message");
    case "groupName":
      return text.name;
    case "person":
      return name(t, text.name);
    case "preview":
      return preview(t, text.preview);
    case "mentionedYouWith":
      return t("notificationText.mentioned-you-with", {
        sender: name(t, text.sender),
        preview: preview(t, text.preview),
      });
    case "mentionedYou":
      return t("notificationText.mentioned-you", { sender: name(t, text.sender) });
    case "senderSaid":
      return t("notificationText.sender-said", { sender: name(t, text.sender), preview: preview(t, text.preview) });
    case "sentAMessage":
      return t("notificationText.sent-a-message", { sender: name(t, text.sender) });
    case "reactedTo":
      return t("notificationText.reacted-to", { emoji: text.emoji, target: preview(t, text.target) });
    case "reacted":
      return t("notificationText.reacted", { emoji: text.emoji });
    case "senderReactedTo":
      return t("notificationText.sender-reacted-to", {
        sender: name(t, text.sender),
        emoji: text.emoji,
        target: preview(t, text.target),
      });
    case "senderReacted":
      return t("notificationText.sender-reacted", { sender: name(t, text.sender), emoji: text.emoji });
    case "moreMessages":
      return t("notificationText.more-messages", { count: text.count });
    case "newMessages":
      return t("notificationText.new-messages", { count: text.count });
    case "byRadio":
      return t("notificationText.by-radio", { text: notificationText(text.text, t) });
    case "missedCallFrom":
      return t("notificationText.missed-call-from", { name: name(t, text.name) });
    case "missedCall":
      return t("notificationText.missed-call");
    case "voiceCall":
      return t("notificationText.voice-call");
    case "videoCall":
      return t("notificationText.video-call");
    case "incomingCall":
      return t("calls.incoming-call");
    case "appVoiceCall":
      return t("calls.kind-voice");
    case "appVideoCall":
      return t("calls.kind-video");
    case "contactInRange":
      return t("radio.in-range-title", { name: text.name ?? t("radio.in-range-someone") });
    case "sendByRadio":
      return t("radio.in-range-body");
  }
}

const PREFERENCE_MESSAGES: Record<PreferencesErrorCode, MessageKey> = {
  preferencesUnwritable: "notificationText.preferences-unwritable",
  preferencesUnavailable: "notificationText.preferences-unavailable",
};

/** The text for what a notification-choice command failed with: its own codes, else the shared errors. */
export function notifyErrorMessage(error: unknown, t: Translate = current): string {
  const inner = answeredError(error);
  if (typeof inner === "object" && inner !== null && "code" in inner) {
    const { code } = inner;
    if (typeof code === "string" && Object.hasOwn(PREFERENCE_MESSAGES, code)) {
      return t(PREFERENCE_MESSAGES[code as PreferencesErrorCode]);
    }
  }
  return userFacingError(error);
}
