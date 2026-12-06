// SPDX-License-Identifier: AGPL-3.0-only
// Translated from Pika (MIT) at dd226e2: rust/src/core/call_control.rs (handle_start_call_action, handle_accept_call_action,
// handle_reject_call_action, handle_end_call_action) and the call state Pika's apps follow. White Noise has no calls.
//! Calls of the active account. Every command names the scope it is for. See docs/calls.md.

use tauri::{AppHandle, State};
use tauri_plugin_phone::PhoneExt;

use crate::{
    calls::{
        self, Call, CallChanges, CallList, CallLogChanges, CallLogRevision, CallPicture,
        CallPictures, CallProblem, CallSignal,
        history::{CallLogPage, CallLogQuery},
    },
    error::CommandError,
    ipc::U64Text,
    runtime::AppRuntime,
    scope::SessionState,
    subscriptions::{
        OpenError, OpenedSubscription, Opening, SubscriptionChannel, SubscriptionRegistry,
    },
};

/// The calls of the account of the scope, started on first use.
fn service(
    scope_id: U64Text,
    runtime: &AppRuntime,
    session: &SessionState,
) -> Result<std::sync::Arc<calls::CallService>, OpenError> {
    let scope = session.scope(scope_id.into())?;
    Ok(calls::service(&scope, runtime))
}

/// Whether a call may be placed or taken after the microphone was asked for: not when the user refused it. A system that
/// asks by itself (`Unsupported`), or a phone whose answer did not come, leaves it to the call's audio, which fails the
/// call as it connects when the microphone is still missing (calls/engine_start.rs).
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

/// Declines a call that rings here: it ends at once, and the caller hears `declined`.
#[tauri::command]
#[specta::specta]
pub async fn decline_call(
    scope_id: U64Text,
    call_id: String,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
) -> Result<(), OpenError> {
    let calls = service(scope_id, &runtime, &session)?;
    calls.decline_call(&call_id).await
}

/// Hangs up a live call, ringing or not: it ends at once, and the other side hears `user_hangup`.
#[tauri::command]
#[specta::specta]
pub async fn end_call(
    scope_id: U64Text,
    call_id: String,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
) -> Result<(), OpenError> {
    let calls = service(scope_id, &runtime, &session)?;
    calls.end_call(&call_id).await
}

/// Sends this side's offer (the caller) or answer (the callee) of an accepted call, each with every candidate gathered,
/// and then at most once the candidates found late.
#[tauri::command]
#[specta::specta]
pub async fn send_call_signal(
    scope_id: U64Text,
    call_id: String,
    signal: CallSignal,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
) -> Result<(), OpenError> {
    let calls = service(scope_id, &runtime, &session)?;
    calls.send_call_signal(&call_id, signal).await
}

/// Turns the microphone of a live call off (the other side hears silence) or on again: `Call` with `notFound` for a call
/// that is over.
#[tauri::command]
#[specta::specta]
pub async fn set_call_muted(
    scope_id: U64Text,
    call_id: String,
    muted: bool,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
) -> Result<(), OpenError> {
    let calls = service(scope_id, &runtime, &session)?;
    calls.set_muted(&call_id, muted)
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

/// Turns the camera of a live call on (the pictures `sendCallPicture` sends go to the other side) or off (nothing goes);
/// every call starts with it off. No new offer and answer are needed. `Call` with `notFound` for a call that is over.
#[tauri::command]
#[specta::specta]
pub async fn set_call_camera(
    scope_id: U64Text,
    call_id: String,
    on: bool,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
) -> Result<(), OpenError> {
    let calls = service(scope_id, &runtime, &session)?;
    calls.set_camera(&call_id, on)
}

/// Sends a picture of the camera in a live call: a JPEG of at most 1280×720, in base64, as the web view took it. It
/// goes while the camera is on (`setCallCamera`) and the call is connected. `Call` with `notFound` for a call that is
/// over, `badPicture` for what is not such a JPEG.
#[tauri::command]
#[specta::specta]
pub async fn send_call_picture(
    scope_id: U64Text,
    call_id: String,
    jpeg_base64: String,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
) -> Result<(), OpenError> {
    use base64::Engine as _;
    let calls = service(scope_id, &runtime, &session)?;
    let jpeg = base64::engine::general_purpose::STANDARD
        .decode(jpeg_base64.as_bytes())
        .map_err(|_| {
            OpenError::Command(crate::error::CommandError::Call {
                problem: calls::CallProblem::BadPicture,
            })
        })?;
    tokio::task::spawn_blocking(move || calls.send_video(&call_id, &jpeg))
        .await
        .map_err(|_| OpenError::SCOPE_CLOSED)?
}

/// The other side's camera in the call `call_id`, followed: its latest picture, at most 15 a second, as a JPEG. Nothing
/// comes while its camera is off. The snapshot is always `null`.
#[tauri::command]
#[specta::specta]
pub async fn open_call_pictures(
    scope_id: U64Text,
    call_id: String,
    channel: SubscriptionChannel<Option<CallPicture>>,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
    registry: State<'_, SubscriptionRegistry>,
) -> Result<OpenedSubscription<Option<CallPicture>>, OpenError> {
    let scope = session.scope(scope_id.into())?;
    let ticket = registry.ticket(scope.id())?;
    let calls = calls::service(&scope, &runtime);
    let mut pictures = calls.pictures();
    pictures.borrow_and_update();
    registry.open(
        ticket,
        Opening {
            source: CallPictures {
                pictures,
                call_id,
                last: None,
            },
            snapshot: None,
            commands: (),
            convert: |picture| picture,
            sink: channel,
        },
    )
}

/// The account's calls, followed: the live one and those that ended in the last minute, with what the other side sent
/// for the media. Each update is the whole list.
#[tauri::command]
#[specta::specta]
pub async fn open_call_changes(
    scope_id: U64Text,
    channel: SubscriptionChannel<CallList>,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
    registry: State<'_, SubscriptionRegistry>,
) -> Result<OpenedSubscription<CallList>, OpenError> {
    let scope = session.scope(scope_id.into())?;
    let ticket = registry.ticket(scope.id())?;
    let calls = calls::service(&scope, &runtime);
    let mut changes = calls.changes();
    let snapshot = changes.borrow_and_update().clone();
    registry.open(
        ticket,
        Opening {
            source: CallChanges(changes),
            snapshot,
            commands: (),
            convert: |list| list,
            sink: channel,
        },
    )
}

/// A page of the call log: the account's calls of every chat, or of one (`groupIdHex`), the newest first, read from the
/// call signals MDK keeps. `missedOnly` keeps the missed ones; `after` is the `next` of the page before.
#[tauri::command]
#[specta::specta]
pub async fn call_log(
    scope_id: U64Text,
    query: CallLogQuery,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
) -> Result<CallLogPage, OpenError> {
    if let Some(group) = query
        .group_id_hex
        .as_deref()
        .filter(|group| !group.trim().is_empty())
    {
        crate::ids::group_id_from_hex(group)?;
    }
    let calls = service(scope_id, &runtime, &session)?;
    calls.log_page(query).await
}

/// The call log's changes: an update whenever a call signal was stored, sent from here or received; then read the pages
/// again with `callLog`.
#[tauri::command]
#[specta::specta]
pub async fn open_call_log_changes(
    scope_id: U64Text,
    channel: SubscriptionChannel<CallLogRevision>,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
    registry: State<'_, SubscriptionRegistry>,
) -> Result<OpenedSubscription<CallLogRevision>, OpenError> {
    let scope = session.scope(scope_id.into())?;
    let ticket = registry.ticket(scope.id())?;
    let calls = calls::service(&scope, &runtime);
    let mut changes = calls.log_changes();
    let snapshot = CallLogRevision::of(*changes.borrow_and_update());
    registry.open(
        ticket,
        Opening {
            source: CallLogChanges(changes),
            snapshot,
            commands: (),
            convert: |revision| revision,
            sink: channel,
        },
    )
}

/// Whether this build can make calls: false where it has no media engine (a build without the feature `calls-media`,
/// or Android before the activity started the engine), so that the app shows no call buttons there (#997, #1050).
#[tauri::command]
#[specta::specta]
pub fn calls_available() -> bool {
    calls::media::available()
}

area_commands!($ calls [
    calls_available,
    start_call,
    accept_call,
    decline_call,
    end_call,
    send_call_signal,
    set_call_muted,
    set_call_speaker,
    set_call_camera,
    send_call_picture,
    open_call_pictures,
    open_call_changes,
    call_log,
    open_call_log_changes
]);

#[cfg(test)]
#[path = "../calls/command_tests.rs"]
mod command_tests;
