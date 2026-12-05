// SPDX-License-Identifier: AGPL-3.0-only
// Translated from Pika (MIT) at dd226e2: rust/src/core/call_control.rs (publishing a signal, the inbound path, the offer
// timeout's schedule) and crates/pika-marmot-runtime/src/message.rs (kind 10 is a call signal, never a chat row). White
// Noise has no calls.
//! Calls of the active account: signals travel as Marmot application messages of kind 10 in the call's chat, sent with
//! MDK's `send_custom_event` and heard on MDK's events. No server. The commands are in commands/calls.rs; the protocol
//! is docs/calls.md.

pub mod machine;
pub mod signal;

use std::sync::{Arc, Mutex, OnceLock, PoisonError};
use std::time::Duration;

use cgka_traits::GroupId;
use marmot_app::MarmotAppEvent;
use serde::{Deserialize, Serialize};
use specta::Type;
use tokio::sync::{mpsc, oneshot, watch};
use tokio::task::JoinHandle;

pub use machine::{Call, CallDirection, CallProblem, CallState, RemoteMedia};
pub use signal::Candidate;

use crate::{
    error::CommandError, groups::lifecycle::events::follow_events, ipc::redact,
    runtime::AppRuntime, scope::AccountScope, subscriptions::OpenError, subscriptions::Received,
    subscriptions::SubscriptionSource,
};
use machine::{Effects, Machine, Outgoing};
use signal::{Body, Signal, now_ms};

/// How often ringing calls are checked for their timeout, and ended ones let go of.
const TICK: Duration = Duration::from_secs(1);

/// Whether a message of this kind is a call signal: Pika's `classify_message` takes every kind 10 for one. Such messages
/// are never rows of a chat, nor its preview, nor unread.
pub fn is_call_signal(kind: u64) -> bool {
    kind == u64::from(signal::KIND)
}

/// What this side sends for the media: its offer or answer once gathering is complete, with every candidate found, and
/// then at most once more the candidates found late. No trickle per candidate.
#[derive(Clone, PartialEq, Eq, Deserialize, Serialize, Type)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum CallSignal {
    /// The caller's, after the callee accepted.
    Offer {
        sdp: String,
        candidates: Vec<Candidate>,
    },
    /// The callee's, after the offer.
    Answer {
        sdp: String,
        candidates: Vec<Candidate>,
    },
    Candidates {
        candidates: Vec<Candidate>,
    },
}
redact!(CallSignal);

impl From<CallSignal> for Body {
    fn from(value: CallSignal) -> Self {
        match value {
            CallSignal::Offer { sdp, candidates } => Body::Offer { sdp, candidates },
            CallSignal::Answer { sdp, candidates } => Body::Answer { sdp, candidates },
            CallSignal::Candidates { candidates } => Body::Candidates { candidates },
        }
    }
}

/// The account's calls as they now are: the live one, and those that ended in the last minute with why.
#[derive(Clone, Default, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct CallList {
    pub calls: Vec<Call>,
}
redact!(CallList);

fn refused(problem: CallProblem) -> OpenError {
    OpenError::Command(CommandError::Call { problem })
}

/// A signal on its way, and who waits for how it went.
struct Job {
    outgoing: Outgoing,
    done: Option<oneshot::Sender<Result<(), OpenError>>>,
}

/// A call signal MDK received.
struct Heard {
    group_id_hex: String,
    sender: String,
    content: String,
}

struct Inner {
    runtime: AppRuntime,
    /// What MDK's calls take.
    account_ref: String,
    machine: Mutex<Machine>,
    changes: watch::Sender<CallList>,
    jobs: mpsc::UnboundedSender<Job>,
}

impl Inner {
    fn machine(&self) -> std::sync::MutexGuard<'_, Machine> {
        self.machine.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Tells what changed and queues what is to be sent. `changed` is read under the lock, so that changes go out in
    /// order.
    fn apply(&self, machine: &Machine, effects: Effects) {
        if effects.changed {
            self.changes.send_replace(CallList {
                calls: machine.calls(),
            });
        }
        for outgoing in effects.send {
            let _ = self.jobs.send(Job {
                outgoing,
                done: None,
            });
        }
    }

    /// Runs a change, queues its signal, and waits until the signal was published.
    async fn change_and_send(
        &self,
        change: impl FnOnce(&mut Machine) -> Result<Effects, CallProblem>,
    ) -> Result<(), OpenError> {
        let (done, sent) = oneshot::channel();
        {
            let mut machine = self.machine();
            let mut effects = change(&mut machine).map_err(refused)?;
            let first = (!effects.send.is_empty()).then(|| effects.send.remove(0));
            self.apply(&machine, effects);
            if let Some(outgoing) = first {
                let _ = self.jobs.send(Job {
                    outgoing,
                    done: Some(done),
                });
            } else {
                return Ok(());
            }
        }
        sent.await.unwrap_or(Err(OpenError::SCOPE_CLOSED))
    }

    async fn publish(&self, outgoing: &Outgoing) -> Result<(), OpenError> {
        let group = crate::ids::group_id_from_hex(&outgoing.group_id_hex)?;
        let lease = self.runtime.lease()?;
        lease
            .runtime
            .send_custom_event(
                &self.account_ref,
                &group,
                u64::from(signal::KIND),
                Vec::new(),
                outgoing.signal.to_json(),
            )
            .await?;
        Ok(())
    }

    /// The other members of the chat, without this account.
    async fn others(&self, group_id_hex: &str) -> Result<Vec<String>, OpenError> {
        let group: GroupId = crate::ids::group_id_from_hex(group_id_hex)?;
        let lease = self.runtime.lease()?;
        let roster = lease
            .runtime
            .group_roster(&self.account_ref, &group)
            .await?;
        let me = self.machine().me().to_owned();
        Ok(roster
            .members
            .into_iter()
            .map(|member| member.member_id_hex.to_ascii_lowercase())
            .filter(|member| *member != me)
            .collect())
    }

    async fn heard(&self, heard: Heard) {
        let Some(signal) = Signal::parse(&heard.content) else {
            return;
        };
        // Calls are between two people for now, as in Pika: an invite in a group is refused (#1013 brings the mesh).
        if let Body::Invite { .. } = signal.body {
            let one_to_one = self
                .others(&heard.group_id_hex)
                .await
                .is_ok_and(|others| others.len() == 1);
            if !one_to_one {
                let reject = Outgoing {
                    group_id_hex: heard.group_id_hex,
                    signal: Signal {
                        call_id: signal.call_id,
                        ts_ms: now_ms(),
                        body: Body::Reject {
                            reason: machine::reason::UNSUPPORTED_GROUP.to_owned(),
                        },
                    },
                };
                let _ = self.jobs.send(Job {
                    outgoing: reject,
                    done: None,
                });
                return;
            }
        }
        let mut machine = self.machine();
        let effects = machine.received(&heard.group_id_hex, &heard.sender, signal, now_ms());
        self.apply(&machine, effects);
    }

    fn tick(&self) {
        let mut machine = self.machine();
        if machine.idle() {
            return;
        }
        let effects = machine.tick(now_ms());
        self.apply(&machine, effects);
    }
}

/// The account's calls: follows MDK's messages for signals, rings out calls, and sends signals one after another. Ends
/// with the scope (or when dropped).
pub struct CallService {
    inner: Arc<Inner>,
    tasks: Mutex<Vec<JoinHandle<()>>>,
}

impl CallService {
    /// Starts following the account `account_id_hex` (named `account_ref` in MDK's calls) on `runtime`, also after it was
    /// suspended and started again.
    pub fn start(runtime: AppRuntime, account_ref: &str, account_id_hex: &str) -> Self {
        let (jobs, mut queue) = mpsc::unbounded_channel::<Job>();
        let inner = Arc::new(Inner {
            runtime: runtime.clone(),
            account_ref: account_ref.to_owned(),
            machine: Mutex::new(Machine::new(account_id_hex)),
            changes: watch::channel(CallList::default()).0,
            jobs,
        });
        let account = account_id_hex.to_ascii_lowercase();
        let (heard, mut hearing) = mpsc::unbounded_channel::<Heard>();
        let follow = tokio::spawn(follow_events(runtime, move |event| {
            if let Some(found) = call_signal(&event, &account) {
                let _ = heard.send(found);
            }
        }));
        let driving = Arc::clone(&inner);
        let drive = tokio::spawn(async move {
            let mut ticks = tokio::time::interval(TICK);
            ticks.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
            loop {
                tokio::select! {
                    found = hearing.recv() => match found {
                        Some(found) => driving.heard(found).await,
                        None => return,
                    },
                    _ = ticks.tick() => driving.tick(),
                }
            }
        });
        let sending = Arc::clone(&inner);
        let send = tokio::spawn(async move {
            while let Some(job) = queue.recv().await {
                let went = sending.publish(&job.outgoing).await;
                if let Err(error) = &went {
                    log::warn!(
                        "a call signal ({}) was not sent: {error:?}",
                        job.outgoing.signal.body.message_type()
                    );
                    // A call whose invite did not go out rings nowhere: it ends, as Pika's does.
                    if let Body::Invite { .. } = job.outgoing.signal.body {
                        let mut machine = sending.machine();
                        if machine.failed(&job.outgoing.signal.call_id, now_ms()) {
                            sending.apply(&machine, Effects::changed_only());
                        }
                    }
                }
                if let Some(done) = job.done {
                    let _ = done.send(went);
                }
            }
        });
        Self {
            inner,
            tasks: Mutex::new(vec![follow, drive, send]),
        }
    }

    /// Stops following and sending. Nothing changes afterwards.
    pub fn stop(&self) {
        for task in self
            .tasks
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .drain(..)
        {
            task.abort();
        }
    }

    /// The calls as they now are.
    pub fn calls(&self) -> CallList {
        self.inner.changes.borrow().clone()
    }

    /// Every change of the calls, the latest first.
    pub fn changes(&self) -> watch::Receiver<CallList> {
        self.inner.changes.subscribe()
    }

    /// Rings the other person of the direct chat `group_id_hex`. Answers once the invite was published; when it could
    /// not be, the call has ended with `publish_failed`.
    pub async fn start_call(&self, group_id_hex: &str, video: bool) -> Result<Call, OpenError> {
        let group_id_hex = group_id_hex.to_ascii_lowercase();
        crate::ids::group_id_from_hex(&group_id_hex)?;
        let others = self.inner.others(&group_id_hex).await?;
        let [peer] = others.as_slice() else {
            return Err(refused(CallProblem::NotOneToOne));
        };
        let call_id = signal::new_call_id();
        let mut started = None;
        self.inner
            .change_and_send(|machine| {
                let (call, effects) =
                    machine.start(call_id.clone(), &group_id_hex, peer, video, now_ms())?;
                started = Some(call);
                Ok(effects)
            })
            .await?;
        Ok(started.expect("a started call"))
    }

    /// Takes a call that rings here. When the accept could not be published, the call rings on.
    pub async fn accept_call(&self, call_id: &str) -> Result<(), OpenError> {
        let went = self
            .inner
            .change_and_send(|machine| machine.accept(call_id, now_ms()))
            .await;
        if let Err(OpenError::Command(CommandError::Call { .. })) = &went {
            return went;
        }
        if went.is_err() {
            let mut machine = self.inner.machine();
            if machine.accept_failed(call_id) {
                self.inner.apply(&machine, Effects::changed_only());
            }
        }
        went
    }

    /// Declines a call that rings here. It has ended here before the answer, also when the caller could not be told.
    pub async fn decline_call(&self, call_id: &str) -> Result<(), OpenError> {
        self.inner
            .change_and_send(|machine| machine.decline(call_id, now_ms()))
            .await
    }

    /// Hangs up a live call, ringing or not. It has ended here before the answer, also when the other side could not be
    /// told.
    pub async fn end_call(&self, call_id: &str) -> Result<(), OpenError> {
        self.inner
            .change_and_send(|machine| machine.hang_up(call_id, now_ms()))
            .await
    }

    /// Sends this side's offer, answer or late candidates of an accepted call.
    pub async fn send_call_signal(
        &self,
        call_id: &str,
        signal: CallSignal,
    ) -> Result<(), OpenError> {
        self.inner
            .change_and_send(|machine| machine.media(call_id, signal.into(), now_ms()))
            .await
    }
}

impl Drop for CallService {
    fn drop(&mut self) {
        self.stop();
    }
}

/// The call signal in `event`, if it is one received by `account`.
fn call_signal(event: &MarmotAppEvent, account: &str) -> Option<Heard> {
    let MarmotAppEvent::MessageReceived(received) = event else {
        return None;
    };
    let message = &received.message;
    if !received.account_id_hex.eq_ignore_ascii_case(account) || !is_call_signal(message.kind) {
        return None;
    }
    Some(Heard {
        group_id_hex: hex::encode(message.group_id.as_slice()),
        sender: message.sender.to_ascii_lowercase(),
        content: message.plaintext.clone(),
    })
}

/// The scope's calls, once something asked for them.
#[derive(Default)]
pub(crate) struct CallSlot(OnceLock<Arc<CallService>>);

/// The calls of the account of `scope`, started on first use, and stopped with the scope.
pub(crate) fn service(scope: &AccountScope, runtime: &AppRuntime) -> Arc<CallService> {
    let slot = &scope.calls().0;
    if let Some(service) = slot.get() {
        return Arc::clone(service);
    }
    let account = scope.account();
    let started = Arc::new(CallService::start(
        runtime.clone(),
        &account.account_ref,
        &account.account_id_hex,
    ));
    match slot.set(Arc::clone(&started)) {
        Ok(()) => {
            let weak = Arc::downgrade(&started);
            scope.add_cancellation(move || {
                if let Some(service) = weak.upgrade() {
                    service.stop();
                }
            });
            started
        }
        // Another command started it first: this one stops as it is dropped.
        Err(_) => Arc::clone(slot.get().expect("set")),
    }
}

/// The calls as a subscription's source: the latest list, whenever it changed.
pub(crate) struct CallChanges(pub(crate) watch::Receiver<CallList>);

impl SubscriptionSource for CallChanges {
    type Item = CallList;
    const IN_FLIGHT: usize = 1;

    async fn recv(&mut self) -> Received<CallList> {
        match self.0.changed().await {
            Ok(()) => Received::Item(self.0.borrow_and_update().clone()),
            Err(_) => Received::Ended(None),
        }
    }
}
