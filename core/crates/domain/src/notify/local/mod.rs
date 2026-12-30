// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Core/AppNotifications.swift (present, the tap, the read
// cleanup, the failure toast) and Core/NotificationCoordinator.swift (the subscription, its retries from one second to
// a minute, "Notifications unavailable" once until an update comes)
//! A phone's notifications while the app runs: MDK's notifications become the phone's, a read takes them away, and a
//! tap opens its chat. The phone that shows them is the port `Notifier`. See plugins/notify/README.md.

mod act;
pub(crate) mod badge;

use std::{
    collections::HashSet,
    sync::{Arc, Mutex, MutexGuard, OnceLock, PoisonError},
    time::Duration,
};

use serde::{Deserialize, Serialize};
use specta::Type;

use super::{
    NotificationFocus, NotificationRoute,
    actions::{self, ActionFailure, operation},
    preferences::PreferencesSnapshot,
    presenter::{Presenter, delivered_after_read, route_of},
    radio::Receiver,
    state as notify_state,
    wake::StorageReads,
};
use crate::{
    accounts::Accounts,
    calls::missed::MissedCall,
    executor,
    people::nicknames,
    ports::{
        CoreEvent, EventSink,
        notifier::{Heard, Notifier, NotifierEvent, ProcessPoster},
    },
    runtime::{AppRuntime, OpenRuntime, RuntimePhase},
    subscriptions::{Received, SubscriptionSource},
};

pub use act::{ActionLease, ActionRun, Mdk, lease_for_action, run_action};

/// The first wait before the subscription is tried again, and the longest.
const RETRY_FIRST: Duration = Duration::from_secs(1);
const RETRY_LAST: Duration = Duration::from_secs(60);

/// The user opened a notification. `takeNotificationRoutes` has where it goes.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct NotificationOpened {}

/// Something the user is told about, in a toast.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum NotificationProblemKind {
    /// MDK's notifications could not be followed. Sent once until one comes again.
    Unavailable,
    /// The phone did not take a notification.
    Failed,
    /// A reply from a notification was not sent: "Reply not sent".
    ReplyNotSent,
    /// Mark as read from a notification did not happen: "Couldn't mark as read".
    MarkReadFailed,
    /// A reply from a notification was too long, and nothing was sent: "Message too long".
    ReplyTooLong,
}

impl From<ActionFailure> for NotificationProblemKind {
    fn from(failure: ActionFailure) -> Self {
        match failure {
            ActionFailure::ReplyNotSent => Self::ReplyNotSent,
            ActionFailure::MarkReadFailed => Self::MarkReadFailed,
            ActionFailure::ReplyTooLong => Self::ReplyTooLong,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct NotificationProblem {
    pub kind: NotificationProblemKind,
}

/// Where a notification of this process goes.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Sink {
    /// The page's phone, once the app runs: with the page, and after it in the same process.
    Page,
    /// The process's poster, before the app runs in it.
    Process,
    /// Neither: a desktop system, the tests, a phone before the core's start. Nothing is decided, nothing shown.
    Nowhere,
}

impl Sink {
    /// The page's phone when there is one; both post to the same place, under the same ids.
    pub fn choose(page: bool, process: bool) -> Self {
        match (page, process) {
            (true, _) => Self::Page,
            (false, true) => Self::Process,
            (false, false) => Self::Nowhere,
        }
    }
}

/// What became of one of MDK's notifications.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Delivery {
    Shown(Sink),
    /// The rules hold it back: one's own, local notifications off, archived, muted, the chat on screen.
    HeldBack,
    /// The phone refused it.
    Failed(Sink),
    /// No way to show it in this process.
    Nowhere,
}

/// The phone a page shows them on, and where the page is told what went wrong.
#[derive(Clone)]
struct Page {
    notifier: Arc<dyn Notifier>,
    events: Arc<dyn EventSink>,
}

impl Page {
    fn problem(&self, kind: NotificationProblemKind) {
        self.events
            .tell(CoreEvent::NotificationProblem(NotificationProblem { kind }));
    }
}

/// What the notifications keep while the app runs. Until the start of a phone's core, or a process poster on Android,
/// the phone is told nothing: so on a desktop system, and in tests. Whoever runs the core can make it before the core
/// and give it to the builder, one for the process: the page and Android's background connection then share it, so one
/// follower serves both, and what one schedules the other can take away.
#[derive(Clone, Default)]
pub struct LocalNotifications {
    presenter: Arc<Mutex<Presenter>>,
    page: Arc<OnceLock<Page>>,
    /// One action at a time, as White Noise's queue: two would open and close runtimes over the same folder at once.
    actions: Arc<tokio::sync::Mutex<()>>,
    /// How a process without the page shows them.
    process_poster: Arc<OnceLock<Arc<dyn ProcessPoster>>>,
    /// Set once MDK's notifications are followed: never twice, or each would show twice.
    following: Arc<OnceLock<()>>,
    /// How many of MDK's notifications were handled. A push's try waits for one (White Noise's notification drain).
    handled: Arc<tokio::sync::watch::Sender<u64>>,
}

impl LocalNotifications {
    /// How a process without the page shows them. The first one stays.
    pub fn attach_process_poster(&self, poster: Arc<dyn ProcessPoster>) -> bool {
        self.process_poster.set(poster).is_ok()
    }

    pub fn sink(&self) -> Sink {
        Sink::choose(
            self.page.get().is_some(),
            self.process_poster.get().is_some(),
        )
    }

    /// A phone's page is there, with the phone that shows them: from now on they are shown on it, a tap is kept for
    /// the page, an action is carried out, and the app icon's badge follows the unread totals. MDK's notifications are
    /// followed from now on unless they are already. Where the system closes the runtime in the background (iOS,
    /// `suspends`), an action that comes then runs on a short runtime of its own.
    pub(crate) fn launch(
        &self,
        runtime: AppRuntime,
        accounts: Accounts,
        notifier: Arc<dyn Notifier>,
        events: Arc<dyn EventSink>,
        suspends: bool,
    ) {
        let _ = self.page.set(Page {
            notifier: Arc::clone(&notifier),
            events,
        });
        // The app icon's badge, where the phone has one.
        executor::spawn(badge::follow(
            runtime.clone(),
            accounts,
            Arc::clone(&notifier),
        ));
        let notifications = self.clone();
        executor::spawn(async move {
            let heard: Heard = {
                let (notifications, runtime) = (notifications.clone(), runtime.clone());
                Box::new(move |event| notifications.heard(&runtime, event, suspends))
            };
            // Before the first notification, so that it offers them. Without them a notification has no actions.
            notifier.register_actions(actions::action_titles()).await;
            // Without it a tap opens the app but not the chat.
            notifier.listen(heard).await;
            // On Android the background connection may follow them already, in this process, from before the page.
            notifications.follow_once(runtime);
        });
    }

    /// The user did something with a notification.
    fn heard(&self, runtime: &AppRuntime, event: NotifierEvent, suspends: bool) {
        match event {
            NotifierEvent::Tapped { route } => {
                self.presenter().tapped(route_of(route));
                if let Some(page) = self.page.get() {
                    page.events
                        .tell(CoreEvent::NotificationOpened(NotificationOpened {}));
                }
            }
            NotifierEvent::Action {
                id,
                kind,
                route,
                text,
                context,
                background_time_remaining,
            } => {
                let operation = operation(kind, text.as_deref(), route);
                executor::spawn(act::act(
                    self.clone(),
                    runtime.clone(),
                    id,
                    operation,
                    context,
                    background_time_remaining,
                    suspends,
                ));
            }
        }
    }

    /// Follows MDK's notifications while `runtime` runs, from now on, for the life of the process: whoever starts it
    /// first, the page or Android's background connection. False when it is followed already.
    pub fn follow_once(&self, runtime: AppRuntime) -> bool {
        if !self.claim_following() {
            return false;
        }
        executor::spawn(follow(runtime, self.clone()));
        true
    }

    /// Follows how many of MDK's notifications were handled, from the start of the process.
    pub fn handled(&self) -> tokio::sync::watch::Receiver<u64> {
        self.handled.subscribe()
    }

    /// True for the first caller only, in the whole process.
    fn claim_following(&self) -> bool {
        self.following.set(()).is_ok()
    }

    /// What the rules keep: what waits, what was opened, which chat is on screen.
    pub fn presenter(&self) -> MutexGuard<'_, Presenter> {
        self.presenter
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
    }

    pub fn take_routes(&self) -> Vec<NotificationRoute> {
        self.presenter().take_routes()
    }

    /// MDK confirmed a read of `message_id_hex` in a chat of the account: its notifications that are read go.
    pub fn after_read(
        &self,
        account_ref: String,
        group_id_hex: String,
        message_id_hex: String,
        still_has_unread: Option<bool>,
    ) {
        let Some(page) = self.page.get().cloned() else {
            return;
        };
        let read = HashSet::from([message_id_hex]);
        let pending = self.presenter().pending_after_read(
            &account_ref,
            &group_id_hex,
            &read,
            still_has_unread,
        );
        executor::spawn(async move {
            let notifier = page.notifier;
            if !pending.is_empty() {
                notifier.remove_pending(pending).await;
            }
            let Some(delivered) = notifier.delivered().await else {
                return;
            };
            let ids = delivered_after_read(
                &delivered,
                &account_ref,
                &group_id_hex,
                &read,
                still_has_unread == Some(false),
            );
            if !ids.is_empty() {
                notifier.remove_delivered(ids).await;
            }
        });
    }

    /// An account signs out or is removed.
    pub fn account_left(&self, account_ref: &str) {
        let pending = self.presenter().account_left(account_ref);
        self.remove_pending(pending);
    }

    /// The device's preview mode changed.
    pub fn preview_changed(&self) {
        let pending = self.presenter().preview_changed();
        self.remove_pending(pending);
    }

    /// The page says which chat is on screen, and whether the app is.
    pub fn set_focus(&self, focus: NotificationFocus) {
        let pending = self.presenter().set_focus(focus);
        self.remove_pending(pending);
    }

    fn remove_pending(&self, ids: Vec<String>) {
        let Some(page) = self.page.get().cloned() else {
            return;
        };
        if ids.is_empty() {
            return;
        }
        executor::spawn(async move {
            page.notifier.remove_pending(ids).await;
        });
    }
}

/// Subscribes while the runtime runs, and again after a failure, waiting longer each time.
async fn follow(runtime: AppRuntime, notifications: LocalNotifications) {
    let mut states = runtime.subscribe();
    let mut retry = RETRY_FIRST;
    let mut told = false;
    loop {
        while states.borrow_and_update().phase != RuntimePhase::Running {
            if states.changed().await.is_err() {
                return;
            }
        }
        let opened = runtime
            .lease()
            .ok()
            .map(|lease| lease.runtime.subscribe_notifications());
        let failed = match opened {
            // Not running any more: wait for it.
            None => continue,
            Some(Err(_)) => true,
            Some(Ok(mut subscription)) => loop {
                match SubscriptionSource::recv(&mut subscription).await {
                    Received::Item(update) => {
                        retry = RETRY_FIRST;
                        told = false;
                        deliver(&runtime, &notifications, update, false).await;
                        notifications.handled.send_modify(|handled| *handled += 1);
                    }
                    Received::Failed(_) => {}
                    // The runtime stops: the phase changes at once.
                    Received::Ended(None) => break false,
                    Received::Ended(Some(_)) => break true,
                }
            },
        };
        // Told on the page; without one, there is nobody to tell.
        if failed
            && !told
            && let Some(page) = notifications.page.get()
        {
            told = true;
            page.problem(NotificationProblemKind::Unavailable);
        }
        tokio::select! {
            () = tokio::time::sleep(retry) => {}
            changed = states.changed() => if changed.is_err() { return },
        }
        retry = (retry * 2).min(RETRY_LAST);
    }
}

/// A text that came over the radio (#1047): shown as MDK's messages are, marked, once. Nothing before a phone's core
/// starts, and nothing on a computer, whose notifications are the desktop integration's.
pub(crate) async fn radio_text(
    runtime: &AppRuntime,
    notifications: &LocalNotifications,
    update: marmot_app::NotificationUpdate,
) {
    if notifications.page.get().is_none() {
        return;
    }
    deliver(runtime, notifications, update, true).await;
}

/// A missed call (design audit P3), decided as MDK's messages are, with the account's "Notify me about calls".
pub(crate) async fn missed_call(
    runtime: &AppRuntime,
    notifications: &LocalNotifications,
    receiver: Receiver,
    missed: MissedCall,
    sender_name: Option<String>,
) {
    let Some(page) = notifications.page.get().cloned() else {
        return;
    };
    let Ok(lease) = runtime.lease() else {
        return;
    };
    let open = OpenRuntime::clone(&lease);
    drop(lease);
    let preferences =
        notify_state::store(runtime).map_or(PreferencesSnapshot(None), |store| store.snapshot());
    let deciding = notifications.clone();
    let decided = executor::spawn_blocking(move || {
        let reads = StorageReads::new(&open);
        deciding.presenter().present_missed_call(
            &receiver,
            &missed,
            sender_name.as_deref(),
            &preferences,
            &reads,
            now_ms(),
        )
    })
    .await;
    let Ok(Some(notification)) = decided else {
        return;
    };
    if !page.notifier.show(notification).await {
        page.problem(NotificationProblemKind::Failed);
    }
}

/// Decides about one of MDK's notifications on the process's own state (the runtime, the preferences file, the
/// presenter), and shows it where this process can: on the page's phone, or without the page through the process's
/// poster. Only the page is told of a failure.
pub async fn deliver(
    runtime: &AppRuntime,
    notifications: &LocalNotifications,
    update: marmot_app::NotificationUpdate,
    by_radio: bool,
) -> Delivery {
    let sink = notifications.sink();
    if sink == Sink::Nowhere {
        return Delivery::Nowhere;
    }
    let Ok(lease) = runtime.lease() else {
        return Delivery::HeldBack;
    };
    let open = OpenRuntime::clone(&lease);
    drop(lease);
    let preferences =
        notify_state::store(runtime).map_or(PreferencesSnapshot(None), |store| store.snapshot());
    let names = nicknames::snapshot_of(runtime);
    let deciding = notifications.clone();
    // MDK's reads touch storage.
    let decided = executor::spawn_blocking(move || {
        let reads = StorageReads::new(&open).named(names);
        let mut presenter = deciding.presenter();
        if by_radio {
            presenter.present_by_radio(&update, &preferences, &reads, now_ms())
        } else {
            presenter.present(&update, &preferences, &reads, now_ms())
        }
    })
    .await;
    let Ok(Some(notification)) = decided else {
        return Delivery::HeldBack;
    };
    let shown = match (
        sink,
        notifications.page.get(),
        notifications.process_poster.get(),
    ) {
        (Sink::Page, Some(page), _) => page.notifier.show(notification).await,
        (Sink::Process, _, Some(poster)) => {
            // JNI, and the thread attached to Java for it: not on the runtime's workers.
            let poster = Arc::clone(poster);
            executor::spawn_blocking(move || poster.show(notification))
                .await
                .unwrap_or(false)
        }
        _ => false,
    };
    if shown {
        return Delivery::Shown(sink);
    }
    if let Some(page) = notifications.page.get() {
        page.problem(NotificationProblemKind::Failed);
    }
    Delivery::Failed(sink)
}

fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |since| {
            i64::try_from(since.as_millis()).unwrap_or(i64::MAX)
        })
}

#[cfg(test)]
#[path = "tests.rs"]
mod tests;

/// In a process without the page, over a real runtime and a relay in this process.
#[cfg(test)]
mod process_tests;
