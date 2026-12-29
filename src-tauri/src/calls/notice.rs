// SPDX-License-Identifier: AGPL-3.0-only
// White Noise has no calls. Design audit P3 (boards 1.8.8, 1.7.2, 2.1.6): "Missed call from {name}" on every platform.
//! The notification of a missed call: each account's calls are followed from their start ([`super::missed`] says which
//! were missed), and each missed one is handed to the notifications, as a text that came over the radio is
//! (radio/notice.rs): on a phone through the plugin notify, on a computer through the desktop integration, as the start
//! of the app says (launch.rs). The gates and the words are `notify::calls`.

use std::sync::{Arc, OnceLock};

use super::{
    CallService,
    missed::{MissedCall, MissedCalls},
};
use crate::{
    notify::radio::Receiver,
    people::{directory::blocking, types::cached_identities},
    runtime::AppRuntime,
};

/// What is done with a missed call: one for the process, until the notices are a port (docs/core-split/README.md,
/// P2.2).
type Hook = Box<dyn Fn(Receiver, MissedCall) + Send + Sync>;

static MISSED: OnceLock<Hook> = OnceLock::new();

/// From now on `notify` is given the missed calls of every account. Before any account's calls start. The first call
/// decides.
pub(crate) fn on_missed_call(notify: impl Fn(Receiver, MissedCall) + Send + Sync + 'static) {
    if MISSED.set(Box::new(notify)).is_ok() {
        super::on_service_started(follow);
    }
}

/// Follows `service` until the scope ends.
fn follow(service: &Arc<CallService>) -> Box<dyn FnOnce() + Send> {
    let (account_ref, account_id_hex) = service.account();
    let receiver = Receiver {
        account_ref,
        account_id_hex,
    };
    let mut changes = service.changes();
    let task = crate::executor::spawn(async move {
        let mut missed = MissedCalls::default();
        loop {
            let list = changes.borrow_and_update().clone();
            for call in missed.follow(&list) {
                if let Some(notify) = MISSED.get() {
                    notify(receiver.clone(), call);
                }
            }
            if changes.changed().await.is_err() {
                return;
            }
        }
    });
    Box::new(move || task.abort())
}

/// The name this device knows for `peer`, without the network.
pub(crate) async fn known_name(runtime: &AppRuntime, peer: &str) -> Option<String> {
    let lease = runtime.lease().ok()?;
    let native = lease.app.clone();
    let ids = vec![peer.to_owned()];
    let found = blocking(move || cached_identities(&native, &ids))
        .await
        .ok()?;
    found.into_iter().next()?.resolved_name
}
