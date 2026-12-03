// SPDX-License-Identifier: AGPL-3.0-only
//! What the app does with the runtime at launch and exit.

use std::time::Duration;

use tauri::{AppHandle, Manager};
use tauri_specta::Event;

use super::{AppRuntime, MarmotHost, RuntimeOwner, RuntimeStateChanged, development};
use crate::plugins::lifecycle;

/// The host over the user's own data, or a debug build's data for a local relay. It opens nothing yet.
pub(crate) fn host(app: &AppHandle) -> MarmotHost {
    #[cfg(not(target_os = "ios"))]
    let app_data = app.path().app_data_dir().ok();
    #[cfg(target_os = "ios")]
    let app_data = lifecycle::app_data(app);
    host_at(app_data)
}

/// The same, from the app's data directory. Android's background connection opens it before Tauri has started.
pub(crate) fn host_at(app_data: Option<std::path::PathBuf>) -> MarmotHost {
    let (app_data, config) = development::opened(app_data);
    MarmotHost::new(app_data, config)
}

/// The host over a test's own folder: a debug build moves nothing beside it.
#[cfg(any(feature = "e2e", test))]
#[cfg_attr(not(feature = "e2e"), allow(dead_code))]
pub(crate) fn host_in(folder: std::path::PathBuf) -> MarmotHost {
    let (app_data, config) = development::opened_in(folder);
    MarmotHost::new(app_data, config)
}

/// The folder and configuration a notification wake opens, as the app would: see `crate::wake`.
pub(crate) fn wake_config(
    app_data: std::path::PathBuf,
) -> (std::path::PathBuf, super::RuntimeConfig) {
    let (chosen, config) = development::opened(Some(app_data.clone()));
    (chosen.unwrap_or(app_data), config)
}

/// Puts the runtime in the app's hands, sends its state to the front end, and starts it. Call it on the main thread.
pub(crate) fn launch(app: &AppHandle, host: MarmotHost) {
    // On Android the background connection may have made it already, in this process, before there was an activity.
    let owner: AppRuntime = crate::plugins::background::process::owner(|| RuntimeOwner::new(host));
    app.manage(owner.clone());
    let mut states = owner.subscribe();
    let handle = app.clone();
    tauri::async_runtime::spawn(async move {
        while states.changed().await.is_ok() {
            let state = *states.borrow_and_update();
            // The only failure is a window that is closing, which needs no event.
            let _ = RuntimeStateChanged { state }.emit(&handle);
        }
    });
    // In the background nothing is opened: the lifecycle plugin does when the app is active.
    if !lifecycle::launched_in_background() {
        // A failure is in the state.
        tauri::async_runtime::spawn(owner.start());
    }
}

/// Who the runtime belongs to, and so what the app's last window takes with it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum RuntimeKeeper {
    /// The app: when its last window closes the process ends, and the runtime is closed first.
    App,
    /// The process, on Android: the activity and the background connection share the runtime (`process::owner`), and
    /// Android ends the process, not the activity, as with White Noise's `WhiteNoiseApplication`. An activity that goes
    /// leaves the runtime running, and the next one in the same process takes it over.
    Process,
}

impl RuntimeKeeper {
    /// This system's.
    pub(crate) const HERE: Self = if cfg!(target_os = "android") {
        Self::Process
    } else {
        Self::App
    };

    /// Whether the process stays when Tauri would end it: `code` is `None` when its last window is gone, a number when
    /// the app itself asked to end, which always ends it.
    pub(crate) fn keeps_process(self, code: Option<i32>) -> bool {
        self == Self::Process && code.is_none()
    }
}

/// Tauri would end the app. Answers whether it must not: then the runtime keeps running. Nothing on the page is
/// focused any more either, as White Noise's `onTaskRemoved` says, or the chat last on screen would stay silent.
pub(crate) fn exit_requested(app: &AppHandle, code: Option<i32>) -> bool {
    exit_requested_by(RuntimeKeeper::HERE, app, code)
}

fn exit_requested_by<R: tauri::Runtime>(
    keeper: RuntimeKeeper,
    app: &AppHandle<R>,
    code: Option<i32>,
) -> bool {
    let keep = keeper.keeps_process(code);
    if keep
        && let Some(notifications) = app.try_state::<crate::plugins::notify::LocalNotifications>()
    {
        notifications.set_focus(crate::notify::NotificationFocus::default());
    }
    keep
}

/// An activity opened in a process the last one left, kept by `exit_requested`: it gets the app's window again, over the
/// runtime that kept running. Without a window it would stay blank.
#[cfg(target_os = "android")]
pub(crate) fn activity_requested(app: &AppHandle, activity_id: i32) {
    let Some(window) = app.config().app.windows.first() else {
        return;
    };
    // Nothing else can be done: the activity stays blank, and the user closes it.
    let _ = tauri::WebviewWindowBuilder::from_config(app, window)
        .and_then(|builder| builder.activity_id(activity_id).build());
}

/// How long the process waits for the runtime when it ends. MDK gives its own workers five seconds; after this the
/// system releases what is left.
const EXIT_TIMEOUT: Duration = Duration::from_secs(10);

/// Closes the runtime before the process ends. Tauri says so only once the process does end: on Android, when the app
/// asked to (`exit_requested` keeps it when only the activity goes).
pub(crate) fn exit(app: &AppHandle) {
    if let Some(owner) = app.try_state::<AppRuntime>() {
        tauri::async_runtime::block_on(close_at_exit(&owner));
    }
}

async fn close_at_exit<H: super::RuntimeHost>(owner: &RuntimeOwner<H>) {
    let _ = tokio::time::timeout(EXIT_TIMEOUT, owner.shut_down()).await;
}

#[cfg(test)]
mod tests {
    use std::sync::{Arc, Mutex};

    use tauri::test::{mock_builder, mock_context, noop_assets};

    use super::*;
    use crate::{
        notify::NotificationFocus,
        plugins::notify::LocalNotifications,
        runtime::{RuntimeError, RuntimeErrorCode, RuntimeHost, RuntimePhase},
    };

    /// Opens runtimes and says what happened to them.
    #[derive(Clone, Default)]
    struct Host(Arc<Mutex<Vec<&'static str>>>);

    impl Host {
        fn log(&self) -> Vec<&'static str> {
            self.0.lock().unwrap().clone()
        }
    }

    impl RuntimeHost for Host {
        type Runtime = ();

        async fn open(&self) -> Result<(), RuntimeError> {
            self.0.lock().unwrap().push("open");
            Ok(())
        }

        async fn start(&self, _runtime: &()) -> Result<(), RuntimeError> {
            Ok(())
        }

        async fn close(&self, _runtime: ()) {
            self.0.lock().unwrap().push("close");
        }
    }

    #[test]
    fn only_android_keeps_the_process_and_only_when_its_last_window_goes() {
        let expected = if cfg!(target_os = "android") {
            RuntimeKeeper::Process
        } else {
            RuntimeKeeper::App
        };
        assert_eq!(RuntimeKeeper::HERE, expected);
        assert!(RuntimeKeeper::Process.keeps_process(None));
        assert!(
            !RuntimeKeeper::Process.keeps_process(Some(0)),
            "the app asked to end"
        );
        assert!(!RuntimeKeeper::App.keeps_process(None));
        assert!(!RuntimeKeeper::App.keeps_process(Some(0)));
    }

    /// The rule of F1 in the review of 2026-12-02: the activity going leaves the runtime the background connection
    /// shares running, and the next activity takes the same one over without opening another.
    #[tokio::test]
    async fn a_runtime_the_process_keeps_outlives_the_activity_and_serves_the_next() {
        let host = Host::default();
        let owner = RuntimeOwner::new(host.clone());
        assert_eq!(
            owner.start().await.map(|state| state.phase),
            Ok(RuntimePhase::Running)
        );
        let app = mock_builder()
            .manage(LocalNotifications::default())
            .build(mock_context(noop_assets()))
            .expect("build");

        // The activity is destroyed: Tauri would end, and is kept.
        assert!(exit_requested_by(
            RuntimeKeeper::Process,
            app.handle(),
            None
        ));
        assert_eq!(owner.state().phase, RuntimePhase::Running);
        assert!(owner.lease().is_ok(), "the service still uses it");

        // The next activity's launch starts it: it runs already, so nothing is opened again.
        assert_eq!(
            owner.start().await.map(|state| state.phase),
            Ok(RuntimePhase::Running)
        );
        assert_eq!(host.log(), ["open"]);
    }

    /// Where the app keeps the runtime, its last window ends the process and closes the runtime for good.
    #[tokio::test]
    async fn a_runtime_the_app_keeps_is_closed_when_the_app_ends() {
        let host = Host::default();
        let owner = RuntimeOwner::new(host.clone());
        owner.start().await.expect("start");
        let app = mock_builder()
            .build(mock_context(noop_assets()))
            .expect("build");

        assert!(!exit_requested_by(RuntimeKeeper::App, app.handle(), None));
        // Tauri then ends the process: `RunEvent::Exit`.
        close_at_exit(&owner).await;
        assert_eq!(owner.state().phase, RuntimePhase::Closed);
        assert_eq!(host.log(), ["open", "close"]);
        assert_eq!(
            owner.start().await.map_err(|error| error.code),
            Err(RuntimeErrorCode::RuntimeUnavailable)
        );
    }

    /// As White Noise's `onTaskRemoved`: with the activity gone no chat is on screen, so none stays silent.
    #[test]
    fn the_activity_going_leaves_no_chat_in_focus() {
        let app = mock_builder()
            .manage(LocalNotifications::default())
            .build(mock_context(noop_assets()))
            .expect("build");
        let open = NotificationFocus {
            app_active: true,
            account_ref: Some("me".into()),
            group_id_hex: Some("g1".into()),
        };
        let notifications = app.state::<LocalNotifications>();
        notifications.set_focus(open.clone());

        assert!(!exit_requested_by(
            RuntimeKeeper::Process,
            app.handle(),
            Some(0)
        ));
        assert_eq!(
            notifications.presenter().focus(),
            &open,
            "the app asked to end"
        );

        assert!(exit_requested_by(
            RuntimeKeeper::Process,
            app.handle(),
            None
        ));
        assert_eq!(
            notifications.presenter().focus(),
            &NotificationFocus::default()
        );
    }
}
