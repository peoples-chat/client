// SPDX-License-Identifier: AGPL-3.0-only
// White Noise has no calls. Design audit P3 (boards 1.8.8, 1.7.2, 2.1.6): "Missed call from {name}" on every platform.
//! The notification of a missed call, and of one that rings: each account's calls are followed from their start
//! ([`super::missed`] says which ring and which were missed), and each is handed to the core's notices
//! (`notify::notices`), as a text that came over the radio is: on a phone through its notifications, on a computer
//! through the desktop integration. The gates and the words are `notify::calls`.

use std::sync::Arc;

use super::{
    CallService,
    missed::{MissedCalls, ringing},
};
use crate::{
    notify::{notices::Notices, radio::Receiver},
    people::{directory::blocking, nicknames, types::cached_identities},
    runtime::AppRuntime,
};

/// What follows an account's calls for `notices`, which is given each missed one: for a core's
/// [`CallFollowers`](super::CallFollowers), before any account's calls start.
pub fn missed_calls(
    notices: Arc<dyn Notices>,
) -> impl Fn(&Arc<CallService>) -> Box<dyn FnOnce() + Send> + Send + Sync + 'static {
    move |service| follow(service, Arc::clone(&notices))
}

/// Follows `service` until the scope ends.
fn follow(service: &Arc<CallService>, notices: Arc<dyn Notices>) -> Box<dyn FnOnce() + Send> {
    let (account_ref, account_id_hex) = service.account();
    let receiver = Receiver {
        account_ref,
        account_id_hex,
    };
    let mut changes = service.changes();
    let (told, whose) = (Arc::clone(&notices), receiver.clone());
    let task = crate::executor::spawn(async move {
        let mut missed = MissedCalls::default();
        let mut rang = Vec::new();
        loop {
            let list = changes.borrow_and_update().clone();
            let rings = ringing(&list);
            if rings != rang {
                rang.clone_from(&rings);
                notices.ringing(receiver.clone(), rings);
            }
            for call in missed.follow(&list) {
                notices.missed_call(receiver.clone(), call);
            }
            if changes.changed().await.is_err() {
                return;
            }
        }
    });
    Box::new(move || {
        task.abort();
        // The account's calls stopped: none of them rings here any more.
        told.ringing(whose, Vec::new());
    })
}

/// The name `account_id_hex` knows `peer` by on this device, without the network: the nickname it gave them, else the
/// name in the device's caches.
pub async fn known_name(runtime: &AppRuntime, account_id_hex: &str, peer: &str) -> Option<String> {
    if let Some(nickname) = nicknames::snapshot_of(runtime).of(account_id_hex, peer) {
        return Some(nickname);
    }
    let lease = runtime.lease().ok()?;
    let native = lease.app.clone();
    let ids = vec![peer.to_owned()];
    let found = blocking(move || cached_identities(&native, &ids))
        .await
        .ok()?;
    found.into_iter().next()?.resolved_name
}
