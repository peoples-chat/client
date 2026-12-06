// SPDX-License-Identifier: AGPL-3.0-only
// White Noise has no calls. Design audit P3 (boards 1.8.8, 1.7.2, 2.1.6): "Missed call from {name}" on every platform.
//! The notification of a missed call: each account's calls are followed from their start ([`super::missed`] says which
//! were missed), and each missed one is handed to the notifications, as a text that came over the radio is
//! (radio/notice.rs): on a phone through the plugin notify, on a computer through the desktop integration. The gates and
//! the words are `notify::calls`.

use std::sync::{Arc, OnceLock};

use tauri::{AppHandle, Manager};

use super::{
    CallService,
    missed::{MissedCall, MissedCalls},
};
use crate::{
    notify::radio::Receiver,
    people::{directory::blocking, types::cached_identities},
    runtime::AppRuntime,
};

static APP: OnceLock<AppHandle> = OnceLock::new();

/// From now on the missed calls of every account are notified. Before any account's calls start.
pub(crate) fn launch(app: &AppHandle) {
    if APP.set(app.clone()).is_ok() {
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
    let task = tauri::async_runtime::spawn(async move {
        let mut missed = MissedCalls::default();
        loop {
            let list = changes.borrow_and_update().clone();
            for call in missed.follow(&list) {
                if let Some(app) = APP.get() {
                    tauri::async_runtime::spawn(missed_call(app.clone(), receiver.clone(), call));
                }
            }
            if changes.changed().await.is_err() {
                return;
            }
        }
    });
    Box::new(move || task.abort())
}

async fn missed_call(app: AppHandle, receiver: Receiver, missed: MissedCall) {
    let name = known_name(&app, &missed.peer_account_id_hex).await;
    #[cfg(desktop)]
    crate::desktop::missed_call(app, receiver, missed, name).await;
    #[cfg(not(desktop))]
    crate::plugins::notify::missed_call(app, receiver, missed, name).await;
}

/// The name this device knows for `peer`, without the network.
pub(crate) async fn known_name(app: &AppHandle, peer: &str) -> Option<String> {
    let lease = app.state::<AppRuntime>().lease().ok()?;
    let native = lease.app.clone();
    let ids = vec![peer.to_owned()];
    let found = blocking(move || cached_identities(&native, &ids))
        .await
        .ok()?;
    found.into_iter().next()?.resolved_name
}
