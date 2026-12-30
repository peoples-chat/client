// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-mac/whitenoise-mac/Core/WorkspaceState+Notifications.swift
// (handleNotificationUpdate, notificationChatVerdict, rememberDeliveredNotificationKey) with the projection, policy and
// batching of whitenoise-ios/Shared (core/crates/domain/src/notify), and Session/NotificationResponseRouter.swift (one held click)
//! Which of MDK's notifications the computer shows while the app runs, and where a click on one goes.

use std::collections::{HashMap, HashSet, VecDeque};

use marmot_app::{NotificationTrigger, NotificationUpdate};
use serde::{Deserialize, Serialize};
use specta::Type;

use crate::{
    calls::missed::MissedCall,
    ipc::redact,
    notify::{
        ChatNotifyMode, ForegroundNotificationBatch, NotificationFocus, NotificationPresentation,
        NotificationPreviewMode, NotificationRoute, NotificationText,
        calls::{CallGate, missed_call_identifier, missed_call_notification},
        policy::{Gate, should_present},
        preferences::PreferencesSnapshot,
        projection::{make_presentation, notification_identifier},
        radio::{RadioNotified, Receiver, mark_by_radio},
    },
    people::nicknames::NicknameSnapshot,
};

/// How many notifications are remembered as shown, so that one MDK sends again is not shown twice. As White Noise for Mac.
pub const DELIVERED_KEY_LIMIT: usize = 256;
/// How many shown notifications keep where a click on them goes.
pub const ROUTE_LIMIT: usize = 256;

/// The chat the user has open in the page. Whether the app is in front is the window's.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct VisibleChat {
    pub account_ref: String,
    pub group_id_hex: String,
}

/// What the state of the chat allows a notification to show.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ChatVerdict {
    Ring,
    /// Shown with the generic words: the chat's state could not be read, and it may be an invitation not accepted yet.
    RingWithoutContent,
    /// Archived, or an invitation not accepted yet and this is not the invitation.
    Silence,
}

/// One row of the account's chats, as far as a notification asks.
#[derive(Clone, Copy, Debug)]
pub struct ChatState {
    pub archived: bool,
    pub pending_confirmation: bool,
}

/// The chat's verdict for an update. `chat` is None when the chat is not in the list or the list cannot be read.
pub fn chat_verdict(trigger: NotificationTrigger, chat: Option<ChatState>) -> ChatVerdict {
    let silences_pending_invite = trigger != NotificationTrigger::GroupInvite;
    match chat {
        Some(chat) if chat.archived || (silences_pending_invite && chat.pending_confirmation) => {
            ChatVerdict::Silence
        }
        Some(_) => ChatVerdict::Ring,
        // Unreadable rings: a notification the user wanted is worth more. A message rings without its words.
        None if trigger == NotificationTrigger::NewMessage => ChatVerdict::RingWithoutContent,
        None => ChatVerdict::Ring,
    }
}

/// What was read about one update.
pub struct Reads {
    /// The account's switch; None when it cannot be read, which shows nothing.
    pub local_notifications_enabled: Option<bool>,
    pub verdict: ChatVerdict,
    /// The chat's mode; None when it cannot be read, which is a mute.
    pub notify_mode: Option<ChatNotifyMode>,
    /// What the accounts of this device call others (`people/nicknames.rs`).
    pub names: NicknameSnapshot,
}

/// A notification to give the page after `delay_ms`, unless a newer one of its chat came meanwhile.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Scheduled {
    pub presentation: NotificationPresentation,
    pub delay_ms: u64,
    pub generation: u64,
}

/// The notifications while the app runs.
#[derive(Default)]
pub struct Deliveries {
    batch: ForegroundNotificationBatch,
    delivered: HashSet<String>,
    delivered_order: VecDeque<String>,
    generations: HashMap<String, u64>,
    next_generation: u64,
    routes: HashMap<String, NotificationRoute>,
    route_order: VecDeque<String>,
    visible: Option<VisibleChat>,
    /// The radio texts told, so that their relay copies are not (#1047).
    by_radio: RadioNotified,
}

impl Deliveries {
    pub fn set_visible(&mut self, visible: Option<VisibleChat>) {
        self.visible = visible;
    }

    /// Whether `update` is shown, and how. The account's own, one shown already, an account whose notifications are off
    /// or cannot be read, an archived chat, a chat whose mode holds it back, and the chat on screen while the app is in
    /// front show nothing.
    pub fn admit(
        &mut self,
        update: &NotificationUpdate,
        reads: &Reads,
        preferences: &PreferencesSnapshot,
        app_active: bool,
        now_ms: i64,
    ) -> Option<Scheduled> {
        // The relay copy of a radio text told already (#1047).
        if self.by_radio.is_relay_copy(update) {
            return None;
        }
        self.decide(update, reads, preferences, app_active, now_ms, false)
    }

    /// A text that came over the radio ([`radio_update`](crate::notify::radio::radio_update)): as MDK's, with "· by radio"
    /// after its title. Told once: neither the same packet again nor its relay copy is.
    pub fn admit_by_radio(
        &mut self,
        update: &NotificationUpdate,
        reads: &Reads,
        preferences: &PreferencesSnapshot,
        app_active: bool,
        now_ms: i64,
    ) -> Option<Scheduled> {
        let message = update.message_id_hex.as_deref()?;
        if !self.by_radio.remember(&update.account_ref, message) {
            return None;
        }
        self.decide(update, reads, preferences, app_active, now_ms, true)
    }

    fn decide(
        &mut self,
        update: &NotificationUpdate,
        reads: &Reads,
        preferences: &PreferencesSnapshot,
        app_active: bool,
        now_ms: i64,
        by_radio: bool,
    ) -> Option<Scheduled> {
        if update.is_from_self {
            return None;
        }
        let key = notification_identifier(update);
        if self.delivered.contains(&key) || reads.local_notifications_enabled != Some(true) {
            return None;
        }
        if reads.verdict == ChatVerdict::Silence {
            return None;
        }
        let gate = Gate {
            local_notifications_enabled: true,
            is_archived: false,
            notify_mode: reads.notify_mode.unwrap_or(ChatNotifyMode::Nothing),
            is_mention: update.is_mention,
            mentions_break_through_mute: preferences.mentions_break_through_mute(),
        };
        let focus = self.focus(app_active);
        if !should_present(gate, &focus, &update.account_ref, &update.group_id_hex) {
            return None;
        }
        let preview_mode = match reads.verdict {
            ChatVerdict::RingWithoutContent => NotificationPreviewMode::Generic,
            _ => preferences.preview_mode(),
        };
        let nickname = |receiver: &str, person: &str| reads.names.of(receiver, person);
        let mut presentation = make_presentation(update, &nickname, preview_mode)?;
        if by_radio {
            presentation = mark_by_radio(presentation, preview_mode);
        }
        self.remember(key);
        let plan = self.batch.schedule(presentation, now_ms, preview_mode);
        self.next_generation += 1;
        let generation = self.next_generation;
        self.generations
            .insert(plan.presentation.identifier.clone(), generation);
        Some(Scheduled {
            delay_ms: u64::try_from(plan.delay_ms).unwrap_or(0),
            presentation: plan.presentation,
            generation,
        })
    }

    /// A missed call ([`missed_call_notification`]): behind the account's "Notify me about calls", the chat's state and
    /// mode and the chat on screen, as a message is; shown at once, and once.
    #[allow(clippy::too_many_arguments)]
    pub fn admit_missed_call(
        &mut self,
        receiver: &Receiver,
        missed: &MissedCall,
        sender_name: Option<&str>,
        calls_on: bool,
        verdict: ChatVerdict,
        notify_mode: Option<ChatNotifyMode>,
        preferences: &PreferencesSnapshot,
        app_active: bool,
    ) -> Option<Scheduled> {
        let key = missed_call_identifier(&receiver.account_ref, &missed.call_id);
        if self.delivered.contains(&key) {
            return None;
        }
        let preview_mode = match verdict {
            ChatVerdict::RingWithoutContent => NotificationPreviewMode::Generic,
            _ => preferences.preview_mode(),
        };
        let gate = CallGate {
            calls_on,
            archived: verdict == ChatVerdict::Silence,
            notify_mode: notify_mode.unwrap_or(ChatNotifyMode::Nothing),
        };
        let presentation = missed_call_notification(
            receiver,
            missed,
            sender_name,
            gate,
            &self.focus(app_active),
            preview_mode,
        )?;
        self.remember(key);
        self.next_generation += 1;
        let generation = self.next_generation;
        self.generations
            .insert(presentation.identifier.clone(), generation);
        Some(Scheduled {
            presentation,
            delay_ms: 0,
            generation,
        })
    }

    fn focus(&self, app_active: bool) -> NotificationFocus {
        NotificationFocus {
            app_active,
            account_ref: self.visible.as_ref().map(|chat| chat.account_ref.clone()),
            group_id_hex: self.visible.as_ref().map(|chat| chat.group_id_hex.clone()),
        }
    }

    /// Whether a scheduled notification is still the newest of its chat. Then a click on it is remembered.
    pub fn due(&mut self, presentation: &NotificationPresentation, generation: u64) -> bool {
        if self.generations.get(&presentation.identifier) != Some(&generation) {
            return false;
        }
        self.generations.remove(&presentation.identifier);
        let identifier = presentation.identifier.clone();
        if self
            .routes
            .insert(identifier.clone(), presentation.route.clone())
            .is_none()
        {
            self.route_order.push_back(identifier);
        }
        while self.route_order.len() > ROUTE_LIMIT {
            if let Some(oldest) = self.route_order.pop_front() {
                self.routes.remove(&oldest);
            }
        }
        true
    }

    /// Where a click on the notification goes.
    pub fn route(&self, identifier: &str) -> Option<NotificationRoute> {
        self.routes.get(identifier).cloned()
    }

    fn remember(&mut self, key: String) {
        if !self.delivered.insert(key.clone()) {
            return;
        }
        self.delivered_order.push_back(key);
        while self.delivered_order.len() > DELIVERED_KEY_LIMIT {
            if let Some(oldest) = self.delivered_order.pop_front() {
                self.delivered.remove(&oldest);
            }
        }
    }
}

/// The notification the page asks to show, in its own words.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ShownNotification {
    pub identifier: String,
    pub title: String,
    pub body: String,
}

/// A notification is due: the page words it in the user's language and gives it back with `showDesktopNotification`.
/// Every name in it is chosen. Where a click on it goes is kept here, by its id.
#[derive(Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct DesktopNotificationDue {
    /// Shown again under the same id, it replaces the one before.
    pub identifier: String,
    pub title: NotificationText,
    pub body: NotificationText,
}
redact!(DesktopNotificationDue);

impl From<NotificationPresentation> for DesktopNotificationDue {
    fn from(presentation: NotificationPresentation) -> Self {
        Self {
            identifier: presentation.identifier,
            title: presentation.title,
            body: presentation.body,
        }
    }
}

/// The user clicked a notification. `takeOpenedNotification` has where it goes.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct DesktopNotificationOpened {}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::notify::{
        NotificationText,
        fixtures::{ME, update},
        preferences::PreferencesStore,
    };

    fn preferences() -> PreferencesSnapshot {
        let folder = tempfile::tempdir().expect("folder");
        let store = PreferencesStore::in_folder(folder.path());
        store
            .set_preview_mode(NotificationPreviewMode::SenderAndMessage)
            .expect("write");
        store.snapshot()
    }

    fn reads() -> Reads {
        Reads {
            local_notifications_enabled: Some(true),
            verdict: ChatVerdict::Ring,
            notify_mode: Some(ChatNotifyMode::All),
            names: NicknameSnapshot::default(),
        }
    }

    #[test]
    fn a_message_is_shown_once_after_the_batch_window() {
        let mut deliveries = Deliveries::default();
        let message = update("g1", "m1", 10);
        let shown = deliveries
            .admit(&message, &reads(), &preferences(), false, 1_000)
            .expect("shown");
        assert_eq!(shown.delay_ms, 2_000);
        assert!(matches!(
            shown.presentation.body,
            NotificationText::SenderSaid { .. }
        ));
        assert_eq!(
            deliveries.admit(&message, &reads(), &preferences(), false, 1_100),
            None
        );
        assert!(deliveries.due(&shown.presentation, shown.generation));
        let route = deliveries
            .route(&shown.presentation.identifier)
            .expect("route");
        assert_eq!(
            (route.group_id_hex.as_str(), route.message_id_hex.as_deref()),
            ("g1", Some("m1"))
        );
    }

    /// Alice's text over the radio in the direct chat "dm" (#1047).
    fn radio_text(message: &str) -> NotificationUpdate {
        use crate::{
            notify::radio::{Receiver, radio_update},
            radio::ReceivedText,
        };
        let received = ReceivedText {
            chat_id: "dm".into(),
            sender: crate::notify::fixtures::ALICE.into(),
            message_id: message.into(),
            text: "at the hut".into(),
            sent_at: 1_700_000_000,
            key_number: 1,
            counter: 1,
        };
        let me = Receiver {
            account_ref: "me".into(),
            account_id_hex: ME.into(),
        };
        radio_update(&me, &received, Some("Alice".into()))
    }

    /// The page words a notification and puts no name into it: the account's name for the sender is in it already.
    #[test]
    fn a_message_names_its_sender_as_the_receiving_account_named_them() {
        use crate::{
            notify::{fixtures::ALICE, text::NotificationName},
            people::nicknames::Nicknames,
        };
        let folder = tempfile::tempdir().expect("folder");
        let names = Nicknames::in_folder(folder.path());
        names.set(ME, ALICE, "Ali from work").expect("write");
        names.set(ALICE, ALICE, "Not mine").expect("write");
        let named = Reads {
            names: names.snapshot(),
            ..reads()
        };
        let shown = Deliveries::default()
            .admit(&update("g1", "m1", 10), &named, &preferences(), false, 0)
            .expect("shown");
        let nickname = NotificationName::Name("Ali from work".into());
        assert_eq!(shown.presentation.sender_name, Some(nickname.clone()));
        assert!(matches!(
            shown.presentation.body,
            NotificationText::SenderSaid { sender, .. } if sender == nickname
        ));
    }

    #[test]
    fn a_radio_text_is_shown_once_by_radio_and_a_click_opens_its_chat() {
        let mut deliveries = Deliveries::default();
        let shown = deliveries
            .admit_by_radio(&radio_text("r1"), &reads(), &preferences(), false, 1_000)
            .expect("shown");
        assert_eq!(shown.presentation.title.english(), "Alice · by radio");
        assert_eq!(shown.presentation.body.english(), "at the hut");
        assert_eq!(
            deliveries.admit_by_radio(&radio_text("r1"), &reads(), &preferences(), false, 1_100),
            None
        );
        assert!(deliveries.due(&shown.presentation, shown.generation));
        let route = deliveries
            .route(&shown.presentation.identifier)
            .expect("route");
        assert_eq!(
            (route.group_id_hex.as_str(), route.message_id_hex.as_deref()),
            ("dm", Some("r1"))
        );
    }

    #[test]
    fn the_relay_copy_of_a_radio_text_is_not_shown_again() {
        let mut deliveries = Deliveries::default();
        assert!(
            deliveries
                .admit_by_radio(&radio_text("ab01"), &reads(), &preferences(), false, 0)
                .is_some()
        );
        let copy = update("dm", "AB01", 1_700_000_000_000);
        assert_eq!(
            deliveries.admit(&copy, &reads(), &preferences(), false, 600_000),
            None
        );
        assert!(
            deliveries
                .admit(
                    &update("dm", "cd02", 1),
                    &reads(),
                    &preferences(),
                    false,
                    600_100
                )
                .is_some()
        );
    }

    #[test]
    fn a_radio_text_in_a_muted_chat_is_not_shown_nor_its_relay_copy() {
        let mut deliveries = Deliveries::default();
        let muted = Reads {
            notify_mode: Some(ChatNotifyMode::Nothing),
            ..reads()
        };
        assert_eq!(
            deliveries.admit_by_radio(&radio_text("r1"), &muted, &preferences(), false, 0),
            None
        );
        assert_eq!(
            deliveries.admit(
                &update("dm", "r1", 1),
                &reads(),
                &preferences(),
                false,
                1_000
            ),
            None
        );
    }

    #[test]
    fn a_newer_message_of_the_chat_replaces_the_one_waiting() {
        let mut deliveries = Deliveries::default();
        let first = deliveries
            .admit(&update("g1", "m1", 10), &reads(), &preferences(), false, 0)
            .expect("first");
        let second = deliveries
            .admit(
                &update("g1", "m2", 20),
                &reads(),
                &preferences(),
                false,
                500,
            )
            .expect("second");
        assert_eq!(
            second.presentation.body,
            NotificationText::NewMessages { count: 2 }
        );
        assert!(!deliveries.due(&first.presentation, first.generation));
        assert!(deliveries.due(&second.presentation, second.generation));
    }

    #[test]
    fn what_is_held_back_is_not_shown() {
        let prefs = preferences();
        let mut own = update("g1", "m1", 1);
        own.is_from_self = true;
        let off = Reads {
            local_notifications_enabled: Some(false),
            ..reads()
        };
        let unreadable_switch = Reads {
            local_notifications_enabled: None,
            ..reads()
        };
        let archived = Reads {
            verdict: ChatVerdict::Silence,
            ..reads()
        };
        let unreadable_mode = Reads {
            notify_mode: None,
            ..reads()
        };
        let mentions = Reads {
            notify_mode: Some(ChatNotifyMode::MentionsOnly),
            ..reads()
        };
        let mut deliveries = Deliveries::default();
        assert_eq!(deliveries.admit(&own, &reads(), &prefs, false, 0), None);
        for held in [off, unreadable_switch, archived, unreadable_mode, mentions] {
            assert_eq!(
                deliveries.admit(&update("g1", "m2", 1), &held, &prefs, false, 0),
                None
            );
        }
    }

    #[test]
    fn the_chat_on_screen_is_quiet_only_while_the_app_is_in_front() {
        let prefs = preferences();
        let mut deliveries = Deliveries::default();
        deliveries.set_visible(Some(VisibleChat {
            account_ref: "me".into(),
            group_id_hex: "g1".into(),
        }));
        assert_eq!(
            deliveries.admit(&update("g1", "m1", 1), &reads(), &prefs, true, 0),
            None
        );
        assert!(
            deliveries
                .admit(&update("g2", "m2", 1), &reads(), &prefs, true, 0)
                .is_some()
        );
        assert!(
            deliveries
                .admit(&update("g1", "m3", 1), &reads(), &prefs, false, 0)
                .is_some()
        );
    }

    #[test]
    fn an_unreadable_chat_rings_without_its_words() {
        let mut deliveries = Deliveries::default();
        let without = Reads {
            verdict: ChatVerdict::RingWithoutContent,
            ..reads()
        };
        let shown = deliveries
            .admit(&update("g1", "m1", 1), &without, &preferences(), false, 0)
            .expect("shown");
        assert_eq!(shown.presentation.title, NotificationText::AppName);
        assert_eq!(
            shown.presentation.body,
            NotificationText::NewEncryptedMessage
        );
        assert_eq!(shown.presentation.account_id_hex, ME);
    }

    #[test]
    fn archived_chats_and_invitations_not_accepted_are_silent_except_the_invitation() {
        use NotificationTrigger::{GroupInvite, MadeAdmin, NewMessage};
        let pending = ChatState {
            archived: false,
            pending_confirmation: true,
        };
        let archived = ChatState {
            archived: true,
            pending_confirmation: false,
        };
        let open = ChatState {
            archived: false,
            pending_confirmation: false,
        };
        assert_eq!(
            chat_verdict(NewMessage, Some(pending)),
            ChatVerdict::Silence
        );
        assert_eq!(chat_verdict(MadeAdmin, Some(pending)), ChatVerdict::Silence);
        assert_eq!(chat_verdict(GroupInvite, Some(pending)), ChatVerdict::Ring);
        assert_eq!(
            chat_verdict(GroupInvite, Some(archived)),
            ChatVerdict::Silence
        );
        assert_eq!(chat_verdict(NewMessage, Some(open)), ChatVerdict::Ring);
        assert_eq!(
            chat_verdict(NewMessage, None),
            ChatVerdict::RingWithoutContent
        );
        assert_eq!(chat_verdict(MadeAdmin, None), ChatVerdict::Ring);
    }

    fn missed() -> MissedCall {
        MissedCall {
            call_id: "c1".into(),
            group_id_hex: "dm".into(),
            peer_account_id_hex: crate::notify::fixtures::ALICE.into(),
            video: false,
            invited_at_ms: 5,
        }
    }

    fn me() -> Receiver {
        Receiver {
            account_ref: "me".into(),
            account_id_hex: ME.into(),
        }
    }

    #[test]
    fn a_missed_call_is_shown_at_once_and_once_and_a_click_opens_its_chat() {
        let mut deliveries = Deliveries::default();
        let prefs = preferences();
        let admit = |deliveries: &mut Deliveries, verdict| {
            deliveries.admit_missed_call(
                &me(),
                &missed(),
                Some("Alice"),
                true,
                verdict,
                Some(ChatNotifyMode::All),
                &prefs,
                false,
            )
        };
        let shown = admit(&mut deliveries, ChatVerdict::Ring).expect("shown");
        assert_eq!(shown.delay_ms, 0);
        assert_eq!(shown.presentation.title.english(), "Missed call from Alice");
        assert_eq!(admit(&mut deliveries, ChatVerdict::Ring), None, "once");
        assert!(deliveries.due(&shown.presentation, shown.generation));
        let route = deliveries
            .route(&shown.presentation.identifier)
            .expect("route");
        assert_eq!(
            (route.group_id_hex.as_str(), route.message_id_hex.as_deref()),
            ("dm", None)
        );
    }

    #[test]
    fn a_missed_call_waits_on_the_switch_the_chat_s_state_and_mode_and_the_chat_on_screen() {
        let prefs = preferences();
        let try_with = |calls_on, verdict, mode, visible: Option<&str>, active| {
            let mut deliveries = Deliveries::default();
            deliveries.set_visible(visible.map(|group| VisibleChat {
                account_ref: "me".into(),
                group_id_hex: group.into(),
            }));
            deliveries.admit_missed_call(
                &me(),
                &missed(),
                Some("Alice"),
                calls_on,
                verdict,
                mode,
                &prefs,
                active,
            )
        };
        let all = Some(ChatNotifyMode::All);
        assert!(try_with(false, ChatVerdict::Ring, all, None, false).is_none());
        assert!(try_with(true, ChatVerdict::Silence, all, None, false).is_none());
        let muted = Some(ChatNotifyMode::Nothing);
        assert!(try_with(true, ChatVerdict::Ring, muted, None, false).is_none());
        assert!(try_with(true, ChatVerdict::Ring, None, None, false).is_none());
        assert!(try_with(true, ChatVerdict::Ring, all, Some("dm"), true).is_none());
        assert!(try_with(true, ChatVerdict::Ring, all, Some("dm"), false).is_some());
        let unreadable = try_with(true, ChatVerdict::RingWithoutContent, all, None, false)
            .expect("shown without who");
        assert_eq!(unreadable.presentation.title.english(), "peoples.chat");
        assert_eq!(unreadable.presentation.body.english(), "Missed call");
    }

    #[test]
    fn the_memory_of_shown_notifications_is_bounded() {
        let prefs = preferences();
        let mut deliveries = Deliveries::default();
        for index in 0..=DELIVERED_KEY_LIMIT {
            deliveries.admit(
                &update(&format!("g{index}"), "m", 1),
                &reads(),
                &prefs,
                false,
                i64::try_from(index).expect("index") * 10_000,
            );
        }
        assert_eq!(deliveries.delivered.len(), DELIVERED_KEY_LIMIT);
        // The oldest may come again.
        assert!(
            deliveries
                .admit(&update("g0", "m", 1), &reads(), &prefs, false, i64::MAX / 2)
                .is_some()
        );
    }
}
