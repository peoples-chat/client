// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-linux/app/tray.c and app/sdlrl/sdlrl.odin (the tray, Show, Quit, closing to
// it), whitenoise-mac/whitenoise-mac/Core/Notifications/MacLocalNotificationCenter.swift (posting, the click),
// WorkspaceState+Notifications.swift (runNotificationListener, handleNotificationResponse), DockBadgeController.swift and
// Core/Media/MediaDownloadPanels.swift (the panels)
//! What talks to the computer: the window, the tray, the menu bar, the system's notifications and panels.

use std::{
    path::PathBuf,
    sync::{Arc, atomic::Ordering},
    time::{Duration, SystemTime, UNIX_EPOCH},
};

use marmot_app::NotificationUpdate;
use tauri::{
    AppHandle, Manager, Runtime, WebviewWindow,
    http::{Method, Request, StatusCode, header},
    menu::{Menu, MenuItem, PredefinedMenuItem, Submenu},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
};
use tauri_plugin_autostart::ManagerExt as _;
use tauri_plugin_deep_link::DeepLinkExt;
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_phone::{SceneChange, ScenePhase};
use tauri_specta::Event;

use super::{
    Desktop, DesktopError, DesktopErrorCode, DesktopNotificationDue, DesktopNotificationOpened,
    MenuCommandChosen, SaveOutcome,
    badge::{self, BadgeController},
    launch_at_login::{Failed, LaunchAtLoginService},
    links, lock,
    menu::{MenuCommand, TRAY_QUIT, TRAY_SHOW},
    notifications::{ChatState, Reads, ShownNotification, chat_verdict},
    preferences::{DesktopPreferences, DesktopPreferencesStore, StoredDesktopPreferences},
    save::{self, Staged},
};
use crate::{
    accounts::Accounts,
    calls::missed::MissedCall,
    events::ScenePhaseChanged,
    media::read::serve,
    notify::{NotificationRoute, radio::Receiver, state as notify_state},
    runtime::AppRuntime,
    scope::SessionState,
    subscriptions::{Received, SubscriptionSource},
};

const MAIN_WINDOW: &str = "main";
const TRAY_ID: &str = "main";
/// Threads that wait for a click at once. Past them a notification is shown without one.
const MAX_WAITING: usize = 16;

pub(super) fn plugins<R: Runtime>(builder: tauri::Builder<R>) -> tauri::Builder<R> {
    // A second launch brings the running app to the front; with the feature `deep-link` its link goes to
    // `on_open_url` below.
    let builder = if one_instance() {
        builder.plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            show_main(app);
        }))
    } else {
        builder
    };
    builder
        .plugin(tauri_plugin_deep_link::init())
        .plugin(tauri_plugin_autostart::Builder::new().build())
        .plugin(tauri_plugin_dialog::init())
}

/// Whether a second launch is the same app. Not for the end-to-end tests, which run several apps on one machine
/// (docs/e2e.md): there the second would end at its start.
fn one_instance() -> bool {
    #[cfg(feature = "e2e")]
    if crate::e2e::driven() {
        return false;
    }
    true
}

pub(super) fn launch(app: &AppHandle) {
    let desktop = app.state::<Desktop>();
    *lock(&desktop.preferences) = store(app).map(|store| store.read()).unwrap_or_default();
    #[cfg(target_os = "macos")]
    {
        // The banner names the app. A build that is not in a bundle has no identifier of its own; it shows nothing then.
        let _ = notify_rust::set_application(&app.config().identifier);
    }
    if let Some(window) = app.get_webview_window(MAIN_WINDOW) {
        watch_window(app, &window);
    }
    apply_tray(app);
    // Start minimized to tray: only when the tray is there to bring it back.
    let starts_hidden = lock(&desktop.preferences).start_in_tray;
    if starts_hidden
        && desktop.tray_ready.load(Ordering::SeqCst)
        && let Some(window) = app.get_webview_window(MAIN_WINDOW)
    {
        let _ = window.hide();
    }
    apply_menu(app);
    app.on_menu_event(|app, event| {
        if let Some(command) = MenuCommand::from_id(event.id().as_ref()) {
            let _ = MenuCommandChosen { command }.emit(app);
        }
    });
    follow_links(app);
    tauri::async_runtime::spawn(follow_notifications(app.clone()));
    tauri::async_runtime::spawn(follow_attention(app.clone()));
}

fn store(app: &AppHandle) -> Option<DesktopPreferencesStore> {
    app.state::<AppRuntime>()
        .host()
        .app_data()
        .map(DesktopPreferencesStore::in_folder)
}

/// Shows the window, out of the tray or the Dock, and gives it the focus.
pub(crate) fn show_main<R: Runtime>(app: &AppHandle<R>) {
    #[cfg(target_os = "macos")]
    let _ = app.show();
    if let Some(window) = app.get_webview_window(MAIN_WINDOW) {
        let closed = window.is_visible().is_ok_and(|visible| !visible);
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
        if closed {
            tell_lock(app, ScenePhase::Active);
        }
    }
}

/// The app lock hears a window closed to the tray as the app left, and the window back as the app opened again, which asks
/// for the owner (docs/desktop.md, "App lock"). A computer has no cover of the system's to release: `cover` is 0.
fn tell_lock<R: Runtime>(app: &AppHandle<R>, phase: ScenePhase) {
    let at_ms = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0.0, |since| since.as_millis() as f64);
    let change = SceneChange {
        phase,
        at_ms,
        cover: 0,
    };
    let _ = ScenePhaseChanged { change }.emit(app);
}

fn watch_window(app: &AppHandle, window: &WebviewWindow) {
    let (handle, hidden) = (app.clone(), window.clone());
    window.on_window_event(move |event| {
        let desktop = handle.state::<Desktop>();
        match event {
            tauri::WindowEvent::Focused(focused) => {
                desktop.app_active.store(*focused, Ordering::SeqCst);
            }
            // Close to tray hides the window only while the tray is there to bring it back; else the app ends.
            tauri::WindowEvent::CloseRequested { api, .. } => {
                let close_to_tray = lock(&desktop.preferences).close_to_tray;
                if close_to_tray && desktop.tray_ready.load(Ordering::SeqCst) {
                    api.prevent_close();
                    let _ = hidden.hide();
                    tell_lock(&handle, ScenePhase::Background);
                }
            }
            _ => {}
        }
    });
}

/// The tray is there while either of its choices is on. Without it a hidden window comes back.
fn apply_tray(app: &AppHandle) {
    let desktop = app.state::<Desktop>();
    let wanted = lock(&desktop.preferences).wants_tray();
    if !wanted {
        if app.remove_tray_by_id(TRAY_ID).is_some() {
            desktop.tray_ready.store(false, Ordering::SeqCst);
            if app
                .get_webview_window(MAIN_WINDOW)
                .is_some_and(|window| !window.is_visible().unwrap_or(true))
            {
                show_main(app);
            }
        }
        return;
    }
    if let Some(tray) = app.tray_by_id(TRAY_ID) {
        let _ = tray.set_menu(tray_menu(app).ok());
        let _ = tray.set_tooltip(Some(tooltip(app)));
        return;
    }
    let built = tray_menu(app).and_then(|menu| {
        let mut builder = TrayIconBuilder::with_id(TRAY_ID)
            .menu(&menu)
            .show_menu_on_left_click(false)
            .tooltip(tooltip(app))
            .on_menu_event(|app, event| match event.id().as_ref() {
                TRAY_SHOW => show_main(app),
                TRAY_QUIT => app.exit(0),
                _ => {}
            })
            .on_tray_icon_event(|tray, event| {
                if let TrayIconEvent::Click {
                    button: MouseButton::Left,
                    button_state: MouseButtonState::Up,
                    ..
                } = event
                {
                    show_main(tray.app_handle());
                }
            });
        if let Some(icon) = app.default_window_icon() {
            builder = builder.icon(icon.clone());
        }
        builder.build(app)
    });
    // A desktop without a tray (no indicator on Linux) leaves it off: closing then ends the app.
    desktop.tray_ready.store(built.is_ok(), Ordering::SeqCst);
}

fn tray_menu(app: &AppHandle) -> tauri::Result<Menu<tauri::Wry>> {
    let labels = lock(&app.state::<Desktop>().labels).clone();
    Menu::with_items(
        app,
        &[
            &MenuItem::with_id(app, TRAY_SHOW, &labels.show, true, None::<&str>)?,
            &MenuItem::with_id(app, TRAY_QUIT, &labels.quit, true, None::<&str>)?,
        ],
    )
}

fn app_name(app: &AppHandle) -> String {
    app.config()
        .product_name
        .clone()
        .unwrap_or_else(|| app.package_info().name.clone())
}

fn tooltip(app: &AppHandle) -> String {
    let desktop = app.state::<Desktop>();
    let template = lock(&desktop.labels).tray_unread.clone();
    badge::tray_tooltip(
        &app_name(app),
        &template,
        desktop.unread.load(Ordering::SeqCst),
    )
}

/// The menu bar of a Mac. Windows and Linux keep their windows without one, as White Noise for Linux does.
fn apply_menu(app: &AppHandle) {
    if !cfg!(target_os = "macos") {
        return;
    }
    if let Ok(menu) = mac_menu(app) {
        let _ = app.set_menu(menu);
    }
}

fn mac_menu(app: &AppHandle) -> tauri::Result<Menu<tauri::Wry>> {
    let desktop = app.state::<Desktop>();
    let labels = lock(&desktop.labels).clone();
    let state = *lock(&desktop.menu_state);
    let item = |command: MenuCommand| {
        MenuItem::with_id(
            app,
            command.id(),
            labels.of(command, state),
            state.enabled(command),
            command.accelerator(),
        )
    };
    let separator = || PredefinedMenuItem::separator(app);
    let name = app_name(app);
    let application = Submenu::with_items(
        app,
        &name,
        true,
        &[
            &PredefinedMenuItem::about(app, None, None)?,
            &separator()?,
            &item(MenuCommand::Settings)?,
            &separator()?,
            &PredefinedMenuItem::services(app, None)?,
            &separator()?,
            &PredefinedMenuItem::hide(app, None)?,
            &PredefinedMenuItem::hide_others(app, None)?,
            &PredefinedMenuItem::show_all(app, None)?,
            &separator()?,
            &PredefinedMenuItem::quit(app, None)?,
        ],
    )?;
    let file = Submenu::with_items(
        app,
        &labels.file,
        true,
        &[
            &item(MenuCommand::NewChat)?,
            &separator()?,
            &PredefinedMenuItem::close_window(app, None)?,
        ],
    )?;
    let edit = Submenu::with_items(
        app,
        &labels.edit,
        true,
        &[
            &PredefinedMenuItem::undo(app, None)?,
            &PredefinedMenuItem::redo(app, None)?,
            &separator()?,
            &PredefinedMenuItem::cut(app, None)?,
            &PredefinedMenuItem::copy(app, None)?,
            &PredefinedMenuItem::paste(app, None)?,
            &PredefinedMenuItem::select_all(app, None)?,
        ],
    )?;
    let view = Submenu::with_items(
        app,
        &labels.view,
        true,
        &[
            &item(MenuCommand::ToggleSidebar)?,
            &separator()?,
            &PredefinedMenuItem::fullscreen(app, None)?,
        ],
    )?;
    let conversation = Submenu::with_items(
        app,
        &labels.conversation,
        true,
        &[&item(MenuCommand::ToggleInfo)?],
    )?;
    let window = Submenu::with_items(
        app,
        &labels.window,
        true,
        &[
            &PredefinedMenuItem::minimize(app, None)?,
            &PredefinedMenuItem::maximize(app, None)?,
        ],
    )?;
    Menu::with_items(
        app,
        &[&application, &file, &edit, &view, &conversation, &window],
    )
}

pub(crate) fn apply_labels(app: &AppHandle) {
    apply_tray(app);
    apply_menu(app);
}

pub(crate) fn apply_menu_state(app: &AppHandle) {
    apply_menu(app);
}

/// Changes the choices, keeps them, and applies them. Nothing changes when they cannot be written.
pub(crate) fn apply_preferences(
    app: &AppHandle,
    change: impl FnOnce(&mut StoredDesktopPreferences),
) -> Result<DesktopPreferences, DesktopError> {
    let store = store(app).ok_or(DesktopError::new(DesktopErrorCode::PreferencesUnwritable))?;
    let stored = store
        .change(change)
        .map_err(|_| DesktopError::new(DesktopErrorCode::PreferencesUnwritable))?;
    *lock(&app.state::<Desktop>().preferences) = stored.clone();
    apply_tray(app);
    Ok(stored.shown(downloads(app).as_deref()))
}

pub(crate) fn downloads(app: &AppHandle) -> Option<PathBuf> {
    app.path().download_dir().ok()
}

/// Links the system brings: on a Mac as an event, on Windows and Linux as the argument of a launch, which a running app
/// takes over from a second one.
fn follow_links(app: &AppHandle) {
    let handle = app.clone();
    app.deep_link().on_open_url(move |event| {
        let urls: Vec<String> = event.urls().iter().map(ToString::to_string).collect();
        if let Some(link) = urls.into_iter().rfind(|url| links::is_app_link(url)) {
            show_main(&handle);
            crate::plugins::phone::opened(&handle, link);
        }
    });
    let at_launch = app
        .deep_link()
        .get_current()
        .ok()
        .flatten()
        .map(|urls| urls.iter().map(ToString::to_string).collect::<Vec<_>>())
        .and_then(|urls| urls.into_iter().rfind(|url| links::is_app_link(url)))
        .or_else(|| links::link_in_args(&std::env::args().collect::<Vec<_>>()));
    if let Some(link) = at_launch {
        crate::plugins::phone::opened(app, link);
    }
}

fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |since| {
            i64::try_from(since.as_millis()).unwrap_or(i64::MAX)
        })
}

/// MDK's notifications while the app runs. Opened again whenever the runtime is.
async fn follow_notifications(app: AppHandle) {
    let runtime = app.state::<AppRuntime>().inner().clone();
    let mut states = runtime.subscribe();
    loop {
        states.borrow_and_update();
        let source = runtime
            .lease()
            .ok()
            .and_then(|lease| lease.runtime.subscribe_notifications().ok());
        if let Some(mut source) = source {
            loop {
                match SubscriptionSource::recv(&mut source).await {
                    Received::Item(update) => consider(&app, update, false).await,
                    Received::Failed(_) => {}
                    Received::Ended(_) => break,
                }
            }
        }
        if states.changed().await.is_err() {
            return;
        }
    }
}

/// A text that came over the radio (#1047): considered as MDK's messages are, marked, once.
pub(crate) async fn radio_text(app: AppHandle, update: NotificationUpdate) {
    consider(&app, update, true).await;
}

/// Reads what decides about one notification, decides, and gives it to the page when its batch window ends.
async fn consider(app: &AppHandle, update: NotificationUpdate, by_radio: bool) {
    if update.is_from_self {
        return;
    }
    let runtime = app.state::<AppRuntime>().inner().clone();
    let (Ok(lease), Ok(store)) = (runtime.lease(), notify_state::store(&runtime)) else {
        return;
    };
    let read = tauri::async_runtime::spawn_blocking(move || {
        let open = &lease.runtime;
        let enabled = open
            .notification_settings(&update.account_ref)
            .map(|settings| settings.local_notifications_enabled)
            .ok();
        let chat = open
            .chat_list(&update.account_ref, true)
            .ok()
            .and_then(|rows| {
                rows.into_iter()
                    .find(|row| row.group_id_hex.eq_ignore_ascii_case(&update.group_id_hex))
            })
            .map(|row| ChatState {
                archived: row.archived,
                pending_confirmation: row.pending_confirmation,
            });
        let notify_mode = notify_state::read_state(
            &store,
            open,
            &update.account_ref,
            &update.account_id_hex,
            &update.group_id_hex,
        )
        .ok()
        .map(|state| state.mode);
        let reads = Reads {
            local_notifications_enabled: enabled,
            verdict: chat_verdict(update.trigger, chat),
            notify_mode,
        };
        (update, reads, store.snapshot())
    })
    .await;
    let Ok((update, reads, preferences)) = read else {
        return;
    };
    let desktop = app.state::<Desktop>();
    let app_active = desktop.app_active.load(Ordering::SeqCst);
    let scheduled = if by_radio {
        lock(&desktop.deliveries).admit_by_radio(
            &update,
            &reads,
            &preferences,
            app_active,
            now_ms(),
        )
    } else {
        lock(&desktop.deliveries).admit(&update, &reads, &preferences, app_active, now_ms())
    };
    if let Some(scheduled) = scheduled {
        schedule(app, scheduled);
    }
}

/// A missed call (design audit P3): the account's "Notify me about calls", the chat's state and mode, and the preview
/// mode are read as for a message, and the page words it.
pub(crate) async fn missed_call(
    app: AppHandle,
    receiver: Receiver,
    missed: MissedCall,
    sender_name: Option<String>,
) {
    let runtime = app.state::<AppRuntime>().inner().clone();
    let (Ok(lease), Ok(store)) = (runtime.lease(), notify_state::store(&runtime)) else {
        return;
    };
    let read = tauri::async_runtime::spawn_blocking(move || {
        let open = &lease.runtime;
        let chat = open
            .chat_list(&receiver.account_ref, true)
            .ok()
            .and_then(|rows| {
                rows.into_iter()
                    .find(|row| row.group_id_hex.eq_ignore_ascii_case(&missed.group_id_hex))
            })
            .map(|row| ChatState {
                archived: row.archived,
                pending_confirmation: row.pending_confirmation,
            });
        let notify_mode = notify_state::read_state(
            &store,
            open,
            &receiver.account_ref,
            &receiver.account_id_hex,
            &missed.group_id_hex,
        )
        .ok()
        .map(|state| state.mode);
        let verdict = chat_verdict(marmot_app::NotificationTrigger::NewMessage, chat);
        (receiver, missed, verdict, notify_mode, store.snapshot())
    })
    .await;
    let Ok((receiver, missed, verdict, notify_mode, preferences)) = read else {
        return;
    };
    let desktop = app.state::<Desktop>();
    let app_active = desktop.app_active.load(Ordering::SeqCst);
    let scheduled = lock(&desktop.deliveries).admit_missed_call(
        &receiver,
        &missed,
        sender_name.as_deref(),
        preferences.call_notifications(&receiver.account_id_hex),
        verdict,
        notify_mode,
        &preferences,
        app_active,
    );
    if let Some(scheduled) = scheduled {
        schedule(&app, scheduled);
    }
}

/// Gives the page the notification when its batch window ends, unless a newer one of its chat came meanwhile.
fn schedule(app: &AppHandle, scheduled: super::notifications::Scheduled) {
    let handle = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(Duration::from_millis(scheduled.delay_ms)).await;
        let desktop = handle.state::<Desktop>();
        let due = lock(&desktop.deliveries).due(&scheduled.presentation, scheduled.generation);
        if due {
            let _ = DesktopNotificationDue {
                presentation: scheduled.presentation,
            }
            .emit(&handle);
        }
    });
}

/// Shows a notification in the page's words, and waits for a click on it on a thread of its own.
pub(crate) fn show_notification(
    app: &AppHandle,
    shown: ShownNotification,
) -> Result<(), DesktopError> {
    let desktop = app.state::<Desktop>();
    let route = lock(&desktop.deliveries).route(&shown.identifier);
    let mut notification = notify_rust::Notification::new();
    notification
        .summary(&shown.title)
        .body(&shown.body)
        .appname(&app_name(app));
    // With the system's sound, as White Noise's banners are.
    #[cfg(any(target_os = "macos", windows))]
    notification.sound_name("Default");
    #[cfg(all(unix, not(target_os = "macos")))]
    notification.sound_name("message-new-instant");
    #[cfg(windows)]
    notification.app_id(&app.config().identifier);
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        // The body is the default action: a server shows no button for it.
        notification.action("default", "");
        if let Some(id) = lock(&desktop.server_ids).get(&shown.identifier) {
            notification.id(*id);
        }
    }
    let handle = notification
        .show()
        .map_err(|_| DesktopError::new(DesktopErrorCode::NotificationFailed))?;
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        let mut ids = lock(&desktop.server_ids);
        if ids.len() >= super::notifications::ROUTE_LIMIT {
            ids.clear();
        }
        ids.insert(shown.identifier.clone(), handle.id());
    }
    if desktop.waiting.fetch_add(1, Ordering::SeqCst) >= MAX_WAITING {
        desktop.waiting.fetch_sub(1, Ordering::SeqCst);
        // Dropped, it is shown without waiting.
        drop(handle);
        return Ok(());
    }
    let waiter = app.clone();
    std::thread::spawn(move || {
        let clicked = Arc::new(std::sync::atomic::AtomicBool::new(false));
        let seen = clicked.clone();
        let _ = handle.wait_for_response(move |response: &notify_rust::NotificationResponse| {
            seen.store(response.is_default_action(), Ordering::SeqCst);
        });
        waiter
            .state::<Desktop>()
            .waiting
            .fetch_sub(1, Ordering::SeqCst);
        if clicked.load(Ordering::SeqCst) {
            notification_clicked(&waiter, route);
        }
    });
    Ok(())
}

/// The window comes to the front, and the page opens the chat once it can.
fn notification_clicked(app: &AppHandle, route: Option<NotificationRoute>) {
    show_main(app);
    if let Some(route) = route {
        app.state::<Desktop>().put_opened(route);
        let _ = DesktopNotificationOpened {}.emit(app);
    }
}

/// The unread totals: the badge, and the tray's tooltip. Opened again whenever the runtime is.
async fn follow_attention(app: AppHandle) {
    let runtime = app.state::<AppRuntime>().inner().clone();
    let mut states = runtime.subscribe();
    let mut controller = BadgeController::default();
    loop {
        states.borrow_and_update();
        let lease = runtime.lease().ok();
        let source = match lease {
            Some(lease) => lease.runtime.subscribe_account_attention().await.ok(),
            None => None,
        };
        if let Some(mut source) = source {
            show_attention(&app, &mut controller, source.snapshot.clone());
            loop {
                match SubscriptionSource::recv(&mut source).await {
                    Received::Item(snapshot) => show_attention(&app, &mut controller, snapshot),
                    Received::Failed(_) => {}
                    Received::Ended(_) => break,
                }
            }
        }
        if states.changed().await.is_err() {
            return;
        }
    }
}

fn show_attention(
    app: &AppHandle,
    controller: &mut BadgeController,
    snapshot: marmot_app::AccountAttentionSnapshot,
) {
    let attention = app.state::<Accounts>().attention().project(snapshot);
    if let Some(label) = controller.apply(attention.application_badge_count.map(u64::from))
        && let Some(window) = app.get_webview_window(MAIN_WINDOW)
    {
        // The Dock's badge on a Mac; elsewhere the window's title, as White Noise for Linux.
        // set_badge_label exists only on macOS, so the choice is made at compile time.
        #[cfg(target_os = "macos")]
        let _ = window.set_badge_label(label);
        #[cfg(not(target_os = "macos"))]
        let _ = window.set_title(&badge::window_title(&app_name(app), label.as_deref()));
    }
    let active = app
        .state::<SessionState>()
        .active_scope()
        .map(|scope| scope.account().account_id_hex.clone());
    let unread = badge::active_unread(&attention, active.as_deref());
    let desktop = app.state::<Desktop>();
    if desktop.unread.swap(unread, Ordering::SeqCst) != unread
        && let Some(tray) = app.tray_by_id(TRAY_ID)
    {
        let _ = tray.set_tooltip(Some(tooltip(app)));
    }
}

/// Asks for a folder, opened in `open_in`. None when the user closed the panel.
pub(crate) async fn choose_folder(
    app: &AppHandle,
    title: String,
    open_in: Option<PathBuf>,
) -> Option<PathBuf> {
    let mut dialog = app
        .dialog()
        .file()
        .set_title(title)
        .set_can_create_directories(true);
    if let Some(folder) = open_in {
        dialog = dialog.set_directory(folder);
    }
    tauri::async_runtime::spawn_blocking(move || dialog.blocking_pick_folder())
        .await
        .ok()
        .flatten()
        .and_then(|path| path.into_path().ok())
}

/// The open panel of the + menu: several files of the kinds `extensions` names (the Mac's `.fileImporter`). None when the panel
/// did not answer; no file when the user cancelled.
pub(crate) async fn choose_attachments<R: tauri::Runtime>(
    app: &AppHandle<R>,
    filter_name: String,
    extensions: Vec<&'static str>,
) -> Option<Vec<PathBuf>> {
    let dialog = app.dialog().file().add_filter(filter_name, &extensions);
    let chosen = tauri::async_runtime::spawn_blocking(move || dialog.blocking_pick_files())
        .await
        .ok()?;
    Some(
        chosen
            .unwrap_or_default()
            .into_iter()
            .filter_map(|path| path.into_path().ok())
            .collect(),
    )
}

/// The save panel, offering `name` in `open_in`. None when the user closed it.
pub(crate) async fn choose_file(
    app: &AppHandle,
    name: String,
    open_in: Option<PathBuf>,
) -> Option<PathBuf> {
    let mut dialog = app
        .dialog()
        .file()
        .set_file_name(name)
        .set_can_create_directories(true);
    if let Some(folder) = open_in {
        dialog = dialog.set_directory(folder);
    }
    tauri::async_runtime::spawn_blocking(move || dialog.blocking_save_file())
        .await
        .ok()
        .flatten()
        .and_then(|path| path.into_path().ok())
}

/// Only addresses of the app's own attachment server are read.
fn is_attachment_address(url: &str) -> bool {
    url.starts_with("attachment://localhost/") || url.starts_with("http://attachment.localhost/")
}

/// Asks the attachment server, as the web view does.
async fn ask(
    app: &AppHandle,
    url: &str,
    method: Method,
    range: Option<(u64, u64)>,
) -> Option<tauri::http::Response<Vec<u8>>> {
    let mut request = Request::builder().method(method).uri(url);
    if let Some((first, last)) = range {
        request = request.header(header::RANGE, format!("bytes={first}-{last}"));
    }
    let request = request.body(Vec::new()).ok()?;
    let runtime = app.state::<AppRuntime>();
    let session = app.state::<SessionState>();
    Some(serve::respond(&request, &runtime, &session).await)
}

/// Copies the attachment at `url`, piece by piece, into `staged`.
async fn copy_into(app: &AppHandle, url: &str, staged: &mut Staged) -> Result<(), DesktopError> {
    copy_with(|method, range| ask(app, url, method, range), staged).await
}

/// The copy itself, over whatever answers as the attachment server does: its length first, then range after range.
async fn copy_with<F, Answer>(ask: F, staged: &mut Staged) -> Result<(), DesktopError>
where
    F: Fn(Method, Option<(u64, u64)>) -> Answer,
    Answer: std::future::Future<Output = Option<tauri::http::Response<Vec<u8>>>>,
{
    let unreadable = DesktopError::new(DesktopErrorCode::AttachmentUnreadable);
    let head = ask(Method::HEAD, None).await.ok_or(unreadable)?;
    if head.status() != StatusCode::OK {
        return Err(unreadable);
    }
    let length: u64 = head
        .headers()
        .get(header::CONTENT_LENGTH)
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.parse().ok())
        .ok_or(unreadable)?;
    let mut offset = 0;
    while offset < length {
        let last = (offset + serve_chunk() - 1).min(length - 1);
        let part = ask(Method::GET, Some((offset, last)))
            .await
            .ok_or(unreadable)?;
        let body = part.body();
        if part.status() != StatusCode::PARTIAL_CONTENT || body.is_empty() {
            return Err(unreadable);
        }
        staged
            .write(body)
            .map_err(|_| DesktopError::new(DesktopErrorCode::SaveFailed))?;
        offset += body.len() as u64;
    }
    Ok(())
}

fn serve_chunk() -> u64 {
    marmot_app::MAX_ATTACHMENT_LOCAL_READ_BYTES as u64
}

/// Saves the attachment at `url`: into the download folder under a name no file there has, or where the user says when
/// they asked to be asked. A chosen folder that is not there now asks for one, and keeps the answer.
pub(crate) async fn save_attachment(
    app: &AppHandle,
    url: String,
    file_name: String,
    media_type: String,
    folder_title: String,
) -> Result<SaveOutcome, DesktopError> {
    if !is_attachment_address(&url) {
        return Err(DesktopError::new(DesktopErrorCode::AttachmentUnreadable));
    }
    let failed = DesktopError::new(DesktopErrorCode::SaveFailed);
    let name = save::suggested_file_name(&file_name, &media_type);
    let stored = lock(&app.state::<Desktop>().preferences).clone();
    let downloads_folder = downloads(app);
    let destination =
        save::resolve_destination(stored.save_folder.as_deref(), downloads_folder.as_deref());
    // Where a panel opens: the folder downloads go to, else the one chosen before, else Downloads.
    let default_folder = destination
        .clone()
        .or(stored.save_folder.clone())
        .or(downloads_folder);
    if stored.always_ask_where_to_save {
        let Some(path) = choose_file(app, name, default_folder).await else {
            return Ok(SaveOutcome::Cancelled);
        };
        let folder = path.parent().ok_or(failed)?.to_owned();
        let mut staged = Staged::new(&folder).map_err(|_| failed)?;
        copy_into(app, &url, &mut staged).await?;
        let saved = staged.replace(&path).map_err(|_| failed)?;
        return Ok(SaveOutcome::Saved {
            file_name: file_display_name(&saved),
        });
    }
    let folder = match destination {
        Some(folder) => folder,
        None => {
            let Some(folder) = choose_folder(app, folder_title, default_folder).await else {
                return Ok(SaveOutcome::Cancelled);
            };
            // What the user chose now is where the next downloads go. A choice that cannot be kept forgets the old one.
            let kept = folder.clone();
            if apply_preferences(app, |stored| stored.save_folder = Some(kept)).is_err() {
                let _ = apply_preferences(app, |stored| stored.save_folder = None);
            }
            folder
        }
    };
    let mut staged = Staged::new(&folder).map_err(|_| failed)?;
    copy_into(app, &url, &mut staged).await?;
    let saved = staged.publish(&name).map_err(|_| failed)?;
    Ok(SaveOutcome::Saved {
        file_name: file_display_name(&saved),
    })
}

fn file_display_name(path: &std::path::Path) -> String {
    path.file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_default()
}

/// The system's login items, through Tauri's plugin.
pub(crate) fn launch_at_login_service(app: &AppHandle) -> impl LaunchAtLoginService + '_ {
    struct Plugin<'a>(&'a AppHandle);
    impl LaunchAtLoginService for Plugin<'_> {
        fn is_enabled(&self) -> Result<bool, Failed> {
            self.0.autolaunch().is_enabled().map_err(|_| Failed)
        }
        fn register(&self) -> Result<(), Failed> {
            self.0.autolaunch().enable().map_err(|_| Failed)
        }
        fn unregister(&self) -> Result<(), Failed> {
            self.0.autolaunch().disable().map_err(|_| Failed)
        }
    }
    Plugin(app)
}

#[cfg(test)]
mod tests {
    use tauri::http::{Method, Response, StatusCode, header};

    use super::{Staged, copy_with, is_attachment_address, serve_chunk};
    use crate::desktop::DesktopErrorCode;

    type Answer = std::future::Ready<Option<Response<Vec<u8>>>>;

    /// Answers as the attachment server does, for `bytes`; `broken` drops the range that starts there.
    fn server(
        bytes: Vec<u8>,
        broken: Option<u64>,
    ) -> impl Fn(Method, Option<(u64, u64)>) -> Answer {
        move |method, range| {
            let answer = match (method, range) {
                (Method::HEAD, None) => Response::builder()
                    .status(StatusCode::OK)
                    .header(header::CONTENT_LENGTH, bytes.len())
                    .body(Vec::new()),
                (Method::GET, Some((first, _))) if Some(first) == broken => Response::builder()
                    .status(StatusCode::NOT_FOUND)
                    .body(Vec::new()),
                (Method::GET, Some((first, last))) => {
                    let first = usize::try_from(first).expect("first");
                    let last = usize::try_from(last).expect("last").min(bytes.len() - 1);
                    Response::builder()
                        .status(StatusCode::PARTIAL_CONTENT)
                        .body(bytes[first..=last].to_vec())
                }
                _ => Response::builder()
                    .status(StatusCode::BAD_REQUEST)
                    .body(Vec::new()),
            };
            std::future::ready(answer.ok())
        }
    }

    #[tokio::test]
    async fn an_attachment_is_copied_range_by_range_and_published_whole() {
        let chunk = usize::try_from(serve_chunk()).expect("chunk");
        let bytes: Vec<u8> = (0..chunk * 2 + 17)
            .map(|index| u8::try_from(index % 251).expect("byte"))
            .collect();
        let folder = tempfile::tempdir().expect("folder");
        let mut staged = Staged::new(folder.path()).expect("stage");
        copy_with(server(bytes.clone(), None), &mut staged)
            .await
            .expect("copy");
        let saved = staged.publish("film.mp4").expect("publish");
        assert_eq!(std::fs::read(saved).expect("read"), bytes);
    }

    #[tokio::test]
    async fn an_attachment_that_goes_away_meanwhile_leaves_nothing() {
        let chunk = serve_chunk();
        let bytes = vec![7u8; usize::try_from(chunk).expect("chunk") + 5];
        let folder = tempfile::tempdir().expect("folder");
        let mut staged = Staged::new(folder.path()).expect("stage");
        let failed = copy_with(server(bytes, Some(chunk)), &mut staged).await;
        assert_eq!(
            failed.map_err(|error| error.code),
            Err(DesktopErrorCode::AttachmentUnreadable)
        );
        drop(staged);
        assert_eq!(std::fs::read_dir(folder.path()).expect("list").count(), 0);
    }

    #[test]
    fn only_the_apps_attachment_addresses_are_saved() {
        assert!(is_attachment_address("attachment://localhost/1/aa/bb"));
        assert!(is_attachment_address("http://attachment.localhost/1/aa"));
        assert!(!is_attachment_address("https://example.com/file"));
        assert!(!is_attachment_address("file:///etc/passwd"));
        assert!(!is_attachment_address("attachment://evil/1"));
    }
}
