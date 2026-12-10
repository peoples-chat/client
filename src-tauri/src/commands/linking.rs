// SPDX-License-Identifier: AGPL-3.0-only
// No White Noise source: White Noise has no keyless linking. Built from docs/device-linking-protocol.md sections 6.2 (flow
// A), 6.3 (flow B), 6.4 and 6.6 (the approval and the device's authentication); the authentication is the phone's, as
// commands/phone.rs asks it (translated from whitenoise-ios/whitenoise-ios/Core/AppLock.swift).
//! Linking by code. Flow A: the new device shows a code, the old device scans it. Flow B: the old device shows a code, the
//! new device scans it and shows three emoji, and the user taps the same row on the old device. `codeLinkChanged`
//! tells every change; `codeLinkState` reads it. See docs/device-linking-protocol.md.

use tauri::AppHandle;
use tauri_plugin_phone::PhoneExt;

use crate::{
    ipc::U64Text,
    linking::device::{self, CodeLinkState},
    subscriptions::OpenError,
};

/// Where a link by code stands on this device.
#[tauri::command]
#[specta::specta]
pub fn code_link_state(app: AppHandle) -> CodeLinkState {
    device::of(&app).state()
}

/// On the new device: shows a code for the other device to scan, a new one every two minutes. `deviceName` is the
/// name this device suggests for itself (at most 64 bytes), `platform` its system's name; both are only shown. Answers
/// once the first code can be shown, or why not. Ends any link by code that runs here.
#[tauri::command]
#[specta::specta]
pub async fn show_link_code(
    device_name: String,
    platform: String,
    app: AppHandle,
) -> Result<CodeLinkState, OpenError> {
    let links = device::of(&app);
    Ok(links.show_code(app, device_name, platform).await)
}

/// On the old device: the text the live camera read on Settings → Devices → Link a new device, for the account of
/// `scopeId`. Answers once the user can be asked to approve, or why not. Neither the text nor the key is logged.
#[tauri::command]
#[specta::specta]
pub async fn scan_link_code(
    scope_id: U64Text,
    text: String,
    app: AppHandle,
) -> Result<CodeLinkState, OpenError> {
    let links = device::of(&app);
    links.scan_code(app, scope_id, text).await
}

/// On the old device: the user chose Link. Where the system can authenticate its owner, it asks first, with `reason` as
/// its prompt (6.6). False when the owner was not proven or there is nothing to approve; the link waits then.
#[tauri::command]
#[specta::specta]
pub async fn approve_code_link(reason: String, app: AppHandle) -> Result<bool, OpenError> {
    let links = device::of(&app);
    if !matches!(links.state(), CodeLinkState::Approve { .. }) {
        return Ok(false);
    }
    if !owner_proven(&app, reason).await {
        return Ok(false);
    }
    Ok(links.approve())
}

/// True where the system authenticated its owner with `reason` as its prompt, or cannot ask (a computer in this app).
async fn owner_proven(app: &AppHandle, reason: String) -> bool {
    let phone = app.phone();
    let can = phone
        .capability()
        .await
        .is_ok_and(|capability| capability.available);
    !can || phone.authenticate(reason).await.unwrap_or(false)
}

/// On the old device, flow B: shows a code on Settings → Devices → Link a new device, for the account of `scopeId`, for
/// the new device to scan; a new one every two minutes until one is scanned, then it leaves the screen. Answers once
/// the first code can be shown, or why not. Ends any link by code that runs here.
#[tauri::command]
#[specta::specta]
pub async fn show_source_link_code(
    scope_id: U64Text,
    app: AppHandle,
) -> Result<CodeLinkState, OpenError> {
    let links = device::of(&app);
    links.show_source_code(app, scope_id).await
}

/// On the new device, flow B: the text the camera read on the old device's screen. `deviceName` and `platform` as for
/// `showLinkCode`. Answers once the three emoji can be shown (`checkEmoji`), or why not. The text is not logged.
#[tauri::command]
#[specta::specta]
pub async fn scan_source_link_code(
    text: String,
    device_name: String,
    platform: String,
    app: AppHandle,
) -> CodeLinkState {
    let links = device::of(&app);
    links
        .scan_source_code(app, text, device_name, platform)
        .await
}

/// On the old device, flow B: the row the user tapped (from 0, top first), or null for "None of these" (6.4). The right
/// row goes on to the system's authentication with `reason` as its prompt and then sends the key: true. Any other
/// answer ends the link and tells the new device: false, and the state says `notMatched`. False too when the owner was
/// not proven; the rows stay then.
#[tauri::command]
#[specta::specta]
pub async fn pick_link_row(
    row: Option<u32>,
    reason: String,
    app: AppHandle,
) -> Result<bool, OpenError> {
    let links = device::of(&app);
    if links.pick_row(row) != Some(true) {
        return Ok(false);
    }
    if !owner_proven(&app, reason).await {
        return Ok(false);
    }
    Ok(links.approve())
}

/// On a new device that signed in with the profile key and is not linked (a join, spike #474): shows a code for the old
/// device to scan, for the account of `scopeId`, as `showLinkCode` does. No key comes: once the old device's user
/// approved, this device asks to be linked and the devices compare MDK's emoji themselves. Ends any link by code here.
#[tauri::command]
#[specta::specta]
pub async fn show_join_code(
    scope_id: U64Text,
    device_name: String,
    platform: String,
    app: AppHandle,
) -> Result<CodeLinkState, OpenError> {
    let links = device::of(&app);
    links
        .show_join_code(app, scope_id, device_name, platform)
        .await
}

/// On a new device that signed in with the profile key and is not linked, flow B: the text the camera read on the old
/// device's screen, for the account of `scopeId`. As `scanSourceLinkCode`, except that no key comes. The text is not
/// logged.
#[tauri::command]
#[specta::specta]
pub async fn scan_join_code(
    scope_id: U64Text,
    text: String,
    device_name: String,
    platform: String,
    app: AppHandle,
) -> Result<CodeLinkState, OpenError> {
    let links = device::of(&app);
    links
        .scan_join_code(app, scope_id, text, device_name, platform)
        .await
}

/// On the new device: the answer to "Sign in as …?". Nothing is stored before a yes.
#[tauri::command]
#[specta::specta]
pub fn answer_link_sign_in(accept: bool, app: AppHandle) -> bool {
    device::of(&app).answer_sign_in(accept)
}

/// Ends the link by code that runs here, on either device; the other device is told. False when none runs.
#[tauri::command]
#[specta::specta]
pub fn cancel_code_link(app: AppHandle) -> bool {
    device::of(&app).cancel()
}

area_commands!($ linking [
    code_link_state,
    show_link_code,
    scan_link_code,
    approve_code_link,
    answer_link_sign_in,
    cancel_code_link,
    show_source_link_code,
    scan_source_link_code,
    pick_link_row,
    show_join_code,
    scan_join_code,
]);

// Not in this folder: every file here is an area.
#[cfg(test)]
#[path = "../linking/command_tests.rs"]
mod command_tests;
