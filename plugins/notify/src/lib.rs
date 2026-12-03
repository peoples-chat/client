// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Core/AppNotifications.swift (adding, replacing and removing
// requests, the delivered list, the tap, requestAuthorization and authorizationStatus), whitenoise-ios/Shared/
// LocalNotificationProjection.swift (the keys a notification carries), and whitenoise-android/app/src/main/java/dev/ipf/
// whitenoise/android/notifications/NotificationPermission.kt (Android 13's permission), as the back end sees them
//! What only the phone's system can do for local notifications: ask the user to allow them and say whether they are,
//! show one (or replace the one with its id), take pending and delivered ones away, list what is delivered, and say
//! which one was tapped. What a notification says and whether it is shown is decided in the back end. See README.md.

use serde::{Deserialize, Serialize};
use tauri::{
    AppHandle, Manager, Runtime,
    plugin::{Builder, TauriPlugin},
};

#[cfg(target_os = "ios")]
tauri::ios_plugin_binding!(init_plugin_notify);

/// A `Debug` that names the type and nothing in it: these carry message text, names and account references, which must
/// never reach a log (White Noise's DTOs are redacted the same way). The app's own `ipc::redact` is out of reach here.
macro_rules! redact {
    ($type:ty) => {
        impl std::fmt::Debug for $type {
            fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
                formatter
                    .debug_struct(stringify!($type))
                    .finish_non_exhaustive()
            }
        }
    };
}

/// Where a tap goes, as the notification carries it. The same keys as White Noise's, so what the notification extension
/// shows is read back the same way.
#[derive(Clone, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Route {
    pub account_ref: String,
    pub group_id_hex: String,
    pub notification_key: String,
    pub message_id_hex: Option<String>,
}
redact!(Route);

/// One notification to show. One with the id of a pending or delivered one replaces it.
#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalNotification {
    pub id: String,
    /// Notifications of one conversation are grouped under this.
    pub thread_id: String,
    pub title: String,
    pub body: String,
    /// Shown after this long; 0 is at once. A pending one is replaced as a delivered one is.
    pub delay_ms: u32,
    /// When it happened, in Unix milliseconds.
    pub timestamp_ms: u64,
    pub route: Route,
    /// The receiving account.
    pub account_id_hex: String,
    pub is_mention: bool,
    /// A message's notification (White Noise's category `dm_message_actions`): reading the chat takes it away. With a
    /// message id it offers Reply and Mark as read, in the words of `register_actions`.
    pub is_message: bool,
    /// The notice that an action failed (White Noise's disposition `action_failure`): shown also while the app is in front,
    /// and never taken away by a read.
    #[serde(default)]
    pub is_action_failure: bool,
    /// Whether it is one conversation of several people. Android names the chat on the lock screen only then.
    pub is_group_conversation: bool,
    /// What the lock screen shows on Android: the generic words.
    pub public_title: String,
    pub public_body: String,
    /// Android's channel, which the user can turn off or change in the system's settings. Made at its first use.
    pub channel_id: String,
    pub channel_name: String,
}
redact!(LocalNotification);

/// A notification in the system's list.
#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Delivered {
    pub id: String,
    /// None for one without the keys, such as one of another app version.
    pub route: Option<Route>,
    pub is_message: bool,
    /// The notice that an action failed: it is never taken away by a read.
    pub is_action_failure: bool,
}
redact!(Delivered);

/// Whether the user lets the app notify, as the system says.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Permission {
    /// Never asked: asking shows the system's question.
    NotDetermined,
    /// Refused, or turned off in the system's settings. Only those settings change it: asking again shows nothing.
    Denied,
    Granted,
}

/// The words of a message notification's actions (White Noise's `messageNotificationCategory`).
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ActionTitles {
    /// "Reply".
    pub reply: String,
    /// "Send": the button of the reply's text field (iOS).
    pub send: String,
    /// "Message": the reply's empty text field.
    pub placeholder: String,
    /// "Mark as read".
    pub mark_read: String,
    /// "Open the chat to try again.": what Android says when an action comes while the app is not running.
    pub open_chat_to_try_again: String,
}

/// Which action of a message notification the user chose.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ActionKind {
    Reply,
    MarkRead,
}

/// Where the app was when the action came, for its time budget (White Noise's `NotificationActionBackgroundBudget`).
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ActionContext {
    /// The app is in front.
    Foreground,
    /// The app went to the background after it was in front.
    Background,
    /// The system started the app for the action, without showing it.
    ColdBackgroundLaunch,
}

/// What the native side sends over the channel of `listen`.
#[derive(Clone, PartialEq, Deserialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum NativeEvent {
    /// The user opened a notification. One that came before `listen` comes then.
    Tapped { route: Route },
    /// The user chose an action of a message notification. The native side holds the system's time for it until
    /// `action_done(id)`. One that came before `listen` comes then.
    #[serde(rename_all = "camelCase")]
    Action {
        id: String,
        kind: ActionKind,
        route: Route,
        /// What the user typed, as typed: a reply's text.
        text: Option<String>,
        context: ActionContext,
        /// Seconds the system still gives the app in the background (iOS's `backgroundTimeRemaining`); none in front
        /// and on Android.
        background_time_remaining: Option<f64>,
    },
}
redact!(NativeEvent);

#[derive(Clone, Copy, Debug, PartialEq, Eq, thiserror::Error)]
pub enum Error {
    #[error("only phones can do this")]
    Unsupported,
    /// The native side did not answer as agreed, or the system refused. Its text is dropped: it can name people.
    #[error("the native notification plugin failed")]
    Native,
}

/// The native side.
pub struct Notify<R: Runtime> {
    #[cfg(mobile)]
    handle: tauri::plugin::PluginHandle<R>,
    #[cfg(not(mobile))]
    handle: std::marker::PhantomData<fn() -> R>,
}

impl<R: Runtime> Clone for Notify<R> {
    fn clone(&self) -> Self {
        Self {
            handle: self.handle.clone(),
        }
    }
}

#[cfg(mobile)]
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Ids {
    ids: Vec<String>,
}

#[cfg(mobile)]
impl<R: Runtime> Notify<R> {
    /// Sends every tap to `on_event` from now on, the one that opened the app first.
    pub async fn listen(
        &self,
        on_event: impl Fn(NativeEvent) + Send + Sync + 'static,
    ) -> Result<(), Error> {
        #[derive(Serialize)]
        struct Args {
            events: tauri::ipc::Channel<serde::de::IgnoredAny>,
        }
        // The plugin API's channels carry what the native side sends as JSON text.
        let events = tauri::ipc::Channel::new(move |body| {
            if let Ok(event) = body.deserialize::<NativeEvent>() {
                on_event(event);
            }
            Ok(())
        });
        self.call("listen", Args { events }).await
    }

    pub async fn show(&self, notification: LocalNotification) -> Result<(), Error> {
        self.call("show", notification).await
    }

    /// The words of the actions, before the first notification: iOS keeps them in its category, Android adds them to
    /// each message notification.
    pub async fn register_actions(&self, titles: ActionTitles) -> Result<(), Error> {
        self.call("registerActions", titles).await
    }

    /// The action `id` is done: the native side gives the system its time back. Android takes the notification away
    /// when it `succeeded`, and else shows it again without the reply's progress.
    pub async fn action_done(&self, id: String, succeeded: bool) -> Result<(), Error> {
        #[derive(Serialize)]
        struct Done {
            id: String,
            succeeded: bool,
        }
        self.call("actionDone", Done { id, succeeded }).await
    }

    /// Takes away notifications that wait for their delay.
    pub async fn remove_pending(&self, ids: Vec<String>) -> Result<(), Error> {
        self.call("removePending", Ids { ids }).await
    }

    pub async fn remove_delivered(&self, ids: Vec<String>) -> Result<(), Error> {
        self.call("removeDelivered", Ids { ids }).await
    }

    /// Takes away every pending and delivered notification of the app.
    pub async fn remove_all(&self) -> Result<(), Error> {
        self.call("removeAll", ()).await
    }

    /// The number on the app's icon; 0 takes it away. Answers once the system has it, so that the next one lands after
    /// it. On Android there is no number to set: the launcher marks the icon while the app has notifications, and a
    /// read takes those away (White Noise Android's badge is its notifications too).
    pub async fn set_badge_count(&self, count: u32) -> Result<(), Error> {
        #[cfg(target_os = "ios")]
        {
            #[derive(Serialize)]
            struct Badge {
                count: u32,
            }
            self.call("setBadgeCount", Badge { count }).await
        }
        #[cfg(not(target_os = "ios"))]
        {
            let _ = count;
            Ok(())
        }
    }

    pub async fn delivered(&self) -> Result<Vec<Delivered>, Error> {
        #[derive(Deserialize)]
        struct Answer {
            notifications: Vec<Delivered>,
        }
        let answer: Answer = self.call("delivered", ()).await?;
        Ok(answer.notifications)
    }

    /// What the system says now, without asking.
    pub async fn permission(&self) -> Result<Permission, Error> {
        Ok(self
            .call::<PermissionAnswer>("permission", ())
            .await?
            .permission)
    }

    /// Shows the system's question if it was never asked, and answers what holds afterwards. Once answered the system
    /// asks no more, and this answers at once.
    pub async fn request_permission(&self) -> Result<Permission, Error> {
        Ok(self
            .call::<PermissionAnswer>("requestPermission", ())
            .await?
            .permission)
    }

    /// Opens the system's notification settings of the app. False when the system refuses.
    pub async fn open_settings(&self) -> Result<bool, Error> {
        #[derive(Deserialize)]
        struct Answer {
            opened: bool,
        }
        let answer: Answer = self.call("openSettings", ()).await?;
        Ok(answer.opened)
    }

    async fn call<T: serde::de::DeserializeOwned>(
        &self,
        command: &str,
        args: impl Serialize,
    ) -> Result<T, Error> {
        self.handle
            .run_mobile_plugin_async(command, args)
            .await
            .map_err(|_| Error::Native)
    }
}

/// A desktop system: its notifications are the desktop integration's.
#[cfg(not(mobile))]
impl<R: Runtime> Notify<R> {
    pub async fn listen(
        &self,
        _on_event: impl Fn(NativeEvent) + Send + Sync + 'static,
    ) -> Result<(), Error> {
        Err(Error::Unsupported)
    }

    pub async fn show(&self, _notification: LocalNotification) -> Result<(), Error> {
        Err(Error::Unsupported)
    }

    pub async fn register_actions(&self, _titles: ActionTitles) -> Result<(), Error> {
        Err(Error::Unsupported)
    }

    pub async fn action_done(&self, _id: String, _succeeded: bool) -> Result<(), Error> {
        Err(Error::Unsupported)
    }

    pub async fn remove_pending(&self, _ids: Vec<String>) -> Result<(), Error> {
        Err(Error::Unsupported)
    }

    pub async fn remove_delivered(&self, _ids: Vec<String>) -> Result<(), Error> {
        Err(Error::Unsupported)
    }

    pub async fn remove_all(&self) -> Result<(), Error> {
        Err(Error::Unsupported)
    }

    pub async fn set_badge_count(&self, _count: u32) -> Result<(), Error> {
        Err(Error::Unsupported)
    }

    pub async fn delivered(&self) -> Result<Vec<Delivered>, Error> {
        Err(Error::Unsupported)
    }

    /// A desktop system asks by itself, when the desktop integration first shows a notification.
    pub async fn permission(&self) -> Result<Permission, Error> {
        Err(Error::Unsupported)
    }

    pub async fn request_permission(&self) -> Result<Permission, Error> {
        Err(Error::Unsupported)
    }

    pub async fn open_settings(&self) -> Result<bool, Error> {
        Err(Error::Unsupported)
    }
}

/// How both native sides answer `permission` and `requestPermission`: `{ "permission": "granted" }`.
#[cfg_attr(not(mobile), allow(dead_code))]
#[derive(Debug, Deserialize)]
pub struct PermissionAnswer {
    pub permission: Permission,
}

pub trait NotifyExt<R: Runtime> {
    fn notify(&self) -> Notify<R>;
}

impl<R: Runtime> NotifyExt<R> for AppHandle<R> {
    fn notify(&self) -> Notify<R> {
        self.state::<Notify<R>>().inner().clone()
    }
}

pub fn init<R: Runtime>() -> TauriPlugin<R> {
    Builder::new("notify")
        .setup(|app, _api| {
            #[cfg(target_os = "android")]
            let handle = _api.register_android_plugin("chat.peoples.notify", "NotifyPlugin")?;
            #[cfg(target_os = "ios")]
            let handle = _api.register_ios_plugin(init_plugin_notify)?;
            #[cfg(not(mobile))]
            let handle = std::marker::PhantomData;
            app.manage(Notify::<R> { handle });
            Ok(())
        })
        .build()
}
