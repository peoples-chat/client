// SPDX-License-Identifier: AGPL-3.0-only
//! The plugin `notify` as the core's phone (`pc_domain::ports::Notifier`): it shows a notification, takes one away,
//! writes the badge, and tells of a tap. Which is shown and when, and what a tap or an action does, is the core's
//! (`pc_domain::notify::local`, `presenter`, `actions`). Here too: the notifications of the process, which Android's
//! background connection can use before there is an app (`android.rs`). See plugins/notify/README.md.

#[cfg(target_os = "android")]
pub(crate) mod android;
pub(crate) mod convert;

use std::sync::OnceLock;

use async_trait::async_trait;
use pc_domain::ports::{
    Notifier,
    notifier::{ActionTitles, Delivered, Heard, LocalNotification},
    push::Permission,
};
use tauri::Wry;
use tauri_plugin_notify::{NativeEvent, Notify};

/// The rules and what carries them out are the core's.
pub use pc_domain::notify::{
    actions,
    local::{
        ActionLease, ActionRun, Delivery, LocalNotifications, Mdk, Sink, deliver, lease_for_action,
        run_action,
    },
    presenter,
};
#[cfg_attr(not(any(test, target_os = "android")), allow(unused_imports))]
pub(crate) use pc_domain::ports::notifier::ProcessPoster;

/// The JNI signature of Kotlin's `ProcessNotifications.show` (plugins/notify/android, `Posting.kt`): the context, then
/// `LocalNotification`'s fields in its order. `PostingTest.theSignatureRustCallsIsTheMethods` holds Kotlin to it.
#[cfg_attr(not(target_os = "android"), allow(dead_code))]
pub(crate) const PROCESS_SHOW_SIGNATURE: &str = "(Landroid/content/Context;Ljava/lang/String;\
Ljava/lang/String;Ljava/lang/String;Ljava/lang/String;JJLjava/lang/String;Ljava/lang/String;Ljava/lang/String;\
Ljava/lang/String;Ljava/lang/String;ZZZZLjava/lang/String;Ljava/lang/String;Ljava/lang/String;Ljava/lang/String;)Z";

/// The process's notifications: the app's core is built with them, Tauri's setup manages them, and Android's
/// background connection uses them before Tauri starts. So the page and the background connection share one state.
pub(crate) fn process() -> LocalNotifications {
    static PROCESS: OnceLock<LocalNotifications> = OnceLock::new();
    PROCESS.get_or_init(LocalNotifications::default).clone()
}

/// The plugin as the core's phone. Given to the core on a phone only: a computer's plugin answers `Unsupported`.
pub(crate) struct Phone(pub(crate) Notify<Wry>);

#[async_trait]
impl Notifier for Phone {
    async fn show(&self, notification: LocalNotification) -> bool {
        self.0.show(convert::to_native(notification)).await.is_ok()
    }

    async fn remove_pending(&self, ids: Vec<String>) {
        let _ = self.0.remove_pending(ids).await;
    }

    async fn delivered(&self) -> Option<Vec<Delivered>> {
        let delivered = self.0.delivered().await.ok()?;
        Some(delivered.into_iter().map(convert::delivered).collect())
    }

    async fn remove_delivered(&self, ids: Vec<String>) {
        let _ = self.0.remove_delivered(ids).await;
    }

    async fn set_badge_count(&self, count: u32) -> bool {
        self.0.set_badge_count(count).await.is_ok()
    }

    async fn register_actions(&self, titles: ActionTitles) {
        let _ = self
            .0
            .register_actions(convert::titles_to_native(titles))
            .await;
    }

    async fn action_done(&self, id: String, succeeded: bool) {
        let _ = self.0.action_done(id, succeeded).await;
    }

    async fn permission(&self) -> Option<Permission> {
        let permission = self.0.permission().await.ok()?;
        Some(crate::push::notify_permission(permission))
    }

    async fn open_settings(&self) -> bool {
        self.0.open_settings().await.unwrap_or(false)
    }

    async fn listen(&self, heard: Heard) {
        // Taps come on the plugin's threads, which are not in the Tokio runtime.
        let runtime = tokio::runtime::Handle::current();
        let on_event = move |event: NativeEvent| {
            let _inside = runtime.enter();
            heard(convert::event(event));
        };
        let _ = self.0.listen(on_event).await;
    }
}

#[cfg(test)]
mod process_tests;
