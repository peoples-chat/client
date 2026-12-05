// SPDX-License-Identifier: AGPL-3.0-only
//! The wake collector's C functions, for the iOS notification extension. The header is
//! `src-tauri/include/peoples_chat_wake.h`; docs/notifications.md says how to call them.

use std::{
    ffi::{CStr, CString, c_char},
    panic::{AssertUnwindSafe, catch_unwind},
    path::PathBuf,
};

use super::{WakeOptions, WakeReport, WakeSource, collect};
use crate::notify::service::WakeOutcome;

/// Collects after a push and answers a `WakeReport` as JSON (UTF-8, ending in NUL). Free it with `pc_wake_free`.
///
/// `app_data_dir` is the folder that holds MDK's folder (on iOS the App Group container's), as a NUL-ended UTF-8 path.
/// `max_wait_ms` of 0 takes the default, eight seconds. The function blocks until the wake is done, eighteen seconds at
/// most; it never answers null.
///
/// # Safety
/// `app_data_dir` is null or points to a NUL-ended string that stays valid during the call.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn pc_wake_collect(
    app_data_dir: *const c_char,
    max_wait_ms: u32,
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
        Some(folder) => run(folder, max_wait_ms),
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

fn run(folder: PathBuf, max_wait_ms: u32) -> WakeReport {
    let (app_data, config) = crate::runtime::launch::wake_config(folder);
    let mut options = WakeOptions::new(app_data, config, WakeSource::ApnsNse);
    if max_wait_ms > 0 {
        options.max_wait_ms = max_wait_ms;
    }
    tauri::async_runtime::block_on(collect(options))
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
            let report = answer(unsafe { pc_wake_collect(folder, 0) });
            assert_eq!(report["outcome"], "failed");
            assert_eq!(report["primary"], serde_json::Value::Null);
            assert_eq!(report["fallbackTitle"], "peoples.chat");
            assert_eq!(report["fallbackBody"], "New encrypted message");
        }
        unsafe { pc_wake_free(std::ptr::null_mut()) };
    }
}
