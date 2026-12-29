// SPDX-License-Identifier: AGPL-3.0-only
// Translated from Pika (MIT) at dd226e2: rust/src/core/call_control.rs (handle_start_call_action, handle_accept_call_action,
// handle_reject_call_action, handle_end_call_action) and the call state Pika's apps follow. White Noise has no calls.
//! Calls of the active account. Every command names the scope it is for. See docs/calls.md.

use crate::{
    calls::{self, Call, CallProblem},
    error::CommandError,
    runtime::AppRuntime,
    scope::SessionState,
};
pub use pc_domain::api::calls::*;
use tauri::{AppHandle, State};
use tauri_plugin_phone::PhoneExt;

/// Whether a call may be placed or taken after the microphone was asked for: not when the user refused it. A system that
/// asks by itself (`Unsupported`), or a phone whose answer did not come, leaves it to the call's audio, which fails the
/// call as it connects when the microphone is still missing (pc-calls' engine_start.rs).
fn microphone_allows(answer: Result<bool, tauri_plugin_phone::Error>) -> Result<(), OpenError> {
    match answer {
        Ok(false) => Err(OpenError::Command(CommandError::Call {
            problem: CallProblem::NoMicrophone,
        })),
        Ok(true) | Err(_) => Ok(()),
    }
}

/// Asks for the microphone at a call, on Android the first time with the system's dialog (#1050).
async fn ask_microphone(app: &AppHandle) -> Result<(), OpenError> {
    microphone_allows(app.phone().ask_microphone().await)
}

/// Rings the other person of a direct chat: `Call` with `problem` `busy` while another call is live, `notOneToOne` in a
/// chat of more or fewer than two people, `noMicrophone` when the user refused the microphone. Answers with the call,
/// `offering`, once the invite was published.
#[tauri::command]
#[specta::specta]
pub async fn start_call(
    scope_id: U64Text,
    group_id_hex: String,
    video: bool,
    app: AppHandle,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
) -> Result<Call, OpenError> {
    let calls = service(scope_id, &runtime, &session)?;
    ask_microphone(&app).await?;
    calls.start_call(&group_id_hex, video).await
}

/// Takes a call that rings here (`wrongState` otherwise; `noMicrophone` when the user refused the microphone, and the
/// call keeps ringing). It is `connecting` once the accept was published.
#[tauri::command]
#[specta::specta]
pub async fn accept_call(
    scope_id: U64Text,
    call_id: String,
    app: AppHandle,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
) -> Result<(), OpenError> {
    let calls = service(scope_id, &runtime, &session)?;
    ask_microphone(&app).await?;
    calls.accept_call(&call_id).await
}

/// Puts the sound of a live call on the loudspeaker, or back to the earpiece (or the headset, when one is connected):
/// `Call` with `notFound` for a call that is over. A phone's call screen answers with `callAudioChanged`; a computer's
/// sound goes where its settings say, so nothing changes there.
#[tauri::command]
#[specta::specta]
pub async fn set_call_speaker(
    scope_id: U64Text,
    call_id: String,
    speaker: bool,
    app: AppHandle,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
) -> Result<(), OpenError> {
    let calls = service(scope_id, &runtime, &session)?;
    if !calls.is_live(&call_id) {
        return Err(OpenError::Command(crate::error::CommandError::Call {
            problem: calls::CallProblem::NotFound,
        }));
    }
    crate::plugins::call::set_speaker(&app, &call_id, speaker);
    Ok(())
}

/// Opens the system's settings where the app is allowed to record the screen: on macOS, Privacy & Security, Screen &
/// System Audio Recording. Whether it opened; false where there is no such page.
#[tauri::command]
#[specta::specta]
pub fn open_screen_access_settings() -> bool {
    #[cfg(target_os = "macos")]
    {
        tauri_plugin_opener::open_url(SCREEN_ACCESS_SETTINGS, None::<&str>).is_ok()
    }
    #[cfg(not(target_os = "macos"))]
    {
        false
    }
}

/// System Settings, Privacy & Security, Screen & System Audio Recording.
#[cfg(target_os = "macos")]
const SCREEN_ACCESS_SETTINGS: &str =
    "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture";

pc_domain::calls_api!(table_commands $ [
    table calls_available,
    start_call,
    accept_call,
    table decline_call,
    table end_call,
    table ring_again,
    table send_call_signal,
    table set_call_muted,
    set_call_speaker,
    table set_call_camera,
    table send_call_picture,
    table open_call_pictures,
    table open_call_changes,
    table call_log,
    table open_call_log_changes,
    table screen_share_available,
    table call_screen_sources,
    table share_call_screen,
    table stop_call_screen,
    open_screen_access_settings,
]);

#[cfg(test)]
#[path = "../calls/command_tests.rs"]
mod command_tests;
