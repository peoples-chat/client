// SPDX-License-Identifier: AGPL-3.0-only
// No White Noise source: White Noise's apps have no web view.
//! The way to the page and back, in a real web view: a page signs up, opens a chat over a real `Channel`, sends, and
//! gets the message on the channel and an event under its name. The commands, the channel and the events are this
//! crate's, installed as the app installs them (`install`, `mount_events`, `events`, `hold`); the core is a real one
//! over a relay on this machine.
//!
//! Until P3.9 of docs/core-split/README.md the end-to-end tests' bridge showed this, through the whole app's hidden
//! web view. What is the app's own and not this crate's (its capability, its release build) the app's smoke open
//! shows (src-tauri/src/smoke.rs).
//!
//! It needs a real web view, which macOS only makes on the main thread, so this file has no test harness: it is one
//! test.

mod support;

use std::{
    borrow::Cow,
    process::ExitCode,
    sync::mpsc,
    thread,
    time::{Duration, Instant},
};

use pc_domain::{Core, api::app::AppInfo};
use pc_marmot::{
    executor::{self, STACK_SIZE},
    runtime::{
        AppRuntime, MarmotHost, RuntimeOwner,
        testing::{self, MemorySecretStore},
    },
};
use pc_testkit::two_clients::TestRelay;
use serde::Deserialize;
use tauri::{
    Assets, Manager, WebviewUrl, WebviewWindowBuilder, Wry,
    test::mock_context,
    utils::{
        acl::ExecutionContext,
        assets::{AssetKey, AssetsIter, CspHash},
    },
};

const TEST: &str = "a_page_in_a_real_web_view_calls_subscribes_and_listens";
const WINDOW: &str = "main";
/// Making an account and a chat with real keys takes seconds; a busy machine gets more.
const WITHIN: Duration = Duration::from_secs(120);
const PAUSE: Duration = Duration::from_millis(100);

/// The page: what a front end does through `@tauri-apps/api`, written out. A channel is a callback named
/// `__CHANNEL__:<id>` whose messages come as `{ message, index }`; a listener is the event plugin's.
const PAGE: &str = r#"<!doctype html>
<html><head><meta charset="utf-8"><title>web view</title></head><body><script>
const state = (window.__test = { step: "loading", event: false, message: false, error: null });
const said = "Hello from a real web view";
(async () => {
  const internals = window.__TAURI_INTERNALS__;
  const call = (command, args) => internals.invoke(command, args);
  const pause = (ms) => new Promise((done) => setTimeout(done, ms));

  state.step = "listening";
  const heard = internals.transformCallback((event) => {
    if (event.event === "accounts-changed" && event.payload.list.accounts.length === 1) state.event = true;
  });
  await call("plugin:event|listen", { event: "accounts-changed", target: { kind: "Any" }, handler: heard });

  state.step = "signing up";
  const created = await call("create_identity", { profile: { name: "Mia", displayName: "Mia" } });
  const accountRef = created.account.label;
  while ((await call("account_setup_readiness", { accountRef })) !== "networkReady") await pause(50);
  const { scopeId } = await call("activate_account_scope", { accountRef });

  state.step = "making a chat";
  const options = { description: null, initialImage: null, disappearingMessageSecs: 0 };
  const made = await call("create_group", { scopeId, name: "Note to self", memberRefs: [], options });
  const groupIdHex = made.created.groupIdHex;

  state.step = "opening the chat";
  const channel = internals.transformCallback((sent) => {
    const message = sent.message;
    if (!message || message.type !== "update") return;
    if (JSON.stringify(message.data).includes(said)) state.message = true;
    // The next update comes when this one was handled.
    call("ack_subscription", { subId: message.subId });
  });
  await call("open_conversation_window", {
    scopeId, groupIdHex, target: { type: "latest" }, initialRows: null, timeoutMs: 0, channel: `__CHANNEL__:${channel}`,
  });

  state.step = "sending";
  await call("send_text_with_client_token", { scopeId, groupIdHex, text: said, tags: [], clientToken: "first" });
  state.step = "waiting for the message and the event";
})().catch((error) => {
  state.error = `${state.step}: ${typeof error === "string" ? error : JSON.stringify(error) ?? String(error)}`;
});
</script></body></html>"#;

/// Asks the page how far it is.
const PROBE: &str = "(() => window.__test ?? null)()";

/// What the page answers to [`PROBE`].
#[derive(Debug, Default, Deserialize)]
struct Seen {
    step: String,
    event: bool,
    message: bool,
    error: Option<String>,
}

/// The app's files: the one page.
struct OnePage;

impl Assets<Wry> for OnePage {
    fn get(&self, key: &AssetKey) -> Option<Cow<'_, [u8]>> {
        (key.as_ref() == "/index.html").then(|| Cow::Borrowed(PAGE.as_bytes()))
    }

    fn iter(&self) -> Box<AssetsIter<'_>> {
        Box::new(std::iter::once((
            Cow::Borrowed("/index.html"),
            Cow::Borrowed(PAGE.as_bytes()),
        )))
    }

    fn csp_hashes(&self, _: &AssetKey) -> Box<dyn Iterator<Item = CspHash<'_>> + '_> {
        Box::new(std::iter::empty())
    }
}

fn about() -> AppInfo {
    AppInfo {
        version: "1.0.0".to_owned(),
        mdk_version: "1.0.0".to_owned(),
        mdk_commit: "0000000".to_owned(),
    }
}

/// Asks the page until both came, it failed, or the time is over.
fn watch(app: &tauri::AppHandle) -> Result<(), String> {
    let (send, answers) = mpsc::channel();
    let end = Instant::now() + WITHIN;
    let mut seen = Seen::default();
    while Instant::now() < end {
        if let Some(window) = app.get_webview_window(WINDOW) {
            let send = send.clone();
            // A window that is still opening refuses; the next round asks again.
            let _ = window.eval_with_callback(PROBE, move |answer| {
                let _ = send.send(answer);
            });
        }
        thread::sleep(PAUSE);
        while let Ok(answer) = answers.try_recv() {
            if let Ok(answer) = serde_json::from_str(&answer) {
                seen = answer;
            }
        }
        if let Some(error) = &seen.error {
            return Err(format!("the page failed while {error}"));
        }
        if seen.event && seen.message {
            return Ok(());
        }
    }
    let Seen {
        step,
        event,
        message,
        ..
    } = seen;
    Err(format!(
        "after {WITHIN:?} the page was \"{step}\"; the event came: {event}; the message came over the channel: {message}"
    ))
}

fn run() -> Result<(), String> {
    // The runtime the cores' tasks and Tauri's commands run on, with the stack MDK's futures need, as in the app.
    let runtime = executor::with_stack_size(STACK_SIZE).map_err(|error| error.to_string())?;
    executor::set(runtime.handle().clone());
    tauri::async_runtime::set(runtime.handle().clone());

    let relay = runtime.block_on(TestRelay::start());
    let folder = tempfile::tempdir().map_err(|error| error.to_string())?;
    let config = testing::config(vec![relay.url().to_owned()], MemorySecretStore::default());
    let owner: AppRuntime =
        RuntimeOwner::new(MarmotHost::new(Some(folder.path().to_owned()), config));
    runtime
        .block_on(owner.start())
        .map_err(|error| format!("the runtime did not start: {error:?}"))?;

    // As the app installs the core in Tauri (src-tauri/src/lib.rs).
    let (builder, installed) = pc_tauri::install(tauri::Builder::default());
    let builder = builder.setup({
        let owner = owner.clone();
        move |app| {
            installed.mount_events(app);
            let events = pc_tauri::events(app.handle());
            let core = Core::builder(owner, about(), events).build();
            pc_tauri::hold(app.handle(), core).start();
            Ok(())
        }
    });
    let mut context = mock_context(OnePage);
    // The app's window may listen to events (src-tauri/capabilities/main.json). A test's context has no capability
    // file, so this says the same for the one command of a plugin the page calls.
    context
        .runtime_authority_mut()
        .__allow_command("plugin:event|listen".to_owned(), ExecutionContext::Local);
    #[cfg_attr(not(target_os = "macos"), allow(unused_mut))]
    let mut app = builder
        .build(context)
        .map_err(|error| format!("the app: {error}"))?;
    #[cfg(target_os = "macos")]
    app.set_activation_policy(tauri::ActivationPolicy::Accessory);
    WebviewWindowBuilder::new(&app, WINDOW, WebviewUrl::default())
        .visible(false)
        .build()
        .map_err(|error| format!("a window: {error}"))?;

    let (send, outcome) = mpsc::channel();
    let handle = app.handle().clone();
    thread::spawn(move || {
        let _ = send.send(watch(&handle));
        handle.exit(0);
    });
    app.run_return(|_, _| {});
    let outcome = outcome
        .try_recv()
        .unwrap_or_else(|_| Err("the app ended before the page was asked".to_owned()));
    runtime.block_on(owner.shut_down());
    outcome
}

fn main() -> ExitCode {
    support::one_test(TEST, run)
}
