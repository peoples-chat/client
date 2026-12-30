// SPDX-License-Identifier: AGPL-3.0-only
// White Noise has no calls; see plugins/call/README.md.
//! A phone's own call screen follows every account's calls from the moment they start, also while the page is away, and
//! what the user does there reaches the calls. The rules are `system`; the phone is the port `PhoneCallScreen`.

use std::sync::{Arc, Mutex, MutexGuard, PoisonError, Weak};

use tokio::sync::{mpsc, watch};

use super::{
    CallService, CallState,
    notice::known_name,
    system::{Action, CallAudioChanged, Report, SystemCalls, SystemEvent, Taken, named},
};
use crate::{
    executor,
    notify::sanitize::{PersonName, person_name},
    ports::{CoreEvent, EventSink, PhoneCallScreen, call_screen::ReportError},
    runtime::AppRuntime,
};

/// One account's calls, and what the system was told about them.
struct Followed {
    service: Weak<CallService>,
    system: Arc<Mutex<SystemCalls>>,
}

/// What the system is told, with the id of the account whose call it is about, when it names somebody.
type Told = (Option<String>, Report);

struct Inner {
    runtime: AppRuntime,
    events: Arc<dyn EventSink>,
    reports: mpsc::UnboundedSender<Told>,
    /// What the system is to be told, until the phone takes it (`launch`).
    queue: Mutex<Option<mpsc::UnboundedReceiver<Told>>>,
    followed: Mutex<Vec<Followed>>,
    /// Whether the system holds a call: it rings on the system's screen or goes on (`Taken`).
    held: watch::Sender<bool>,
}

/// The system's side of the calls of every account that has started them. A handle: its copies are the same state. In
/// a core without a phone it follows no calls and holds none.
#[derive(Clone)]
pub struct PhoneCalls(Arc<Inner>);

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

impl PhoneCalls {
    pub(crate) fn new(runtime: AppRuntime, events: Arc<dyn EventSink>) -> Self {
        let (reports, queue) = mpsc::unbounded_channel();
        Self(Arc::new(Inner {
            runtime,
            events,
            reports,
            queue: Mutex::new(Some(queue)),
            followed: Mutex::new(Vec::new()),
            held: watch::Sender::new(false),
        }))
    }

    /// Follows whether the system holds a call. On iOS the runtime stays open in the background while it does
    /// (`session::lifecycle`).
    pub fn held(&self) -> watch::Receiver<bool> {
        self.0.held.subscribe()
    }

    /// The loudspeaker of a call the system holds, on or off. The system answers with the route it took. Nothing where
    /// the system holds no such call.
    pub fn set_speaker(&self, call_id: &str, speaker: bool) {
        if self.holder(call_id).is_some() {
            self.tell(
                None,
                vec![Report::Speaker {
                    call_id: call_id.to_owned(),
                    speaker,
                }],
            );
        }
    }

    /// What follows an account's calls for the system's screen: for a core's [`CallFollowers`](super::CallFollowers),
    /// before any account's calls start.
    pub(crate) fn follower(
        &self,
    ) -> impl Fn(&Arc<CallService>) -> Box<dyn FnOnce() + Send> + Send + Sync + 'static {
        let calls = self.clone();
        move |service| calls.attach(service)
    }

    /// The system's call screen is `screen` from now on: it is listened to, and told what waits and what comes. Once.
    pub(crate) fn launch(&self, screen: Arc<dyn PhoneCallScreen>) {
        let Some(mut queue) = lock(&self.0.queue).take() else {
            return;
        };
        // What runs as long as the core does keeps none of it alive.
        let (calls, hearing) = (Arc::downgrade(&self.0), Arc::downgrade(&self.0));
        executor::spawn(async move {
            let heard = move |event| {
                if let Some(calls) = hearing.upgrade() {
                    Self(calls).heard(event);
                }
            };
            // Without it the system's buttons do nothing, and the app's own call screen still works.
            if !screen.listen(Box::new(heard)).await {
                log::warn!("the system's call screen does not listen");
            }
            let mut taken = Taken::default();
            // One after another, in order: the system must hear of a call before it hears that it was answered.
            while let Some((account, report)) = queue.recv().await {
                let Some(calls) = calls.upgrade() else {
                    return;
                };
                let peer = match &report {
                    Report::Incoming { caller: peer, .. }
                    | Report::Outgoing { callee: peer, .. } => Some(peer.clone()),
                    _ => None,
                };
                let report = match peer {
                    Some(peer) => {
                        let account = account.as_deref().unwrap_or_default();
                        let name = name_of(&calls.runtime, account, &peer).await;
                        named(report, |_| name)
                    }
                    None => report,
                };
                let went = screen.report(report.clone()).await;
                // Do Not Disturb, a blocked caller: the app's own screen rings alone.
                if went == Err(ReportError::Refused) {
                    log::warn!("the system did not take a call");
                }
                let held = taken.after(&report, went.is_ok());
                calls
                    .held
                    .send_if_modified(|was| std::mem::replace(was, held) != held);
            }
        });
    }

    /// The account's "Notify me about calls". A file that cannot be read says yes, as the notifications read it.
    fn calls_on(&self, account_id_hex: &str) -> bool {
        crate::notify::state::store(&self.0.runtime).map_or(true, |store| {
            store.snapshot().call_notifications(account_id_hex)
        })
    }

    /// The account whose calls the system holds `call_id` of.
    fn holder(&self, call_id: &str) -> Option<(Arc<CallService>, Arc<Mutex<SystemCalls>>)> {
        lock(&self.0.followed).iter().find_map(|followed| {
            let service = followed.service.upgrade()?;
            lock(&followed.system)
                .holds(call_id)
                .then(|| (service, Arc::clone(&followed.system)))
        })
    }

    fn tell(&self, account_id_hex: Option<&str>, reports: Vec<Report>) {
        for report in reports {
            let about = account_id_hex.map(str::to_owned);
            let _ = self.0.reports.send((about, report));
        }
    }

    /// The user's action on the system's screen.
    fn heard(&self, event: SystemEvent) {
        let call_id = match &event {
            SystemEvent::Answer { call_id }
            | SystemEvent::End { call_id }
            | SystemEvent::Muted { call_id, .. }
            | SystemEvent::Route { call_id, .. } => call_id.clone(),
        };
        let Some((service, system)) = self.holder(&call_id) else {
            return;
        };
        let out = lock(&system).heard(event, &service.calls());
        act(&service, out.actions);
        if let Some(audio) = out.audio {
            self.0
                .events
                .tell(CoreEvent::CallAudioChanged(CallAudioChanged { audio }));
        }
    }

    /// Follows `service` until the scope ends: the system is told of each change of its calls and of its microphone.
    fn attach(&self, service: &Arc<CallService>) -> Box<dyn FnOnce() + Send> {
        let system = Arc::new(Mutex::new(SystemCalls::default()));
        lock(&self.0.followed).push(Followed {
            service: Arc::downgrade(service),
            system: Arc::clone(&system),
        });
        let (bridge, following, weak) =
            (self.clone(), Arc::clone(&system), Arc::downgrade(service));
        let (mut calls, mut muted) = (service.changes(), service.muted_changes());
        let task = executor::spawn(async move {
            loop {
                let Some(service) = weak.upgrade() else {
                    return;
                };
                let list = calls.borrow_and_update().clone();
                let off = muted.borrow_and_update().clone();
                // "Notify me about calls" (design audit P3), read as a call starts ringing: off, only the app rings.
                if list
                    .calls
                    .iter()
                    .any(|call| call.state == CallState::Ringing)
                {
                    let quiet = !bridge.calls_on(&service.account().1);
                    lock(&following).set_quiet(quiet);
                }
                let out = lock(&following).follow(&list, off.as_deref());
                bridge.tell(Some(&service.account().1), out.reports);
                act(&service, out.actions);
                drop(service);
                tokio::select! {
                    changed = calls.changed() => if changed.is_err() { return },
                    changed = muted.changed() => if changed.is_err() { return },
                }
            }
        });
        let bridge = self.clone();
        Box::new(move || {
            task.abort();
            lock(&bridge.0.followed).retain(|followed| !Arc::ptr_eq(&followed.system, &system));
            let closed = lock(&system).close();
            bridge.tell(None, closed);
        })
    }
}

/// Does what the system's screen asked of the account's calls. A refusal (the call changed meanwhile) changes nothing.
fn act(service: &Arc<CallService>, actions: Vec<Action>) {
    for action in actions {
        if let Action::Mute(call_id, muted) = &action {
            let _ = service.set_muted(call_id, *muted);
            continue;
        }
        let service = Arc::clone(service);
        executor::spawn(async move {
            let went = match &action {
                Action::Accept(call_id) => service.accept_call(call_id).await,
                Action::Decline(call_id) => service.decline_call(call_id).await,
                Action::End(call_id) => service.end_call(call_id).await,
                Action::Mute(..) => Ok(()),
            };
            if went.is_err() {
                log::warn!("a call action from the system's call screen was refused");
            }
        });
    }
}

/// How the system's call screen names the other person: the account's nickname for them or their name, else a short
/// npub. As a notification names a sender (pc-rules' text.rs).
async fn name_of(runtime: &AppRuntime, account_id_hex: &str, peer: &str) -> String {
    let known = known_name(runtime, account_id_hex, peer).await;
    match person_name(peer, known.as_deref()) {
        PersonName::Name(name) | PersonName::Npub(name) => name,
        PersonName::Someone => String::new(),
    }
}
