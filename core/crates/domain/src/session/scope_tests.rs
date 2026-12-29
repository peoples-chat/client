// SPDX-License-Identifier: AGPL-3.0-only
// The first three are translated from whitenoise-mac/whitenoise-macTests/AccountScopeTests.swift

use std::sync::{
    Arc,
    atomic::{AtomicUsize, Ordering},
};

use super::*;
use crate::subscriptions::{
    OpenError, SubscriptionRegistry,
    testing::{open, running, settle},
};

fn account(name: &str) -> ScopeAccount {
    ScopeAccount {
        account_ref: name.to_owned(),
        account_id_hex: format!("id of {name}"),
    }
}

fn session() -> (SessionState, SubscriptionRegistry) {
    // It runs for as long as the test does.
    let runtime = Box::leak(Box::new(running()));
    let registry = SubscriptionRegistry::new(runtime.subscribe());
    (SessionState::new(registry.clone()), registry)
}

async fn activate(session: &SessionState, name: &str) -> Result<Arc<AccountScope>, OpenError> {
    session.activate(session.request(), account(name)).await
}

fn count(scope: &AccountScope) -> Arc<AtomicUsize> {
    let count = Arc::new(AtomicUsize::new(0));
    scope.add_cancellation({
        let count = count.clone();
        move || {
            count.fetch_add(1, Ordering::SeqCst);
        }
    });
    count
}

#[tokio::test]
async fn replacing_the_account_scope_cancels_the_old_account() {
    let (session, _) = session();
    let first = activate(&session, "alice").await.expect("activate");
    let cancelled = count(&first);
    let second = activate(&session, "bob").await.expect("activate");
    assert_eq!(cancelled.load(Ordering::SeqCst), 1);
    assert_eq!(second.account(), &account("bob"));
    assert_eq!(session.active_scope().expect("active").id(), second.id());
}

#[tokio::test]
async fn activating_the_same_account_preserves_its_scope() {
    let (session, registry) = session();
    let first = activate(&session, "alice").await.expect("activate");
    let (_, script, _messages) = open(&registry, first.id());
    let again = activate(&session, "alice").await.expect("activate");
    assert!(Arc::ptr_eq(&first, &again));
    assert!(!script.native_is_closed());
}

#[tokio::test]
async fn deactivation_cancels_and_destroys_the_scope() {
    let (session, _) = session();
    let scope = activate(&session, "alice").await.expect("activate");
    let cancelled = count(&scope);
    session.deactivate().await;
    assert_eq!(cancelled.load(Ordering::SeqCst), 1);
    assert!(session.active_scope().is_none());
    assert_eq!(
        session.scope(scope.id()).err(),
        Some(OpenError::SCOPE_CLOSED)
    );
    session.deactivate().await;
}

#[tokio::test]
async fn leaving_an_account_ends_its_scope_only_and_a_switch_since_then_stands() {
    let (session, _) = session();
    let alice = account("alice").account_id_hex;
    activate(&session, "bob").await.expect("activate");
    assert!(session.leave(&alice).await.is_none());
    assert!(session.active_scope().is_some());

    let scope = activate(&session, "alice").await.expect("activate");
    let cancelled = count(&scope);
    let left = session.leave(&alice).await.expect("left");
    assert_eq!(cancelled.load(Ordering::SeqCst), 1);
    assert!(session.active_scope().is_none());
    session
        .activate(left, account("alice"))
        .await
        .expect("back");

    let left = session.leave(&alice).await.expect("left");
    let bob = activate(&session, "bob").await.expect("switch");
    let refused = session.activate(left, account("alice")).await;
    assert_eq!(refused.err(), Some(OpenError::SCOPE_CLOSED));
    assert_eq!(session.active_scope().expect("active").id(), bob.id());
}

#[tokio::test]
async fn the_old_accounts_subscriptions_are_closed_before_the_new_account_is_active() {
    let (session, registry) = session();
    let first = activate(&session, "alice").await.expect("activate");
    let (_, script, mut messages) = open(&registry, first.id());
    let second = activate(&session, "bob").await.expect("activate");
    // No time for anything else to run in between.
    assert!(script.native_is_closed());
    assert!(messages.recv().await.is_none());
    assert_eq!(
        registry.ticket(first.id()).err(),
        Some(OpenError::SCOPE_CLOSED)
    );
    assert_eq!(
        session.scope(first.id()).err(),
        Some(OpenError::SCOPE_CLOSED)
    );
    assert!(session.scope(second.id()).is_ok());
}

#[tokio::test]
async fn coming_back_to_an_account_gives_it_a_new_scope() {
    let (session, _) = session();
    let first = activate(&session, "alice").await.expect("activate").id();
    activate(&session, "bob").await.expect("activate");
    let again = activate(&session, "alice").await.expect("activate").id();
    assert_ne!(first, again);
}

#[tokio::test]
async fn only_the_latest_switch_takes_effect() {
    let (session, _) = session();
    let early = session.request();
    let late = session.request();
    let bob = session.activate(late, account("bob")).await.expect("bob");
    let refused = session.activate(early, account("alice")).await;
    assert_eq!(refused.err(), Some(OpenError::SCOPE_CLOSED));
    assert_eq!(session.active_scope().expect("active").id(), bob.id());
}

#[tokio::test]
async fn a_switch_superseded_while_the_old_scope_ends_installs_nothing() {
    let (session, registry) = session();
    let scope = activate(&session, "alice").await.expect("activate");
    let (_, _script, _messages) = open(&registry, scope.id());
    // Both begin before the old scope has ended.
    let (bob, ()) = tokio::join!(activate(&session, "bob"), session.deactivate());
    assert_eq!(bob.err(), Some(OpenError::SCOPE_CLOSED));
    assert!(session.active_scope().is_none());
}

#[tokio::test]
async fn owned_tasks_are_aborted_and_released_ones_are_not_called() {
    let (session, _) = session();
    let scope = activate(&session, "alice").await.expect("activate");
    let task = tokio::spawn(std::future::pending::<()>());
    let watcher = task.abort_handle();
    scope.own(task);
    let called = Arc::new(AtomicUsize::new(0));
    let released = scope.add_cancellation({
        let called = called.clone();
        move || {
            called.fetch_add(1, Ordering::SeqCst);
        }
    });
    scope.release_cancellation(released);
    scope.cancel_all().await;
    settle().await;
    assert!(watcher.is_finished());
    assert_eq!(called.load(Ordering::SeqCst), 0);
}

#[tokio::test]
async fn what_is_registered_after_the_end_is_cancelled_at_once() {
    let (session, _) = session();
    let scope = activate(&session, "alice").await.expect("activate");
    let before = count(&scope);
    scope.cancel_all().await;
    scope.cancel_all().await;
    assert_eq!(before.load(Ordering::SeqCst), 1);
    assert_eq!(count(&scope).load(Ordering::SeqCst), 1);
}

#[tokio::test]
async fn dropping_a_scope_aborts_its_subscriptions() {
    let (_, registry) = session();
    let scope = AccountScope::new(account("alice"), registry.clone(), Around::default());
    let (_, script, mut messages) = open(&registry, scope.id());
    let cancelled = count(&scope);
    drop(scope);
    assert_eq!(cancelled.load(Ordering::SeqCst), 1);
    assert!(messages.recv().await.is_none());
    settle().await;
    assert!(script.native_is_closed());
    assert_eq!(registry.count(), 0);
}

#[tokio::test]
async fn a_new_page_has_no_active_account() {
    let (session, registry) = session();
    let scope = activate(&session, "alice").await.expect("activate");
    let (_, _script, mut messages) = open(&registry, scope.id());
    let cancelled = count(&scope);
    session.abandon();
    assert_eq!(cancelled.load(Ordering::SeqCst), 1);
    assert!(session.active_scope().is_none());
    assert!(messages.recv().await.is_none());
}

#[test]
fn an_accounts_names_are_not_in_debug_output() {
    let account = account("PRIVATE");
    assert!(!format!("{account:?}").contains("PRIVATE"));
}
