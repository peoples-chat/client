// SPDX-License-Identifier: AGPL-3.0-only
//! The wake collector's C functions, for the iOS notification extension. The header is
//! `src-tauri/include/peoples_chat_wake.h`; docs/notifications.md says how to call them.

use std::{
    ffi::{CStr, CString, c_char},
    panic::{AssertUnwindSafe, catch_unwind},
    path::PathBuf,
    time::Duration,
};

use pc_domain::notify::{
    service::WakeOutcome,
    wake::{WakeOptions, WakeReport, WakeSource, collect},
};
use pc_marmot::runtime::RuntimeConfig;

/// Collects after a push and answers a `WakeReport` as JSON (UTF-8, ending in NUL). Free it with `pc_wake_free`.
///
/// `app_data_dir` is the folder that holds MDK's folder (on iOS the App Group container's), as a NUL-ended UTF-8 path.
/// `max_wait_ms` of 0 takes the default, eight seconds. `waited_ms` is how long ago iOS handed the push over: a wake that
/// waited behind another has that much less of its eighteen seconds, as White Noise's wake measures from `didReceive`.
/// The function blocks until the wake is done, eighteen seconds after the push at most; it never answers null.
///
/// The work runs on the app's own runtime, whose threads have the stack MDK needs: the caller's thread may be one of
/// Apple's, with 512 KiB.
///
/// # Safety
/// `app_data_dir` is null or points to a NUL-ended string that stays valid during the call.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn pc_wake_collect(
    app_data_dir: *const c_char,
    max_wait_ms: u32,
    waited_ms: u32,
) -> *mut c_char {
    let folder = if app_data_dir.is_null() {
        None
    } else {
        // SAFETY: the caller promises a NUL-ended string that outlives this call.
        unsafe { CStr::from_ptr(app_data_dir) }
            .to_str()
            .ok()
            .filter(|path| !path.is_empty())
            .map(PathBuf::from)
    };
    let report = catch_unwind(AssertUnwindSafe(|| match folder {
        Some(folder) => run(folder, max_wait_ms, waited_ms),
        None => WakeReport::new(WakeOutcome::Failed),
    }))
    .unwrap_or_else(|_| WakeReport::new(WakeOutcome::Failed));
    to_c_json(&report)
}

/// Frees what `pc_wake_collect` answered. Null is allowed.
///
/// # Safety
/// `json` is null or a pointer `pc_wake_collect` answered that was not freed before.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn pc_wake_free(json: *mut c_char) {
    if !json.is_null() {
        // SAFETY: it came from `CString::into_raw` in `to_c_json`, and is freed once.
        drop(unsafe { CString::from_raw(json) });
    }
}

fn run(folder: PathBuf, max_wait_ms: u32, waited_ms: u32) -> WakeReport {
    // The extension's process has nothing else of Tauri: this is its first use of the runtime (review finding F6).
    crate::executor::install();
    let (app_data, config) = crate::runtime::launch::wake_config(folder);
    let options = options(app_data, config, max_wait_ms, waited_ms);
    // Spawned, so that MDK is polled on the runtime's threads and not on the caller's small stack.
    tauri::async_runtime::block_on(tauri::async_runtime::spawn(collect(options)))
        .unwrap_or_else(|_| WakeReport::new(WakeOutcome::Failed))
}

fn options(
    app_data: PathBuf,
    config: RuntimeConfig,
    max_wait_ms: u32,
    waited_ms: u32,
) -> WakeOptions {
    let mut options = WakeOptions::new(app_data, config, WakeSource::ApnsNse);
    if max_wait_ms > 0 {
        options.max_wait_ms = max_wait_ms;
    }
    options.budget = options
        .budget
        .saturating_sub(Duration::from_millis(u64::from(waited_ms)));
    options
}

fn to_c_json(report: &WakeReport) -> *mut c_char {
    // JSON has no NUL inside strings: serde writes it as \u0000.
    let json =
        serde_json::to_string(report).unwrap_or_else(|_| r#"{"outcome":"failed"}"#.to_owned());
    CString::new(json)
        .unwrap_or_else(|_| CString::new(r#"{"outcome":"failed"}"#).expect("no NUL"))
        .into_raw()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn answer(pointer: *mut c_char) -> serde_json::Value {
        assert!(!pointer.is_null());
        // SAFETY: just answered by `pc_wake_collect`.
        let json = unsafe { CStr::from_ptr(pointer) }
            .to_str()
            .unwrap()
            .to_owned();
        unsafe { pc_wake_free(pointer) };
        serde_json::from_str(&json).unwrap()
    }

    #[test]
    fn a_missing_or_empty_folder_answers_failed_with_the_generic_words_and_never_null() {
        for folder in [std::ptr::null(), c"".as_ptr()] {
            let report = answer(unsafe { pc_wake_collect(folder, 0, 0) });
            assert_eq!(report["outcome"], "failed");
            assert_eq!(report["primary"], serde_json::Value::Null);
            assert_eq!(report["fallbackTitle"], "peoples.chat");
            assert_eq!(report["fallbackBody"], "New encrypted message");
        }
        unsafe { pc_wake_free(std::ptr::null_mut()) };
    }

    #[test]
    fn the_time_waited_before_the_call_comes_off_the_eighteen_seconds() {
        let fresh = options(PathBuf::from("/x"), RuntimeConfig::production(), 0, 0);
        assert_eq!(fresh.budget, Duration::from_secs(18));
        assert_eq!(fresh.max_wait_ms, 8_000);
        let late = options(
            PathBuf::from("/x"),
            RuntimeConfig::production(),
            3_000,
            5_500,
        );
        assert_eq!(late.budget, Duration::from_millis(12_500));
        assert_eq!(late.max_wait_ms, 3_000);
        // A push older than the budget leaves none: the wake expires without waiting for relays.
        let spent = options(PathBuf::from("/x"), RuntimeConfig::production(), 0, 30_000);
        assert_eq!(spent.budget, Duration::ZERO);
    }
}
