// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise's MDK v0.19.0: crates/marmot-uniffi/src/commands/relay.rs and account.rs (relay lists and key
// packages), and which relays to ask from whitenoise-mac/whitenoise-mac/Features/Settings/RelaySettingsViewModel.swift and
// KeyPackageSettingsViewModel.swift, and Models/MessengerModels.swift (RelaySettingsSnapshot.networkBootstrapRelays);
// the network's return from whitenoise-ios/whitenoise-ios/whitenoise_iosApp.swift (connectivityRestored).
//! Relays and key packages. Commands about an account name the scope they are for, as those in messages.rs do. See
//! docs/network.md.

use cgka_traits::TransportEndpoint;
use marmot_app::AccountRelayListStatus;
use tauri::State;

use super::{
    chats::until_scope_closes,
    messages::{for_user, local},
};
use crate::{
    ids::endpoints,
    ipc::{U64Text, saturating_u32},
    network::{
        AccountKeyPackage, AccountKeyPackageRelayEvent, AccountRelayLists, DefaultRelayLists,
        OtherServers, PushServer, RelayEndpointClassification, RelayHealth, RelayLiveness,
        liveness,
    },
    runtime::{AppRuntime, deployment},
    scope::{AccountScope, SessionState},
    subscriptions::{
        OpenError, OpenedSubscription, Opening, SubscriptionChannel, SubscriptionRegistry,
    },
};

/// The web view says the network came back: what was sent offline goes now, and the accounts are caught up. Where the
/// system tells of the network itself (Android), this does nothing. See docs/network.md.
#[tauri::command]
#[specta::specta]
pub fn connectivity_restored(core: State<'_, pc_domain::Core>) {
    if crate::plugins::background::web_view_tells_the_network() {
        core.connectivity().network_returned();
    }
}

/// Hosts that are never contacted.
#[tauri::command]
#[specta::specta]
pub fn retired_relay_hosts() -> Vec<String> {
    marmot_app::retired_relay_hosts()
}

/// Says of each address whether the app would contact it, in the order they were given.
#[tauri::command]
#[specta::specta]
pub async fn classify_relay_endpoints(
    endpoints: Vec<String>,
    runtime: State<'_, AppRuntime>,
) -> Result<Vec<RelayEndpointClassification>, OpenError> {
    let lease = runtime.lease()?;
    let shared = lease.runtime.shared_services();
    let classified = shared.relay_plane().classify_relay_endpoints(endpoints);
    Ok(classified.into_iter().map(Into::into).collect())
}

/// The account's two lists, as they are known here.
#[tauri::command]
#[specta::specta]
pub async fn account_relay_lists(
    scope_id: U64Text,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
) -> Result<AccountRelayLists, OpenError> {
    let scope = session.scope(scope_id.into())?;
    let lists = local(&runtime, &scope, |open, account| {
        open.app.account_relay_list_status(account)
    })
    .await?;
    Ok(lists.into())
}

/// What a new account's lists have.
#[tauri::command]
#[specta::specta]
pub async fn default_relay_lists(
    runtime: State<'_, AppRuntime>,
) -> Result<DefaultRelayLists, OpenError> {
    let lease = runtime.lease()?;
    Ok(DefaultRelayLists {
        nip65: deployment::account_relays(&lease.relays),
        inbox: lease.relays.clone(),
    })
}

/// The media servers and the push server of this build (Relays and servers, "Other servers"). They cannot be changed.
#[tauri::command]
#[specta::specta]
pub fn other_servers() -> OtherServers {
    OtherServers {
        media: deployment::media_servers(),
        push: crate::push::server_relay_of_build().map(|relay| PushServer { relay }),
    }
}

/// Publishes the list of where the account's profile and lists are. An empty one is refused.
#[tauri::command]
#[specta::specta]
pub async fn set_account_nip65_relays(
    scope_id: U64Text,
    relays: Vec<String>,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
) -> Result<AccountRelayLists, OpenError> {
    let (lease, scope) = for_user(&runtime, &session, scope_id).await?;
    let bootstrap = bootstrap_relays(&runtime, &scope).await?;
    let published = lease.runtime.set_account_nip65_relays_with_indexers(
        &scope.account().account_ref,
        endpoints(&relays),
        bootstrap,
        lease.app.discovery_indexer_relays(),
    );
    Ok(published.await?.into())
}

/// Publishes the list of where invitations arrive. An empty one is refused.
#[tauri::command]
#[specta::specta]
pub async fn set_account_inbox_relays(
    scope_id: U64Text,
    relays: Vec<String>,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
) -> Result<AccountRelayLists, OpenError> {
    let (lease, scope) = for_user(&runtime, &session, scope_id).await?;
    let bootstrap = bootstrap_relays(&runtime, &scope).await?;
    let published = lease.runtime.set_account_inbox_relays_with_indexers(
        &scope.account().account_ref,
        endpoints(&relays),
        bootstrap,
        lease.app.discovery_indexer_relays(),
    );
    Ok(published.await?.into())
}

/// All of the app's relay connections together, for diagnostics.
#[tauri::command]
#[specta::specta]
pub async fn relay_health(runtime: State<'_, AppRuntime>) -> Result<RelayHealth, OpenError> {
    let lease = runtime.lease()?;
    let shared = lease.runtime.shared_services();
    Ok(shared.relay_plane().relay_health().await.into())
}

/// The relays of the account's lists and whether they are connected. Contacts nothing.
#[tauri::command]
#[specta::specta]
pub async fn account_relay_liveness(
    scope_id: U64Text,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
) -> Result<Vec<RelayLiveness>, OpenError> {
    let lease = runtime.lease()?;
    let scope = session.scope(scope_id.into())?;
    let account = &scope.account().account_ref;
    Ok(liveness(
        lease.runtime.account_relay_liveness(account).await?,
    ))
}

/// The same, followed. Each update is all of them.
#[tauri::command]
#[specta::specta]
pub async fn open_relay_liveness(
    scope_id: U64Text,
    channel: SubscriptionChannel<Vec<RelayLiveness>>,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
    registry: State<'_, SubscriptionRegistry>,
) -> Result<OpenedSubscription<Vec<RelayLiveness>>, OpenError> {
    let scope = session.scope(scope_id.into())?;
    let ticket = registry.ticket(scope.id())?;
    let lease = runtime.lease()?;
    let account = &scope.account().account_ref;
    let opening = lease.runtime.subscribe_relay_liveness(account);
    let source = until_scope_closes(&scope, opening).await??;
    drop(lease);
    registry.open(
        ticket,
        Opening {
            snapshot: source.snapshot.clone(),
            commands: (),
            source,
            convert: liveness,
            sink: channel,
        },
    )
}

/// Connects to a relay of the account's lists again, and answers with its next state. Another address is refused.
#[tauri::command]
#[specta::specta]
pub async fn reconnect_relay(
    scope_id: U64Text,
    url: String,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
) -> Result<RelayLiveness, OpenError> {
    let (lease, scope) = for_user(&runtime, &session, scope_id).await?;
    let account = &scope.account().account_ref;
    Ok(lease.runtime.reconnect_relay(account, &url).await?.into())
}

/// The key packages this device has. Contacts nothing.
#[tauri::command]
#[specta::specta]
pub async fn local_account_key_packages(
    scope_id: U64Text,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
) -> Result<Vec<AccountKeyPackage>, OpenError> {
    let scope = session.scope(scope_id.into())?;
    let packages = local(&runtime, &scope, |open, account| {
        open.runtime.local_account_key_packages(account)
    })
    .await?;
    Ok(packages.into_iter().map(Into::into).collect())
}

/// The same together with those on the relays. When it fails, keep showing the local ones.
#[tauri::command]
#[specta::specta]
pub async fn refresh_account_key_packages(
    scope_id: U64Text,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
) -> Result<Vec<AccountKeyPackage>, OpenError> {
    let (lease, scope) = for_user(&runtime, &session, scope_id).await?;
    let bootstrap = bootstrap_relays(&runtime, &scope).await?;
    let account = &scope.account().account_ref;
    let packages = lease
        .runtime
        .refresh_account_key_packages(account, bootstrap);
    Ok(packages.await?.into_iter().map(Into::into).collect())
}

/// Every publication the relays have, also those that were replaced.
#[tauri::command]
#[specta::specta]
pub async fn account_key_package_relay_events(
    scope_id: U64Text,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
) -> Result<Vec<AccountKeyPackageRelayEvent>, OpenError> {
    let (lease, scope) = for_user(&runtime, &session, scope_id).await?;
    let bootstrap = bootstrap_relays(&runtime, &scope).await?;
    let account = &scope.account().account_ref;
    let events = lease
        .runtime
        .account_key_package_relay_events(account, bootstrap);
    Ok(events.await?.into_iter().map(Into::into).collect())
}

/// Replaces the key package others invite this device with. The answer is MDK's count of what was published.
#[tauri::command]
#[specta::specta]
pub async fn rotate_key_package(
    scope_id: U64Text,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
) -> Result<u32, OpenError> {
    let (lease, scope) = for_user(&runtime, &session, scope_id).await?;
    let account = &scope.account().account_ref;
    Ok(saturating_u32(
        lease.runtime.rotate_key_package(account).await?,
    ))
}

/// Publishes the current key package again, or a new one when there is none.
#[tauri::command]
#[specta::specta]
pub async fn republish_key_package(
    scope_id: U64Text,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
) -> Result<u32, OpenError> {
    let (lease, scope) = for_user(&runtime, &session, scope_id).await?;
    let account = &scope.account().account_ref;
    Ok(saturating_u32(
        lease.runtime.publish_key_package(account).await?,
    ))
}

/// Asks relays to delete a published key package. `relays` are those it was found on.
#[tauri::command]
#[specta::specta]
pub async fn delete_account_key_package(
    scope_id: U64Text,
    event_id_hex: String,
    relays: Vec<String>,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
) -> Result<u32, OpenError> {
    let (lease, scope) = for_user(&runtime, &session, scope_id).await?;
    let account = &scope.account().account_ref;
    let deleted = lease
        .runtime
        .delete_key_package(account, &event_id_hex, endpoints(&relays));
    Ok(saturating_u32(deleted.await?))
}

/// Where to look first and publish too.
async fn bootstrap_relays(
    runtime: &AppRuntime,
    scope: &AccountScope,
) -> Result<Vec<TransportEndpoint>, OpenError> {
    let known = local(runtime, scope, |open, account| {
        let lists = open.app.account_relay_list_status(account)?;
        Ok(network_bootstrap(lists, &open.relays))
    })
    .await?;
    Ok(endpoints(&known))
}

/// Mac's `networkBootstrapRelays`: the first of the account's lists that names a relay, or else the app's own relays.
fn network_bootstrap(lists: AccountRelayListStatus, seed: &[String]) -> Vec<String> {
    [
        lists.bootstrap_relays,
        lists.default_relays,
        lists.nip65.relays,
        lists.inbox.relays,
    ]
    .iter()
    .map(|relays| named(relays))
    .find(|relays| !relays.is_empty())
    .unwrap_or_else(|| seed.to_vec())
}

/// Without blanks and repeats.
fn named(relays: &[String]) -> Vec<String> {
    let mut named: Vec<String> = Vec::new();
    for relay in relays.iter().map(|relay| relay.trim()) {
        if !relay.is_empty() && !named.iter().any(|known| known == relay) {
            named.push(relay.to_owned());
        }
    }
    named
}

area_commands!($ network [
    connectivity_restored,
    retired_relay_hosts,
    classify_relay_endpoints,
    account_relay_lists,
    default_relay_lists,
    other_servers,
    set_account_nip65_relays,
    set_account_inbox_relays,
    relay_health,
    account_relay_liveness,
    open_relay_liveness,
    reconnect_relay,
    local_account_key_packages,
    refresh_account_key_packages,
    account_key_package_relay_events,
    rotate_key_package,
    republish_key_package,
    delete_account_key_package,
]);

#[cfg(test)]
mod tests {
    use marmot_app::AccountRelayListState;

    use super::*;

    fn names(text: &str) -> Vec<String> {
        text.split(',').map(str::to_owned).collect()
    }

    #[test]
    fn other_servers_are_the_builds_media_servers_and_no_push_server_without_one() {
        let servers = other_servers();
        assert_eq!(servers.media, deployment::media_servers());
        // No build names a push server yet (docs/push.md).
        assert_eq!(servers.push, None);
    }

    #[test]
    fn the_first_of_an_accounts_lists_that_names_a_relay_is_the_bootstrap() {
        let chosen = |bootstrap: &str, default: &str, nip65: &str, inbox: &str| {
            let list = |kind, relays| AccountRelayListState {
                kind,
                relays: names(relays),
                created_at: 0,
                read_relays: vec![],
                write_relays: vec![],
            };
            let lists = AccountRelayListStatus {
                complete: false,
                missing: vec![],
                default_relays: names(default),
                bootstrap_relays: names(bootstrap),
                nip65: list(10002, nip65),
                inbox: list(10050, inbox),
            };
            network_bootstrap(lists, &names("seed"))
        };
        assert_eq!(chosen("a,b", "c", "d", "e"), names("a,b"));
        assert_eq!(chosen("", "c", "d", "e"), names("c"));
        assert_eq!(chosen("", "", "d", "e"), names("d"));
        assert_eq!(chosen("", "", "", "e"), names("e"));
        assert_eq!(chosen("", "", "", ""), names("seed"));
        // A list of blanks names none.
        assert_eq!(chosen(" ,\n", "\t", " ", " e "), names("e"));
        assert_eq!(chosen(" ", " , ", "\n", "\t"), names("seed"));
        assert_eq!(chosen(" a,b,,a ", "c", "d", "e"), names("a,b"));
    }

    #[test]
    fn an_account_without_lists_asks_the_apps_own_relays() {
        let list = |kind| AccountRelayListState {
            kind,
            relays: vec![],
            created_at: 0,
            read_relays: vec![],
            write_relays: vec![],
        };
        let lists = AccountRelayListStatus {
            complete: false,
            missing: vec![],
            default_relays: vec![],
            bootstrap_relays: vec![],
            nip65: list(10002),
            inbox: list(10050),
        };
        assert_eq!(network_bootstrap(lists, &names("seed")), names("seed"));
    }
}
