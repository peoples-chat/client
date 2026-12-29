// SPDX-License-Identifier: AGPL-3.0-only
//! What lives exactly as long as one account is the active one. See docs/subscriptions.md.

mod account;
mod session;

use tauri::{AppHandle, Manager, Runtime};

pub use account::{AccountScope, AccountScopeInfo, CancellationId, ScopeAccount};
pub use session::{SessionState, SwitchRequest};

use crate::{runtime::AppRuntime, subscriptions::SubscriptionRegistry};

/// Puts the registry and the session in the app's hands. The runtime has to be there.
pub(crate) fn launch(app: &AppHandle) {
    let registry = SubscriptionRegistry::new(app.state::<AppRuntime>().subscribe());
    app.manage(SessionState::new(registry.clone()));
    app.manage(registry);
}

/// A page is loading, so the one that held the subscriptions is gone. The system can do that to a web view at any time.
pub(crate) fn page_replaced<R: Runtime>(app: &AppHandle<R>) {
    if let Some(session) = app.try_state::<SessionState>() {
        session.abandon();
    }
    if let Some(registry) = app.try_state::<SubscriptionRegistry>() {
        registry.abandon_all();
    }
}

#[cfg(test)]
#[path = "scope_tests.rs"]
mod tests;
