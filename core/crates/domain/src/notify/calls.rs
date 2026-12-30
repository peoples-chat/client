// SPDX-License-Identifier: AGPL-3.0-only
// White Noise has no calls. Design audit P3 (boards 1.8.8, 1.7.2, 2.1.6): "Missed call from {name}", and the switch
// "Notify me about calls". The gates are White Noise's for a message (whitenoise-ios/Shared/
// NotificationPresentationPolicy.swift, through `should_present`).
//! What a missed call becomes: a notification of its chat, behind the gates a message has (an archived chat, the chat's
//! mute or "mentions only", the chat on screen while the app is in front) and the account's "Notify me about calls" in
//! place of its switch for messages, worded as the preview mode allows. No batch: one call is one notification.
//!
//! And what a call that rings becomes on a computer whose window is not in front: one notification under the id its
//! missed call gets, which replaces it where the system can. The app rings in any case.

use std::collections::HashSet;

use super::{
    ChatNotifyMode, NotificationFocus, NotificationPresentation, NotificationPreviewMode,
    NotificationRoute,
    desktop::DesktopNotificationDue,
    policy::{Gate, should_present},
    radio::Receiver,
    sanitize::{PersonName, person_name},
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

/// The notice that `call` rings for the account. The preview mode decides whether it names the caller, as it does for
/// a message: `caller_name` is the name the account knows them by on this device, if any. The words are board 1.7.2's.
pub fn incoming_call_notice(
    receiver: &Receiver,
    call: &MissedCall,
    caller_name: Option<&str>,
    preview_mode: NotificationPreviewMode,
) -> DesktopNotificationDue {
    let (title, body) = if !preview_mode.reveals_sender_identity() {
        (NotificationText::AppName, NotificationText::IncomingCall)
    } else {
        // Somebody without a name is "Someone", not a key.
        let name = match person_name(&call.peer_account_id_hex, caller_name) {
            PersonName::Name(name) => NotificationName::Name(name),
            PersonName::Npub(_) | PersonName::Someone => NotificationName::Someone,
        };
        let kind = if call.video {
            NotificationText::AppVideoCall
        } else {
            NotificationText::AppVoiceCall
        };
        (NotificationText::Person { name }, kind)
    };
    DesktopNotificationDue {
        identifier: missed_call_identifier(&receiver.account_ref, &call.call_id),
        title,
        body,
    }
}

/// The calls that ring on this computer, and which of them were told.
#[derive(Default)]
pub struct Rings {
    ringing: Vec<(Receiver, MissedCall)>,
    told: HashSet<(String, String)>,
}

impl Rings {
    /// The calls that ring for the account `receiver` now.
    pub fn set(&mut self, receiver: &Receiver, calls: Vec<MissedCall>) {
        self.ringing
            .retain(|(of, _)| of.account_ref != receiver.account_ref);
        self.ringing
            .extend(calls.into_iter().map(|call| (receiver.clone(), call)));
        let ringing = &self.ringing;
        self.told.retain(|(account, call)| {
            let same = |(of, ringing): &(Receiver, MissedCall)| {
                &of.account_ref == account && &ringing.call_id == call
            };
            ringing.iter().any(same)
        });
    }

    /// The calls to tell of now: each that rings while the window is not in front, once.
    pub fn due(&mut self, app_active: bool) -> Vec<(Receiver, MissedCall)> {
        if app_active {
            return Vec::new();
        }
        let told = &mut self.told;
        let new = |(of, call): &&(Receiver, MissedCall)| {
            told.insert((of.account_ref.clone(), call.call_id.clone()))
        };
        self.ringing.iter().filter(new).cloned().collect()
    }
}

/// The notification of `missed`, or None when a gate holds it back. `sender_name` is the name the account knows the
/// caller by on this device, if any: its nickname for them first (`calls::notice::known_name`).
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

    #[test]
    fn a_call_that_rings_is_told_under_its_missed_call_s_id_in_the_words_of_the_preview_mode() {
        let said = |video, name: Option<&str>, mode| {
            let due = incoming_call_notice(&me(), &missed(video), name, mode);
            assert_eq!(due.identifier, missed_call_identifier("me", "c1"));
            (due.title.english(), due.body.english())
        };
        let words = |title: &str, body: &str| (title.to_owned(), body.to_owned());
        assert_eq!(
            said(false, Some("Alice"), NotificationPreviewMode::SenderOnly),
            words("Alice", "peoples.chat voice call")
        );
        assert_eq!(
            said(
                true,
                Some("Alice"),
                NotificationPreviewMode::SenderAndMessage
            ),
            words("Alice", "peoples.chat video call")
        );
        // Nobody the account has a name for is "Someone", never a key.
        assert_eq!(
            said(false, None, NotificationPreviewMode::SenderOnly).0,
            "Someone"
        );
        assert_eq!(
            said(true, Some("Alice"), NotificationPreviewMode::Generic),
            words("peoples.chat", "Incoming call")
        );
    }

    #[test]
    fn a_ringing_call_is_due_once_and_only_while_the_window_is_not_in_front() {
        let ids = |due: Vec<(Receiver, MissedCall)>| -> Vec<String> {
            due.into_iter().map(|(_, call)| call.call_id).collect()
        };
        let other = Receiver {
            account_ref: "other".into(),
            account_id_hex: ALICE.into(),
        };
        let mut rings = Rings::default();
        // It starts ringing with the window in front: nothing, until the window goes behind while it rings.
        rings.set(&me(), vec![missed(false)]);
        assert!(rings.due(true).is_empty());
        assert_eq!(ids(rings.due(false)), ["c1"]);
        assert!(rings.due(false).is_empty(), "once");
        // Another account's call rings besides: that one only, and the first stays told.
        rings.set(&other, vec![missed(true)]);
        let due = rings.due(false);
        assert_eq!(due.len(), 1);
        assert_eq!(due[0].0, other);
        rings.set(&me(), vec![missed(false)]);
        assert!(rings.due(false).is_empty());
        // It stopped ringing with the window in front: nothing more of it; a call that rings later is told anew.
        rings.set(&me(), Vec::new());
        assert!(rings.due(false).is_empty());
        rings.set(&me(), vec![missed(false)]);
        assert_eq!(ids(rings.due(false)), ["c1"]);
    }
}
