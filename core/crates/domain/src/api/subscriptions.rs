// SPDX-License-Identifier: AGPL-3.0-only
//! The active account's scope, and what all subscriptions have in common. Each area opens its own. See
//! docs/subscriptions.md.

use marmot_app::account_id_hex_from_ref;

use crate::{Core, error::CommandError, scope::ScopeAccount};
pub use crate::{ipc::U64Text, subscriptions::OpenError};

crate::api! { $ subscriptions as subscriptions_api;
    /// Leaves no account active, and closes everything the active one had open.
    async fn deactivate_account_scope(core) -> Result<(), OpenError>;

    /// Closes a subscription. Nothing comes over its channel afterwards. One that is closed already is no error.
    async fn close_subscription(core, sub_id: U64Text) -> Result<(), OpenError>;

    /// Says that one `update` was handled, so that the next can come.
    fn ack_subscription(core, sub_id: U64Text);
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
pub fn find_account(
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
    use crate::scope::AccountScopeInfo;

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
