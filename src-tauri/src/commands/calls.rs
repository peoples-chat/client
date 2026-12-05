// SPDX-License-Identifier: AGPL-3.0-only
// Translated from Pika (MIT) at dd226e2: rust/src/core/call_control.rs (handle_start_call_action, handle_accept_call_action,
// handle_reject_call_action, handle_end_call_action) and the call state Pika's apps follow. White Noise has no calls.
//! Calls of the active account. Every command names the scope it is for. See docs/calls.md.

use tauri::State;

use crate::{
    calls::{self, Call, CallChanges, CallList, CallSignal},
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

/// Rings the other person of a direct chat: `Call` with `problem` `busy` while another call is live, `notOneToOne` in a
/// chat of more or fewer than two people. Answers with the call, `offering`, once the invite was published.
#[tauri::command]
#[specta::specta]
pub async fn start_call(
    scope_id: U64Text,
    group_id_hex: String,
    video: bool,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
) -> Result<Call, OpenError> {
    let calls = service(scope_id, &runtime, &session)?;
    calls.start_call(&group_id_hex, video).await
}

/// Takes a call that rings here (`wrongState` otherwise). It is `connecting` once the accept was published.
#[tauri::command]
#[specta::specta]
pub async fn accept_call(
    scope_id: U64Text,
    call_id: String,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
) -> Result<(), OpenError> {
    let calls = service(scope_id, &runtime, &session)?;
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

/// Whether this build can make calls: false where it has no media engine (Android for now, or a build without the
/// feature `calls-media`), so that the app shows no call buttons there (#997).
#[tauri::command]
#[specta::specta]
pub fn calls_available() -> bool {
    calls::media::HAS_ENGINE
}

area_commands!($ calls [
    calls_available,
    start_call,
    accept_call,
    decline_call,
    end_call,
    send_call_signal,
    set_call_muted,
    open_call_changes
]);

#[cfg(test)]
#[path = "../calls/command_tests.rs"]
mod command_tests;
