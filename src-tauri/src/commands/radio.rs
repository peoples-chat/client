// SPDX-License-Identifier: AGPL-3.0-only
// Adapted from the earlier peoples.chat client (origin/main): core/src/app/radio.rs (radio_status, radio_transmissions,
// contact_radio_reach) and core/src/app.rs (each chat's reach). Brian allowed taking the radio code from main (2026-12-03).
// White Noise has no radio.
//! The radio path of the active account: the radio and the hour's airtime, how each chat can be reached, and the radio
//! fields of the messages that travelled by radio. `openRadioChanges` says when to ask again. Sending needs no command:
//! the sends of commands/messages.rs go by radio when the rules say so. See docs/radio.md.

use std::time::{SystemTime, UNIX_EPOCH};

use tauri::State;

use crate::{
    chats::EpochMs,
    ids::group_id_from_hex,
    ipc::U64Text,
    radio::{
        self, RadioUpdate,
        scope::RadioChanges,
        view::{
            AirtimeView, ChatReachView, MessageRadio, RadioChange, RadioState, RadioView,
            TransmissionView,
        },
    },
    runtime::AppRuntime,
    scope::SessionState,
    subscriptions::{
        OpenError, OpenedSubscription, Opening, SubscriptionChannel, SubscriptionRegistry,
    },
};

/// The radio this device sends with, if one is paired, the airtime the app used in the last hour of what it may, and what
/// it sent on air in the last two days.
#[tauri::command]
#[specta::specta]
pub async fn radio_state(
    scope_id: U64Text,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
) -> Result<RadioState, OpenError> {
    let scope = session.scope(scope_id.into())?;
    let lease = runtime.lease()?;
    let path = radio::scope::path(&scope, &lease).await?;
    drop(lease);
    let now = now_ms();
    let (used, frees_at) = path.store().airtime_used(now);
    let (left, _) = path.airtime_left(now);
    Ok(RadioState {
        radio: path
            .radio()
            .map(|(info, connected)| RadioView::new(&info, connected)),
        airtime: AirtimeView {
            used_ms: u32::try_from(used).unwrap_or(u32::MAX),
            cap_ms: u32::try_from(path.hourly_airtime().as_millis()).unwrap_or(u32::MAX),
            left,
            frees_at_ms: frees_at.map(|at| EpochMs(i64::try_from(at).unwrap_or(i64::MAX))),
        },
        transmissions: path
            .transmissions()
            .iter()
            .map(TransmissionView::from)
            .collect(),
    })
}

/// How the chat can be reached now: `internet` while a relay is, else `radio` for a direct chat whose contact's radio is on
/// the same mesh and preset as this device's, else `unreachable`, with why radio can't. From now on a change is a `reach`
/// change of `openRadioChanges`.
#[tauri::command]
#[specta::specta]
pub async fn chat_reach(
    scope_id: U64Text,
    group_id_hex: String,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
) -> Result<ChatReachView, OpenError> {
    let chat = hex::encode(group_id_from_hex(&group_id_hex)?.as_slice());
    let scope = session.scope(scope_id.into())?;
    let lease = runtime.lease()?;
    let path = radio::scope::path(&scope, &lease).await?;
    drop(lease);
    Ok(path.chat_reach(&chat).await.into())
}

/// The radio fields of the chat's messages that travelled by radio, oldest first: sent ones with what came of them, and
/// received ones.
#[tauri::command]
#[specta::specta]
pub async fn radio_messages(
    scope_id: U64Text,
    group_id_hex: String,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
) -> Result<Vec<MessageRadio>, OpenError> {
    let chat = hex::encode(group_id_from_hex(&group_id_hex)?.as_slice());
    let scope = session.scope(scope_id.into())?;
    let lease = runtime.lease()?;
    let path = radio::scope::path(&scope, &lease).await?;
    drop(lease);
    Ok(path
        .messages_in(&chat)
        .iter()
        .map(MessageRadio::from)
        .collect())
}

/// What changes on the account's radio path, followed: the radio, its link or the hour's airtime (`radio`); the reach of a
/// chat `chatReach` was asked about (`reach`); a message that travelled by radio (`message`). The first is `radio`.
#[tauri::command]
#[specta::specta]
pub async fn open_radio_changes(
    scope_id: U64Text,
    channel: SubscriptionChannel<RadioChange>,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
    registry: State<'_, SubscriptionRegistry>,
) -> Result<OpenedSubscription<RadioChange>, OpenError> {
    let scope = session.scope(scope_id.into())?;
    let ticket = registry.ticket(scope.id())?;
    let lease = runtime.lease()?;
    let path = radio::scope::path(&scope, &lease).await?;
    drop(lease);
    registry.open(
        ticket,
        Opening {
            source: RadioChanges(path.updates()),
            snapshot: RadioUpdate::Radio,
            commands: (),
            convert: RadioChange::from,
            sink: channel,
        },
    )
}

area_commands!($ radio [radio_state, chat_reach, radio_messages, open_radio_changes]);

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |since| {
            u64::try_from(since.as_millis()).unwrap_or(u64::MAX)
        })
}

#[cfg(test)]
#[path = "../radio/command_tests.rs"]
mod command_tests;
