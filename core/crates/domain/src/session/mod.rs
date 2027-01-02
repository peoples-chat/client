// SPDX-License-Identifier: AGPL-3.0-only
//! What lives exactly as long as one account is the active one. See docs/subscriptions.md.

mod account;
mod active;
pub mod app;
mod around;
pub mod desktop;
pub mod lifecycle;
pub mod links;
pub mod lock;
pub mod root;
pub mod settings;

pub use account::{AccountScope, AccountScopeInfo, CancellationId, ScopeAccount};
pub use active::{SessionState, SwitchRequest};
pub use around::Around;

#[cfg(test)]
#[path = "scope_tests.rs"]
mod tests;
