// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise's MDK v0.19.0: crates/marmot-uniffi/src/commands/device_link.rs, linked_device.rs,
// sign_in.rs, history_import.rs and compromise_warning.rs; and from
// whitenoise-mac/whitenoise-mac/Features/Devices/DeviceLinkingViewModel.swift (startLink, resetForRepair, rename),
// ClosedChatsViewModel.swift (load) and GroupAccountDevicesViewModel.swift (load)
//! Linked devices. Every command but `device_link_requests` names the scope it is for, as those in groups.rs do. What MDK
//! refuses is `Runtime` with `device group refused: <reason>`. See docs/devices.md.

use std::future::Future;

use marmot_app::AppError;
use tauri::State;

use super::groups::Asked;
use crate::{
    devices::{
        ChatHistoryImport, CompromiseWarningItem, DeviceLinkChoices, DeviceLinkRequests,
        DeviceLinkSnapshot, LinkedDevice, LinkedDeviceSettings, SignInResponse, UnrecognizedSignIn,
        chats::{self, AccountDevicesReadiness, LinkedDeviceChats},
        requests::LinkRequests,
    },
    ids::group_id_from_hex,
    ipc::U64Text,
    runtime::AppRuntime,
    scope::SessionState,
    subscriptions::OpenError,
};

/// Linking as this device shows it now. Read it again after `devicesChanged`.
#[tauri::command]
#[specta::specta]
pub async fn device_link_snapshot(
    scope_id: U64Text,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
) -> Result<DeviceLinkSnapshot, OpenError> {
    let asked = Asked::to_read(scope_id, &runtime, &session)?;
    let snapshot = asked
        .lease
        .runtime
        .device_link_snapshot(asked.account())
        .await?;
    Ok(snapshot.into())
}

/// The signed-in accounts, not just the active one, to which other devices ask to be linked.
#[tauri::command]
#[specta::specta]
pub async fn device_link_requests(
    runtime: State<'_, AppRuntime>,
    requests: State<'_, LinkRequests>,
) -> Result<Vec<DeviceLinkRequests>, OpenError> {
    let lease = runtime.lease()?;
    Ok(requests.read(&lease).await?)
}

/// On a new device: asks a device that is signed in to link this one. One that is linked already moves to the other's
/// group, and `moves` says how far that is.
#[tauri::command]
#[specta::specta]
pub async fn start_device_link(
    scope_id: U64Text,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
) -> Result<DeviceLinkSnapshot, OpenError> {
    let asked = Asked::to_change(scope_id, &runtime, &session).await?;
    let (open, account) = (&asked.lease.runtime, asked.account());
    let snapshot = publishing_when_needed(
        || open.start_device_link(account),
        || open.rotate_key_package(account),
    )
    .await?;
    Ok(snapshot.into())
}

/// A request names a published key package no group was joined by. When MDK has none, publishes one and asks again, once.
async fn publishing_when_needed<T, P, Asking, Publishing>(
    ask: impl Fn() -> Asking,
    publish: impl FnOnce() -> Publishing,
) -> Result<T, AppError>
where
    Asking: Future<Output = Result<T, AppError>>,
    Publishing: Future<Output = Result<P, AppError>>,
{
    match ask().await {
        Err(AppError::DeviceGroupRefused("key_package_not_published")) => {
            publish().await?;
            ask().await
        }
        asked => asked,
    }
}

/// Discards this device's copy of a device group it cannot catch up with, and publishes the key package a new link needs.
/// Chats, messages and keys stay. The reset stands when publishing fails: read the snapshot again after an error.
#[tauri::command]
#[specta::specta]
pub async fn reset_device_group_for_repair(
    scope_id: U64Text,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
) -> Result<DeviceLinkSnapshot, OpenError> {
    let asked = Asked::to_change(scope_id, &runtime, &session).await?;
    let (open, account) = (&asked.lease.runtime, asked.account());
    let snapshot = open.reset_device_group_for_repair(account).await?;
    open.rotate_key_package(account).await?;
    Ok(snapshot.into())
}

/// On the new device: both screens show the same emoji.
#[tauri::command]
#[specta::specta]
pub async fn confirm_device_link_match(
    scope_id: U64Text,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
) -> Result<DeviceLinkSnapshot, OpenError> {
    let asked = Asked::to_change(scope_id, &runtime, &session).await?;
    let snapshot = asked
        .lease
        .runtime
        .confirm_device_link_match(asked.account())
        .await?;
    Ok(snapshot.into())
}

/// On the new device: cancels the link, also when the emoji differ.
#[tauri::command]
#[specta::specta]
pub async fn cancel_device_link(
    scope_id: U64Text,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
) -> Result<DeviceLinkSnapshot, OpenError> {
    let asked = Asked::to_change(scope_id, &runtime, &session).await?;
    let snapshot = asked
        .lease
        .runtime
        .cancel_device_link(asked.account())
        .await?;
    Ok(snapshot.into())
}

/// On a device that is signed in: links the one that asked.
#[tauri::command]
#[specta::specta]
pub async fn link_device(
    scope_id: U64Text,
    prompt_id: String,
    choices: DeviceLinkChoices,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
) -> Result<DeviceLinkSnapshot, OpenError> {
    let asked = Asked::to_change(scope_id, &runtime, &session).await?;
    let snapshot = asked
        .lease
        .runtime
        .link_device(asked.account(), &prompt_id, choices.into())
        .await?;
    Ok(snapshot.into())
}

/// On a device that is signed in: not now. The sign-in stays listed.
#[tauri::command]
#[specta::specta]
pub async fn decline_device_link(
    scope_id: U64Text,
    prompt_id: String,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
) -> Result<DeviceLinkSnapshot, OpenError> {
    let asked = Asked::to_change(scope_id, &runtime, &session).await?;
    let snapshot = asked
        .lease
        .runtime
        .decline_device_link(asked.account(), &prompt_id)
        .await?;
    Ok(snapshot.into())
}

/// Stops showing one of a move's old devices, on this device only. It neither links nor rejects it.
#[tauri::command]
#[specta::specta]
pub async fn dismiss_device_group_move_sibling(
    scope_id: U64Text,
    move_id: String,
    slot_id_hex: String,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
) -> Result<DeviceLinkSnapshot, OpenError> {
    let asked = Asked::to_change(scope_id, &runtime, &session).await?;
    let snapshot = asked
        .lease
        .runtime
        .dismiss_device_group_move_sibling(asked.account(), &move_id, &slot_id_hex)
        .await?;
    Ok(snapshot.into())
}

/// The account's own devices, this one first. Empty until this device is linked.
#[tauri::command]
#[specta::specta]
pub async fn linked_devices(
    scope_id: U64Text,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
) -> Result<Vec<LinkedDevice>, OpenError> {
    let asked = Asked::to_read(scope_id, &runtime, &session)?;
    let devices = asked.lease.runtime.linked_devices(asked.account()).await?;
    Ok(devices.into_iter().map(Into::into).collect())
}

/// Whether the other devices hold back this one's new key package. Warn then: after 30 days it cannot be added to chats.
#[tauri::command]
#[specta::specta]
pub async fn key_package_refresh_overdue(
    scope_id: U64Text,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
) -> Result<bool, OpenError> {
    let asked = Asked::to_read(scope_id, &runtime, &session)?;
    let overdue = asked
        .lease
        .runtime
        .key_package_refresh_overdue(asked.account());
    Ok(overdue.await?)
}

/// Names one of the devices, of at most 64 bytes. Blank takes its name away.
#[tauri::command]
#[specta::specta]
pub async fn rename_linked_device(
    scope_id: U64Text,
    slot_id_hex: String,
    label: String,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
) -> Result<(), OpenError> {
    let asked = Asked::to_change(scope_id, &runtime, &session).await?;
    let renamed = asked.lease.runtime.rename_linked_device(
        asked.account(),
        slot_id_hex,
        label.trim().to_owned(),
    );
    Ok(renamed.await?)
}

#[tauri::command]
#[specta::specta]
pub async fn update_linked_device_settings(
    scope_id: U64Text,
    slot_id_hex: String,
    settings: LinkedDeviceSettings,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
) -> Result<(), OpenError> {
    let asked = Asked::to_change(scope_id, &runtime, &session).await?;
    let updated = asked.lease.runtime.update_linked_device_settings(
        asked.account(),
        slot_id_hex,
        settings.add_to_all_chats,
        settings.bring_history,
        settings.keep_while_inactive,
    );
    Ok(updated.await?)
}

/// Removes another of the devices from the account's chats. It is recorded at once, and done when the device group takes
/// it: `removalPending` until then.
#[tauri::command]
#[specta::specta]
pub async fn remove_linked_device(
    scope_id: U64Text,
    slot_id_hex: String,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
) -> Result<(), OpenError> {
    let asked = Asked::to_change(scope_id, &runtime, &session).await?;
    let removed = asked
        .lease
        .runtime
        .remove_linked_device(asked.account(), slot_id_hex);
    Ok(removed.await?)
}

/// How many chats still hold a device the account no longer has. An admin there can remove it. No event says it changed.
#[tauri::command]
#[specta::specta]
pub async fn removed_device_leftover_chats(
    scope_id: U64Text,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
) -> Result<u32, OpenError> {
    let asked = Asked::to_read(scope_id, &runtime, &session)?;
    let chats = asked
        .lease
        .runtime
        .removed_device_leftover_chats(asked.account());
    Ok(chats.await?)
}

/// How many chats take no other device of the account. No event says it changed.
#[tauri::command]
#[specta::specta]
pub async fn chats_closed_to_linked_devices(
    scope_id: U64Text,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
) -> Result<u32, OpenError> {
    let asked = Asked::to_read(scope_id, &runtime, &session)?;
    let chats = asked
        .lease
        .runtime
        .chats_closed_to_linked_devices(asked.account());
    // From MDK v0.20.0 a list with each chat's reason; Settings → Devices shows how many (MDK's CHANGELOG, 0.20.0).
    // `linked_device_chats` has the list.
    Ok(u32::try_from(chats.await?.len()).unwrap_or(u32::MAX))
}

/// Chat by chat, in the order of the chat list, whether the account's active devices are all in it, and why none can be
/// added where none can. Empty until this device is linked. Read it again after `devicesChanged` with `chats`.
#[tauri::command]
#[specta::specta]
pub async fn linked_device_chats(
    scope_id: U64Text,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
) -> Result<LinkedDeviceChats, OpenError> {
    let asked = Asked::to_read(scope_id, &runtime, &session)?;
    read_linked_device_chats(&asked).await
}

/// Asks the relays now for what the account's devices missed, then answers as `linked_device_chats`. A device that is
/// offline is not reached by it; MDK has no way to ask it.
#[tauri::command]
#[specta::specta]
pub async fn check_linked_device_chats(
    scope_id: U64Text,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
) -> Result<LinkedDeviceChats, OpenError> {
    let asked = Asked::to_change(scope_id, &runtime, &session).await?;
    asked.lease.runtime.catch_up_accounts().await?;
    read_linked_device_chats(&asked).await
}

async fn read_linked_device_chats(asked: &Asked) -> Result<LinkedDeviceChats, OpenError> {
    let (open, account) = (&asked.lease.runtime, asked.account());
    let devices = chats::counted_devices(&open.linked_devices(account).await?);
    if devices == 0 {
        return Ok(chats::linked_device_chats(0, [], Vec::new()));
    }
    let closed = open.chats_closed_to_linked_devices(account).await?;
    let rows = open.chat_list(account, true)?;
    let mut held = Vec::new();
    for group_id_hex in chats::measured_chats(&rows) {
        // A chat whose members cannot be read now is left out, not guessed at.
        let Ok(roster) = open
            .group_roster(account, &group_id_from_hex(group_id_hex)?)
            .await
        else {
            continue;
        };
        let own = roster.members.iter().find(|member| member.is_self);
        held.push((group_id_hex, own.map_or(0, |member| member.device_count)));
    }
    Ok(chats::linked_device_chats(devices, held, closed))
}

/// What turning linked devices on in a chat waits on. Read it again after `groupStateUpdated` for the chat.
#[tauri::command]
#[specta::specta]
pub async fn account_devices_activation(
    scope_id: U64Text,
    group_id_hex: String,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
) -> Result<AccountDevicesReadiness, OpenError> {
    let group_id = group_id_from_hex(&group_id_hex)?;
    let asked = Asked::to_read(scope_id, &runtime, &session)?;
    let readiness = asked
        .lease
        .runtime
        .account_devices_activation(asked.account(), &group_id)
        .await?;
    Ok(readiness.into())
}

/// The sign-ins this device does not know, the earliest first.
#[tauri::command]
#[specta::specta]
pub async fn unrecognized_sign_ins(
    scope_id: U64Text,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
) -> Result<Vec<UnrecognizedSignIn>, OpenError> {
    let asked = Asked::to_read(scope_id, &runtime, &session)?;
    let sign_ins = asked
        .lease
        .runtime
        .unrecognized_sign_ins(asked.account())
        .await?;
    Ok(sign_ins.into_iter().map(Into::into).collect())
}

#[tauri::command]
#[specta::specta]
pub async fn answer_sign_in(
    scope_id: U64Text,
    slot_id_hex: String,
    response: SignInResponse,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
) -> Result<(), OpenError> {
    let asked = Asked::to_change(scope_id, &runtime, &session).await?;
    let answered =
        asked
            .lease
            .runtime
            .answer_sign_in(asked.account(), &slot_id_hex, response.into());
    Ok(answered.await?)
}

/// Looks for new sign-ins now, and answers the list after that. Fails when no relay was reached.
#[tauri::command]
#[specta::specta]
pub async fn check_sign_ins(
    scope_id: U64Text,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
) -> Result<Vec<UnrecognizedSignIn>, OpenError> {
    let asked = Asked::to_change(scope_id, &runtime, &session).await?;
    let sign_ins = asked.lease.runtime.check_sign_ins(asked.account()).await?;
    Ok(sign_ins.into_iter().map(Into::into).collect())
}

/// Starts without the devices that were there before this one: each is answered not now. It rejects none, and one of them
/// can still link this device.
#[tauri::command]
#[specta::specta]
pub async fn start_fresh(
    scope_id: U64Text,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
) -> Result<(), OpenError> {
    let asked = Asked::to_change(scope_id, &runtime, &session).await?;
    Ok(asked.lease.runtime.start_fresh(asked.account()).await?)
}

/// Whether this device started fresh and is not linked since: only chats it is invited to from then on are here.
#[tauri::command]
#[specta::specta]
pub async fn started_fresh(
    scope_id: U64Text,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
) -> Result<bool, OpenError> {
    let asked = Asked::to_read(scope_id, &runtime, &session)?;
    Ok(asked.lease.runtime.started_fresh(asked.account()).await?)
}

/// The chats whose history another device brings, or brought.
#[tauri::command]
#[specta::specta]
pub async fn chat_history_imports(
    scope_id: U64Text,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
) -> Result<Vec<ChatHistoryImport>, OpenError> {
    let asked = Asked::to_read(scope_id, &runtime, &session)?;
    let imports = asked
        .lease
        .runtime
        .chat_history_imports(asked.account())
        .await?;
    Ok(imports.into_iter().map(Into::into).collect())
}

/// What says that somebody else has the account's key, and was not dismissed here, the earliest first. Never tell the user
/// that their devices stopped it.
#[tauri::command]
#[specta::specta]
pub async fn compromise_warning(
    scope_id: U64Text,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
) -> Result<Vec<CompromiseWarningItem>, OpenError> {
    let asked = Asked::to_read(scope_id, &runtime, &session)?;
    let items = asked
        .lease
        .runtime
        .compromise_warning(asked.account())
        .await?;
    Ok(items.into_iter().map(Into::into).collect())
}

/// Closes the warning on this device, until something new comes.
#[tauri::command]
#[specta::specta]
pub async fn dismiss_compromise_warning(
    scope_id: U64Text,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
) -> Result<(), OpenError> {
    let asked = Asked::to_change(scope_id, &runtime, &session).await?;
    let dismissed = asked
        .lease
        .runtime
        .dismiss_compromise_warning(asked.account());
    Ok(dismissed.await?)
}

area_commands!($ devices [
    device_link_snapshot,
    device_link_requests,
    start_device_link,
    reset_device_group_for_repair,
    confirm_device_link_match,
    cancel_device_link,
    link_device,
    decline_device_link,
    dismiss_device_group_move_sibling,
    linked_devices,
    key_package_refresh_overdue,
    rename_linked_device,
    update_linked_device_settings,
    remove_linked_device,
    removed_device_leftover_chats,
    chats_closed_to_linked_devices,
    linked_device_chats,
    check_linked_device_chats,
    account_devices_activation,
    unrecognized_sign_ins,
    answer_sign_in,
    check_sign_ins,
    start_fresh,
    started_fresh,
    chat_history_imports,
    compromise_warning,
    dismiss_compromise_warning,
]);

// Not in this folder: every file here is an area.
#[cfg(test)]
#[path = "../devices/command_tests.rs"]
mod command_tests;
