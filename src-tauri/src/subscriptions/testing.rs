// SPDX-License-Identifier: AGPL-3.0-only
//! A scripted native subscription, and a runtime that is always running.

use std::{
    sync::{
        Arc,
        atomic::{AtomicBool, AtomicUsize, Ordering},
    },
    time::Duration,
};

use serde::Serialize;
use tokio::sync::{mpsc, watch};

use super::*;
use crate::{
    error::CommandError,
    ipc::U64Text,
    runtime::{RuntimePhase, RuntimeState},
};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, specta::Type)]
pub(crate) struct Item {
    pub generation: &'static str,
    pub sequence: U64Text,
    pub text: String,
}

pub(crate) fn item(sequence: u64) -> Item {
    Item {
        generation: "a",
        sequence: U64Text(sequence),
        text: format!("item {sequence}"),
    }
}

pub(crate) enum Step {
    Item(Item),
    Failed(CommandError),
    Ended(Option<CommandError>),
}

/// A window whose replacements the test sends. It ends when the test drops the sender.
pub(crate) struct Scripted {
    steps: mpsc::UnboundedReceiver<Step>,
    pub received: Arc<AtomicUsize>,
    dropped: Arc<AtomicBool>,
}

impl Drop for Scripted {
    fn drop(&mut self) {
        self.dropped.store(true, Ordering::SeqCst);
    }
}

impl SubscriptionSource for Scripted {
    type Item = Item;
    const IN_FLIGHT: usize = 2;

    async fn recv(&mut self) -> Received<Item> {
        let step = self.steps.recv().await;
        self.received.fetch_add(1, Ordering::SeqCst);
        match step {
            Some(Step::Item(item)) => Received::Item(item),
            Some(Step::Failed(error)) => Received::Failed(error),
            Some(Step::Ended(error)) => Received::Ended(error),
            None => Received::Ended(None),
        }
    }

    fn revision(item: &Item) -> Option<Revision> {
        Some(Revision {
            generation: item.generation.to_owned(),
            sequence: item.sequence.0,
        })
    }
}

pub(crate) struct Script {
    pub steps: mpsc::UnboundedSender<Step>,
    pub received: Arc<AtomicUsize>,
    dropped: Arc<AtomicBool>,
}

impl Script {
    pub fn send(&self, sequence: u64) {
        self.step(Step::Item(item(sequence)));
    }

    pub fn step(&self, step: Step) {
        let _ = self.steps.send(step);
    }

    pub fn native_is_closed(&self) -> bool {
        self.dropped.load(Ordering::SeqCst)
    }
}

pub(crate) fn script() -> (Scripted, Script) {
    let (sender, steps) = mpsc::unbounded_channel();
    let received = Arc::new(AtomicUsize::new(0));
    let dropped = Arc::new(AtomicBool::new(false));
    let scripted = Scripted {
        steps,
        received: received.clone(),
        dropped: dropped.clone(),
    };
    let script = Script {
        steps: sender,
        received,
        dropped,
    };
    (scripted, script)
}

/// The front end's side of a channel.
pub(crate) struct Front<T>(pub mpsc::UnboundedSender<SubscriptionMessage<T>>);

impl<T: Send + 'static> MessageSink<T> for Front<T> {
    fn send(&self, message: SubscriptionMessage<T>) -> bool {
        self.0.send(message).is_ok()
    }
}

pub(crate) type Messages<T> = mpsc::UnboundedReceiver<SubscriptionMessage<T>>;

pub(crate) fn front<T>() -> (Front<T>, Messages<T>) {
    let (sender, messages) = mpsc::unbounded_channel();
    (Front(sender), messages)
}

pub(crate) fn running() -> watch::Sender<RuntimeState> {
    watch::Sender::new(RuntimeState {
        phase: RuntimePhase::Running,
        generation: 1,
        error: None,
    })
}

/// Opens a scripted window in `scope`, whose first replacement is `item(0)`.
pub(crate) fn open(
    registry: &SubscriptionRegistry,
    scope: ScopeId,
) -> (SubscriptionId, Script, Messages<String>) {
    let (source, script) = script();
    let (sink, messages) = front();
    let ticket = registry.ticket(scope).expect("ticket");
    let opened = registry
        .open(
            ticket,
            Opening {
                source,
                snapshot: item(0),
                commands: "commands",
                convert: |item: Item| item.text,
                sink,
            },
        )
        .expect("open");
    assert_eq!(opened.snapshot, "item 0");
    (opened.sub_id.into(), script, messages)
}

pub(crate) async fn next<T>(messages: &mut Messages<T>) -> SubscriptionMessage<T> {
    tokio::time::timeout(Duration::from_secs(60), messages.recv())
        .await
        .expect("a message in time")
        .expect("a message")
}

/// Lets every task run as far as it can.
pub(crate) async fn settle() {
    for _ in 0..50 {
        tokio::task::yield_now().await;
    }
}
