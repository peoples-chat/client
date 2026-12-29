// SPDX-License-Identifier: AGPL-3.0-only
// Adapted from the earlier peoples.chat client (origin/main): core/src/app/radio.rs (radio_status, radio_transmissions,
// contact_radio_reach), core/src/app/pairing.rs (radio_ports, pair_radio, forget_radio) and core/src/app.rs (each chat's
// reach). Brian allowed taking the radio code from main (2026-12-03). White Noise has no radio.
//! The radio path of the active account: the radio and the hour's airtime, pairing a radio over USB, the contacts' radios,
//! how each chat can be reached, and the radio fields of the messages that travelled by radio. `openRadioChanges` says
//! when to ask again. Sending needs no command: the sends of the core (`api/messages.rs`) go by radio when the rules say
//! so. See docs/radio.md.

use std::time::{SystemTime, UNIX_EPOCH};

use tauri::State;

use crate::{
    chats::EpochMs,
    error::CommandError,
    ids::group_id_from_hex,
    ipc::U64Text,
    radio::{
        self, Mesh, RadioChannelProblem, RadioPairingProblem, RadioPath, RadioUpdate,
        scope::{RadioChanges, RadioPortsState},
        settings_view::{ApplyOutcomeView, RadioSettingsCheckView, RadioSettingsView},
        view::{
            AirtimeView, ChatReachView, MessageRadio, RadioChange, RadioChannelMessageView,
            RadioChannelView, RadioContactsView, RadioLinkView, RadioPortView, RadioState,
            RadioView, TransmissionView,
        },
    },
    runtime::AppRuntime,
    scope::SessionState,
    subscriptions::{
        OpenError, OpenedSubscription, Opening, SubscriptionChannel, SubscriptionRegistry,
    },
};

/// The radio this device sends with, or the paired one while the app opens it again, whether this device can pair one,
/// whether the radio's address is shared, the airtime the app used in the last hour of what it may, and what it sent on
/// air in the last two days.
#[tauri::command]
#[specta::specta]
pub async fn radio_state(
    scope_id: U64Text,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
    ports: State<'_, RadioPortsState>,
) -> Result<RadioState, OpenError> {
    let path = open(scope_id, &runtime, &session, &ports).await?;
    let now = now_ms();
    let (used, frees_at) = path.store().airtime_used(now);
    let (left, _) = path.airtime_left(now);
    let status = path.status();
    Ok(RadioState {
        radio: status.radio.as_ref().map(RadioView::new),
        can_pair: status.can_pair,
        pairs_by: path.port_links().into_iter().map(Into::into).collect(),
        sharing: path.store().sharing(),
        in_range_notices: path.store().in_range_notices(),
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

/// Where a radio may be now: the USB ports, sorted by path, and the radios a Bluetooth scan finds, the strongest first.
/// Those of `link` alone, or of every link this device pairs by (`pairsBy`): a Mac lists each on its own (#1045). Fails
/// with `cantPair` on a device without them.
#[tauri::command]
#[specta::specta]
pub async fn radio_ports(
    scope_id: U64Text,
    link: Option<RadioLinkView>,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
    ports: State<'_, RadioPortsState>,
) -> Result<Vec<RadioPortView>, OpenError> {
    let path = open(scope_id, &runtime, &session, &ports).await?;
    let listed = path
        .radio_ports(link.map(Into::into))
        .await
        .map_err(pairing_error)?;
    Ok(listed.into_iter().map(RadioPortView::from).collect())
}

/// Pairs the radio on the port at `path`: opens it, reads its key, name and settings, remembers it, and uses it in place
/// of any radio before. Nothing on the radio changes but its contacts. A `radio` change follows.
#[tauri::command]
#[specta::specta]
pub async fn pair_radio(
    scope_id: U64Text,
    path: String,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
    ports: State<'_, RadioPortsState>,
) -> Result<(), OpenError> {
    let radio_path = open(scope_id, &runtime, &session, &ports).await?;
    radio_path.pair_radio(&path).await.map_err(pairing_error)?;
    Ok(())
}

/// Stops using the paired radio, closes its link and forgets it. Nothing on the radio changes. A `radio` change follows.
#[tauri::command]
#[specta::specta]
pub async fn forget_radio(
    scope_id: U64Text,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
    ports: State<'_, RadioPortsState>,
) -> Result<(), OpenError> {
    let path = open(scope_id, &runtime, &session, &ports).await?;
    path.forget_radio().await.map_err(pairing_error)?;
    Ok(())
}

/// The account's radio log (#498), the newest line first: the link's events, the commands sent to the radio and their
/// answers, and the messages fetched from it, each with its time. No message's text, key or PIN. At most 2,000 lines.
#[tauri::command]
#[specta::specta]
pub async fn radio_log(
    scope_id: U64Text,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
    ports: State<'_, RadioPortsState>,
) -> Result<Vec<String>, OpenError> {
    let path = open(scope_id, &runtime, &session, &ports).await?;
    Ok(path.log_lines())
}

/// Turns "Share my radio address" on or off (Privacy, board 1.8.9). Off empties this device's record in every direct
/// chat's state; on writes new ones with new keys. Kept until changed. A `radio` change follows.
#[tauri::command]
#[specta::specta]
pub async fn set_radio_sharing(
    scope_id: U64Text,
    sharing: bool,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
    ports: State<'_, RadioPortsState>,
) -> Result<(), OpenError> {
    let path = open(scope_id, &runtime, &session, &ports).await?;
    path.set_sharing(sharing).await.map_err(unwritable)
}

/// Turns "A contact comes within radio range" on or off (Notifications, board 1.8.8): a notification when a contact's
/// radio is heard again after a while, only while no relay is reachable. Kept until changed. A `radio` change follows.
#[tauri::command]
#[specta::specta]
pub async fn set_radio_in_range_notices(
    scope_id: U64Text,
    enabled: bool,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
    ports: State<'_, RadioPortsState>,
) -> Result<(), OpenError> {
    let path = open(scope_id, &runtime, &session, &ports).await?;
    path.set_in_range_notices(enabled).map_err(unwritable)
}

/// What the Radio settings show of the contacts: how many people with a direct chat have a radio on each mesh, how many
/// on the expected preset, and whose radio the paired radio heard in the last day.
#[tauri::command]
#[specta::specta]
pub async fn radio_contacts(
    scope_id: U64Text,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
    ports: State<'_, RadioPortsState>,
) -> Result<RadioContactsView, OpenError> {
    let path = open(scope_id, &runtime, &session, &ports).await?;
    let records = path.records();
    let by_mesh = records.contacts_by_mesh();
    let meshcore: Vec<_> = by_mesh
        .iter()
        .filter(|mesh| mesh.mesh == Mesh::MeshCore)
        .flat_map(|mesh| &mesh.contacts)
        .filter_map(|contact| {
            records
                .contact_radios(contact)
                .into_iter()
                .find(|radio| radio.mesh() == Some(Mesh::MeshCore))
                .map(|radio| radio.radio)
        })
        .collect();
    let direct = records.direct_contacts().await;
    Ok(RadioContactsView::new(
        direct,
        &by_mesh,
        &meshcore,
        &path.heard_recently(now_ms()),
    ))
}

/// The paired radio's settings, checked for the country `country` (ISO 3166-1 alpha-2, the device's region setting; no
/// location) against its legal limits, the presets of the direct contacts' radios and the country's community preset,
/// with what the radio should be set to and why. Null without a radio. Changes nothing.
#[tauri::command]
#[specta::specta]
pub async fn radio_settings_check(
    scope_id: U64Text,
    country: Option<String>,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
    ports: State<'_, RadioPortsState>,
) -> Result<Option<RadioSettingsCheckView>, OpenError> {
    let path = open(scope_id, &runtime, &session, &ports).await?;
    Ok(path.check_settings(country.as_deref()).map(Into::into))
}

/// Sets the paired radio to `settings`, once the person confirmed: only inside the legal limits of `country`. Reads the
/// radio back, and once it has them, writes a record with them into every direct chat, as pairing does, and a `radio`
/// change follows. Says what came of it; on any failure nothing of the app's changed.
#[tauri::command]
#[specta::specta]
pub async fn apply_radio_settings(
    scope_id: U64Text,
    country: Option<String>,
    settings: RadioSettingsView,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
    ports: State<'_, RadioPortsState>,
) -> Result<ApplyOutcomeView, OpenError> {
    let path = open(scope_id, &runtime, &session, &ports).await?;
    Ok(path
        .apply_settings(country.as_deref(), settings.into())
        .await
        .into())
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
    ports: State<'_, RadioPortsState>,
) -> Result<ChatReachView, OpenError> {
    let chat = hex::encode(group_id_from_hex(&group_id_hex)?.as_slice());
    let path = open(scope_id, &runtime, &session, &ports).await?;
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
    ports: State<'_, RadioPortsState>,
) -> Result<Vec<MessageRadio>, OpenError> {
    let chat = hex::encode(group_id_from_hex(&group_id_hex)?.as_slice());
    let path = open(scope_id, &runtime, &session, &ports).await?;
    Ok(path
        .messages_in(&chat)
        .iter()
        .map(MessageRadio::from)
        .collect())
}

/// The channels set up on the connected radio, by index (#509), such as MeshCore's `Public`: read from the radio the first
/// time after its link opened. Nothing on the radio changes. Fails with `noRadio` while no MeshCore radio is connected.
#[tauri::command]
#[specta::specta]
pub async fn radio_channels(
    scope_id: U64Text,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
    ports: State<'_, RadioPortsState>,
) -> Result<Vec<RadioChannelView>, OpenError> {
    let path = open(scope_id, &runtime, &session, &ports).await?;
    let channels = path.channels().await.map_err(channel_error)?;
    Ok(channels.iter().map(RadioChannelView::from).collect())
}

/// The messages kept of the paired radio's channel `channel_index`, oldest first: the last 500, received and sent, also
/// while its link is down. Plain MeshCore group text: none of it is from MDK or goes to the relays.
#[tauri::command]
#[specta::specta]
pub async fn radio_channel_messages(
    scope_id: U64Text,
    channel_index: u8,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
    ports: State<'_, RadioPortsState>,
) -> Result<Vec<RadioChannelMessageView>, OpenError> {
    let path = open(scope_id, &runtime, &session, &ports).await?;
    Ok(path
        .channel_messages(channel_index)
        .iter()
        .map(RadioChannelMessageView::from)
        .collect())
}

/// Sends `text` to everyone on the connected radio's channel `channel_index`, within the hour's airtime as a direct radio
/// message is, and answers it as kept. The radio puts its name in front; nobody confirms it. A `channelMessage` change
/// follows. Only by radio: nothing goes to the relays or into MDK.
#[tauri::command]
#[specta::specta]
pub async fn send_radio_channel_message(
    scope_id: U64Text,
    channel_index: u8,
    text: String,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
    ports: State<'_, RadioPortsState>,
) -> Result<RadioChannelMessageView, OpenError> {
    let path = open(scope_id, &runtime, &session, &ports).await?;
    let sent = path
        .send_channel(channel_index, &text)
        .await
        .map_err(channel_error)?;
    Ok(RadioChannelMessageView::from(&sent))
}

/// What changes on the account's radio path, followed: the radio, its link, the hour's airtime or a contact's radio heard
/// (`radio`); the reach of a chat `chatReach` was asked about (`reach`); a message that travelled by radio (`message`); a
/// message on one of the radio's channels, received or sent (`channelMessage`, #509). The first is `radio`.
#[tauri::command]
#[specta::specta]
pub async fn open_radio_changes(
    scope_id: U64Text,
    channel: SubscriptionChannel<RadioChange>,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
    registry: State<'_, SubscriptionRegistry>,
    ports: State<'_, RadioPortsState>,
) -> Result<OpenedSubscription<RadioChange>, OpenError> {
    let scope = session.scope(scope_id.into())?;
    let ticket = registry.ticket(scope.id())?;
    let lease = runtime.lease()?;
    let path = radio::scope::path(&scope, &lease, &ports).await?;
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

area_commands!($ radio [
    radio_state,
    radio_ports,
    pair_radio,
    forget_radio,
    radio_log,
    set_radio_sharing,
    set_radio_in_range_notices,
    radio_contacts,
    radio_settings_check,
    apply_radio_settings,
    chat_reach,
    radio_messages,
    radio_channels,
    radio_channel_messages,
    send_radio_channel_message,
    open_radio_changes
]);

/// The radio path of the account of the scope `scope_id`.
async fn open(
    scope_id: U64Text,
    runtime: &AppRuntime,
    session: &SessionState,
    ports: &RadioPortsState,
) -> Result<std::sync::Arc<RadioPath>, OpenError> {
    let scope = session.scope(scope_id.into())?;
    let lease = runtime.lease()?;
    let path = radio::scope::path(&scope, &lease, ports).await?;
    drop(lease);
    Ok(path)
}

fn pairing_error(problem: RadioPairingProblem) -> OpenError {
    OpenError::Command(CommandError::RadioPairing { problem })
}

fn channel_error(problem: RadioChannelProblem) -> OpenError {
    OpenError::Command(CommandError::RadioChannel { problem })
}

/// The radio store could not be written, or a chat's state not changed.
fn unwritable(error: std::io::Error) -> OpenError {
    OpenError::Command(CommandError::Runtime {
        details: error.to_string(),
    })
}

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
