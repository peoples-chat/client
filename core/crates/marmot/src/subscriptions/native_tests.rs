// SPDX-License-Identifier: AGPL-3.0-only
//! The registry over MDK's own subscriptions, with a real runtime and no relay.

use std::sync::Arc;

use marmot_account::AccountHome;
use marmot_app::{ChatListWindowHandle, ChatListWindowSnapshot, RuntimeChatListWindowSubscription};

use super::{
    testing::{Messages, front, next},
    *,
};
use crate::{
    error::CommandError,
    runtime::{
        AppRuntime, MarmotHost, RuntimeOwner,
        testing::{self, MemorySecretStore},
    },
};

async fn start(app_data: &std::path::Path) -> AppRuntime {
    start_with(app_data, MemorySecretStore::default()).await
}

async fn start_with(app_data: &std::path::Path, secrets: MemorySecretStore) -> AppRuntime {
    let owner = RuntimeOwner::new(MarmotHost::new(
        Some(app_data.to_owned()),
        testing::config(Vec::new(), secrets),
    ));
    owner.start().await.expect("start");
    owner
}

/// As an area's command opens its subscription.
async fn open_attention(
    owner: &AppRuntime,
    registry: &SubscriptionRegistry,
) -> Result<(OpenedSubscription<usize>, Messages<usize>), OpenError> {
    let ticket = registry.ticket(registry.app_scope())?;
    let source = owner.lease()?.runtime.subscribe_account_attention().await?;
    let (sink, messages) = front();
    let opened = registry.open(
        ticket,
        Opening {
            snapshot: source.snapshot.clone(),
            source,
            commands: (),
            convert: |snapshot: marmot_app::AccountAttentionSnapshot| snapshot.accounts.len(),
            sink,
        },
    )?;
    Ok((opened, messages))
}

#[tokio::test(flavor = "multi_thread")]
async fn account_attention_ends_with_the_runtime_and_opens_again_with_the_next() {
    let app_data = tempfile::tempdir().expect("temporary directory");
    let owner = start(app_data.path()).await;
    let registry = SubscriptionRegistry::new(owner.subscribe());
    let (opened, mut messages) = open_attention(&owner, &registry).await.expect("open");
    assert_eq!(opened.snapshot, 0);

    owner.suspend().await;
    assert!(matches!(
        next(&mut messages).await,
        SubscriptionMessage::Ended { .. }
    ));
    assert_eq!(registry.count(), 0);
    let refused = open_attention(&owner, &registry).await;
    assert!(matches!(refused, Err(OpenError::Runtime(_))));

    owner.resume().await.expect("resume");
    let (again, _messages) = open_attention(&owner, &registry).await.expect("open again");
    assert_ne!(again.sub_id, opened.sub_id);
    owner.shut_down().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_chat_list_window_takes_commands_until_its_scope_closes() {
    let app_data = tempfile::tempdir().expect("temporary directory");
    let secrets = MemorySecretStore::default();
    let owner = start_with(app_data.path(), secrets.clone()).await;
    let registry = SubscriptionRegistry::new(owner.subscribe());
    let lease = owner.lease().expect("lease");
    AccountHome::open_with_secret_store(app_data.path().join("Marmot"), Arc::new(secrets))
        .create_account("alice")
        .expect("create an account");

    let scope = registry.open_scope();
    let ticket = registry.ticket(scope).expect("ticket");
    let source: RuntimeChatListWindowSubscription = lease
        .runtime
        .open_chat_list_window("alice", marmot_app::ChatListView::Chats, None)
        .await
        .expect("open the window");
    let commands = source.window_handle();
    let (sink, _messages) = front();
    let opened = registry
        .open(
            ticket,
            Opening {
                snapshot: source.snapshot.clone(),
                source,
                commands: commands.clone(),
                convert: |snapshot: ChatListWindowSnapshot| snapshot.sequence,
                sink,
            },
        )
        .expect("open");
    let handle = registry
        .handle::<ChatListWindowHandle, ChatListWindowSnapshot>(opened.sub_id.into())
        .expect("handle");
    let answer = handle
        .until_closed(handle.commands().return_to_top(opened.snapshot))
        .await
        .expect("still open")
        .expect("the command's answer");
    assert!(matches!(
        handle.publish(answer),
        Published::Sent | Published::Stale
    ));

    registry.close_scope(scope).await;
    // MDK closed the window, so even a handle kept elsewhere is refused.
    let after = commands.return_to_top(0).await.map(|_| ());
    assert!(matches!(
        after.map_err(CommandError::from),
        Err(CommandError::ChatWindowClosed)
    ));
    drop(lease);
    owner.shut_down().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn streams_without_a_window_end_with_the_runtime() {
    let app_data = tempfile::tempdir().expect("temporary directory");
    let owner = start(app_data.path()).await;
    let registry = SubscriptionRegistry::new(owner.subscribe());
    let runtime = owner.lease().expect("lease").runtime.clone();
    assert_eq!(
        <marmot_app::RuntimeGroupStateSubscription as SubscriptionSource>::IN_FLIGHT,
        64
    );
    let mut notifications = runtime.subscribe_notifications().expect("subscribe");
    let mut events = runtime.subscribe_events();
    owner.shut_down().await;
    drop(registry);
    assert!(matches!(
        SubscriptionSource::recv(&mut notifications).await,
        Received::Ended(None)
    ));
    // What is still buffered comes first.
    loop {
        match SubscriptionSource::recv(&mut events).await {
            Received::Item(_) => {}
            Received::Ended(None) => break,
            _ => panic!("a stream of events cannot fail"),
        }
    }
}
