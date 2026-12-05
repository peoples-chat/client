// SPDX-License-Identifier: AGPL-3.0-only
// Translated from whitenoise-ios/whitenoise-ios/Core/ProfileStore.swift (ProfileRelayDiscovery, RelayRefreshTransport,
// refreshProfile), and AppState.relayBootstrapRelays and RelaySettings.bootstrapRelays
//! Fetches a profile: from the relays its owner is known to write to and the active account's, then from those the
//! owner's relay list names.

use marmot_app::{AccountRelayListStatus, RelayEndpointPolicy};

use super::directory::blocking;
use crate::{error::CommandError, ids::endpoints, runtime::OpenRuntime};

const MAX_RELAYS: usize = 16;

/// An error means that nobody could be asked. A profile that is not there afterwards was not published.
pub(crate) async fn refresh_profile(
    open: &OpenRuntime,
    active_account_ref: Option<&str>,
    account_id_hex: &str,
) -> Result<(), CommandError> {
    let bootstrap = allowed(open, bootstrap_relays(open, active_account_ref).await);
    let cached = allowed(open, cached_relays(open, account_id_hex).await);
    let network = Live {
        open,
        account_id_hex,
    };
    refresh(&network, &cached, &bootstrap).await
}

/// What a refresh asks and reads.
trait Network {
    async fn fetch_profile(&self, relays: &[String]) -> Result<(), CommandError>;
    /// The allowed relays of the person's list, as these relays have it.
    async fn fetch_relays(&self, relays: &[String]) -> Result<Vec<String>, CommandError>;
    async fn is_known(&self) -> bool;
}

async fn refresh(
    network: &impl Network,
    cached: &[String],
    bootstrap: &[String],
) -> Result<(), CommandError> {
    let first = relays(cached, bootstrap);
    if first.is_empty() {
        return Err(CommandError::NoUsableRelay);
    }
    let refreshed = network.fetch_profile(&first).await;
    // After an error, what is known is from before: the known relays can be out of date, so the list is asked for.
    if refreshed.is_ok() && network.is_known().await {
        return Ok(());
    }
    if bootstrap.is_empty() {
        return refreshed;
    }
    let listed = network.fetch_relays(bootstrap).await?;
    let second = relays(&listed, bootstrap);
    if second == first {
        return refreshed;
    }
    network.fetch_profile(&second).await
}

struct Live<'a> {
    open: &'a OpenRuntime,
    account_id_hex: &'a str,
}

impl Network for Live<'_> {
    async fn fetch_profile(&self, relays: &[String]) -> Result<(), CommandError> {
        let directory = self.open.app.directory();
        directory
            .refresh_profile_for_account_id(self.account_id_hex, endpoints(relays))
            .await?;
        Ok(())
    }

    async fn fetch_relays(&self, relays: &[String]) -> Result<Vec<String>, CommandError> {
        let directory = self.open.app.directory();
        let status = directory
            .fetch_account_relay_list_status_for_account_id(self.account_id_hex, endpoints(relays))
            .await?;
        Ok(allowed(self.open, status.nip65.relays))
    }

    async fn is_known(&self) -> bool {
        let (app, id) = (self.open.app.clone(), self.account_id_hex.to_owned());
        blocking(move || {
            let entry = app.directory().directory_entry_for_account_id(&id)?;
            Ok(entry.is_some_and(|record| record.profile.is_some()))
        })
        .await
        .unwrap_or(false)
    }
}

/// The active account's relays. The runtime's when there is no active account, or its lists cannot be read or are empty.
async fn bootstrap_relays(open: &OpenRuntime, active_account_ref: Option<&str>) -> Vec<String> {
    let lists = match active_account_ref {
        Some(account_ref) => {
            let (app, runtime) = (open.app.clone(), open.runtime.clone());
            let account_ref = account_ref.to_owned();
            blocking(move || {
                let account = runtime.accounts().resolve(&account_ref)?;
                Ok(app.account_relay_list_status(&account.label)?)
            })
            .await
            .ok()
        }
        None => None,
    };
    lists
        .and_then(account_bootstrap)
        .unwrap_or_else(|| open.relays.clone())
}

fn account_bootstrap(lists: AccountRelayListStatus) -> Option<Vec<String>> {
    [
        lists.bootstrap_relays,
        lists.default_relays,
        lists.nip65.relays,
    ]
    .into_iter()
    .find(|relays| !relays.is_empty())
}

async fn cached_relays(open: &OpenRuntime, account_id_hex: &str) -> Vec<String> {
    let (app, id) = (open.app.clone(), account_id_hex.to_owned());
    blocking(move || {
        let status = app
            .directory()
            .account_relay_list_status_for_account_id(&id)?;
        Ok(status.nip65.relays)
    })
    .await
    .unwrap_or_default()
}

fn allowed(open: &OpenRuntime, relays: Vec<String>) -> Vec<String> {
    open.runtime
        .shared_services()
        .relay_plane()
        .classify_relay_endpoints(relays)
        .into_iter()
        .filter(|relay| relay.policy == RelayEndpointPolicy::Allowed)
        .filter_map(|relay| relay.normalized_endpoint)
        .collect()
}

fn relays(target: &[String], bootstrap: &[String]) -> Vec<String> {
    let mut relays: Vec<String> = Vec::new();
    for relay in target.iter().chain(bootstrap) {
        if !relays.contains(relay) {
            relays.push(relay.clone());
        }
    }
    relays.truncate(MAX_RELAYS);
    relays
}

#[cfg(test)]
mod tests {
    use std::sync::Mutex;

    use marmot_app::AccountRelayListState;

    use super::*;

    /// Answers each fetch of a profile in turn, and writes down what was asked.
    struct Script {
        fetches: Mutex<Vec<Result<(), CommandError>>>,
        listed: Result<Vec<String>, CommandError>,
        known: bool,
        asked: Mutex<Vec<(&'static str, Vec<String>)>>,
    }

    impl Script {
        fn new(
            fetches: &[Result<(), CommandError>],
            listed: Result<Vec<String>, CommandError>,
            known: bool,
        ) -> Self {
            Self {
                fetches: Mutex::new(fetches.iter().rev().cloned().collect()),
                listed,
                known,
                asked: Mutex::default(),
            }
        }

        async fn run(&self, cached: &str, bootstrap: &str) -> Result<(), CommandError> {
            refresh(self, &names(cached), &names(bootstrap)).await
        }

        fn asked(&self) -> Vec<(&'static str, Vec<String>)> {
            self.asked.lock().expect("lock").clone()
        }

        fn note(&self, what: &'static str, relays: &[String]) {
            let mut asked = self.asked.lock().expect("lock");
            asked.push((what, relays.to_vec()));
        }
    }

    impl Network for Script {
        async fn fetch_profile(&self, relays: &[String]) -> Result<(), CommandError> {
            self.note("profile", relays);
            let answer = self.fetches.lock().expect("lock").pop();
            answer.expect("a fetch the test expects")
        }

        async fn fetch_relays(&self, relays: &[String]) -> Result<Vec<String>, CommandError> {
            self.note("list", relays);
            self.listed.clone()
        }

        async fn is_known(&self) -> bool {
            self.known
        }
    }

    fn names(text: &str) -> Vec<String> {
        text.split_whitespace().map(str::to_owned).collect()
    }

    fn error(details: &str) -> CommandError {
        CommandError::InvalidIdentity {
            details: details.to_owned(),
        }
    }

    #[tokio::test]
    async fn a_profile_that_is_found_is_the_end() {
        let script = Script::new(&[Ok(())], Ok(names("new")), true);
        assert_eq!(script.run("old", "ours").await, Ok(()));
        assert_eq!(script.asked(), [("profile", names("old ours"))]);
    }

    #[tokio::test]
    async fn a_failed_first_fetch_asks_for_the_list_though_a_profile_is_known() {
        let script = Script::new(&[Err(error("first")), Ok(())], Ok(names("new")), true);
        assert_eq!(script.run("old", "ours").await, Ok(()));
        assert_eq!(
            script.asked(),
            [
                ("profile", names("old ours")),
                ("list", names("ours")),
                ("profile", names("new ours")),
            ]
        );
    }

    #[tokio::test]
    async fn what_failed_last_is_answered() {
        // The list names nothing new.
        let script = Script::new(&[Err(error("first"))], Ok(names("old")), true);
        assert_eq!(script.run("old", "ours").await, Err(error("first")));
        let script = Script::new(&[Ok(())], Ok(names("old")), false);
        assert_eq!(script.run("old", "ours").await, Ok(()));
        // There is nobody to ask for a list.
        let script = Script::new(&[Err(error("first"))], Ok(vec![]), true);
        assert_eq!(script.run("old", "").await, Err(error("first")));
        // The list cannot be fetched.
        let script = Script::new(&[Ok(())], Err(error("list")), false);
        assert_eq!(script.run("old", "ours").await, Err(error("list")));
        // The relays it names cannot be asked.
        let script = Script::new(&[Ok(()), Err(error("second"))], Ok(names("new")), false);
        assert_eq!(script.run("old", "ours").await, Err(error("second")));
    }

    #[tokio::test]
    async fn without_a_relay_nobody_is_asked() {
        let script = Script::new(&[], Ok(vec![]), false);
        assert_eq!(script.run("", "").await, Err(CommandError::NoUsableRelay));
        assert!(script.asked().is_empty());
    }

    #[test]
    fn the_first_of_an_accounts_lists_that_names_a_relay_is_used() {
        let lists = |bootstrap: &str, default: &str, nip65: &str| {
            let list = |kind, relays| AccountRelayListState {
                kind,
                relays: names(relays),
                created_at: 0,
                read_relays: vec![],
                write_relays: vec![],
            };
            account_bootstrap(AccountRelayListStatus {
                complete: false,
                missing: vec![],
                default_relays: names(default),
                bootstrap_relays: names(bootstrap),
                nip65: list(10002, nip65),
                inbox: list(10050, "inbox"),
            })
        };
        assert_eq!(lists("a b", "c", "d"), Some(names("a b")));
        assert_eq!(lists("", "c", "d"), Some(names("c")));
        assert_eq!(lists("", "", "d"), Some(names("d")));
        assert_eq!(lists("", "", ""), None);
    }

    #[test]
    fn a_persons_relays_come_first_and_at_most_16_are_asked() {
        let names = |range: std::ops::Range<u32>| -> Vec<String> {
            range.map(|n| format!("wss://relay{n}.example")).collect()
        };
        let mut expected = names(2..4);
        expected.extend(names(0..2));
        assert_eq!(relays(&names(2..4), &names(0..3)), expected);
        assert_eq!(relays(&names(0..10), &names(10..30)).len(), 16);
    }
}
