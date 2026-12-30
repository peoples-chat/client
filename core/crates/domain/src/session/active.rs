// SPDX-License-Identifier: AGPL-3.0-only
// Translated from whitenoise-mac/whitenoise-mac/Session/SessionState.swift (activation only)
//! Which account is active. Switching replaces the scope, so it is a lifetime boundary and not a list of things to
//! reset.

use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

use super::{AccountScope, Around, ScopeAccount};
use crate::subscriptions::{OpenError, ScopeId, SubscriptionRegistry};

#[derive(Default)]
struct Active {
    scope: Option<Arc<AccountScope>>,
    /// Only the most recent caller installs a scope: one suspended in the old scope's end may have been superseded.
    ticket: u64,
}

impl Active {
    fn clear(&mut self) -> Option<Arc<AccountScope>> {
        self.ticket += 1;
        self.scope.take()
    }
}

/// See `SessionState::request`.
#[derive(Debug)]
#[must_use]
pub struct SwitchRequest(u64);

/// A handle: its copies are the same session.
#[derive(Clone)]
pub struct SessionState {
    registry: SubscriptionRegistry,
    around: Around,
    active: Arc<Mutex<Active>>,
}

impl SessionState {
    /// A session of its own, in no core: what its scopes reach of a core is theirs alone, and tells nothing.
    pub fn new(registry: SubscriptionRegistry) -> Self {
        Self::in_core(registry, Around::default())
    }

    /// The session of a core, whose scopes reach `around` of it.
    pub fn in_core(registry: SubscriptionRegistry, around: Around) -> Self {
        Self {
            registry,
            around,
            active: Arc::default(),
        }
    }

    /// A place in the order of switches, taken when the front end asks for one. A later one supersedes it.
    pub fn request(&self) -> SwitchRequest {
        let mut active = self.active();
        active.ticket += 1;
        SwitchRequest(active.ticket)
    }

    /// Makes `account` the active one, after everything of the previous one has ended. The active account keeps its
    /// scope. Fails with `scopeClosed` when another switch was asked for since.
    pub async fn activate(
        &self,
        SwitchRequest(ticket): SwitchRequest,
        account: ScopeAccount,
    ) -> Result<Arc<AccountScope>, OpenError> {
        let previous = {
            let mut active = self.active();
            if active.ticket != ticket {
                return Err(OpenError::SCOPE_CLOSED);
            }
            if let Some(scope) = &active.scope
                && scope.account().account_id_hex == account.account_id_hex
            {
                return Ok(scope.clone());
            }
            active.scope.take()
        };
        if let Some(previous) = previous {
            previous.cancel_all().await;
        }
        let mut active = self.active();
        if active.ticket != ticket {
            return Err(OpenError::SCOPE_CLOSED);
        }
        let scope = Arc::new(AccountScope::new(
            account,
            self.registry.clone(),
            self.around.clone(),
        ));
        active.scope = Some(scope.clone());
        Ok(scope)
    }

    /// Leaves no account active.
    pub async fn deactivate(&self) {
        let previous = self.active().clear();
        if let Some(previous) = previous {
            previous.cancel_all().await;
        }
    }

    /// Leaves the account when it is the active one, and gives the place in the order of switches it was left with: what
    /// is activated with it stands back behind a switch the user asked for since.
    pub async fn leave(&self, account_id_hex: &str) -> Option<SwitchRequest> {
        let (previous, request) = {
            let mut active = self.active();
            let scope = active.scope.as_ref()?;
            if scope.account().account_id_hex != account_id_hex {
                return None;
            }
            let previous = active.clear();
            (previous, SwitchRequest(active.ticket))
        };
        if let Some(previous) = previous {
            previous.cancel_all().await;
        }
        Some(request)
    }

    /// Leaves no account active without waiting for the subscriptions to close.
    pub fn abandon(&self) {
        let previous = self.active().clear();
        if let Some(previous) = previous {
            previous.abandon();
        }
    }

    /// The active scope.
    pub fn active_scope(&self) -> Option<Arc<AccountScope>> {
        self.active().scope.clone()
    }

    /// The active scope, when it is still the one the front end means.
    pub fn scope(&self, id: ScopeId) -> Result<Arc<AccountScope>, OpenError> {
        self.active_scope()
            .filter(|scope| scope.id() == id)
            .ok_or(OpenError::SCOPE_CLOSED)
    }

    fn active(&self) -> MutexGuard<'_, Active> {
        self.active.lock().unwrap_or_else(PoisonError::into_inner)
    }
}
