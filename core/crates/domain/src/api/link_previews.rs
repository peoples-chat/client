// SPDX-License-Identifier: AGPL-3.0-only
// Translated from whitenoise-mac/whitenoise-mac/Features/Conversation/NostrEventPreviewStore.swift (fetch: the cached copy,
// then a refresh only while previews are on) and MDK v0.19.0's crates/marmot-uniffi/src/commands/public_event_preview.rs
//! Link previews and Nostr event cards. See docs/link-previews.md.

use super::messages::{for_user, local};
use crate::{Core, error::CommandError};
pub use crate::{
    ipc::U64Text,
    link_previews::{LinkPreviewError, LinkPreviewLoad, LinkPreviewSettings, NostrEventPreview},
    subscriptions::OpenError,
};

crate::api! { $ link_previews as link_previews_api;
    /// Whether link previews are on. Off until the user turns them on.
    fn link_preview_settings(core) -> LinkPreviewSettings;

    async fn set_link_previews_enabled(core, enabled: bool) -> Result<LinkPreviewSettings, LinkPreviewError>;

    /// The preview of the first of `links` (a message's, in the order it shows them; at most 64 are read) that may be fetched:
    /// HTTPS at the usual port of a public host, at most 2048 bytes. Nothing is fetched while previews are off.
    async fn link_preview(core, links: Vec<String>) -> Result<LinkPreviewLoad, LinkPreviewError>;

    /// What this device keeps of at most 16 referenced events (`note`, `nevent`, `naddr` or hex, with or without `nostr:`), one
    /// for each, in their order, without the network.
    async fn cached_nostr_event_previews(core, scope_id: U64Text, references: Vec<String>)
        -> Result<Vec<NostrEventPreview>, OpenError>;

    /// Fetches a referenced event from relays when MDK finds it missing or stale, then answers with what is kept. MDK waits 30
    /// seconds between fetches of one reference and keeps what it had when a fetch finds nothing. While previews are off it
    /// answers with what is kept, without the network.
    async fn resolve_nostr_event_preview(core, scope_id: U64Text, reference: String)
        -> Result<NostrEventPreview, OpenError>;
}

pub fn link_preview_settings(core: &Core) -> LinkPreviewSettings {
    LinkPreviewSettings {
        enabled: core
            .link_previews()
            .enabled(core.runtime().host().app_data()),
    }
}

pub async fn set_link_previews_enabled(
    core: &Core,
    enabled: bool,
) -> Result<LinkPreviewSettings, LinkPreviewError> {
    let folder = core
        .runtime()
        .host()
        .app_data()
        .map(ToOwned::to_owned)
        .ok_or(LinkPreviewError::UNAVAILABLE)?;
    core.link_previews()
        .set_enabled(&folder, enabled)
        .map_err(|_| LinkPreviewError::UNWRITABLE)
}

pub async fn link_preview(
    core: &Core,
    links: Vec<String>,
) -> Result<LinkPreviewLoad, LinkPreviewError> {
    let enabled = core
        .link_previews()
        .enabled(core.runtime().host().app_data());
    Ok(core.link_previews().preview(&links, enabled).await)
}

pub async fn cached_nostr_event_previews(
    core: &Core,
    scope_id: U64Text,
    references: Vec<String>,
) -> Result<Vec<NostrEventPreview>, OpenError> {
    let scope = core.session().scope(scope_id.into())?;
    let reads = local(core.runtime(), &scope, move |open, account| {
        open.runtime
            .cached_public_event_previews(account, &references)
    })
    .await?;
    Ok(reads.into_iter().map(NostrEventPreview::from).collect())
}

pub async fn resolve_nostr_event_preview(
    core: &Core,
    scope_id: U64Text,
    reference: String,
) -> Result<NostrEventPreview, OpenError> {
    if !core
        .link_previews()
        .enabled(core.runtime().host().app_data())
    {
        let scope = core.session().scope(scope_id.into())?;
        let mut reads = local(core.runtime(), &scope, move |open, account| {
            open.runtime
                .cached_public_event_previews(account, &[reference])
        })
        .await?;
        return reads
            .pop()
            .map(NostrEventPreview::from)
            .ok_or_else(|| missing_answer().into());
    }
    let (lease, scope) = for_user(core.runtime(), core.session(), scope_id).await?;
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
