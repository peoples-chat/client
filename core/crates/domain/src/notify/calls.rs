// SPDX-License-Identifier: AGPL-3.0-only
// White Noise has no calls. Design audit P3 (boards 1.8.8, 1.7.2, 2.1.6): "Missed call from {name}", and the switch
// "Notify me about calls". The gates are White Noise's for a message (whitenoise-ios/Shared/
// NotificationPresentationPolicy.swift, through `should_present`).
//! What a missed call becomes: a notification of its chat, behind the gates a message has (an archived chat, the chat's
//! mute or "mentions only", the chat on screen while the app is in front) and the account's "Notify me about calls" in
//! place of its switch for messages, worded as the preview mode allows. No batch: one call is one notification.

use super::{
    ChatNotifyMode, NotificationFocus, NotificationPresentation, NotificationPreviewMode,
    NotificationRoute,
    policy::{Gate, should_present},
    radio::Receiver,
    sanitize::person_name,
    text::{NotificationName, NotificationText},
};
use pc_calls::missed::MissedCall;

use crate::chats::list::EpochMs;

/// What decides about a missed call's notification, besides the chat on screen.
#[derive(Clone, Copy, Debug)]
pub struct CallGate {
    /// The account's "Notify me about calls".
    pub calls_on: bool,
    /// Archived, or an invitation not accepted yet.
    pub archived: bool,
    /// The chat's mode; a mode that cannot be read is a mute.
    pub notify_mode: ChatNotifyMode,
}

/// The notification's id, and the key of a click on it. Shown again, it replaces the one before.
pub fn missed_call_identifier(account_ref: &str, call_id: &str) -> String {
    format!("call:{account_ref}:{call_id}")
}

/// The notification of `missed`, or None when a gate holds it back. `sender_name` is the name this device knows for the
/// caller, if any; the page puts the user's nickname for them in on a computer.
pub fn missed_call_notification(
    receiver: &Receiver,
    missed: &MissedCall,
    sender_name: Option<&str>,
    gate: CallGate,
    focus: &NotificationFocus,
    preview_mode: NotificationPreviewMode,
) -> Option<NotificationPresentation> {
    let allowed = should_present(
        Gate {
            local_notifications_enabled: gate.calls_on,
            is_archived: gate.archived,
            notify_mode: gate.notify_mode,
            // A call is never a mention: a muted chat or one of "mentions only" does not tell of it.
            is_mention: false,
            mentions_break_through_mute: false,
        },
        focus,
        &receiver.account_ref,
        &missed.group_id_hex,
    );
    if !allowed {
        return None;
    }
    let reveals_sender = preview_mode.reveals_sender_identity();
    let sender: NotificationName = person_name(&missed.peer_account_id_hex, sender_name).into();
    let (title, body) = if reveals_sender {
        (
            NotificationText::MissedCallFrom {
                name: sender.clone(),
            },
            if missed.video {
                NotificationText::VideoCall
            } else {
                NotificationText::VoiceCall
            },
        )
    } else {
        (NotificationText::AppName, NotificationText::MissedCall)
    };
    let identifier = missed_call_identifier(&receiver.account_ref, &missed.call_id);
    Some(NotificationPresentation {
        identifier: identifier.clone(),
        thread_identifier: format!("{}:{}", receiver.account_ref, missed.group_id_hex),
        title,
        body,
        route: NotificationRoute {
            account_ref: receiver.account_ref.clone(),
            group_id_hex: missed.group_id_hex.clone(),
            notification_key: identifier,
            message_id_hex: None,
        },
        timestamp: EpochMs(missed.invited_at_ms),
        is_mention: false,
        account_id_hex: receiver.account_id_hex.clone(),
        // Reply and mark as read need a message.
        category: None,
        sender_name: reveals_sender.then_some(sender),
        sender_account_id_hex: reveals_sender.then(|| missed.peer_account_id_hex.clone()),
        sender_picture_url: None,
        is_group_conversation: false,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::notify::fixtures::{ALICE, ME};

    fn me() -> Receiver {
        Receiver {
            account_ref: "me".into(),
            account_id_hex: ME.into(),
        }
    }

    fn missed(video: bool) -> MissedCall {
        MissedCall {
            call_id: "c1".into(),
            group_id_hex: "g1".into(),
            peer_account_id_hex: ALICE.into(),
            video,
            invited_at_ms: 1_700_000_000_000,
        }
    }

    const OPEN: CallGate = CallGate {
        calls_on: true,
        archived: false,
        notify_mode: ChatNotifyMode::All,
    };

    fn away() -> NotificationFocus {
        NotificationFocus::default()
    }

    fn words(presentation: &NotificationPresentation) -> (String, String) {
        (presentation.title.english(), presentation.body.english())
    }

    #[test]
    fn a_missed_call_says_from_whom_and_which_kind_and_opens_its_chat() {
        let shown = missed_call_notification(
            &me(),
            &missed(false),
            Some("Alice"),
            OPEN,
            &away(),
            NotificationPreviewMode::SenderAndMessage,
        )
        .expect("shown");
        assert_eq!(
            words(&shown),
            ("Missed call from Alice".into(), "Voice call".into())
        );
        assert_eq!(shown.identifier, "call:me:c1");
        assert_eq!(shown.route.group_id_hex, "g1");
        assert_eq!(shown.route.account_ref, "me");
        assert_eq!(shown.route.message_id_hex, None);
        assert_eq!(shown.category, None);
        assert_eq!(shown.timestamp, EpochMs(1_700_000_000_000));
        assert_eq!(shown.sender_account_id_hex.as_deref(), Some(ALICE));
        let video = missed_call_notification(
            &me(),
            &missed(true),
            Some("Alice"),
            OPEN,
            &away(),
            NotificationPreviewMode::SenderOnly,
        )
        .expect("shown");
        assert_eq!(
            words(&video),
            ("Missed call from Alice".into(), "Video call".into())
        );
    }

    #[test]
    fn the_generic_preview_does_not_say_from_whom() {
        let shown = missed_call_notification(
            &me(),
            &missed(true),
            Some("Alice"),
            OPEN,
            &away(),
            NotificationPreviewMode::Generic,
        )
        .expect("shown");
        assert_eq!(words(&shown), ("peoples.chat".into(), "Missed call".into()));
        assert_eq!(shown.sender_name, None);
        assert_eq!(shown.sender_account_id_hex, None);
    }

    #[test]
    fn a_caller_without_a_name_is_a_short_npub() {
        let shown = missed_call_notification(
            &me(),
            &missed(false),
            None,
            OPEN,
            &away(),
            NotificationPreviewMode::SenderAndMessage,
        )
        .expect("shown");
        assert!(shown.title.english().starts_with("Missed call from npub1"));
    }

    #[test]
    fn the_switch_an_archived_chat_a_mute_and_mentions_only_hold_it_back() {
        for gate in [
            CallGate {
                calls_on: false,
                ..OPEN
            },
            CallGate {
                archived: true,
                ..OPEN
            },
            CallGate {
                notify_mode: ChatNotifyMode::Nothing,
                ..OPEN
            },
            CallGate {
                notify_mode: ChatNotifyMode::MentionsOnly,
                ..OPEN
            },
        ] {
            assert_eq!(
                missed_call_notification(
                    &me(),
                    &missed(false),
                    Some("Alice"),
                    gate,
                    &away(),
                    NotificationPreviewMode::SenderAndMessage,
                ),
                None,
                "{gate:?}"
            );
        }
    }

    #[test]
    fn not_while_its_chat_is_on_screen_in_front() {
        let on_screen = NotificationFocus {
            app_active: true,
            account_ref: Some("me".into()),
            group_id_hex: Some("g1".into()),
        };
        let mode = NotificationPreviewMode::SenderAndMessage;
        assert_eq!(
            missed_call_notification(&me(), &missed(false), None, OPEN, &on_screen, mode),
            None
        );
        let elsewhere = NotificationFocus {
            group_id_hex: Some("g2".into()),
            ..on_screen
        };
        assert!(
            missed_call_notification(&me(), &missed(false), None, OPEN, &elsewhere, mode).is_some()
        );
    }
}
