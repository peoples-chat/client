// SPDX-License-Identifier: AGPL-3.0-only
//! The end-to-end tests' bridge: debug builds with the feature `e2e` only. See docs/e2e.md.
//!
//! `PEOPLES_CHAT_E2E` names a test hub on this machine (`http://127.0.0.1:<port>/`). The app's window is then hidden, and
//! its web view loads the hub's host page instead of the front end. That page passes the calls of the front end, which
//! runs in Chromium under Playwright, to the app's commands through Tauri's own IPC, and passes the answers, events and
//! channel messages back. Nothing else changes: the commands, their permissions and the runtime are the app's.
//!
//! `PEOPLES_CHAT_E2E_DATA` is the folder the runtime opens, so that two apps on one machine keep their data and keys apart.
//! The bridge refuses to start without `PEOPLES_CHAT_RELAY`: the tests never publish on public relays.

// A release build with the bridge cannot be made: `packaging/package.ts` also looks for it in every package.
#[cfg(all(feature = "e2e", not(debug_assertions)))]
compile_error!("the feature `e2e` is for debug builds only: see docs/e2e.md");

use std::{env, ffi::OsString, path::PathBuf};

use tauri::{
    Context, Runtime,
    utils::config::{BackgroundThrottlingPolicy, WebviewUrl, WindowConfig},
};
use url::{Host, Url};

use pc_marmot::runtime::MarmotHost;

/// The hub. Its name is also what `packaging/package.ts` looks for in a release build.
const VARIABLE: &str = "PEOPLES_CHAT_E2E";
const DATA_VARIABLE: &str = "PEOPLES_CHAT_E2E_DATA";
const RELAY_VARIABLE: &str = "PEOPLES_CHAT_RELAY";
/// The page of the hub that runs in the app's web view.
const HOST_PAGE: &str = "__e2e/host.html";

/// Points the windows at the hub and hides them, when the environment names one.
pub(crate) fn configure<R: Runtime>(context: &mut Context<R>) {
    let Some(hub) = requested() else {
        return;
    };
    eprintln!("{VARIABLE}: the front end is driven from {hub}");
    #[cfg(unix)]
    end_with_parent();
    let config = context.config_mut();
    config.build.dev_url = Some(hub);
    for window in &mut config.app.windows {
        drive(window);
    }
}

/// A window whose web view runs the hub's host page: not seen, and awake all the same.
fn drive(window: &mut WindowConfig) {
    window.url = WebviewUrl::App(HOST_PAGE.into());
    // On iOS an app without a window on the screen stays in the background, where the lifecycle suspends the runtime
    // (plugins/lifecycle): there the host page is shown, as nothing else of the app's is.
    window.visible = cfg!(target_os = "ios");
    window.focus = false;
    // A web view that is not seen is suspended by the system after a few seconds, and the calls of the test with it:
    // an app waits for the others for longer than that.
    window.background_throttling = Some(BackgroundThrottlingPolicy::Disabled);
}

/// Keeps the web view process of a driven app's hidden window running at the priority of a seen one.
///
/// `background_throttling` (WebKit's `inactiveSchedulingPolicy`) keeps a hidden page from being suspended, but macOS
/// still puts the web view process of a page nobody sees into App Nap (WebKit's page-visibility-based process
/// suppression; `-NSAppSleepDisabled` reaches the app's own process only). On a machine busy with other work such a process
/// got no time for minutes: its host page answered no call, or did not come back after a reload, while the app's process
/// waited idle (sampled in #1074). The tests' apps have no window to show, so the suppression is turned off for them.
pub(crate) fn keep_awake<R: Runtime>(app: &tauri::AppHandle<R>) {
    use tauri::Manager;
    if requested().is_none() {
        return;
    }
    for webview in app.webview_windows().into_values() {
        #[cfg(target_os = "macos")]
        if let Err(error) = webview.with_webview(|platform| unsuppress(platform.inner())) {
            eprintln!("{VARIABLE}: the web view's process suppression stays on: {error}");
        }
        let _ = webview;
    }
}

/// Turns off what WebKit does to a page nobody sees, for the `WKWebView` at `webview`: the process suppression and the
/// throttling of its timers, each where this WebKit has the setting.
#[cfg(target_os = "macos")]
fn unsuppress(webview: *mut std::ffi::c_void) {
    use objc2::{
        msg_send,
        runtime::{AnyObject, Bool, MessageReceiver},
        sel,
    };

    // SAFETY: Tauri hands out the window's live `WKWebView` on the main thread; `configuration` and `preferences` are
    // public API returning objects, and each private setter is sent only after `respondsToSelector:` says it exists.
    unsafe {
        let Some(webview) = webview.cast::<AnyObject>().as_ref() else {
            return;
        };
        let configuration: *mut AnyObject = msg_send![webview, configuration];
        let Some(configuration) = configuration.as_ref() else {
            return;
        };
        let preferences: *mut AnyObject = msg_send![configuration, preferences];
        let Some(preferences) = preferences.as_ref() else {
            return;
        };
        for (setter, name) in [
            (
                sel!(_setPageVisibilityBasedProcessSuppressionEnabled:),
                "page-visibility-based process suppression",
            ),
            // The host page's timers (its reload after a lost stream) would wait longer and longer otherwise.
            (
                sel!(_setHiddenPageDOMTimerThrottlingEnabled:),
                "hidden-page timer throttling",
            ),
            (
                sel!(_setHiddenPageDOMTimerThrottlingAutoIncreases:),
                "growing hidden-page timer throttling",
            ),
        ] {
            let known: bool = msg_send![preferences, respondsToSelector: setter];
            if !known {
                eprintln!("{VARIABLE}: this WebKit has no {name} to turn off");
                continue;
            }
            // SAFETY: each of these setters takes one BOOL and returns nothing (WebKit's WKPreferencesPrivate.h).
            let (): () = MessageReceiver::send_message(preferences, setter, (Bool::NO,));
            eprintln!("{VARIABLE}: the hidden web view's {name} is off");
        }
    }
}

/// Ends the app when the test that started it is gone, even when that ended without stopping it.
#[cfg(unix)]
fn end_with_parent() {
    use std::{os::unix::process::parent_id, thread, time::Duration};

    let parent = parent_id();
    let watch = thread::Builder::new()
        .name("e2e-parent".into())
        .spawn(move || {
            while parent_id() == parent {
                thread::sleep(Duration::from_secs(1));
            }
            eprintln!("{VARIABLE}: the test is gone, the app ends");
            std::process::exit(0);
        });
    watch.expect("start the e2e watch");
}

/// The runtime's host over the test's folder, opened as the app opens its own (with the relay of `PEOPLES_CHAT_RELAY`).
pub(crate) fn host() -> Option<MarmotHost> {
    requested()?;
    let folder = env::var_os(DATA_VARIABLE)
        .filter(|value| !value.is_empty())
        .unwrap_or_else(|| panic!("{DATA_VARIABLE}: needed with {VARIABLE}"));
    Some(crate::runtime::launch::host_in(PathBuf::from(folder)))
}

/// Whether a test drives this app. Several such apps run on one machine, each a person of its own: a second launch is
/// then not the first one asked to come to the front (`desktop::shell::plugins`).
pub(crate) fn driven() -> bool {
    requested().is_some()
}

/// The hub, when the environment names one. Ends the app when it names something else, or no local relay.
fn requested() -> Option<Url> {
    match hub(env::var_os(VARIABLE), env::var_os(RELAY_VARIABLE)) {
        Ok(hub) => hub,
        Err(reason) => panic!("{VARIABLE}: {reason}"),
    }
}

fn hub(value: Option<OsString>, relay: Option<OsString>) -> Result<Option<Url>, &'static str> {
    let Some(value) = value.filter(|value| !value.is_empty()) else {
        return Ok(None);
    };
    if relay.is_none_or(|relay| relay.is_empty()) {
        return Err("needs PEOPLES_CHAT_RELAY, a relay on this machine");
    }
    let text = value.to_str().ok_or("not text")?.trim();
    let url = Url::parse(text).map_err(|_| "not an address like http://127.0.0.1:4100/")?;
    if url.scheme() != "http" {
        return Err("not an http:// address");
    }
    let local = match url.host() {
        Some(Host::Domain(name)) => name == "localhost",
        Some(Host::Ipv4(address)) => address.is_loopback(),
        Some(Host::Ipv6(address)) => address.is_loopback(),
        None => false,
    };
    if !local {
        return Err("not a hub on this machine");
    }
    Ok(Some(url))
}

#[cfg(test)]
mod tests {
    use super::*;

    const RELAY: &str = "ws://127.0.0.1:7777";

    fn asked(value: &str, relay: Option<&str>) -> Result<Option<String>, &'static str> {
        hub(Some(value.into()), relay.map(Into::into)).map(|url| url.map(String::from))
    }

    #[test]
    fn a_hub_on_this_machine_is_taken() {
        for local in [
            "http://127.0.0.1:4100/",
            "http://localhost:4100",
            "http://[::1]:4100/",
        ] {
            assert!(asked(local, Some(RELAY)).unwrap().is_some(), "{local}");
        }
        assert_eq!(hub(None, Some(RELAY.into())), Ok(None));
        assert_eq!(hub(Some("".into()), None), Ok(None));
    }

    #[test]
    fn a_driven_window_is_hidden_and_never_suspended() {
        let mut window = WindowConfig::default();
        drive(&mut window);
        // Hidden on computers; on iOS hidden would leave the app in the background, its runtime suspended.
        assert_eq!(window.visible, cfg!(target_os = "ios"));
        assert!(!window.focus);
        assert_eq!(window.url, WebviewUrl::App(HOST_PAGE.into()));
        // Hidden web views are suspended otherwise: the first of two apps then answers no call while the second starts.
        assert_eq!(
            window.background_throttling,
            Some(BackgroundThrottlingPolicy::Disabled)
        );
    }

    #[test]
    fn an_app_is_driven_only_when_a_hub_is_named() {
        // The tests of this crate are not started by a hub.
        assert!(env::var_os(VARIABLE).is_none());
        assert!(!driven());
    }

    #[test]
    fn anything_else_ends_the_app() {
        assert!(asked("http://example.com:4100/", Some(RELAY)).is_err());
        assert!(asked("https://127.0.0.1:4100/", Some(RELAY)).is_err());
        assert!(asked("nonsense", Some(RELAY)).is_err());
    }

    #[test]
    fn the_bridge_needs_a_local_relay() {
        assert!(asked("http://127.0.0.1:4100/", None).is_err());
        assert!(asked("http://127.0.0.1:4100/", Some("")).is_err());
    }
}
