// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/Shared/LocalNotificationProjection.swift (contentText,
// reactionContentText), NotificationPresentationPolicy.swift (summaryPresentation) and
// whitenoise-ios/whitenoise-ios/Core/ForegroundNotificationBatch.swift (the wording, from Localizable.xcstrings).
//! What a notification says, as data: the front end and the phone translate it. `english` is for the wake collector,
//! which runs where no translation is (`src/i18n/en/notificationText.ts` has the same sentences).

use serde::{Deserialize, Serialize};
use specta::Type;

use super::sanitize::PersonName;

/// Who a notification names.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(tag = "kind", content = "text", rename_all = "camelCase")]
pub enum NotificationName {
    /// Their name, already made safe.
    Name(String),
    /// A shortened npub.
    Npub(String),
    /// "Someone".
    Someone,
}

impl From<PersonName> for NotificationName {
    fn from(value: PersonName) -> Self {
        match value {
            PersonName::Name(name) => Self::Name(name),
            PersonName::Npub(npub) => Self::Npub(npub),
            PersonName::Someone => Self::Someone,
        }
    }
}

/// The part of a message a notification shows.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(tag = "kind", content = "text", rename_all = "camelCase")]
pub enum NotificationPreview {
    /// One line of its text, 240 characters at most.
    Text(String),
    /// "Sticker".
    Sticker,
    /// "GIF via GIPHY": the address of a GIF is never shown.
    Gif,
    /// "Location": a shared location, whose maps link is not shown.
    Location,
    /// "Contact": a shared person the user has no name of their own for, whose key is not shown.
    Contact,
    /// "Contact: {name}": a shared person, by the user's nickname for them.
    ContactNamed(String),
}

/// A title or a body. Each is a sentence in `src/i18n/en/notificationText.ts`.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(tag = "key", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum NotificationText {
    /// The app's name.
    AppName,
    /// "New encrypted message": also what is shown when nothing more may be.
    NewEncryptedMessage,
    /// "Group invite".
    GroupInvite,
    /// "Request to join {group}".
    InvitationTo { group: String },
    /// "Open peoples.chat to view the invite".
    OpenToViewInvite,
    /// "You were removed from this chat."
    RemovedFromChat,
    /// "You are now an admin."
    NowAdmin,
    /// "You are no longer an admin."
    NoLongerAdmin,
    /// "Group message": a group without a name.
    GroupMessage,
    /// A group's name.
    GroupName { name: String },
    /// A person.
    Person { name: NotificationName },
    /// The preview alone, in a direct chat.
    Preview { preview: NotificationPreview },
    /// "{sender} mentioned you: {preview}".
    MentionedYouWith {
        sender: NotificationName,
        preview: NotificationPreview,
    },
    /// "{sender} mentioned you".
    MentionedYou { sender: NotificationName },
    /// "{sender}: {preview}".
    SenderSaid {
        sender: NotificationName,
        preview: NotificationPreview,
    },
    /// "{sender} sent a message".
    SentAMessage { sender: NotificationName },
    /// "Reacted {emoji} to: “{target}”".
    ReactedTo {
        emoji: String,
        target: NotificationPreview,
    },
    /// "Reacted {emoji}".
    Reacted { emoji: String },
    /// "{sender} reacted {emoji} to: “{target}”".
    SenderReactedTo {
        sender: NotificationName,
        emoji: String,
        target: NotificationPreview,
    },
    /// "{sender} reacted {emoji}".
    SenderReacted {
        sender: NotificationName,
        emoji: String,
    },
    /// "{count} more messages": what a wake had no room to show one by one.
    MoreMessages { count: u32 },
    /// "{count} new messages": what came into one chat while the app was open.
    NewMessages { count: u32 },
    /// "{text} · by radio": the title of a message that came over the radio, without the internet (#1047).
    ByRadio { text: Box<NotificationText> },
    /// "Missed call from {name}" (design audit P3; White Noise has no calls).
    MissedCallFrom { name: NotificationName },
    /// "Missed call": the generic preview mode does not say from whom.
    MissedCall,
    /// "Voice call".
    VoiceCall,
    /// "Video call".
    VideoCall,
    /// "Incoming call": a call rings, and the generic preview mode does not say whose (board 1.7.2).
    IncomingCall,
    /// "peoples.chat voice call": a call rings.
    AppVoiceCall,
    /// "peoples.chat video call".
    AppVideoCall,
    /// "{name} is within radio range", and "A contact is within radio range" of somebody this device has no name for
    /// (#1046; White Noise has no radio).
    ContactInRange { name: Option<String> },
    /// "You can send them short texts by radio while the internet is down."
    SendByRadio,
}

/// The app's name, as `src/i18n/en/app.ts` has it.
pub const APP_NAME: &str = "peoples.chat";

fn name(name: &NotificationName) -> String {
    match name {
        NotificationName::Name(text) | NotificationName::Npub(text) => text.clone(),
        NotificationName::Someone => "Someone".to_owned(),
    }
}

fn preview(preview: &NotificationPreview) -> String {
    match preview {
        NotificationPreview::Text(text) => text.clone(),
        NotificationPreview::Sticker => "Sticker".to_owned(),
        NotificationPreview::Gif => "GIF via GIPHY".to_owned(),
        NotificationPreview::Location => "Location".to_owned(),
        NotificationPreview::ContactNamed(name) => format!("Contact: {name}"),
        NotificationPreview::Contact => "Contact".to_owned(),
    }
}

fn messages(count: u32, word: &str) -> String {
    if count == 1 {
        format!("1 {word} message")
    } else {
        format!("{count} {word} messages")
    }
}

impl NotificationText {
    /// The English sentence.
    pub fn english(&self) -> String {
        match self {
            Self::AppName => APP_NAME.to_owned(),
            Self::NewEncryptedMessage => "New encrypted message".to_owned(),
            Self::GroupInvite => "Group invite".to_owned(),
            Self::InvitationTo { group } => format!("Request to join {group}"),
            Self::OpenToViewInvite => format!("Open {APP_NAME} to view the invite"),
            Self::RemovedFromChat => "You were removed from this chat.".to_owned(),
            Self::NowAdmin => "You are now an admin.".to_owned(),
            Self::NoLongerAdmin => "You are no longer an admin.".to_owned(),
            Self::GroupMessage => "Group message".to_owned(),
            Self::GroupName { name } => name.clone(),
            Self::Person { name: person } => name(person),
            Self::Preview { preview: text } => preview(text),
            Self::MentionedYouWith {
                sender,
                preview: text,
            } => format!("{} mentioned you: {}", name(sender), preview(text)),
            Self::MentionedYou { sender } => format!("{} mentioned you", name(sender)),
            Self::SenderSaid {
                sender,
                preview: text,
            } => format!("{}: {}", name(sender), preview(text)),
            Self::SentAMessage { sender } => format!("{} sent a message", name(sender)),
            Self::ReactedTo { emoji, target } => {
                format!("Reacted {emoji} to: “{}”", preview(target))
            }
            Self::Reacted { emoji } => format!("Reacted {emoji}"),
            Self::SenderReactedTo {
                sender,
                emoji,
                target,
            } => format!("{} reacted {emoji} to: “{}”", name(sender), preview(target)),
            Self::SenderReacted { sender, emoji } => format!("{} reacted {emoji}", name(sender)),
            Self::MoreMessages { count } => messages(*count, "more"),
            Self::NewMessages { count } => messages(*count, "new"),
            Self::ByRadio { text } => format!("{} · by radio", text.english()),
            Self::MissedCallFrom { name: person } => format!("Missed call from {}", name(person)),
            Self::MissedCall => "Missed call".to_owned(),
            Self::VoiceCall => "Voice call".to_owned(),
            Self::VideoCall => "Video call".to_owned(),
            Self::IncomingCall => "Incoming call".to_owned(),
            Self::AppVoiceCall => format!("{APP_NAME} voice call"),
            Self::AppVideoCall => format!("{APP_NAME} video call"),
            Self::ContactInRange { name } => format!(
                "{} is within radio range",
                name.as_deref().unwrap_or("A contact")
            ),
            Self::SendByRadio => {
                "You can send them short texts by radio while the internet is down.".to_owned()
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn english_has_white_noise_s_sentences_with_our_name() {
        let alice = NotificationName::Name("Alice".into());
        let hi = NotificationPreview::Text("hi".into());
        let cases = [
            (NotificationText::AppName, "peoples.chat"),
            (
                NotificationText::OpenToViewInvite,
                "Open peoples.chat to view the invite",
            ),
            (
                NotificationText::InvitationTo {
                    group: "Climbers".into(),
                },
                "Request to join Climbers",
            ),
            (
                NotificationText::MentionedYouWith {
                    sender: alice.clone(),
                    preview: hi.clone(),
                },
                "Alice mentioned you: hi",
            ),
            (
                NotificationText::SentAMessage {
                    sender: NotificationName::Someone,
                },
                "Someone sent a message",
            ),
            (
                NotificationText::SenderReactedTo {
                    sender: alice.clone(),
                    emoji: "👍".into(),
                    target: NotificationPreview::Sticker,
                },
                "Alice reacted 👍 to: “Sticker”",
            ),
            (
                NotificationText::Preview {
                    preview: NotificationPreview::Gif,
                },
                "GIF via GIPHY",
            ),
            (
                NotificationText::MoreMessages { count: 1 },
                "1 more message",
            ),
            (
                NotificationText::MoreMessages { count: 9 },
                "9 more messages",
            ),
            (NotificationText::NewMessages { count: 3 }, "3 new messages"),
            (NotificationText::IncomingCall, "Incoming call"),
            (NotificationText::AppVoiceCall, "peoples.chat voice call"),
            (NotificationText::AppVideoCall, "peoples.chat video call"),
            (
                NotificationText::ContactInRange {
                    name: Some("Ali".into()),
                },
                "Ali is within radio range",
            ),
            (
                NotificationText::ContactInRange { name: None },
                "A contact is within radio range",
            ),
            (
                NotificationText::SendByRadio,
                "You can send them short texts by radio while the internet is down.",
            ),
            (
                NotificationText::ByRadio {
                    text: Box::new(NotificationText::Person {
                        name: alice.clone(),
                    }),
                },
                "Alice · by radio",
            ),
        ];
        for (text, english) in cases {
            assert_eq!(text.english(), english);
        }
    }

    #[test]
    fn texts_cross_the_boundary_with_their_key() {
        let json = serde_json::to_value(NotificationText::SenderSaid {
            sender: NotificationName::Npub("npub1abc…xyz".into()),
            preview: NotificationPreview::Text("hi".into()),
        })
        .unwrap();
        assert_eq!(
            json,
            serde_json::json!({
                "key": "senderSaid",
                "sender": { "kind": "npub", "text": "npub1abc…xyz" },
                "preview": { "kind": "text", "text": "hi" },
            })
        );
    }
}
