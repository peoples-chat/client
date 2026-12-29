// SPDX-License-Identifier: AGPL-3.0-only
// Translated from whitenoise-ios/whitenoise-ios/Core/SubscriptionDriver.swift and
// mdk/crates/marmot-uniffi/src/subscriptions/conversation_window.rs (cancellation)
//! Every open subscription: one task each, which receives from MDK and sends over the subscription's channel.

use std::{
    any::Any,
    collections::{HashMap, HashSet},
    future::Future,
    sync::{Arc, Mutex, MutexGuard, PoisonError},
};

use tokio::{sync::watch, task::JoinHandle};

use super::{
    MessageSink, OpenError, OpenedSubscription, ProjectionSequenceCursor, Received, Revision,
    ScopeId, SubscriptionId, SubscriptionMessage, SubscriptionSource,
};
use crate::{
    error::CommandError,
    runtime::{RuntimeError, RuntimeErrorCode, RuntimePhase, RuntimeState},
};

/// What became of an item given to a subscription.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Published {
    Sent,
    /// The front end has this replacement or a newer one.
    Stale,
    /// It is from another native handle than the one the subscription was opened with.
    OtherGeneration,
    Closed,
}

/// Permission to open a subscription, taken before the native one is opened. It is refused later when the scope was
/// closed or the runtime replaced meanwhile.
#[derive(Debug)]
#[must_use]
pub struct OpenTicket {
    scope: ScopeId,
    generation: u32,
}

/// What a subscription is opened with.
pub struct Opening<S: SubscriptionSource, H, C, K> {
    pub source: S,
    /// What the native subscription showed when it was opened.
    pub snapshot: S::Item,
    /// The native command handle of a window, or `()`.
    pub commands: H,
    /// Turns an item into what the front end gets. It is called for accepted items only, in order, so it can keep what
    /// it sent last and send differences.
    pub convert: C,
    pub sink: K,
}

struct Delivery<Item, T> {
    open: bool,
    cursor: Option<ProjectionSequenceCursor>,
    revision: fn(&Item) -> Option<Revision>,
    convert: Box<dyn FnMut(Item) -> T + Send>,
    sink: Box<dyn MessageSink<T>>,
}

struct Shared<Item, T> {
    id: SubscriptionId,
    delivery: Mutex<Delivery<Item, T>>,
    in_flight: watch::Sender<usize>,
    closed: watch::Sender<bool>,
}

impl<Item, T: 'static> Shared<Item, T> {
    fn delivery(&self) -> MutexGuard<'_, Delivery<Item, T>> {
        self.delivery.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Accepts and sends under one lock, so the channel's order is the cursor's order.
    fn publish(&self, item: Item) -> Published {
        let mut delivery = self.delivery();
        if !delivery.open {
            return Published::Closed;
        }
        if let Some(revision) = (delivery.revision)(&item)
            && let Some(cursor) = &mut delivery.cursor
        {
            if !cursor.is_same_generation(&revision) {
                return Published::OtherGeneration;
            }
            if !cursor.accept(&revision) {
                return Published::Stale;
            }
        }
        let data = (delivery.convert)(item);
        self.in_flight.send_modify(|count| *count += 1);
        let sub_id = self.id.wire();
        if delivery
            .sink
            .send(SubscriptionMessage::Update { sub_id, data })
        {
            Published::Sent
        } else {
            Published::Closed
        }
    }

    fn fail(&self, error: CommandError) {
        let delivery = self.delivery();
        if delivery.open {
            let sub_id = self.id.wire();
            // A front end that is gone ends the subscription at its next update.
            let _ = delivery
                .sink
                .send(SubscriptionMessage::Failed { sub_id, error });
        }
    }

    fn end(&self, error: Option<CommandError>) {
        if let Some(error) = error {
            self.fail(error);
        }
        let mut delivery = self.delivery();
        if std::mem::take(&mut delivery.open) {
            let sub_id = self.id.wire();
            let _ = delivery.sink.send(SubscriptionMessage::Ended { sub_id });
        }
        drop(delivery);
        self.closed.send_replace(true);
    }
}

/// What the registry does with a subscription, whatever it carries.
trait Control: Send + Sync {
    fn acknowledge(&self);
    /// When this returns nothing more is sent.
    fn shut(&self);
}

impl<Item: Send, T: Send + 'static> Control for Shared<Item, T> {
    fn acknowledge(&self) {
        self.in_flight
            .send_modify(|count| *count = count.saturating_sub(1));
    }

    fn shut(&self) {
        self.delivery().open = false;
        self.closed.send_replace(true);
    }
}

/// Runs a window's commands while its subscription is open.
pub struct SubscriptionHandle<H, Item> {
    commands: H,
    publish: Arc<dyn Fn(Item) -> Published + Send + Sync>,
    closed: watch::Receiver<bool>,
}

impl<H: Clone, Item> Clone for SubscriptionHandle<H, Item> {
    fn clone(&self) -> Self {
        Self {
            commands: self.commands.clone(),
            publish: self.publish.clone(),
            closed: self.closed.clone(),
        }
    }
}

impl<H, Item> SubscriptionHandle<H, Item> {
    pub fn commands(&self) -> &H {
        &self.commands
    }

    /// Sends the replacement a command answered with, unless the stream sent it or a newer one first.
    pub fn publish(&self, item: Item) -> Published {
        (self.publish)(item)
    }

    /// Runs a command; none when the subscription closed first.
    pub async fn until_closed<T>(&self, command: impl Future<Output = T>) -> Option<T> {
        let mut closed = self.closed.clone();
        tokio::select! {
            biased;
            _ = closed.wait_for(|closed| *closed) => None,
            answer = command => Some(answer),
        }
    }
}

struct Entry {
    scope: ScopeId,
    control: Arc<dyn Control>,
    /// A `SubscriptionHandle`.
    handle: Box<dyn Any + Send>,
    task: JoinHandle<()>,
}

struct State {
    last_id: u64,
    /// Owns what belongs to no account. Replaced when the page is.
    app: ScopeId,
    scopes: HashSet<ScopeId>,
    entries: HashMap<SubscriptionId, Entry>,
}

impl State {
    fn next_id(&mut self) -> u64 {
        self.last_id += 1;
        self.last_id
    }

    fn take(&mut self, mut wanted: impl FnMut(&Entry) -> bool) -> Vec<Entry> {
        self.entries
            .extract_if(|_, entry| wanted(entry))
            .map(|(_, entry)| entry)
            .collect()
    }
}

/// Clones share their subscriptions.
#[derive(Clone)]
pub struct SubscriptionRegistry {
    state: Arc<Mutex<State>>,
    runtime: watch::Receiver<RuntimeState>,
}

impl SubscriptionRegistry {
    /// `runtime` is what `RuntimeOwner::subscribe` gives.
    pub fn new(runtime: watch::Receiver<RuntimeState>) -> Self {
        let app = ScopeId(1);
        Self {
            state: Arc::new(Mutex::new(State {
                last_id: app.0,
                app,
                scopes: HashSet::from([app]),
                entries: HashMap::new(),
            })),
            runtime,
        }
    }

    fn state(&self) -> MutexGuard<'_, State> {
        self.state.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// The scope of what belongs to no account, such as notifications.
    pub fn app_scope(&self) -> ScopeId {
        self.state().app
    }

    pub fn open_scope(&self) -> ScopeId {
        let mut state = self.state();
        let scope = ScopeId(state.next_id());
        state.scopes.insert(scope);
        scope
    }

    /// Call it before opening the native subscription.
    pub fn ticket(&self, scope: ScopeId) -> Result<OpenTicket, OpenError> {
        if !self.state().scopes.contains(&scope) {
            return Err(OpenError::SCOPE_CLOSED);
        }
        let runtime = *self.runtime.borrow();
        if runtime.phase != RuntimePhase::Running {
            return Err(unavailable());
        }
        Ok(OpenTicket {
            scope,
            generation: runtime.generation,
        })
    }

    /// Starts sending. An error drops the native subscription.
    pub fn open<S, T, H, C, K>(
        &self,
        ticket: OpenTicket,
        opening: Opening<S, H, C, K>,
    ) -> Result<OpenedSubscription<T>, OpenError>
    where
        S: SubscriptionSource,
        T: Send + 'static,
        H: Clone + Send + Sync + 'static,
        C: FnMut(S::Item) -> T + Send + 'static,
        K: MessageSink<T>,
    {
        let Opening {
            source,
            snapshot,
            commands,
            mut convert,
            sink,
        } = opening;
        let cursor = S::revision(&snapshot).map(ProjectionSequenceCursor::new);
        let snapshot = convert(snapshot);

        let mut state = self.state();
        if !state.scopes.contains(&ticket.scope) {
            return Err(OpenError::SCOPE_CLOSED);
        }
        if !is_current(&self.runtime.borrow(), ticket.generation) {
            return Err(unavailable());
        }
        let id = SubscriptionId(state.next_id());
        let shared = Arc::new(Shared {
            id,
            delivery: Mutex::new(Delivery {
                open: true,
                cursor,
                revision: S::revision,
                convert: Box::new(convert),
                sink: Box::new(sink),
            }),
            in_flight: watch::Sender::new(0),
            closed: watch::Sender::new(false),
        });
        let handle = SubscriptionHandle {
            commands,
            publish: Arc::new({
                let shared = Arc::downgrade(&shared);
                move |item| {
                    shared
                        .upgrade()
                        .map_or(Published::Closed, |shared| shared.publish(item))
                }
            }),
            closed: shared.closed.subscribe(),
        };
        // The task cannot remove its entry before it is in: the registry is locked.
        let task = tokio::spawn(run(source, shared.clone(), self.clone(), ticket.generation));
        state.entries.insert(
            id,
            Entry {
                scope: ticket.scope,
                control: shared,
                handle: Box::new(handle),
                task,
            },
        );
        Ok(OpenedSubscription {
            sub_id: id.wire(),
            snapshot,
        })
    }

    /// The handle of an open window, when it is one over `H` and `Item`.
    pub fn handle<H, Item>(&self, id: SubscriptionId) -> Option<SubscriptionHandle<H, Item>>
    where
        H: Clone + 'static,
        Item: 'static,
    {
        self.state()
            .entries
            .get(&id)?
            .handle
            .downcast_ref::<SubscriptionHandle<H, Item>>()
            .cloned()
    }

    /// The front end handled one update.
    pub fn acknowledge(&self, id: SubscriptionId) {
        if let Some(entry) = self.state().entries.get(&id) {
            entry.control.acknowledge();
        }
    }

    /// Nothing is sent after this returns, and the native subscription is closed. Closing twice is no error.
    pub async fn close(&self, id: SubscriptionId) {
        let entry = self.state().entries.remove(&id);
        stop_and_wait(entry.into_iter().collect()).await;
    }

    /// Closes a scope and all in it, and waits until their native subscriptions are closed.
    pub async fn close_scope(&self, scope: ScopeId) {
        stop_and_wait(self.take_scope(scope)).await;
    }

    /// The same without the wait, for where there is none.
    pub fn abandon_scope(&self, scope: ScopeId) {
        stop(&self.take_scope(scope));
    }

    /// Closes everything, because the page that opened it is gone.
    pub fn abandon_all(&self) {
        let entries = {
            let mut state = self.state();
            let app = ScopeId(state.next_id());
            state.app = app;
            state.scopes = HashSet::from([app]);
            state.take(|_| true)
        };
        stop(&entries);
    }

    fn take_scope(&self, scope: ScopeId) -> Vec<Entry> {
        let mut state = self.state();
        state.scopes.remove(&scope);
        state.take(|entry| entry.scope == scope)
    }

    #[cfg(any(test, feature = "test-support"))]
    pub fn count(&self) -> usize {
        self.state().entries.len()
    }
}

/// First all fall silent, then all are cancelled.
fn stop(entries: &[Entry]) {
    for entry in entries {
        entry.control.shut();
    }
    for entry in entries {
        entry.task.abort();
    }
}

async fn stop_and_wait(entries: Vec<Entry>) {
    stop(&entries);
    for entry in entries {
        // It was cancelled; its native subscription is dropped when this returns.
        let _ = entry.task.await;
    }
}

fn unavailable() -> OpenError {
    RuntimeError::new(RuntimeErrorCode::RuntimeUnavailable).into()
}

fn is_current(runtime: &RuntimeState, generation: u32) -> bool {
    runtime.phase == RuntimePhase::Running && runtime.generation == generation
}

/// Ends the subscription however its task ends: after the last update, or when converting one panicked. A subscription
/// that was closed is silent by then.
struct Ending<Item, T: 'static> {
    shared: Arc<Shared<Item, T>>,
    registry: SubscriptionRegistry,
    error: Option<CommandError>,
}

impl<Item, T: 'static> Drop for Ending<Item, T> {
    fn drop(&mut self) {
        let entry = self.registry.state().entries.remove(&self.shared.id);
        drop(entry);
        self.shared.end(self.error.take());
    }
}

async fn run<S, T>(
    mut source: S,
    shared: Arc<Shared<S::Item, T>>,
    registry: SubscriptionRegistry,
    generation: u32,
) where
    S: SubscriptionSource,
    T: Send + 'static,
{
    let mut runtime = registry.runtime.clone();
    let mut in_flight = shared.in_flight.subscribe();
    let mut ending = Ending {
        shared: shared.clone(),
        registry,
        error: None,
    };
    loop {
        let received = tokio::select! {
            biased;
            // Closed before the runtime's databases are, even while the front end is slow.
            _ = runtime.wait_for(|state| !is_current(state, generation)) => break,
            received = async {
                let _ = in_flight.wait_for(|count| *count < S::IN_FLIGHT).await;
                source.recv().await
            } => received,
        };
        match received {
            Received::Item(item) => match shared.publish(item) {
                Published::Sent | Published::Stale => {}
                // The handle was replaced under this subscription; only a new one can follow it.
                Published::OtherGeneration | Published::Closed => break,
            },
            Received::Failed(error) => shared.fail(error),
            Received::Ended(error) => {
                ending.error = error;
                break;
            }
        }
    }
    // The native subscription goes first, so that whoever sees the end can open the next one.
    drop(source);
    drop(ending);
}

#[cfg(test)]
#[path = "registry_tests.rs"]
mod tests;
