// SPDX-License-Identifier: AGPL-3.0-only
//! The active account's scope, and what all subscriptions have in common. Each area opens its own. See
//! docs/subscriptions.md.

use marmot_app::account_id_hex_from_ref;

use crate::{Core, chats, error::CommandError, radio, scope::ScopeAccount};
pub use crate::{ipc::U64Text, scope::AccountScopeInfo, subscriptions::OpenError};

crate::api! { $ subscriptions as subscriptions_api;
    /// Makes an account on this device the active one, after everything the previous one had open is closed. The account
    /// that is active already keeps its scope.
    async fn activate_account_scope(core, account_ref: String) -> Result<AccountScopeInfo, OpenError>;

    /// Leaves no account active, and closes everything the active one had open.
    async fn deactivate_account_scope(core) -> Result<(), OpenError>;

    /// Closes a subscription. Nothing comes over its channel afterwards. One that is closed already is no error.
    async fn close_subscription(core, sub_id: U64Text) -> Result<(), OpenError>;

    /// Says that one `update` was handled, so that the next can come.
    fn ack_subscription(core, sub_id: U64Text);
}

pub async fn activate_account_scope(
    core: &Core,
    account_ref: String,
) -> Result<AccountScopeInfo, OpenError> {
    let (runtime, session, ports) = (core.runtime(), core.session(), core.radio_ports());
    // Before anything is awaited, so that switches are ordered as they were asked for.
    let request = session.request();
    let lease = runtime.lease_for_user().await?;
    let accounts = lease.runtime.accounts().clone();
    let managed = tokio::task::spawn_blocking(move || accounts.managed_accounts())
        .await
        .map_err(|_| CommandError::Runtime {
            details: "reading the accounts stopped".to_owned(),
        })??;
    drop(lease);
    // One that is signed out can only be signed in again, and one that was unlinked not even that.
    let unlinked: Vec<String> = managed
        .iter()
        .filter(|account| account.unlinked)
        .map(|account| account.account_id_hex.clone())
        .collect();
    let signed_in = managed
        .into_iter()
        .filter(|account| !account.signed_out || account.unlinked);
    let account = find_account(
        signed_in.map(|account| ScopeAccount {
            account_ref: account.label,
            account_id_hex: account.account_id_hex,
        }),
        &account_ref,
    )?;
    if unlinked.contains(&account.account_id_hex) {
        return Err(CommandError::AccountUnlinked { account_ref }.into());
    }
    let scope = session.activate(request, account).await?;
    // Its muted chats are archived while the device asks for it, whatever is on screen.
    chats::list::muted::start(core, &scope);
    // Its first real chat is looked for until one is recorded: the chat list offers the backup after it.
    chats::list::real_chat::start(core, &scope);
    // A radio paired on this computer is opened again as its account becomes active, without waiting (docs/radio.md).
    if ports.0.is_some() {
        let runtime = runtime.clone();
        let ports = ports.clone();
        let opening = std::sync::Arc::downgrade(&scope);
        scope.own(tokio::spawn(async move {
            let (Some(scope), Ok(lease)) = (opening.upgrade(), runtime.lease()) else {
                return;
            };
            radio::scope::open_if_paired(&scope, &lease, &ports).await;
        }));
    }
    Ok(AccountScopeInfo::from(scope.as_ref()))
}

pub async fn deactivate_account_scope(core: &Core) -> Result<(), OpenError> {
    core.session().deactivate().await;
    Ok(())
}

pub async fn close_subscription(core: &Core, sub_id: U64Text) -> Result<(), OpenError> {
    core.registry().close(sub_id.into()).await;
    Ok(())
}

pub fn ack_subscription(core: &Core, sub_id: U64Text) {
    core.registry().acknowledge(sub_id.into());
}

/// The account with that label, hex id or `npub`.
fn find_account(
    mut accounts: impl Iterator<Item = ScopeAccount>,
    account_ref: &str,
) -> Result<ScopeAccount, CommandError> {
    let id = account_id_hex_from_ref(account_ref).ok();
    accounts
        .find(|account| {
            account.account_ref == account_ref || Some(&account.account_id_hex) == id.as_ref()
        })
        .ok_or_else(|| CommandError::UnknownAccount {
            account_ref: account_ref.to_owned(),
        })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_account_is_found_by_label_hex_and_npub() {
        let account = |name: &str| ScopeAccount {
            account_ref: name.to_owned(),
            account_id_hex: nostr::prelude::Keys::generate().public_key().to_hex(),
        };
        let alice = account("alice");
        let accounts = [account("bob"), alice.clone()];
        let npub = marmot_app::npub_for_account_id(&alice.account_id_hex).expect("npub");
        for text in ["alice", &alice.account_id_hex, &npub] {
            assert_eq!(
                find_account(accounts.iter().cloned(), text),
                Ok(alice.clone())
            );
        }
        assert_eq!(
            find_account(accounts.into_iter(), "carol"),
            Err(CommandError::UnknownAccount {
                account_ref: "carol".to_owned()
            })
        );
    }

    #[test]
    fn a_scope_is_in_camel_case_and_not_in_debug_output() {
        let info = AccountScopeInfo {
            scope_id: U64Text(7),
            account_id_hex: "PRIVATE".to_owned(),
        };
        assert_eq!(
            serde_json::to_value(&info).expect("serialise"),
            serde_json::json!({ "scopeId": "7", "accountIdHex": "PRIVATE" })
        );
        assert_eq!(format!("{info:?}"), "AccountScopeInfo { .. }");
    }
}
