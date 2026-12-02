// SPDX-License-Identifier: AGPL-3.0-only
//! The back end of peoples.chat: a thin, typed layer over `marmot-app`. See docs/architecture.md.

pub mod accounts;
mod bindings;
pub mod chats;
mod commands;
pub mod conversation;
pub mod desktop;
pub mod devices;
pub mod emoji;
pub mod error;
mod events;
pub mod executor;
pub mod groups;
pub mod ids;
pub mod ipc;
pub mod media;
pub mod messages;
pub mod mutations;
pub mod network;
pub mod nip46;
pub mod notify;
pub mod onboarding;
pub mod people;
mod plugins;
pub mod polls;
pub mod push;
pub mod runtime;
pub mod safety;
pub mod scope;
#[cfg(desktop)]
mod smoke;
pub mod stickers;
pub mod storage;
pub mod subscriptions;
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
        .manage(plugins::share::PickedFiles::default())
        .manage(plugins::share::IncomingShares::default())
        // Before the setup: a link that starts the app can come first.
        .manage(plugins::phone::OpenedLink::default())
        // Before the setup too: a tap can start the app.
        .plugin(tauri_plugin_notify::init())
        .manage(plugins::notify::LocalNotifications::default());
    // Off until what docs/push.md names is fixed.
    #[cfg(feature = "push")]
    let builder = builder.plugin(tauri_plugin_push::init());
    builder
        .invoke_handler(bindings.invoke_handler())
        .register_asynchronous_uri_scheme_protocol("avatar", people::serve_avatar)
        .register_asynchronous_uri_scheme_protocol("sticker", stickers::pictures::serve)
        .register_asynchronous_uri_scheme_protocol("attachment", media::read::serve::serve)
        .setup(move |app| {
            bindings.mount_events(app);
            let host = runtime::launch::host(app.handle());
            #[cfg(desktop)]
            let host = smoke::start(app.handle()).unwrap_or(host);
            runtime::launch::launch(app.handle(), host);
            plugins::lifecycle::launch(app.handle());
            plugins::phone::launch(app.handle());
            plugins::notify::launch(app.handle());
            plugins::share::launch(app.handle());
            scope::launch(app.handle());
            accounts::launch(app.handle());
            people::launch(app.handle());
            media::read::policy::launch(app.handle());
            plugins::background::launch(app.handle());
            #[cfg(feature = "push")]
            push::launch(app.handle());
            #[cfg(not(feature = "push"))]
            push::leave_out(app.handle());
            mutations::sweep::launch(app.handle());
            groups::lifecycle::events::launch(app.handle());
            devices::events::launch(app.handle());
            desktop::launch(app.handle());
            nip46::launch(app.handle());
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
        .build(tauri::generate_context!())
        .expect("start peoples.chat")
        .run(|app, event| match event {
            tauri::RunEvent::Exit => runtime::launch::exit(app),
            #[cfg(target_os = "macos")]
            tauri::RunEvent::Reopen { .. } => desktop::reopen(app),
            #[cfg(mobile)]
            tauri::RunEvent::Opened { urls } => {
                if let Some(url) = urls.into_iter().next_back() {
                    plugins::phone::opened(app, url.into());
                }
            }
            _ => {}
        });
}
