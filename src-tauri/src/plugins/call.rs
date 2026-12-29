// SPDX-License-Identifier: AGPL-3.0-only
// White Noise has no calls; see plugins/call/README.md.
//! The plugin `call`: the phone's own call screen follows every account's calls from the moment they start, also while
//! the page is away, and what the user does there reaches the calls. The rules are `calls/system.rs`.

use std::sync::{Arc, LazyLock, Mutex, PoisonError, Weak};

use tauri::{AppHandle, Manager};
use tauri_plugin_call::{Error, Report, SystemCallExt, SystemEvent};
use tauri_specta::Event;
use tokio::sync::{mpsc, watch};

use crate::{
    calls::{
        CallService, CallState,
        system::{Action, SystemCalls, Taken, named},
    },
    events::CallAudioChanged,
    notify::sanitize::{PersonName, person_name},
    people::{directory::blocking, types::cached_identities},
    runtime::AppRuntime,
};

/// Whether the system holds a call: it rings on the system's screen or goes on (`Taken`).
static HELD: LazyLock<watch::Sender<bool>> = LazyLock::new(|| watch::Sender::new(false));

/// Follows whether the system holds a call. On iOS the runtime stays open in the background while it does
/// (`plugins/lifecycle`).
#[cfg_attr(not(target_os = "ios"), allow(dead_code))]
pub(crate) fn held() -> watch::Receiver<bool> {
    HELD.subscribe()
}

/// One account's calls, and what the system was told about them.
struct Followed {
    service: Weak<CallService>,
    system: Arc<Mutex<SystemCalls>>,
}

/// The system's side of the calls of every account that has started them.
pub(crate) struct SystemCallBridge {
    app: AppHandle,
    reports: mpsc::UnboundedSender<Report>,
    followed: Mutex<Vec<Followed>>,
}

fn lock<T>(mutex: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

impl SystemCallBridge {
    /// The account's "Notify me about calls". A file that cannot be read says yes, as the notifications read it.
    fn calls_on(&self, account_id_hex: &str) -> bool {
        crate::notify::state::store(self.app.state::<AppRuntime>().inner()).map_or(true, |store| {
            store.snapshot().call_notifications(account_id_hex)
        })
    }

    /// The account whose calls the system holds `call_id` of.
    fn holder(&self, call_id: &str) -> Option<(Arc<CallService>, Arc<Mutex<SystemCalls>>)> {
        lock(&self.followed).iter().find_map(|followed| {
            let service = followed.service.upgrade()?;
            lock(&followed.system)
                .holds(call_id)
                .then(|| (service, Arc::clone(&followed.system)))
        })
    }

    fn tell(&self, reports: Vec<Report>) {
        for report in reports {
            let _ = self.reports.send(report);
        }
    }

    /// The user's action on the system's screen.
    fn heard(&self, app: &AppHandle, event: SystemEvent) {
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
            let _ = CallAudioChanged { audio }.emit(app);
        }
    }

    /// The loudspeaker of a call the system holds, on or off. The system answers with the route it took.
    pub(crate) fn set_speaker(&self, call_id: &str, speaker: bool) {
        if self.holder(call_id).is_some() {
            self.tell(vec![Report::Speaker {
                call_id: call_id.to_owned(),
                speaker,
            }]);
        }
    }

    /// Follows `service` until the scope ends: the system is told of each change of its calls and of its microphone.
    fn attach(self: &Arc<Self>, service: &Arc<CallService>) -> Box<dyn FnOnce() + Send> {
        let system = Arc::new(Mutex::new(SystemCalls::default()));
        lock(&self.followed).push(Followed {
            service: Arc::downgrade(service),
            system: Arc::clone(&system),
        });
        let (bridge, following, weak) = (
            Arc::clone(self),
            Arc::clone(&system),
            Arc::downgrade(service),
        );
        let (mut calls, mut muted) = (service.changes(), service.muted_changes());
        let task = tokio::spawn(async move {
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
                bridge.tell(out.reports);
                act(&service, out.actions);
                drop(service);
                tokio::select! {
                    changed = calls.changed() => if changed.is_err() { return },
                    changed = muted.changed() => if changed.is_err() { return },
                }
            }
        });
        let bridge = Arc::clone(self);
        Box::new(move || {
            task.abort();
            lock(&bridge.followed).retain(|followed| !Arc::ptr_eq(&followed.system, &system));
            let closed = lock(&system).close();
            bridge.tell(closed);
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
        tauri::async_runtime::spawn(async move {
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

/// How the system's call screen names the other person: their name or the user's label for them, else a short npub. As
/// a notification names a sender (pc-rules' text.rs).
async fn name_of(app: &AppHandle, peer: &str) -> String {
    let known = async {
        let lease = app.state::<AppRuntime>().lease().ok()?;
        let native = lease.app.clone();
        let ids = vec![peer.to_owned()];
        let found = blocking(move || cached_identities(&native, &ids))
            .await
            .ok()?;
        found.into_iter().next()?.resolved_name
    }
    .await;
    match person_name(peer, known.as_deref()) {
        PersonName::Name(name) | PersonName::Npub(name) => name,
        PersonName::Someone => String::new(),
    }
}

/// On a phone: the system's call screen follows every account's calls from now on.
pub(crate) fn launch(app: &AppHandle) {
    if cfg!(desktop) {
        return;
    }
    let (reports, mut queue) = mpsc::unbounded_channel::<Report>();
    let bridge = Arc::new(SystemCallBridge {
        app: app.clone(),
        reports,
        followed: Mutex::new(Vec::new()),
    });
    app.manage(Arc::clone(&bridge));
    let attaching = Arc::clone(&bridge);
    app.state::<pc_domain::Core>()
        .on_call_service_started(move |service| attaching.attach(service));

    let (plugin, handle, hearing) = (app.system_call(), app.clone(), Arc::clone(&bridge));
    tauri::async_runtime::spawn(async move {
        let heard = handle.clone();
        // Without it the system's buttons do nothing, and the app's own call screen still works.
        if plugin
            .listen(move |event| hearing.heard(&heard, event))
            .await
            .is_err()
        {
            log::warn!("the system's call screen does not listen");
        }
        let mut taken = Taken::default();
        // One after another, in order: the system must hear of a call before it hears that it was answered.
        while let Some(report) = queue.recv().await {
            let peer = match &report {
                Report::Incoming { caller: peer, .. } | Report::Outgoing { callee: peer, .. } => {
                    Some(peer.clone())
                }
                _ => None,
            };
            let report = match peer {
                Some(peer) => {
                    let name = name_of(&handle, &peer).await;
                    named(report, |_| name)
                }
                None => report,
            };
            let went = plugin.report(&report).await;
            match &went {
                Ok(()) => {}
                // Do Not Disturb, a blocked caller: the app's own screen rings alone.
                Err(Error::Refused) => log::warn!("the system did not take a call"),
                Err(_) => log::warn!("the system's call screen failed ({})", report.command()),
            }
            let held = taken.after(&report, went.is_ok());
            HELD.send_if_modified(|was| std::mem::replace(was, held) != held);
        }
    });
}

/// The system's side of a call for the core's commands (`ports::CallScreen`).
pub(crate) struct Screen(pub(crate) AppHandle);

/// System Settings, Privacy & Security, Screen & System Audio Recording.
#[cfg(target_os = "macos")]
const SCREEN_ACCESS_SETTINGS: &str =
    "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture";

#[async_trait::async_trait]
impl pc_domain::ports::CallScreen for Screen {
    /// Android asks with its own dialog, once. iOS and a computer ask by themselves when the call opens the microphone:
    /// the plugin answers `Unsupported` there, which is none here, as when the phone did not answer.
    async fn ask_microphone(&self) -> Option<bool> {
        use tauri_plugin_phone::PhoneExt;
        self.0.phone().ask_microphone().await.ok()
    }

    /// What the page's Speaker asks of the system. Nothing on a computer: its sound goes where its settings say.
    fn set_speaker(&self, call_id: &str, speaker: bool) {
        if let Some(bridge) = self.0.try_state::<Arc<SystemCallBridge>>() {
            bridge.set_speaker(call_id, speaker);
        }
    }

    fn open_screen_access_settings(&self) -> bool {
        #[cfg(target_os = "macos")]
        {
            tauri_plugin_opener::open_url(SCREEN_ACCESS_SETTINGS, None::<&str>).is_ok()
        }
        #[cfg(not(target_os = "macos"))]
        {
            false
        }
    }
}
