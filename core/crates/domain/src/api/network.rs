// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise's MDK v0.19.0: crates/marmot-uniffi/src/commands/relay.rs and account.rs (relay lists and key
// packages), and which relays to ask from whitenoise-mac/whitenoise-mac/Features/Settings/RelaySettingsViewModel.swift and
// KeyPackageSettingsViewModel.swift, and Models/MessengerModels.swift (RelaySettingsSnapshot.networkBootstrapRelays);
// the network's return from whitenoise-ios/whitenoise-ios/whitenoise_iosApp.swift (connectivityRestored).
//! Relays and key packages. Commands about an account name the scope they are for, as those in messages.rs do. See
//! docs/network.md.

use cgka_traits::TransportEndpoint;
use marmot_app::AccountRelayListStatus;

use super::{
    chats::until_scope_closes,
    messages::{for_user, local},
};
use crate::{
    Core,
    ids::endpoints,
    ipc::saturating_u32,
    network::liveness,
    runtime::{AppRuntime, deployment},
    scope::AccountScope,
    subscriptions::Opening,
};
pub use crate::{
    api::Sink,
    ipc::U64Text,
    network::{
        AccountKeyPackage, AccountKeyPackageRelayEvent, AccountRelayLists, DefaultRelayLists,
        OtherServers, PushServer, RelayEndpointClassification, RelayHealth, RelayLiveness,
    },
    subscriptions::{OpenError, OpenedSubscription},
};

crate::api! { $ network as network_api;
    /// The web view says the network came back: what was sent offline goes now, and the accounts are caught up. Where the
    /// system tells of the network itself (Android), this does nothing. See docs/network.md.
    fn connectivity_restored(core);

    /// Hosts that are never contacted.
    fn retired_relay_hosts(core) -> Vec<String>;

    /// Says of each address whether the app would contact it, in the order they were given.
    async fn classify_relay_endpoints(core, endpoints: Vec<String>)
        -> Result<Vec<RelayEndpointClassification>, OpenError>;

    /// The account's two lists, as they are known here.
    async fn account_relay_lists(core, scope_id: U64Text) -> Result<AccountRelayLists, OpenError>;

    /// What a new account's lists have.
    async fn default_relay_lists(core) -> Result<DefaultRelayLists, OpenError>;

    /// The media servers and the push server of this build (Relays and servers, "Other servers"). They cannot be changed.
    fn other_servers(core) -> OtherServers;

    /// Publishes the list of where the account's profile and lists are. An empty one is refused.
    async fn set_account_nip65_relays(core, scope_id: U64Text, relays: Vec<String>)
        -> Result<AccountRelayLists, OpenError>;

    /// Publishes the list of where invitations arrive. An empty one is refused.
    async fn set_account_inbox_relays(core, scope_id: U64Text, relays: Vec<String>)
        -> Result<AccountRelayLists, OpenError>;

    /// All of the app's relay connections together, for diagnostics.
    async fn relay_health(core) -> Result<RelayHealth, OpenError>;

    /// The relays of the account's lists and whether they are connected. Contacts nothing.
    async fn account_relay_liveness(core, scope_id: U64Text) -> Result<Vec<RelayLiveness>, OpenError>;

    /// The same, followed. Each update is all of them.
    async fn open_relay_liveness(core, scope_id: U64Text, channel: Sink<Vec<RelayLiveness>>)
        -> Result<OpenedSubscription<Vec<RelayLiveness>>, OpenError>;

    /// Connects to a relay of the account's lists again, and answers with its next state. Another address is refused.
    async fn reconnect_relay(core, scope_id: U64Text, url: String) -> Result<RelayLiveness, OpenError>;

    /// The key packages this device has. Contacts nothing.
    async fn local_account_key_packages(core, scope_id: U64Text) -> Result<Vec<AccountKeyPackage>, OpenError>;

    /// The same together with those on the relays. When it fails, keep showing the local ones.
    async fn refresh_account_key_packages(core, scope_id: U64Text) -> Result<Vec<AccountKeyPackage>, OpenError>;

    /// Every publication the relays have, also those that were replaced.
    async fn account_key_package_relay_events(core, scope_id: U64Text)
        -> Result<Vec<AccountKeyPackageRelayEvent>, OpenError>;

    /// Replaces the key package others invite this device with. The answer is MDK's count of what was published.
    async fn rotate_key_package(core, scope_id: U64Text) -> Result<u32, OpenError>;

    /// Publishes the current key package again, or a new one when there is none.
    async fn republish_key_package(core, scope_id: U64Text) -> Result<u32, OpenError>;

    /// Asks relays to delete a published key package. `relays` are those it was found on.
    async fn delete_account_key_package(core, scope_id: U64Text, event_id_hex: String, relays: Vec<String>)
        -> Result<u32, OpenError>;
}

pub fn connectivity_restored(core: &Core) {
    if !core.network().told_by_system() {
        core.connectivity().network_returned();
    }
}

pub fn other_servers(core: &Core) -> OtherServers {
    OtherServers {
        media: deployment::media_servers(),
        push: core.push_relay().map(|relay| PushServer {
            relay: relay.to_owned(),
        }),
    }
}

pub fn retired_relay_hosts(_core: &Core) -> Vec<String> {
    marmot_app::retired_relay_hosts()
}

pub async fn classify_relay_endpoints(
    core: &Core,
    endpoints: Vec<String>,
) -> Result<Vec<RelayEndpointClassification>, OpenError> {
    let lease = core.runtime().lease()?;
    let shared = lease.runtime.shared_services();
    let classified = shared.relay_plane().classify_relay_endpoints(endpoints);
    Ok(classified.into_iter().map(Into::into).collect())
}

pub async fn account_relay_lists(
    core: &Core,
    scope_id: U64Text,
) -> Result<AccountRelayLists, OpenError> {
    let scope = core.session().scope(scope_id.into())?;
    let lists = local(core.runtime(), &scope, |open, account| {
        open.app.account_relay_list_status(account)
    })
    .await?;
    Ok(lists.into())
}

pub async fn default_relay_lists(core: &Core) -> Result<DefaultRelayLists, OpenError> {
    let lease = core.runtime().lease()?;
    Ok(DefaultRelayLists {
        nip65: deployment::account_relays(&lease.relays),
        inbox: lease.relays.clone(),
    })
}

pub async fn set_account_nip65_relays(
    core: &Core,
    scope_id: U64Text,
    relays: Vec<String>,
) -> Result<AccountRelayLists, OpenError> {
    let (lease, scope) = for_user(core.runtime(), core.session(), scope_id).await?;
    let bootstrap = bootstrap_relays(core.runtime(), &scope).await?;
    let published = lease.runtime.set_account_nip65_relays_with_indexers(
        &scope.account().account_ref,
        endpoints(&relays),
        bootstrap,
        lease.app.discovery_indexer_relays(),
    );
    Ok(published.await?.into())
}

pub async fn set_account_inbox_relays(
    core: &Core,
    scope_id: U64Text,
    relays: Vec<String>,
) -> Result<AccountRelayLists, OpenError> {
    let (lease, scope) = for_user(core.runtime(), core.session(), scope_id).await?;
    let bootstrap = bootstrap_relays(core.runtime(), &scope).await?;
    let published = lease.runtime.set_account_inbox_relays_with_indexers(
        &scope.account().account_ref,
        endpoints(&relays),
        bootstrap,
        lease.app.discovery_indexer_relays(),
    );
    Ok(published.await?.into())
}

pub async fn relay_health(core: &Core) -> Result<RelayHealth, OpenError> {
    let lease = core.runtime().lease()?;
    let shared = lease.runtime.shared_services();
    Ok(shared.relay_plane().relay_health().await.into())
}

pub async fn account_relay_liveness(
    core: &Core,
    scope_id: U64Text,
) -> Result<Vec<RelayLiveness>, OpenError> {
    let lease = core.runtime().lease()?;
    let scope = core.session().scope(scope_id.into())?;
    let account = &scope.account().account_ref;
    Ok(liveness(
        lease.runtime.account_relay_liveness(account).await?,
    ))
}

pub async fn open_relay_liveness(
    core: &Core,
    scope_id: U64Text,
    channel: Sink<Vec<RelayLiveness>>,
) -> Result<OpenedSubscription<Vec<RelayLiveness>>, OpenError> {
    let scope = core.session().scope(scope_id.into())?;
    let ticket = core.registry().ticket(scope.id())?;
    let lease = core.runtime().lease()?;
    let account = &scope.account().account_ref;
    let opening = lease.runtime.subscribe_relay_liveness(account);
    let source = until_scope_closes(&scope, opening).await??;
    drop(lease);
    core.registry().open(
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

pub async fn reconnect_relay(
    core: &Core,
    scope_id: U64Text,
    url: String,
) -> Result<RelayLiveness, OpenError> {
    let (lease, scope) = for_user(core.runtime(), core.session(), scope_id).await?;
    let account = &scope.account().account_ref;
    Ok(lease.runtime.reconnect_relay(account, &url).await?.into())
}

pub async fn local_account_key_packages(
    core: &Core,
    scope_id: U64Text,
) -> Result<Vec<AccountKeyPackage>, OpenError> {
    let scope = core.session().scope(scope_id.into())?;
    let packages = local(core.runtime(), &scope, |open, account| {
        open.runtime.local_account_key_packages(account)
    })
    .await?;
    Ok(packages.into_iter().map(Into::into).collect())
}

pub async fn refresh_account_key_packages(
    core: &Core,
    scope_id: U64Text,
) -> Result<Vec<AccountKeyPackage>, OpenError> {
    let (lease, scope) = for_user(core.runtime(), core.session(), scope_id).await?;
    let bootstrap = bootstrap_relays(core.runtime(), &scope).await?;
    let account = &scope.account().account_ref;
    let packages = lease
        .runtime
        .refresh_account_key_packages(account, bootstrap);
    Ok(packages.await?.into_iter().map(Into::into).collect())
}

pub async fn account_key_package_relay_events(
    core: &Core,
    scope_id: U64Text,
) -> Result<Vec<AccountKeyPackageRelayEvent>, OpenError> {
    let (lease, scope) = for_user(core.runtime(), core.session(), scope_id).await?;
    let bootstrap = bootstrap_relays(core.runtime(), &scope).await?;
    let account = &scope.account().account_ref;
    let events = lease
        .runtime
        .account_key_package_relay_events(account, bootstrap);
    Ok(events.await?.into_iter().map(Into::into).collect())
}

pub async fn rotate_key_package(core: &Core, scope_id: U64Text) -> Result<u32, OpenError> {
    let (lease, scope) = for_user(core.runtime(), core.session(), scope_id).await?;
    let account = &scope.account().account_ref;
    Ok(saturating_u32(
        lease.runtime.rotate_key_package(account).await?,
    ))
}

pub async fn republish_key_package(core: &Core, scope_id: U64Text) -> Result<u32, OpenError> {
    let (lease, scope) = for_user(core.runtime(), core.session(), scope_id).await?;
    let account = &scope.account().account_ref;
    Ok(saturating_u32(
        lease.runtime.publish_key_package(account).await?,
    ))
}

pub async fn delete_account_key_package(
    core: &Core,
    scope_id: U64Text,
    event_id_hex: String,
    relays: Vec<String>,
) -> Result<u32, OpenError> {
    let (lease, scope) = for_user(core.runtime(), core.session(), scope_id).await?;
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

#[cfg(test)]
mod tests {
    use std::sync::Arc;

    use marmot_app::AccountRelayListState;

    use super::*;
    use crate::{
        api::app::AppInfo,
        ports::{CoreEvent, Network},
        runtime::{
            MarmotHost, RuntimeOwner,
            testing::{self, MemorySecretStore},
        },
    };

    /// Android once its callbacks run.
    struct SystemTells;

    impl Network for SystemTells {
        fn told_by_system(&self) -> bool {
            true
        }
    }

    /// A core that asks nothing of its runtime.
    fn builder() -> crate::CoreBuilder {
        let config = testing::config(Vec::new(), MemorySecretStore::default());
        let about = AppInfo {
            version: "1.0.0".to_owned(),
            mdk_version: "1.0.0".to_owned(),
            mdk_commit: "0000000".to_owned(),
        };
        Core::builder(
            RuntimeOwner::new(MarmotHost::new(None, config)),
            about,
            Arc::new(|_: CoreEvent| {}),
        )
    }

    /// How many recoveries a core that follows the network is asked for when the page says the network is back.
    fn asked_when_the_page_says_so(core: &Core) -> u64 {
        core.connectivity().follow(core.runtime().clone());
        let before = core.connectivity().requested();
        connectivity_restored(core);
        core.connectivity().requested() - before
    }

    #[tokio::test]
    async fn the_pages_word_that_the_network_is_back_counts_where_the_system_says_nothing() {
        assert_eq!(asked_when_the_page_says_so(&builder().build()), 1);
        let android = builder().network(Arc::new(SystemTells)).build();
        assert_eq!(asked_when_the_page_says_so(&android), 0);
    }

    #[tokio::test]
    async fn the_other_servers_are_the_deployments_media_servers_and_the_builds_push_server() {
        let servers = other_servers(&builder().build());
        assert_eq!(servers.media, deployment::media_servers());
        // No build names a push server yet (docs/push.md).
        assert_eq!(servers.push, None);

        let relay = "wss://push.example".to_owned();
        let with_push = builder().push_relay(Some(relay.clone())).build();
        assert_eq!(other_servers(&with_push).push, Some(PushServer { relay }));
    }

    fn names(text: &str) -> Vec<String> {
        text.split(',').map(str::to_owned).collect()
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
