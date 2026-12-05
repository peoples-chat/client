// SPDX-License-Identifier: AGPL-3.0-only

use std::sync::atomic::Ordering;

use tauri::ipc::{Channel, InvokeResponseBody};

use super::*;
use crate::{
    ipc::U64Text,
    subscriptions::{
        SubscriptionChannel,
        testing::{Item, Script, Scripted, Step, front, item, next, open, running, script, settle},
    },
};

fn update(id: SubscriptionId, text: &str) -> SubscriptionMessage<String> {
    SubscriptionMessage::Update {
        sub_id: id.wire(),
        data: text.to_owned(),
    }
}

fn ended(id: SubscriptionId) -> SubscriptionMessage<String> {
    SubscriptionMessage::Ended { sub_id: id.wire() }
}

fn failed(id: SubscriptionId, error: CommandError) -> SubscriptionMessage<String> {
    SubscriptionMessage::Failed {
        sub_id: id.wire(),
        error,
    }
}

macro_rules! assert_message {
    ($messages:expr, $expected:expr) => {
        assert!(next($messages).await == $expected)
    };
}

fn set(runtime: &watch::Sender<RuntimeState>, phase: RuntimePhase, generation: u32) {
    runtime.send_replace(RuntimeState {
        phase,
        generation,
        error: None,
    });
}

#[tokio::test]
async fn updates_come_in_order_and_gaps_are_legal() {
    let runtime = running();
    let registry = SubscriptionRegistry::new(runtime.subscribe());
    let (id, script, mut messages) = open(&registry, registry.app_scope());
    for sequence in [1, 2, 7] {
        script.send(sequence);
        assert_message!(&mut messages, update(id, &format!("item {sequence}")));
        registry.acknowledge(id);
    }
}

#[tokio::test]
async fn equal_and_older_replacements_are_not_sent() {
    let runtime = running();
    let registry = SubscriptionRegistry::new(runtime.subscribe());
    let (id, script, mut messages) = open(&registry, registry.app_scope());
    // 0 is the snapshot's own.
    for sequence in [0, 5, 5, 4, 6] {
        script.send(sequence);
    }
    assert_message!(&mut messages, update(id, "item 5"));
    assert_message!(&mut messages, update(id, "item 6"));
    settle().await;
    assert!(messages.try_recv().is_err());
}

#[tokio::test]
async fn another_generation_ends_the_subscription_so_that_a_new_one_is_opened() {
    let runtime = running();
    let registry = SubscriptionRegistry::new(runtime.subscribe());
    let (id, script, mut messages) = open(&registry, registry.app_scope());
    script.step(Step::Item(Item {
        generation: "b",
        ..item(9)
    }));
    assert_message!(&mut messages, ended(id));
    assert!(script.native_is_closed());
    assert_eq!(registry.count(), 0);
}

#[tokio::test]
async fn no_more_than_the_limit_is_on_its_way_and_acknowledging_lets_the_next_come() {
    let runtime = running();
    let registry = SubscriptionRegistry::new(runtime.subscribe());
    let (id, script, mut messages) = open(&registry, registry.app_scope());
    for sequence in 1..=4 {
        script.send(sequence);
    }
    settle().await;
    assert_eq!(script.received.load(Ordering::SeqCst), 2);
    assert_message!(&mut messages, update(id, "item 1"));
    assert_message!(&mut messages, update(id, "item 2"));
    assert!(messages.try_recv().is_err());

    registry.acknowledge(id);
    assert_message!(&mut messages, update(id, "item 3"));
    settle().await;
    assert!(messages.try_recv().is_err());
    registry.acknowledge(id);
    assert_message!(&mut messages, update(id, "item 4"));
}

#[tokio::test]
async fn acknowledging_too_often_does_not_raise_the_limit() {
    let runtime = running();
    let registry = SubscriptionRegistry::new(runtime.subscribe());
    let (id, script, _messages) = open(&registry, registry.app_scope());
    for _ in 0..5 {
        registry.acknowledge(id);
    }
    for sequence in 1..=4 {
        script.send(sequence);
    }
    settle().await;
    assert_eq!(script.received.load(Ordering::SeqCst), 2);
    registry.acknowledge(SubscriptionId(999));
}

#[tokio::test]
async fn a_failed_read_is_told_and_the_subscription_goes_on() {
    let runtime = running();
    let registry = SubscriptionRegistry::new(runtime.subscribe());
    let (id, script, mut messages) = open(&registry, registry.app_scope());
    script.step(Step::Failed(CommandError::RuntimeBusy));
    script.send(1);
    assert_message!(&mut messages, failed(id, CommandError::RuntimeBusy));
    assert_message!(&mut messages, update(id, "item 1"));
}

#[tokio::test]
async fn the_native_end_is_told_once_and_forgets_the_subscription() {
    let runtime = running();
    let registry = SubscriptionRegistry::new(runtime.subscribe());
    let (first, script_one, mut one) = open(&registry, registry.app_scope());
    let (second, script_two, mut two) = open(&registry, registry.app_scope());
    assert_ne!(first, second);
    script_one.step(Step::Ended(None));
    script_two.step(Step::Ended(Some(CommandError::TransportClosed)));
    assert_message!(&mut one, ended(first));
    assert_message!(&mut two, failed(second, CommandError::TransportClosed));
    assert_message!(&mut two, ended(second));
    assert!(one.recv().await.is_none(), "the channel is let go");
    assert!(script_one.native_is_closed() && script_two.native_is_closed());
    assert_eq!(registry.count(), 0);
}

#[tokio::test]
async fn closing_is_silent_closes_the_native_subscription_and_can_be_repeated() {
    let runtime = running();
    let registry = SubscriptionRegistry::new(runtime.subscribe());
    let (id, script, mut messages) = open(&registry, registry.app_scope());
    registry.close(id).await;
    assert!(script.native_is_closed());
    script.send(1);
    assert!(messages.recv().await.is_none());
    registry.close(id).await;
    registry.close(SubscriptionId(999)).await;
}

#[tokio::test]
async fn closing_one_leaves_the_others() {
    let runtime = running();
    let registry = SubscriptionRegistry::new(runtime.subscribe());
    let (first, _script, _messages) = open(&registry, registry.app_scope());
    let (second, script, mut messages) = open(&registry, registry.app_scope());
    registry.close(first).await;
    script.send(1);
    assert_message!(&mut messages, update(second, "item 1"));
}

#[tokio::test]
async fn closing_a_scope_closes_what_is_in_it_and_nothing_else() {
    let runtime = running();
    let registry = SubscriptionRegistry::new(runtime.subscribe());
    let scope = registry.open_scope();
    let (_, script_one, mut one) = open(&registry, scope);
    let (_, script_two, mut two) = open(&registry, scope);
    let (other, other_script, mut other_messages) = open(&registry, registry.app_scope());

    registry.close_scope(scope).await;
    assert!(script_one.native_is_closed() && script_two.native_is_closed());
    assert!(one.recv().await.is_none() && two.recv().await.is_none());
    other_script.send(1);
    assert_message!(&mut other_messages, update(other, "item 1"));
}

fn opening(
    source: Scripted,
) -> Opening<Scripted, (), impl FnMut(Item) -> String + Send, impl MessageSink<String>> {
    let (sink, messages) = front();
    // Kept open for the test's length.
    std::mem::forget(messages);
    Opening {
        source,
        snapshot: item(0),
        commands: (),
        convert: |item: Item| item.text,
        sink,
    }
}

fn refused<T>(result: Result<T, OpenError>) -> OpenError {
    match result {
        Ok(_) => panic!("it was opened"),
        Err(error) => error,
    }
}

#[tokio::test]
async fn nothing_opens_in_a_scope_that_closed() {
    let runtime = running();
    let registry = SubscriptionRegistry::new(runtime.subscribe());
    let scope = registry.open_scope();
    let ticket = registry.ticket(scope).expect("ticket");
    registry.close_scope(scope).await;
    assert_eq!(refused(registry.ticket(scope)), OpenError::SCOPE_CLOSED);

    // The native subscription came after the scope was closed.
    let (source, script) = script();
    assert_eq!(
        refused(registry.open(ticket, opening(source))),
        OpenError::SCOPE_CLOSED
    );
    assert!(script.native_is_closed());
}

#[tokio::test]
async fn nothing_opens_unless_the_same_runtime_runs_throughout() {
    let runtime = running();
    let registry = SubscriptionRegistry::new(runtime.subscribe());
    let ticket = registry.ticket(registry.app_scope()).expect("ticket");
    set(&runtime, RuntimePhase::Running, 2);
    let (source, script) = script();
    assert_eq!(
        refused(registry.open(ticket, opening(source))),
        unavailable()
    );
    assert!(script.native_is_closed());

    for phase in [
        RuntimePhase::Starting,
        RuntimePhase::Suspending,
        RuntimePhase::Suspended,
        RuntimePhase::Failed,
        RuntimePhase::Closed,
    ] {
        set(&runtime, phase, 2);
        let refusal = refused(registry.ticket(registry.app_scope()));
        assert_eq!(refusal, unavailable(), "{phase:?}");
    }
}

#[tokio::test]
async fn suspending_the_runtime_ends_subscriptions_even_when_the_front_end_is_slow() {
    let runtime = running();
    let registry = SubscriptionRegistry::new(runtime.subscribe());
    let scope = registry.open_scope();
    let (id, script, mut messages) = open(&registry, scope);
    script.send(1);
    script.send(2);
    settle().await;
    assert_message!(&mut messages, update(id, "item 1"));
    assert_message!(&mut messages, update(id, "item 2"));
    // Nothing was acknowledged, so it waits for the front end now.
    set(&runtime, RuntimePhase::Suspending, 1);
    assert_message!(&mut messages, ended(id));
    assert!(script.native_is_closed());

    // The scope outlives a suspension.
    set(&runtime, RuntimePhase::Running, 2);
    let (again, script, mut messages) = open(&registry, scope);
    script.send(1);
    assert_message!(&mut messages, update(again, "item 1"));
}

#[tokio::test]
async fn a_front_end_that_is_gone_ends_the_subscription() {
    let runtime = running();
    let registry = SubscriptionRegistry::new(runtime.subscribe());
    let (_, script, messages) = open(&registry, registry.app_scope());
    drop(messages);
    script.send(1);
    settle().await;
    assert!(script.native_is_closed());
    assert_eq!(registry.count(), 0);
}

#[tokio::test]
async fn a_new_page_leaves_nothing_of_the_old_one_open() {
    let runtime = running();
    let registry = SubscriptionRegistry::new(runtime.subscribe());
    let scope = registry.open_scope();
    let app = registry.app_scope();
    let (_, script_one, mut one) = open(&registry, scope);
    let (_, script_two, mut two) = open(&registry, app);
    let late = registry.ticket(app).expect("ticket");

    registry.abandon_all();
    settle().await;
    assert!(script_one.native_is_closed() && script_two.native_is_closed());
    assert!(one.recv().await.is_none() && two.recv().await.is_none());
    let (source, _script) = script();
    assert_eq!(
        refused(registry.open(late, opening(source))),
        OpenError::SCOPE_CLOSED
    );
    let _ = registry.ticket(registry.app_scope()).expect("a new page's");
}

#[tokio::test]
async fn a_panic_while_converting_ends_the_subscription() {
    let runtime = running();
    let registry = SubscriptionRegistry::new(runtime.subscribe());
    let (source, script) = script();
    let (sink, mut messages) = front();
    let opened = registry
        .open(
            registry.ticket(registry.app_scope()).expect("ticket"),
            Opening {
                source,
                snapshot: item(0),
                commands: (),
                convert: |item: Item| {
                    assert!(item.sequence.0 == 0, "only the snapshot converts");
                    item.text
                },
                sink,
            },
        )
        .expect("open");
    script.send(1);
    assert_message!(&mut messages, ended(opened.sub_id.into()));
    assert_eq!(registry.count(), 0);
}

fn window(
    registry: &SubscriptionRegistry,
    id: SubscriptionId,
) -> Option<SubscriptionHandle<&'static str, Item>> {
    registry.handle(id)
}

#[tokio::test]
async fn a_commands_answer_is_sent_in_the_streams_order_and_not_twice() {
    let runtime = running();
    let registry = SubscriptionRegistry::new(runtime.subscribe());
    let (id, script, mut messages) = open(&registry, registry.app_scope());
    let handle = window(&registry, id).expect("handle");
    assert_eq!(*handle.commands(), "commands");

    assert_eq!(handle.publish(item(3)), Published::Sent);
    // The stream has the same replacement, and an older one.
    script.send(3);
    script.send(2);
    script.send(4);
    assert_message!(&mut messages, update(id, "item 3"));
    assert_message!(&mut messages, update(id, "item 4"));
    assert_eq!(handle.publish(item(4)), Published::Stale);
    let foreign = Item {
        generation: "b",
        ..item(9)
    };
    assert_eq!(handle.publish(foreign), Published::OtherGeneration);
    settle().await;
    assert!(messages.try_recv().is_err());
}

#[tokio::test]
async fn closing_ends_a_command_under_way_and_drops_its_answer() {
    let runtime = running();
    let registry = SubscriptionRegistry::new(runtime.subscribe());
    let (id, _script, _messages) = open(&registry, registry.app_scope());
    let handle = window(&registry, id).expect("handle");
    assert_eq!(handle.until_closed(async { 7 }).await, Some(7));

    let waiting = tokio::spawn({
        let handle = handle.clone();
        async move { handle.until_closed(std::future::pending::<()>()).await }
    });
    settle().await;
    registry.close(id).await;
    assert_eq!(waiting.await.expect("join"), None);
    assert_eq!(handle.until_closed(async { 7 }).await, None);
    assert_eq!(handle.publish(item(1)), Published::Closed);
    assert!(window(&registry, id).is_none());
}

#[tokio::test]
async fn a_handle_of_another_kind_of_window_is_refused() {
    let runtime = running();
    let registry = SubscriptionRegistry::new(runtime.subscribe());
    let (id, _script, _messages) = open(&registry, registry.app_scope());
    assert!(registry.handle::<u32, Item>(id).is_none());
    assert!(registry.handle::<&'static str, u32>(id).is_none());
}

/// What the web view gets, as JSON text.
#[tokio::test]
async fn a_tauri_channel_carries_the_messages() {
    let runtime = running();
    let registry = SubscriptionRegistry::new(runtime.subscribe());
    let (sent, mut received) = tokio::sync::mpsc::unbounded_channel();
    let channel = Channel::<SubscriptionMessage<Item>>::new(move |body| {
        let InvokeResponseBody::Json(json) = body else {
            panic!("not JSON")
        };
        let _ = sent.send(json);
        Ok(())
    });
    let (source, script): (Scripted, Script) = script();
    let opened = registry
        .open(
            registry.ticket(registry.app_scope()).expect("ticket"),
            Opening {
                source,
                snapshot: item(0),
                commands: (),
                convert: |item: Item| item,
                sink: SubscriptionChannel(channel),
            },
        )
        .expect("open");
    let U64Text(id) = opened.sub_id;
    script.send(u64::MAX);
    script.step(Step::Ended(None));
    let mut messages = Vec::new();
    while let Some(json) = received.recv().await {
        messages.push(serde_json::from_str::<serde_json::Value>(&json).expect("JSON"));
    }
    assert_eq!(
        messages,
        [
            serde_json::json!({ "type": "update", "subId": id.to_string(), "data": {
                "generation": "a", "sequence": "18446744073709551615", "text": "item 18446744073709551615",
            }}),
            serde_json::json!({ "type": "ended", "subId": id.to_string() }),
        ]
    );
}
