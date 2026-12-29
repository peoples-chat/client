// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Core/AppNotifications.swift (present, the tap, the read
// cleanup, the failure toast) and Core/NotificationCoordinator.swift (the subscription, its retries from one second to
// a minute, "Notifications unavailable" once until an update comes)
//! The plugin `notify` while the app runs on a phone: MDK's notifications become the phone's, a read takes them away,
//! and a tap opens its chat. See plugins/notify/README.md.

#[cfg(target_os = "android")]
pub(crate) mod android;
pub(crate) mod badge;
pub(crate) mod convert;

use std::{
    collections::HashSet,
    future::Future,
    sync::{Arc, Mutex, MutexGuard, OnceLock, PoisonError, atomic::AtomicBool},
    time::{Duration, Instant},
};

use serde::{Deserialize, Serialize};
use specta::Type;
use tauri::{AppHandle, Manager};
use tauri_plugin_notify::{ActionContext, LocalNotification, NativeEvent, NotifyExt};
use tauri_specta::Event;

/// The rules are the core's: which update becomes which notification, and what an action of one does.
pub use pc_domain::notify::{actions, presenter};

use crate::{
    ids::{group_id_from_hex, optional_message_id_hex},
    notify::{NotificationFocus, NotificationRoute, preferences::PreferencesSnapshot},
    runtime::{AppRuntime, MarmotHost, OpenRuntime, RuntimeHost, RuntimeLease, RuntimePhase},
    subscriptions::{Received, SubscriptionSource},
    wake::StorageReads,
};
use actions::{
    ACTION_DEADLINE, ActionFailure, ActionRuntime, FailureSurface, Operation, Performed,
    effective_deadline, finish, operation, perform, within_deadline,
};
use presenter::{Presenter, delivered_after_read, route_of};

/// The first wait before the subscription is tried again, and the longest.
const RETRY_FIRST: Duration = Duration::from_secs(1);
const RETRY_LAST: Duration = Duration::from_secs(60);

/// The user opened a notification. `takeNotificationRoutes` has where it goes.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type, Event)]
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

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type, Event)]
#[serde(rename_all = "camelCase")]
pub struct NotificationProblem {
    pub kind: NotificationProblemKind,
}

/// Shows a notification without the page: in an Android process the background connection started, before any
/// activity (`android::attach`), as White Noise's service shows them from the process's own state.
pub trait ProcessPoster: Send + Sync {
    /// False when the phone refused it. Not being allowed to notify is no refusal: nothing is shown, and that is all.
    fn show(&self, notification: LocalNotification) -> bool;
}

/// The JNI signature of Kotlin's `ProcessNotifications.show` (plugins/notify/android, `Posting.kt`): the context, then
/// `LocalNotification`'s fields in its order. `PostingTest.theSignatureRustCallsIsTheMethods` holds Kotlin to it.
#[cfg_attr(not(target_os = "android"), allow(dead_code))]
pub(crate) const PROCESS_SHOW_SIGNATURE: &str = "(Landroid/content/Context;Ljava/lang/String;\
Ljava/lang/String;Ljava/lang/String;Ljava/lang/String;JJLjava/lang/String;Ljava/lang/String;Ljava/lang/String;\
Ljava/lang/String;Ljava/lang/String;ZZZZLjava/lang/String;Ljava/lang/String;Ljava/lang/String;Ljava/lang/String;)Z";

/// Where a notification of this process goes.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Sink {
    /// The plugin, once Tauri runs: with the page, and after it in the same process.
    Page,
    /// The process's poster, before Tauri runs in it.
    Process,
    /// Neither: a desktop system, the tests, a phone before `launch`. Nothing is decided, nothing shown.
    Nowhere,
}

impl Sink {
    /// The page's plugin when there is one; both post to the same place, under the same ids.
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

/// What the notifications keep while the app runs. Until `launch` on a phone, or a process poster on Android, the phone
/// is told nothing: so on a desktop system, and in tests. One per process (`process`): the page and Android's
/// background connection share it, so one follower serves both, and what one schedules the other can take away.
#[derive(Clone, Default)]
pub struct LocalNotifications {
    presenter: Arc<Mutex<Presenter>>,
    app: Arc<OnceLock<AppHandle>>,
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
    /// The process's: Tauri's setup manages it, and Android's background connection uses it before Tauri starts.
    pub(crate) fn process() -> Self {
        static PROCESS: OnceLock<LocalNotifications> = OnceLock::new();
        PROCESS.get_or_init(Self::default).clone()
    }

    /// How a process without the page shows them. The first one stays.
    pub fn attach_process_poster(&self, poster: Arc<dyn ProcessPoster>) -> bool {
        self.process_poster.set(poster).is_ok()
    }

    pub fn sink(&self) -> Sink {
        Sink::choose(
            self.app.get().is_some(),
            self.process_poster.get().is_some(),
        )
    }

    /// Follows MDK's notifications while `runtime` runs, from now on, for the life of the process: whoever starts it
    /// first, the page or Android's background connection. False when it is followed already.
    pub fn follow_once(&self, runtime: AppRuntime) -> bool {
        if !self.claim_following() {
            return false;
        }
        tauri::async_runtime::spawn(follow(runtime, self.clone()));
        true
    }

    /// Follows how many of MDK's notifications were handled, from the start of the process.
    #[cfg_attr(not(all(feature = "push", target_os = "android")), allow(dead_code))]
    pub(crate) fn handled(&self) -> tokio::sync::watch::Receiver<u64> {
        self.handled.subscribe()
    }

    /// True for the first caller only, in the whole process.
    fn claim_following(&self) -> bool {
        self.following.set(()).is_ok()
    }

    pub(crate) fn presenter(&self) -> MutexGuard<'_, Presenter> {
        self.presenter
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
    }

    pub(crate) fn take_routes(&self) -> Vec<NotificationRoute> {
        self.presenter().take_routes()
    }

    /// MDK confirmed a read of `message_id_hex` in a chat of the account: its notifications that are read go.
    pub(crate) fn after_read(
        &self,
        account_ref: String,
        group_id_hex: String,
        message_id_hex: String,
        still_has_unread: Option<bool>,
    ) {
        let Some(app) = self.app.get().cloned() else {
            return;
        };
        let read = HashSet::from([message_id_hex]);
        let pending = self.presenter().pending_after_read(
            &account_ref,
            &group_id_hex,
            &read,
            still_has_unread,
        );
        tauri::async_runtime::spawn(async move {
            let notify = app.notify();
            if !pending.is_empty() {
                let _ = notify.remove_pending(pending).await;
            }
            let Ok(delivered) = notify.delivered().await else {
                return;
            };
            let delivered: Vec<_> = delivered.into_iter().map(convert::delivered).collect();
            let ids = delivered_after_read(
                &delivered,
                &account_ref,
                &group_id_hex,
                &read,
                still_has_unread == Some(false),
            );
            if !ids.is_empty() {
                let _ = notify.remove_delivered(ids).await;
            }
        });
    }

    /// An account signs out or is removed.
    pub(crate) fn account_left(&self, account_ref: &str) {
        let pending = self.presenter().account_left(account_ref);
        self.remove_pending(pending);
    }

    /// The device's preview mode changed.
    pub(crate) fn preview_changed(&self) {
        let pending = self.presenter().preview_changed();
        self.remove_pending(pending);
    }

    /// The page says which chat is on screen, and whether the app is.
    pub(crate) fn set_focus(&self, focus: NotificationFocus) {
        let pending = self.presenter().set_focus(focus);
        self.remove_pending(pending);
    }

    fn remove_pending(&self, ids: Vec<String>) {
        let Some(app) = self.app.get().cloned() else {
            return;
        };
        if ids.is_empty() {
            return;
        }
        tauri::async_runtime::spawn(async move {
            let _ = app.notify().remove_pending(ids).await;
        });
    }
}

/// Follows MDK's notifications and the taps, on a phone. A desktop system's are the desktop integration's.
pub(crate) fn launch(app: &AppHandle) {
    if cfg!(desktop) {
        return;
    }
    let _ = app.state::<LocalNotifications>().app.set(app.clone());
    // The app icon's badge, where the phone has one.
    tauri::async_runtime::spawn(badge::follow(app.clone()));
    let handle = app.clone();
    tauri::async_runtime::spawn(async move {
        let runtime = tokio::runtime::Handle::current();
        let taps = handle.clone();
        // Taps come on the plugin's threads, which are not in the Tokio runtime.
        let on_event = move |event: NativeEvent| {
            let _inside = runtime.enter();
            match event {
                NativeEvent::Tapped { route } => {
                    taps.state::<LocalNotifications>()
                        .presenter()
                        .tapped(route_of(convert::route(route)));
                    // The only failure is a window that is closing, which needs no event.
                    let _ = NotificationOpened {}.emit(&taps);
                }
                NativeEvent::Action {
                    id,
                    kind,
                    route,
                    text,
                    context,
                    background_time_remaining,
                } => {
                    let operation =
                        operation(convert::kind(kind), text.as_deref(), convert::route(route));
                    tauri::async_runtime::spawn(act(
                        taps.clone(),
                        id,
                        operation,
                        context,
                        background_time_remaining,
                    ));
                }
            }
        };
        // Before the first notification, so that it offers them. Without them a notification has no actions.
        let _ = handle
            .notify()
            .register_actions(convert::titles_to_native(actions::action_titles()))
            .await;
        // Without it a tap opens the app but not the chat.
        let _ = handle.notify().listen(on_event).await;
        // On Android the background connection may follow them already, in this process, from before the page.
        let runtime = handle.state::<AppRuntime>().inner().clone();
        handle.state::<LocalNotifications>().follow_once(runtime);
    });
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
            && let Some(app) = notifications.app.get()
        {
            told = true;
            let _ = NotificationProblem {
                kind: NotificationProblemKind::Unavailable,
            }
            .emit(app);
        }
        tokio::select! {
            () = tokio::time::sleep(retry) => {}
            changed = states.changed() => if changed.is_err() { return },
        }
        retry = (retry * 2).min(RETRY_LAST);
    }
}

/// A text that came over the radio (#1047): shown as MDK's messages are, marked, once. Nothing before `launch`, and
/// nothing on a computer, whose notifications are the desktop integration's.
#[cfg_attr(desktop, allow(dead_code))]
pub(crate) async fn radio_text(app: AppHandle, update: marmot_app::NotificationUpdate) {
    let notifications = app.state::<LocalNotifications>().inner().clone();
    if notifications.app.get().is_none() {
        return;
    }
    let runtime = app.state::<AppRuntime>().inner().clone();
    deliver(&runtime, &notifications, update, true).await;
}

/// A missed call (design audit P3), decided as MDK's messages are, with the account's "Notify me about calls".
#[cfg_attr(desktop, allow(dead_code))]
pub(crate) async fn missed_call(
    app: AppHandle,
    receiver: crate::notify::radio::Receiver,
    missed: crate::calls::missed::MissedCall,
    sender_name: Option<String>,
) {
    if app.state::<LocalNotifications>().app.get().is_none() {
        return;
    }
    let Ok(lease) = app.state::<AppRuntime>().lease() else {
        return;
    };
    let open = crate::runtime::OpenRuntime::clone(&lease);
    drop(lease);
    let preferences = crate::notify::state::store(app.state::<AppRuntime>().inner())
        .map_or(PreferencesSnapshot(None), |store| store.snapshot());
    let notifications = app.state::<LocalNotifications>().inner().clone();
    let decided = tokio::task::spawn_blocking(move || {
        let reads = StorageReads::new(&open);
        notifications.presenter().present_missed_call(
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
    let notification = convert::to_native(notification);
    if app.notify().show(notification).await.is_err() {
        let _ = NotificationProblem {
            kind: NotificationProblemKind::Failed,
        }
        .emit(&app);
    }
}

/// Decides about one of MDK's notifications on the process's own state (the runtime, the preferences file, the
/// presenter), and shows it where this process can: through the page's plugin, or without the page through the
/// process's poster. Only the page is told of a failure.
pub(crate) async fn deliver(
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
    let open = crate::runtime::OpenRuntime::clone(&lease);
    drop(lease);
    let preferences = crate::notify::state::store(runtime)
        .map_or(PreferencesSnapshot(None), |store| store.snapshot());
    let deciding = notifications.clone();
    // MDK's reads touch storage.
    let decided = tokio::task::spawn_blocking(move || {
        let reads = StorageReads::new(&open);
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
    let notification = convert::to_native(notification);
    let shown = match (
        sink,
        notifications.app.get(),
        notifications.process_poster.get(),
    ) {
        (Sink::Page, Some(app), _) => app.notify().show(notification).await.is_ok(),
        (Sink::Process, _, Some(poster)) => {
            // JNI, and the thread attached to Java for it: not on the runtime's workers.
            let poster = Arc::clone(poster);
            tokio::task::spawn_blocking(move || poster.show(notification))
                .await
                .unwrap_or(false)
        }
        _ => false,
    };
    if shown {
        return Delivery::Shown(sink);
    }
    if let Some(app) = notifications.app.get() {
        let _ = NotificationProblem {
            kind: NotificationProblemKind::Failed,
        }
        .emit(app);
    }
    Delivery::Failed(sink)
}

/// Carries out one action of a notification, after those before it, and gives the system its time back.
async fn act(
    app: AppHandle,
    id: String,
    operation: Option<Operation>,
    context: ActionContext,
    background_time_remaining: Option<f64>,
) {
    let notifications = app.state::<LocalNotifications>().inner().clone();
    let mut succeeded = false;
    if let Some(operation) = operation {
        let _turn = notifications.actions.lock().await;
        let owner = app.state::<AppRuntime>().inner().clone();
        // iOS closes the runtime in the background: an action then runs on a short frozen one, as White Noise's does.
        #[cfg(target_os = "ios")]
        let suspended = !owner.is_wanted();
        #[cfg(not(target_os = "ios"))]
        let suspended = false;
        let context = convert::context(context);
        let deadline = effective_deadline(ACTION_DEADLINE, background_time_remaining, context);
        let performed = match deadline {
            Some(deadline) => run_action(&owner, suspended, &operation, deadline).await,
            None => ActionRun::default(),
        };
        succeeded = performed.performed.succeeded;
        finish_action(&app, &notifications, &operation, performed).await;
    }
    let _ = app.notify().action_done(id, succeeded).await;
}

/// What an action did, and the badge a frozen runtime counted after it.
#[derive(Debug, Default, PartialEq, Eq)]
pub struct ActionRun {
    pub performed: Performed,
    pub badge: Option<u64>,
}

/// The runtime an action works on.
#[allow(clippy::large_enum_variant)] // one at a time, for one action
pub enum ActionLease {
    /// The app's, which stays open while the action holds it.
    Live(RuntimeLease<OpenRuntime>),
    /// A short one on the same folder with the cursor frozen, closed after the action.
    Frozen(MarmotHost, OpenRuntime),
}

/// The app's runtime when it runs or is wanted; a frozen one beside it while it is `suspended` in the background.
pub async fn lease_for_action(owner: &AppRuntime, suspended: bool) -> Option<ActionLease> {
    if let Ok(lease) = owner.lease() {
        return Some(ActionLease::Live(lease));
    }
    if suspended {
        let host = owner.host().frozen();
        let open = host.open().await.ok()?;
        return Some(ActionLease::Frozen(host, open));
    }
    owner.lease_for_user().await.ok().map(ActionLease::Live)
}

/// Runs the operation within `deadline`, the leasing and a frozen runtime's start included. A frozen runtime is closed
/// afterwards whatever happened; its closing has the time the budget kept for it.
pub async fn run_action(
    owner: &AppRuntime,
    suspended: bool,
    operation: &Operation,
    deadline: Duration,
) -> ActionRun {
    if matches!(operation, Operation::RejectedReply { .. }) {
        return ActionRun::default();
    }
    let started = Instant::now();
    // Not cut short: a runtime half opened would keep the folder locked. A resume runs to its end anyway.
    let Some(lease) = lease_for_action(owner, suspended).await else {
        return ActionRun::default();
    };
    let left = deadline.saturating_sub(started.elapsed());
    let succeeded = Arc::new(AtomicBool::new(false));
    match lease {
        ActionLease::Live(lease) => {
            let mdk = Mdk(OpenRuntime::clone(&lease));
            let performed = within_deadline(
                left,
                succeeded.clone(),
                perform(operation, &mdk, &succeeded),
            )
            .await;
            drop(lease);
            ActionRun {
                performed,
                badge: None,
            }
        }
        ActionLease::Frozen(host, open) => {
            let mdk = Mdk(open.clone());
            let work = async {
                if host.start(&open).await.is_err() {
                    return Performed::default();
                }
                perform(operation, &mdk, &succeeded).await
            };
            let performed = within_deadline(left, succeeded.clone(), work).await;
            // Nothing follows MDK's totals while the app's runtime is closed.
            let counted = open.clone();
            let badge = tokio::task::spawn_blocking(move || StorageReads::new(&counted).badge())
                .await
                .ok()
                .flatten();
            host.close(open).await;
            ActionRun { performed, badge }
        }
    }
}

/// Takes away what the action made read, or tells the user that it did not happen.
async fn finish_action(
    app: &AppHandle,
    notifications: &LocalNotifications,
    operation: &Operation,
    run: ActionRun,
) {
    let route = operation.route();
    let app_active = notifications.presenter().app_active();
    let plan = finish(operation, run.performed, run.badge, app_active);
    if let Some(read) = plan.read {
        notifications.after_read(
            route.account_ref.clone(),
            route.group_id_hex.clone(),
            read.message_id_hex,
            read.still_has_unread,
        );
    }
    let notify = app.notify();
    if let Some(count) = plan.badge {
        let _ = notify.set_badge_count(count).await;
    }
    if let Some(id) = plan.remove_delivered {
        let _ = notify.remove_delivered(vec![id]).await;
    }
    let Some((failure, surface)) = plan.failure else {
        return;
    };
    let problem = NotificationProblem {
        kind: failure.into(),
    };
    let now = u64::try_from(now_ms()).unwrap_or(0);
    let shown = match surface {
        FailureSurface::Toast => false,
        FailureSurface::Notification => {
            let notice = convert::to_native(failure.notification(route, now));
            notify.show(notice).await.is_ok()
        }
    };
    if !shown {
        let _ = problem.emit(app);
    }
}

/// MDK's calls an action makes.
pub struct Mdk(pub OpenRuntime);

impl ActionRuntime for Mdk {
    fn send_text(
        &self,
        account_ref: &str,
        group_id_hex: &str,
        text: String,
    ) -> impl Future<Output = Result<(), ()>> + Send {
        let open = self.0.clone();
        let account = account_ref.to_owned();
        let group = group_id_from_hex(group_id_hex);
        async move {
            let group = group.map_err(|_| ())?;
            open.runtime
                .send_tagged_text(&account, &group, text, Vec::new())
                .await
                .map(|_| ())
                .map_err(|_| ())
        }
    }

    fn initialize_read_state(
        &self,
        account_ref: &str,
        group_id_hex: &str,
    ) -> impl Future<Output = ()> + Send {
        let open = self.0.clone();
        let account = account_ref.to_owned();
        let group = normalized_group(group_id_hex);
        async move {
            let Some(group) = group else { return };
            let _ = tokio::task::spawn_blocking(move || {
                open.runtime.initialize_chat_read_state(&account, &group)
            })
            .await;
        }
    }

    fn mark_read(
        &self,
        account_ref: &str,
        group_id_hex: &str,
        message_id_hex: &str,
    ) -> impl Future<Output = Result<Option<bool>, ()>> + Send {
        let open = self.0.clone();
        let account = account_ref.to_owned();
        let group = normalized_group(group_id_hex);
        let message = optional_message_id_hex(Some(message_id_hex.to_owned()));
        async move {
            let group = group.ok_or(())?;
            let message = message.ok().flatten().ok_or(())?;
            let row = tokio::task::spawn_blocking(move || {
                open.runtime
                    .mark_timeline_message_read(&account, &group, &message)
            })
            .await
            .map_err(|_| ())?
            .map_err(|_| ())?;
            Ok(row.map(|row| row.has_unread))
        }
    }
}

fn normalized_group(group_id_hex: &str) -> Option<String> {
    group_id_from_hex(group_id_hex)
        .ok()
        .map(|group| hex::encode(group.as_slice()))
}

fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |since| {
            i64::try_from(since.as_millis()).unwrap_or(i64::MAX)
        })
}

#[cfg(test)]
#[path = "process_tests.rs"]
mod process_tests;

#[cfg(test)]
mod tests {
    use super::*;

    /// A desktop system and the tests never launch it: the hooks then only keep their state.
    #[test]
    fn before_launch_the_hooks_tell_the_phone_nothing_and_keep_taps() {
        let notifications = LocalNotifications::default();
        notifications.after_read("me".into(), "g1".into(), "m1".into(), Some(false));
        notifications.account_left("me");
        notifications.set_focus(NotificationFocus {
            app_active: true,
            account_ref: Some("me".into()),
            group_id_hex: Some("g1".into()),
        });
        assert!(notifications.take_routes().is_empty());
        notifications.presenter().tapped(NotificationRoute {
            account_ref: "me".into(),
            group_id_hex: "g1".into(),
            notification_key: "k".into(),
            message_id_hex: None,
        });
        assert_eq!(notifications.take_routes().len(), 1);
    }
}
