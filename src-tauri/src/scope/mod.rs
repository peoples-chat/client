// SPDX-License-Identifier: AGPL-3.0-only
//! What lives exactly as long as one account is the active one. See docs/subscriptions.md.

mod account;
mod session;

pub use account::{AccountScope, AccountScopeInfo, CancellationId, ScopeAccount};
pub use session::{SessionState, SwitchRequest};

#[cfg(test)]
#[path = "scope_tests.rs"]
mod tests;
