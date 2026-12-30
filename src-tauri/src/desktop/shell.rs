// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-linux/app/tray.c and app/sdlrl/sdlrl.odin (the tray, Show, Quit, closing to
// it), whitenoise-mac/whitenoise-mac/Core/Notifications/MacLocalNotificationCenter.swift (posting, the click),
// DockBadgeController.swift and Core/Media/MediaDownloadPanels.swift (the panels)
//! What talks to the computer: the window, the tray, the menu bar, the system's notifications and panels. It is the
//! core's port `DesktopShell` (`Computer`): what is shown, and when, is the core's (docs/desktop.md).

use std::{
    collections::HashMap,
    path::PathBuf,
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, AtomicUsize, Ordering},
    },
    time::{SystemTime, UNIX_EPOCH},
};

use async_trait::async_trait;
// The window's title carries the unread total off macOS only; a Mac's Dock does.
#[cfg(not(target_os = "macos"))]
use pc_domain::session::desktop::badge;
use pc_domain::{
    Core,
    notify::desktop::ShownNotification,
    ports::{
        desktop::{DesktopShell, DesktopSystem, NotShown, OnClicked, Tray},
        platform::{SceneChange, ScenePhase},
    },
    session::desktop::{
        launch_at_login::{Failed, LaunchAtLoginService},
        links,
        menu::{DesktopLabels, MenuCommand, MenuState, TRAY_QUIT, TRAY_SHOW},
    },
};
use tauri::{
    AppHandle, Manager, Runtime, WebviewWindow,
    menu::{Menu, MenuItem, PredefinedMenuItem, Submenu},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
};
use tauri_plugin_autostart::ManagerExt as _;
use tauri_plugin_deep_link::DeepLinkExt;
use tauri_plugin_dialog::DialogExt;

const MAIN_WINDOW: &str = "main";
const TRAY_ID: &str = "main";
/// Threads that wait for a click at once. Past them a notification is shown without one.
const MAX_WAITING: usize = 16;

/// What the shell keeps of what it shows. Its locks are held for moments only.
#[derive(Default)]
pub(crate) struct Shown {
    /// Whether the tray's icon is there: closing the window hides it only then.
    tray_ready: AtomicBool,
    /// Threads waiting for a click on a notification.
    waiting: AtomicUsize,
    /// Linux replaces a notification by the number the server gave it.
    #[cfg_attr(not(all(unix, not(target_os = "macos"))), allow(dead_code))]
    server_ids: Mutex<HashMap<String, u32>>,
}

#[cfg(all(unix, not(target_os = "macos")))]
fn lock<T>(mutex: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    mutex
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
}

/// This computer, as the core's port.
pub(crate) struct Computer {
    app: AppHandle,
    shown: Arc<Shown>,
}

impl Computer {
    /// The port over `app`. What it keeps is in the app's hands too, for the window's own events.
    pub(crate) fn new(app: &AppHandle) -> Self {
        let shown = Arc::new(Shown::default());
        app.manage(Arc::clone(&shown));
        Self {
            app: app.clone(),
            shown,
        }
    }
}

fn tray_is_there(app: &AppHandle) -> bool {
    app.try_state::<Arc<Shown>>()
        .is_some_and(|shown| shown.tray_ready.load(Ordering::SeqCst))
}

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
    #[cfg(target_os = "macos")]
    {
        // The banner names the app. A build that is not in a bundle has no identifier of its own; it shows nothing then.
        let _ = notify_rust::set_application(&app.config().identifier);
    }
    if let Some(window) = app.get_webview_window(MAIN_WINDOW) {
        watch_window(app, &window);
    }
    // The user's choices are read, and the tray and the menu bar are drawn.
    let core = app.state::<Core>();
    pc_domain::session::desktop::open(&core);
    if core.desktop().starts_hidden(tray_is_there(app))
        && let Some(window) = app.get_webview_window(MAIN_WINDOW)
    {
        let _ = window.hide();
    }
    app.on_menu_event(|app, event| {
        app.state::<Core>().menu_item_chosen(event.id().as_ref());
    });
    follow_links(app);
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
    if let Some(core) = app.try_state::<Core>() {
        core.scene_changed(change);
    }
}

fn watch_window(app: &AppHandle, window: &WebviewWindow) {
    let (handle, hidden) = (app.clone(), window.clone());
    window.on_window_event(move |event| {
        // Close to tray hides the window only while the tray is there to bring it back; else the app ends.
        if let tauri::WindowEvent::CloseRequested { api, .. } = event
            && handle
                .state::<Core>()
                .desktop()
                .hides_on_close(tray_is_there(&handle))
        {
            api.prevent_close();
            let _ = hidden.hide();
            tell_lock(&handle, ScenePhase::Background);
        }
    });
}

/// The tray's icon with `wanted`'s words, made when it is not there. Whether it could be made is kept.
fn draw_tray(app: &AppHandle, shown: &Shown, wanted: Option<Tray>) {
    let Some(wanted) = wanted else {
        // Without it a hidden window comes back.
        if app.remove_tray_by_id(TRAY_ID).is_some() {
            shown.tray_ready.store(false, Ordering::SeqCst);
            if app
                .get_webview_window(MAIN_WINDOW)
                .is_some_and(|window| !window.is_visible().unwrap_or(true))
            {
                show_main(app);
            }
        }
        return;
    };
    if let Some(tray) = app.tray_by_id(TRAY_ID) {
        let _ = tray.set_menu(tray_menu(app, &wanted).ok());
        let _ = tray.set_tooltip(Some(wanted.tooltip));
        return;
    }
    let built = tray_menu(app, &wanted).and_then(|menu| {
        let mut builder = TrayIconBuilder::with_id(TRAY_ID)
            .menu(&menu)
            .show_menu_on_left_click(false)
            .tooltip(&wanted.tooltip)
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
    shown.tray_ready.store(built.is_ok(), Ordering::SeqCst);
}

fn tray_menu(app: &AppHandle, tray: &Tray) -> tauri::Result<Menu<tauri::Wry>> {
    Menu::with_items(
        app,
        &[
            &MenuItem::with_id(app, TRAY_SHOW, &tray.show, true, None::<&str>)?,
            &MenuItem::with_id(app, TRAY_QUIT, &tray.quit, true, None::<&str>)?,
        ],
    )
}

fn app_name(app: &AppHandle) -> String {
    app.config()
        .product_name
        .clone()
        .unwrap_or_else(|| app.package_info().name.clone())
}

/// The menu bar of a Mac. Windows and Linux keep their windows without one, as White Noise for Linux does.
fn mac_menu(
    app: &AppHandle,
    labels: &DesktopLabels,
    state: MenuState,
) -> tauri::Result<Menu<tauri::Wry>> {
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

#[async_trait]
impl DesktopShell for Computer {
    fn system(&self) -> DesktopSystem {
        if cfg!(target_os = "macos") {
            DesktopSystem::Macos
        } else if cfg!(windows) {
            DesktopSystem::Windows
        } else {
            DesktopSystem::Linux
        }
    }

    fn app_name(&self) -> String {
        app_name(&self.app)
    }

    fn downloads(&self) -> Option<PathBuf> {
        self.app.path().download_dir().ok()
    }

    fn documents(&self) -> Option<PathBuf> {
        self.app.path().document_dir().ok()
    }

    /// Shows the notification, and waits for a click on it on a thread of its own.
    fn show_notification(
        &self,
        shown: &ShownNotification,
        clicked: OnClicked,
    ) -> Result<(), NotShown> {
        let app = &self.app;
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
            if let Some(id) = lock(&self.shown.server_ids).get(&shown.identifier) {
                notification.id(*id);
            }
        }
        let handle = notification.show().map_err(|_| NotShown)?;
        #[cfg(all(unix, not(target_os = "macos")))]
        {
            let mut ids = lock(&self.shown.server_ids);
            if ids.len() >= pc_domain::notify::desktop::ROUTE_LIMIT {
                ids.clear();
            }
            ids.insert(shown.identifier.clone(), handle.id());
        }
        let waiting = Arc::clone(&self.shown);
        if waiting.waiting.fetch_add(1, Ordering::SeqCst) >= MAX_WAITING {
            waiting.waiting.fetch_sub(1, Ordering::SeqCst);
            // Dropped, it is shown without waiting.
            drop(handle);
            return Ok(());
        }
        let waiter = app.clone();
        std::thread::spawn(move || {
            let was_clicked = Arc::new(AtomicBool::new(false));
            let seen = was_clicked.clone();
            let _ =
                handle.wait_for_response(move |response: &notify_rust::NotificationResponse| {
                    seen.store(response.is_default_action(), Ordering::SeqCst);
                });
            waiting.waiting.fetch_sub(1, Ordering::SeqCst);
            if was_clicked.load(Ordering::SeqCst) {
                // The window comes to the front, and the page opens the chat once it can.
                show_main(&waiter);
                clicked();
            }
        });
        Ok(())
    }

    fn tray(&self, tray: Option<Tray>) {
        draw_tray(&self.app, &self.shown, tray);
    }

    fn tray_tooltip(&self, tooltip: String) {
        if let Some(tray) = self.app.tray_by_id(TRAY_ID) {
            let _ = tray.set_tooltip(Some(tooltip));
        }
    }

    fn menu_bar(&self, labels: &DesktopLabels, state: MenuState) {
        if !cfg!(target_os = "macos") {
            return;
        }
        if let Ok(menu) = mac_menu(&self.app, labels, state) {
            let _ = self.app.set_menu(menu);
        }
    }

    fn badge(&self, label: Option<String>) {
        let Some(window) = self.app.get_webview_window(MAIN_WINDOW) else {
            return;
        };
        // The Dock's badge on a Mac; elsewhere the window's title, as White Noise for Linux.
        // set_badge_label exists only on macOS, so the choice is made at compile time.
        #[cfg(target_os = "macos")]
        let _ = window.set_badge_label(label);
        #[cfg(not(target_os = "macos"))]
        let _ = window.set_title(&badge::window_title(&app_name(&self.app), label.as_deref()));
    }

    async fn choose_folder(&self, title: String, open_in: Option<PathBuf>) -> Option<PathBuf> {
        choose_folder(&self.app, title, open_in).await
    }

    async fn choose_file(&self, name: String, open_in: Option<PathBuf>) -> Option<PathBuf> {
        choose_file(&self.app, name, open_in).await
    }

    fn login_items(&self) -> &dyn LaunchAtLoginService {
        self
    }
}

/// The system's login items, through Tauri's plugin.
impl LaunchAtLoginService for Computer {
    fn is_enabled(&self) -> Result<bool, Failed> {
        self.app.autolaunch().is_enabled().map_err(|_| Failed)
    }

    fn register(&self) -> Result<(), Failed> {
        self.app.autolaunch().enable().map_err(|_| Failed)
    }

    fn unregister(&self) -> Result<(), Failed> {
        self.app.autolaunch().disable().map_err(|_| Failed)
    }
}

/// Asks for a folder, opened in `open_in`. None when the user closed the panel.
async fn choose_folder(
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
async fn choose_file(app: &AppHandle, name: String, open_in: Option<PathBuf>) -> Option<PathBuf> {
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
