// SPDX-License-Identifier: AGPL-3.0-only
//! The back end of peoples.chat: a thin, typed layer over `marmot-app`. See docs/architecture.md.

pub mod accounts;
mod bindings;
// Calls: signals in the chat, no server (docs/calls.md).
pub mod calls;
#[cfg(test)]
mod capability_tests;
pub mod chats;
mod commands;
mod connectivity;
pub mod conversation;
pub mod desktop;
pub mod devices;
pub mod dispatch;
// The end-to-end tests' bridge: debug builds only (docs/e2e.md). Its own tests run without the feature too.
#[cfg(any(feature = "e2e", test))]
#[cfg_attr(not(feature = "e2e"), allow(dead_code))]
mod e2e;
pub mod emoji;
pub use pc_marmot::error;
mod events;
pub mod executor;
pub mod forward;
pub mod groups;
pub use pc_marmot::ids;
pub mod invites;
pub use pc_marmot::wire as ipc;
pub mod key_export;
pub mod link_previews;
pub mod linking;
pub mod media;
pub mod messages;
pub mod mutations;
pub mod network;
pub mod nip46;
pub mod notify;
pub mod onboarding;
pub mod people;
pub mod plugins;
pub mod polls;
pub mod push;
// The radio fallback (docs/radio.md).
pub mod radio;
pub mod runtime;
pub mod safety;
pub mod scope;
pub mod search;
#[cfg(desktop)]
mod smoke;
pub mod stickers;
pub mod storage;
pub mod subscriptions;
// The updater of the direct downloads (docs/updates.md).
pub mod updates;
pub mod wake;

use tauri::Manager;
use tauri_specta::Event;

use crate::events::AppFocusChanged;

/// Builds the app and runs it until its last window closes.
#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    executor::install();
    let bindings = bindings::builder();
    // The computer's plugins first: a second launch hands over to the running app before anything else starts.
    let builder = desktop::plugins(tauri::Builder::default())
        .plugin(tauri_plugin_phone::init())
        .plugin(tauri_plugin_background::init())
        .plugin(tauri_plugin_share::init())
        // The phone's own call screen and call audio (plugins/call/README.md).
        .plugin(tauri_plugin_call::init())
        // "Open link". No script of its own: a link opens only through the app's question first.
        .plugin(
            tauri_plugin_opener::Builder::new()
                .open_js_links_on_click(false)
                .build(),
        )
        .manage(plugins::share::PickedFiles::default())
        .manage(media::write::chosen::ChosenFiles::default())
        .manage(plugins::share::IncomingShares::default())
        .manage(plugins::share::RecentOffers::default())
        // Before the setup: a link that starts the app can come first.
        .manage(plugins::phone::OpenedLink::default())
        // Before the setup too: a tap can start the app. The process's: on Android the background connection may have
        // shown notifications with it before there was a page.
        .plugin(tauri_plugin_notify::init())
        .manage(plugins::notify::LocalNotifications::process());
    // MeshCore radios over Bluetooth on phones and Macs (docs/radio.md): Android (#1043), iOS (#1044) and macOS (#1045).
    #[cfg(any(mobile, target_os = "macos"))]
    let builder = builder.plugin(tauri_plugin_radio::init());
    // Where radios are paired: the computer's USB serial ports on Windows and Linux. A phone's Bluetooth, and a Mac's USB
    // ports and Bluetooth, come in the setup, with the plugin (`plugins::radio::launch`).
    #[cfg(all(desktop, not(target_os = "macos")))]
    let builder = builder.manage(radio::scope::RadioPortsState::system());
    // Off until what docs/push.md names is fixed.
    #[cfg(feature = "push")]
    let builder = builder.plugin(tauri_plugin_push::init());
    builder
        .invoke_handler(dispatch::on_the_runtime(
            commands::all_commands(),
            bindings.invoke_handler(),
        ))
        .register_asynchronous_uri_scheme_protocol("avatar", people::serve_avatar)
        .register_asynchronous_uri_scheme_protocol("sticker", stickers::pictures::serve)
        .register_asynchronous_uri_scheme_protocol("attachment", media::read::serve::serve)
        .setup(move |app| {
            bindings.mount_events(app);
            // Before anything opens an account's radio path.
            plugins::radio::launch(app.handle());
            let host = runtime::launch::host(app.handle());
            #[cfg(desktop)]
            let host = smoke::start(app.handle()).unwrap_or(host);
            #[cfg(feature = "e2e")]
            let host = e2e::host().unwrap_or(host);
            #[cfg(feature = "e2e")]
            e2e::keep_awake(app.handle());
            runtime::launch::launch(app.handle(), host);
            connectivity::launch(app.handle());
            plugins::lifecycle::launch(app.handle());
            plugins::phone::launch(app.handle());
            // Before any account's calls start: the system's call screen follows each from its start.
            plugins::call::launch(app.handle());
            // So is the notification of a missed call (design audit P3), on every platform.
            calls::notice::launch(app.handle());
            plugins::notify::launch(app.handle());
            // A text that comes over the radio is notified as a message (#1047), on every platform.
            radio::notice::launch_texts(app.handle());
            plugins::share::launch(app.handle());
            scope::launch(app.handle());
            accounts::launch(app.handle());
            people::launch(app.handle());
            link_previews::launch(app.handle());
            media::read::policy::launch(app.handle());
            plugins::background::launch(app.handle());
            #[cfg(feature = "push")]
            push::launch(app.handle());
            #[cfg(not(feature = "push"))]
            push::leave_out(app.handle());
            mutations::sweep::launch(app.handle());
            groups::lifecycle::events::launch(app.handle());
            invites::launch(app.handle());
            devices::events::launch(app.handle());
            desktop::launch(app.handle());
            updates::launch(app.handle());
            nip46::launch(app.handle());
            key_export::launch(app.handle());
            Ok(())
        })
        .on_page_load(|webview, payload| {
            if let tauri::webview::PageLoadEvent::Started = payload.event() {
                scope::page_replaced(webview.app_handle());
            }
        })
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::Focused(focused) = event {
                // The only failure is a window that is closing, which needs no event.
                let _ = AppFocusChanged { focused: *focused }.emit(window);
            }
        })
        .build(context())
        .expect("start peoples.chat")
        .run(|app, event| match event {
            tauri::RunEvent::ExitRequested { code, api, .. } => {
                if runtime::launch::exit_requested(app, code) {
                    api.prevent_exit();
                }
            }
            #[cfg(target_os = "android")]
            tauri::RunEvent::ActivityRequested { activity_id, .. } => {
                runtime::launch::activity_requested(app, activity_id)
            }
            tauri::RunEvent::Exit => {
                key_export::exit(app);
                runtime::launch::exit(app);
            }
            #[cfg(target_os = "macos")]
            tauri::RunEvent::Reopen { .. } => desktop::reopen(app),
            #[cfg(mobile)]
            tauri::RunEvent::Opened { urls } => {
                if let Some(link) = plugins::phone::link_of(urls) {
                    plugins::phone::opened(app, link);
                }
            }
            _ => {}
        });
}

/// The app's configuration. With the feature `e2e` the end-to-end tests can point it at their hub.
fn context() -> tauri::Context<tauri::Wry> {
    #[cfg_attr(not(feature = "e2e"), allow(unused_mut))]
    let mut context = tauri::generate_context!();
    #[cfg(feature = "e2e")]
    e2e::configure(&mut context);
    context
}
