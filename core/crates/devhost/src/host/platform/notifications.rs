// SPDX-License-Identifier: AGPL-3.0-only
//! A phone's notifications, as the core asks for them: one permission, which the system's question changes once, and
//! the list of what is shown. It answers as the fake back end's phone does (src/backend/fake/areas/notifications.ts):
//! asked for the first time, its owner allows.
//!
//! One double for both ports that read the permission (`Notifier`, `PermissionAsker`), since a phone has one answer.
//! A build with push asks through its push service instead (push.rs), which reads and changes the same answer.

use std::{
    sync::{Mutex, MutexGuard, PoisonError},
    time::{Duration, Instant},
};

use async_trait::async_trait;
use pc_domain::{
    notify::push::PushError,
    ports::{
        PermissionAsker,
        notifier::{ActionTitles, Delivered, Heard, LocalNotification, Notifier},
        push::Permission,
    },
};

pub(super) struct Notifications {
    permission: Mutex<Permission>,
    /// What the phone was given to show, each with when it shows: until then it waits, and can be taken away unseen.
    given: Mutex<Vec<(Instant, LocalNotification)>>,
    /// Who hears what the user does with a notification.
    heard: Mutex<Option<Heard>>,
}

fn lock<T>(of: &Mutex<T>) -> MutexGuard<'_, T> {
    of.lock().unwrap_or_else(PoisonError::into_inner)
}

impl Notifications {
    pub(super) fn new(permission: Permission) -> Self {
        Self {
            permission: Mutex::new(permission),
            given: Mutex::default(),
            heard: Mutex::default(),
        }
    }

    /// What holds now, without asking.
    pub(super) fn now(&self) -> Permission {
        *lock(&self.permission)
    }

    pub(super) fn allowed(&self) -> bool {
        self.now() == Permission::Granted
    }

    /// The system's question. It is shown once: afterwards the answer stands, as on both systems.
    pub(super) fn ask(&self) -> Permission {
        let mut now = lock(&self.permission);
        if *now == Permission::NotDetermined {
            *now = Permission::Granted;
        }
        *now
    }
}

#[async_trait]
impl Notifier for Notifications {
    /// Not being allowed to notify is no refusal: nothing is shown, and that is all.
    async fn show(&self, notification: LocalNotification) -> bool {
        if self.allowed() {
            let shows = Instant::now() + Duration::from_millis(notification.delay_ms.into());
            let mut given = lock(&self.given);
            // One with the id of a pending or delivered one replaces it.
            given.retain(|(_, there)| there.id != notification.id);
            given.push((shows, notification));
        }
        true
    }

    async fn remove_pending(&self, ids: Vec<String>) {
        let now = Instant::now();
        lock(&self.given).retain(|(shows, there)| *shows <= now || !ids.contains(&there.id));
    }

    async fn delivered(&self) -> Option<Vec<Delivered>> {
        let now = Instant::now();
        let delivered = lock(&self.given)
            .iter()
            .filter(|(shows, _)| *shows <= now)
            .map(|(_, there)| Delivered {
                id: there.id.clone(),
                route: Some(there.route.clone()),
                is_message: there.is_message,
                is_action_failure: there.is_action_failure,
            })
            .collect();
        Some(delivered)
    }

    async fn remove_delivered(&self, ids: Vec<String>) {
        let now = Instant::now();
        lock(&self.given).retain(|(shows, there)| *shows > now || !ids.contains(&there.id));
    }

    async fn set_badge_count(&self, _: u32) -> bool {
        true
    }

    async fn register_actions(&self, _: ActionTitles) {}

    async fn action_done(&self, _: String, _: bool) {}

    async fn permission(&self) -> Option<Permission> {
        Some(self.now())
    }

    async fn open_settings(&self) -> bool {
        true
    }

    async fn listen(&self, heard: Heard) {
        *lock(&self.heard) = Some(heard);
    }
}

#[async_trait]
impl PermissionAsker for Notifications {
    async fn permission(&self) -> Result<Option<Permission>, PushError> {
        Ok(Some(self.now()))
    }

    async fn request(&self) -> Result<Option<Permission>, PushError> {
        Ok(Some(self.ask()))
    }
}

#[cfg(test)]
mod tests {
    use pc_domain::ports::notifier::Route;

    use super::*;

    fn notification(id: &str, delay_ms: u32) -> LocalNotification {
        LocalNotification {
            id: id.to_owned(),
            thread_id: "a chat".to_owned(),
            title: "Ana".to_owned(),
            body: "Hello".to_owned(),
            delay_ms,
            timestamp_ms: 0,
            route: Route {
                account_ref: "mia".to_owned(),
                group_id_hex: "aa".to_owned(),
                notification_key: id.to_owned(),
                message_id_hex: None,
            },
            account_id_hex: "bb".to_owned(),
            is_mention: false,
            is_message: true,
            is_action_failure: false,
            is_group_conversation: false,
            public_title: String::new(),
            public_body: String::new(),
            channel_id: String::new(),
            channel_name: String::new(),
        }
    }

    async fn listed(phone: &Notifications) -> Vec<String> {
        let delivered = phone.delivered().await.expect("the phone says");
        delivered.into_iter().map(|there| there.id).collect()
    }

    #[tokio::test]
    async fn the_question_is_answered_once_and_the_answer_stands_for_both_ports() {
        let phone = Notifications::new(Permission::NotDetermined);
        let read = PermissionAsker::permission(&phone).await.expect("read");
        assert_eq!(read, Some(Permission::NotDetermined));
        assert_eq!(
            Notifier::permission(&phone).await,
            Some(Permission::NotDetermined)
        );
        // Its owner allows.
        let asked = phone.request().await.expect("asked");
        assert_eq!(asked, Some(Permission::Granted));
        assert_eq!(
            Notifier::permission(&phone).await,
            Some(Permission::Granted)
        );

        // One who refused is not asked again.
        let refused = Notifications::new(Permission::Denied);
        let asked = refused.request().await.expect("asked");
        assert_eq!(asked, Some(Permission::Denied));
        assert_eq!(
            Notifier::permission(&refused).await,
            Some(Permission::Denied)
        );
    }

    #[tokio::test]
    async fn a_phone_that_may_not_notify_shows_nothing_and_that_is_no_refusal() {
        let phone = Notifications::new(Permission::Denied);
        assert!(phone.show(notification("one", 0)).await);
        assert!(listed(&phone).await.is_empty());
    }

    #[tokio::test]
    async fn what_is_shown_is_in_the_list_until_it_is_taken_away_and_what_waits_is_not() {
        let phone = Notifications::new(Permission::Granted);
        assert!(phone.show(notification("now", 0)).await);
        assert!(phone.show(notification("later", 60_000)).await);
        assert_eq!(listed(&phone).await, ["now"]);
        // What is in the list is not pending, and what waits is not delivered.
        phone.remove_pending(vec!["now".to_owned()]).await;
        phone.remove_delivered(vec!["later".to_owned()]).await;
        assert_eq!(listed(&phone).await, ["now"]);
        // One with the same id replaces the one there is: this one shows at once.
        phone.remove_pending(vec!["later".to_owned()]).await;
        assert!(phone.show(notification("later", 0)).await);
        assert_eq!(listed(&phone).await, ["now", "later"]);
        phone.remove_delivered(vec!["now".to_owned()]).await;
        assert_eq!(listed(&phone).await, ["later"]);
    }
}
