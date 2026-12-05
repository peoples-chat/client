// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise Linux: scripts/cross-smoke.sh (what a packaged app has to prove) and WN_SHOT in
// docs/configuration.md (an environment variable that makes the app show itself and exit).
//! The smoke open: a packaged app starts, shows its window, calls its back end, runs `marmot-app` and exits.
//!
//! `PEOPLES_CHAT_SMOKE` names a new or empty folder. The app's runtime owner opens `marmot-app` there, never on the
//! user's own data, with no relays and no keychain. The app writes `report.json` into the folder and exits with 0, or
//! with 1 when something did not work. `packaging/smoke.ts` runs it.

use std::{
    env, fs, io,
    path::{Path, PathBuf},
    process,
    sync::mpsc,
    thread,
    time::{Duration, Instant},
};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};

use crate::{
    executor,
    runtime::{
        AppRuntime, MarmotHost, RuntimePhase, RuntimeState,
        testing::{self, MemorySecretStore},
    },
};

const VARIABLE: &str = "PEOPLES_CHAT_SMOKE";
const WINDOW: &str = "main";
/// Under the 120 seconds packaging/smoke.ts allows, as cross-smoke.sh does, so that the app reports before it is killed.
const DEADLINE: Duration = Duration::from_secs(90);
const PAUSE: Duration = Duration::from_millis(250);

/// Asks the page whether React has drawn something, and calls a command the way `@tauri-apps/api` does. It knows no
/// screen, so it keeps working as screens change.
const PROBE: &str = r#"(() => {
  const state = (window.__peoplesChatSmoke ??= { asked: false, version: null, error: null });
  if (!state.asked && window.__TAURI_INTERNALS__) {
    state.asked = true;
    window.__TAURI_INTERNALS__.invoke("app_info").then(
      (info) => { state.version = info.version; },
      (error) => { state.error = String(error); },
    );
  }
  const root = document.getElementById("root");
  return { drawn: !!root && root.childElementCount > 0, version: state.version, error: state.error };
})()"#;

/// What the page answered to [`PROBE`].
#[derive(Debug, Clone, Default, PartialEq, Eq, Deserialize)]
struct Page {
    drawn: bool,
    version: Option<String>,
    error: Option<String>,
}

/// What `report.json` holds.
#[derive(Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
struct Report {
    ok: bool,
    os: &'static str,
    arch: &'static str,
    /// The version the front end got from the back end.
    version: Option<String>,
    /// What did not work, empty when all did.
    failures: Vec<String>,
}

/// The folder for the smoke open, when the environment asks for one.
fn requested() -> Option<PathBuf> {
    folder(env::var_os(VARIABLE).map(PathBuf::from))
}

fn folder(value: Option<PathBuf>) -> Option<PathBuf> {
    value.filter(|path| !path.as_os_str().is_empty())
}

/// Runs the smoke open beside the app's event loop, then exits the app. Answers with the host the runtime must open
/// instead of the one over the user's data. Ends the process when the folder cannot be used.
pub(crate) fn start(app: &AppHandle) -> Option<MarmotHost> {
    let folder = requested()?;
    if let Err(error) = prepare(&folder) {
        eprintln!("smoke: {}: {error}", folder.display());
        process::exit(1);
    }
    let host = host(&folder);
    let app = app.clone();
    let started = executor::thread(move || {
        let (page, state) = wait(&app);
        let storage = storage(app.try_state::<AppRuntime>().as_deref(), state);
        let report = report(page, storage);
        let code = match write(&folder, &report) {
            Ok(()) if report.ok => 0,
            _ => 1,
        };
        app.exit(code);
    });
    started.expect("start the smoke open's thread");
    Some(host)
}

/// A host over the smoke folder: no relays, no keychain.
fn host(folder: &Path) -> MarmotHost {
    MarmotHost::new(
        Some(folder.to_owned()),
        testing::config(Vec::new(), MemorySecretStore::default()),
    )
}

/// Refuses a folder with files in it, which could be somebody's data.
fn prepare(folder: &Path) -> io::Result<()> {
    fs::create_dir_all(folder)?;
    if fs::read_dir(folder)?.next().is_some() {
        return Err(io::Error::new(
            io::ErrorKind::AlreadyExists,
            "the folder is not empty",
        ));
    }
    Ok(())
}

/// Waits for the page's answer and for the runtime to have started or failed.
fn wait(app: &AppHandle) -> (Page, Option<RuntimeState>) {
    let (send, answers) = mpsc::channel();
    let end = Instant::now() + DEADLINE;
    let mut page = Page::default();
    let mut state = None;
    while Instant::now() < end && !(settled(&page) && opened(state)) {
        if let Some(window) = app.get_webview_window(WINDOW) {
            let send = send.clone();
            // A window that is still opening refuses; the next round asks again.
            let _ = window.eval_with_callback(PROBE, move |answer| {
                let _ = send.send(answer);
            });
        }
        thread::sleep(PAUSE);
        while let Ok(answer) = answers.try_recv() {
            if let Some(answer) = parse(&answer) {
                page = answer;
            }
        }
        state = app.try_state::<AppRuntime>().map(|owner| owner.state());
    }
    (page, state)
}

fn parse(answer: &str) -> Option<Page> {
    serde_json::from_str(answer).ok()
}

fn settled(page: &Page) -> bool {
    page.drawn && (page.version.is_some() || page.error.is_some())
}

fn opened(state: Option<RuntimeState>) -> bool {
    state.is_some_and(|state| state.phase != RuntimePhase::Starting)
}

/// Reads the databases the runtime opened.
fn storage(owner: Option<&AppRuntime>, state: Option<RuntimeState>) -> Result<(), String> {
    let (Some(owner), Some(state)) = (owner, state) else {
        return Err("the app has no runtime".to_owned());
    };
    if let Some(error) = state.error {
        return Err(error.to_string());
    }
    if state.phase != RuntimePhase::Running {
        return Err(format!("the runtime is {:?}", state.phase));
    }
    let lease = owner.lease().map_err(|error| error.to_string())?;
    let accounts = lease
        .app
        .account_unread_summary()
        .map_err(|error| error.to_string())?;
    if !accounts.is_empty() {
        return Err("a new folder has accounts".to_owned());
    }
    lease
        .app
        .relay_telemetry_settings()
        .map(|_| ())
        .map_err(|error| error.to_string())
}

fn report(page: Page, storage: Result<(), String>) -> Report {
    let mut failures = Vec::new();
    if !page.drawn {
        failures.push("the page drew nothing".to_owned());
    }
    match (&page.version, &page.error) {
        (_, Some(error)) => failures.push(format!("the back end refused app_info: {error}")),
        (None, None) => failures.push("the back end did not answer app_info".to_owned()),
        (Some(version), None) if version != env!("CARGO_PKG_VERSION") => {
            failures.push(format!("the back end answered version {version}"));
        }
        (Some(_), None) => {}
    }
    if let Err(error) = storage {
        failures.push(format!("marmot-app did not open: {error}"));
    }
    Report {
        ok: failures.is_empty(),
        os: env::consts::OS,
        arch: env::consts::ARCH,
        version: page.version,
        failures,
    }
}

fn write(folder: &Path, report: &Report) -> io::Result<()> {
    fs::write(
        folder.join("report.json"),
        serde_json::to_vec_pretty(report)?,
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    fn page() -> Page {
        Page {
            drawn: true,
            version: Some(env!("CARGO_PKG_VERSION").to_owned()),
            error: None,
        }
    }

    #[test]
    fn runs_only_when_the_environment_names_a_folder() {
        assert_eq!(folder(None), None);
        assert_eq!(folder(Some(PathBuf::new())), None);
        assert_eq!(
            folder(Some(PathBuf::from("/tmp/smoke"))),
            Some(PathBuf::from("/tmp/smoke"))
        );
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn runs_marmot_app_in_the_folder_it_was_given() {
        let folder = tempfile::tempdir().expect("temporary directory");
        let owner = AppRuntime::new(host(folder.path()));
        assert!(!opened(Some(owner.state())));
        let state = owner.start().await.expect("start");
        assert!(opened(Some(state)));
        assert_eq!(storage(Some(&owner), Some(state)), Ok(()));
        let files = fs::read_dir(folder.path().join("Marmot")).expect("the marmot folder");
        assert!(files.count() > 0, "opening made no database");
        owner.shut_down().await;
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn says_why_the_runtime_does_not_run() {
        let folder = tempfile::tempdir().expect("temporary directory");
        fs::write(folder.path().join("Marmot"), "in the way").expect("write a file");
        let owner = AppRuntime::new(host(folder.path()));
        assert_eq!(
            storage(Some(&owner), Some(owner.state())),
            Err("the runtime is Starting".to_owned())
        );
        owner.start().await.expect_err("a file in the way");
        assert!(opened(Some(owner.state())));
        assert_eq!(
            storage(Some(&owner), Some(owner.state())),
            Err("runtime error: StorageRootUnavailable".to_owned())
        );
        assert!(!opened(None));
        assert_eq!(
            storage(None, None),
            Err("the app has no runtime".to_owned())
        );
    }

    #[test]
    fn refuses_a_folder_with_files_in_it() {
        let folder = tempfile::tempdir().expect("temporary directory");
        assert!(prepare(&folder.path().join("new")).is_ok());
        fs::write(folder.path().join("mine"), "data").expect("write a file");
        let error = prepare(folder.path()).expect_err("a folder in use");
        assert_eq!(error.kind(), io::ErrorKind::AlreadyExists);
    }

    #[test]
    fn passes_when_the_page_the_back_end_and_the_storage_answer() {
        let report = report(page(), Ok(()));
        assert!(report.ok);
        assert_eq!(report.failures, Vec::<String>::new());
        assert_eq!(report.version.as_deref(), Some(env!("CARGO_PKG_VERSION")));
    }

    #[test]
    fn names_everything_that_did_not_work() {
        let report = report(Page::default(), Err("locked".to_owned()));
        assert!(!report.ok);
        assert_eq!(
            report.failures,
            [
                "the page drew nothing",
                "the back end did not answer app_info",
                "marmot-app did not open: locked",
            ]
        );
    }

    #[test]
    fn fails_on_a_refused_command_and_on_another_version() {
        let refused = Page {
            version: None,
            error: Some("not allowed".to_owned()),
            ..page()
        };
        assert_eq!(
            report(refused, Ok(())).failures,
            ["the back end refused app_info: not allowed"]
        );
        let other = Page {
            version: Some("9.9.9".to_owned()),
            ..page()
        };
        assert_eq!(
            report(other, Ok(())).failures,
            ["the back end answered version 9.9.9"]
        );
    }

    #[test]
    fn waits_until_the_page_is_drawn_and_the_command_answered() {
        assert!(!settled(&Page::default()));
        assert!(!settled(&Page {
            version: None,
            ..page()
        }));
        assert!(!settled(&Page {
            drawn: false,
            ..page()
        }));
        assert!(settled(&page()));
    }

    #[test]
    fn reads_the_pages_answer_and_ignores_anything_else() {
        assert_eq!(
            parse(r#"{"drawn":true,"version":null,"error":null}"#),
            Some(Page {
                drawn: true,
                ..Page::default()
            })
        );
        assert_eq!(parse("null"), None);
        assert_eq!(parse(""), None);
    }

    #[test]
    fn writes_a_report_the_package_check_can_read() {
        let folder = tempfile::tempdir().expect("temporary directory");
        write(folder.path(), &report(page(), Ok(()))).expect("write the report");
        let json: serde_json::Value = serde_json::from_slice(
            &fs::read(folder.path().join("report.json")).expect("read the report"),
        )
        .expect("JSON");
        assert_eq!(json["ok"], true);
        assert_eq!(json["os"], env::consts::OS);
        assert_eq!(json["arch"], env::consts::ARCH);
        assert_eq!(json["version"], env!("CARGO_PKG_VERSION"));
        assert_eq!(json["failures"], serde_json::json!([]));
    }
}
