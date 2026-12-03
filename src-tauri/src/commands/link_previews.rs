// SPDX-License-Identifier: AGPL-3.0-only
// Translated from whitenoise-mac/whitenoise-mac/Features/Conversation/NostrEventPreviewStore.swift (fetch: the cached copy,
// then a refresh only while previews are on) and MDK v0.19.0's crates/marmot-uniffi/src/commands/public_event_preview.rs
//! Link previews and Nostr event cards. See docs/link-previews.md.

use tauri::State;

use super::messages::{for_user, local};
use crate::{
    error::CommandError,
    ipc::U64Text,
    link_previews::{
        LinkPreviewError, LinkPreviewLoad, LinkPreviewSettings, LinkPreviews, NostrEventPreview,
    },
    runtime::AppRuntime,
    scope::SessionState,
    subscriptions::OpenError,
};

/// Whether link previews are on. Off until the user turns them on.
#[tauri::command]
#[specta::specta]
pub fn link_preview_settings(
    runtime: State<'_, AppRuntime>,
    previews: State<'_, LinkPreviews>,
) -> LinkPreviewSettings {
    LinkPreviewSettings {
        enabled: previews.enabled(runtime.host().app_data()),
    }
}

#[tauri::command]
#[specta::specta]
pub async fn set_link_previews_enabled(
    enabled: bool,
    runtime: State<'_, AppRuntime>,
    previews: State<'_, LinkPreviews>,
) -> Result<LinkPreviewSettings, LinkPreviewError> {
    let folder = runtime
        .host()
        .app_data()
        .map(ToOwned::to_owned)
        .ok_or(LinkPreviewError::UNAVAILABLE)?;
    previews
        .set_enabled(&folder, enabled)
        .map_err(|_| LinkPreviewError::UNWRITABLE)
}

/// The preview of the first of `links` (a message's, in the order it shows them; at most 64 are read) that may be fetched:
/// HTTPS at the usual port of a public host, at most 2048 bytes. Nothing is fetched while previews are off.
#[tauri::command]
#[specta::specta]
pub async fn link_preview(
    links: Vec<String>,
    runtime: State<'_, AppRuntime>,
    previews: State<'_, LinkPreviews>,
) -> Result<LinkPreviewLoad, LinkPreviewError> {
    let enabled = previews.enabled(runtime.host().app_data());
    Ok(previews.preview(&links, enabled).await)
}

/// What this device keeps of at most 16 referenced events (`note`, `nevent`, `naddr` or hex, with or without `nostr:`), one
/// for each, in their order, without the network.
#[tauri::command]
#[specta::specta]
pub async fn cached_nostr_event_previews(
    scope_id: U64Text,
    references: Vec<String>,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
) -> Result<Vec<NostrEventPreview>, OpenError> {
    let scope = session.scope(scope_id.into())?;
    let reads = local(&runtime, &scope, move |open, account| {
        open.runtime
            .cached_public_event_previews(account, &references)
    })
    .await?;
    Ok(reads.into_iter().map(NostrEventPreview::from).collect())
}

/// Fetches a referenced event from relays when MDK finds it missing or stale, then answers with what is kept. MDK waits 30
/// seconds between fetches of one reference and keeps what it had when a fetch finds nothing. While previews are off it
/// answers with what is kept, without the network.
#[tauri::command]
#[specta::specta]
pub async fn resolve_nostr_event_preview(
    scope_id: U64Text,
    reference: String,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
    previews: State<'_, LinkPreviews>,
) -> Result<NostrEventPreview, OpenError> {
    if !previews.enabled(runtime.host().app_data()) {
        let scope = session.scope(scope_id.into())?;
        let mut reads = local(&runtime, &scope, move |open, account| {
            open.runtime
                .cached_public_event_previews(account, &[reference])
        })
        .await?;
        return reads
            .pop()
            .map(NostrEventPreview::from)
            .ok_or_else(|| missing_answer().into());
    }
    let (lease, scope) = for_user(&runtime, &session, scope_id).await?;
    let read = lease
        .runtime
        .resolve_public_event_preview(&scope.account().account_ref, &reference)
        .await
        .map_err(CommandError::from)?;
    Ok(read.into())
}

fn missing_answer() -> CommandError {
    CommandError::Runtime {
        details: "MDK answered no reference".to_owned(),
    }
}

area_commands!($ link_previews [
    link_preview_settings,
    set_link_previews_enabled,
    link_preview,
    cached_nostr_event_previews,
    resolve_nostr_event_preview,
]);
