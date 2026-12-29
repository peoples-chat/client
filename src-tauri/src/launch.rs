// SPDX-License-Identifier: AGPL-3.0-only
//! What the areas do with Tauri when the app starts: each puts its state in Tauri's hands, starts its tasks, and gives
//! its events to the front end. lib.rs calls these in its setup, in the order that matters there.
//!
//! The areas themselves name no Tauri, so that they can be the crate pc-domain's. This file stays in the app until
//! `Core` holds the state and starts the areas (docs/core-split/README.md, P2.1).

use std::sync::Arc;

use tauri::{AppHandle, Manager, Runtime};
use tauri_specta::Event;

use crate::{
    accounts::{AccountScopeChanged, Accounts, AccountsChanged, Notice},
    calls::{self, missed::MissedCall},
    connectivity,
    devices::{
        events::{Told as DeviceTold, told},
        requests::LinkRequests,
    },
    events::{AppFocusChanged, Told, tell},
    groups::{
        self,
        lifecycle::events::{Told as GroupTold, follow_events},
    },
    invites,
    link_previews::LinkPreviews,
    media::read::{
        auto_download::{AutoDownload, FILE},
        policy::{self, AttachmentPermissionChanged, AttachmentPolicy},
    },
    mutations::sweep,
    nip46::{OFFER_RELAYS, RemoteSigners},
    notify::radio::Receiver,
    people::{People, PinnedFetcher},
    radio,
    runtime::AppRuntime,
    scope::SessionState,
    subscriptions::SubscriptionRegistry,
    updates::{
        self, UpdateSource, UpdateStatusChanged, Updates, UpdatesOff, UpdatesState,
        store::UpdatesStore,
    },
};

/// Follows the runtime. Call it in the setup, after `runtime::launch::launch`.
pub(crate) fn connectivity(app: &AppHandle) {
    connectivity::follow(app.state::<AppRuntime>().inner().clone());
}

/// From now on the missed calls of every account are notified. Before any account's calls start.
pub(crate) fn missed_calls(app: &AppHandle) {
    let handle = app.clone();
    calls::notice::on_missed_call(move |receiver, missed| {
        tauri::async_runtime::spawn(missed_call(handle.clone(), receiver, missed));
    });
}

async fn missed_call(app: AppHandle, receiver: Receiver, missed: MissedCall) {
    let runtime = app.state::<AppRuntime>().inner().clone();
    let name = calls::notice::known_name(&runtime, &missed.peer_account_id_hex).await;
    #[cfg(desktop)]
    crate::desktop::missed_call(app, receiver, missed, name).await;
    #[cfg(not(desktop))]
    crate::plugins::notify::missed_call(app, receiver, missed, name).await;
}

/// From now on a text that comes over the radio is notified (#1047): on a phone through the plugin notify, as MDK's
/// messages are, which shows it also on a locked Android phone while the radio's foreground service keeps the app
/// running; on a computer through the desktop integration. Every platform: the path is the same on each.
pub(crate) fn radio_texts(app: &AppHandle) {
    let handle = app.clone();
    radio::notice::on_text(move |update| {
        #[cfg(desktop)]
        tauri::async_runtime::spawn(crate::desktop::radio_text(handle.clone(), update));
        #[cfg(not(desktop))]
        tauri::async_runtime::spawn(crate::plugins::notify::radio_text(handle.clone(), update));
    });
}

/// From now on the page is told of a contact that came within radio range. Called on a computer only: a phone can't
/// pair a radio yet (P21).
#[cfg_attr(not(desktop), allow(dead_code))]
pub(crate) fn radio_contacts(app: &AppHandle) {
    let handle = app.clone();
    radio::notice::on_contact_in_range(move |arrival| tell(&handle, arrival));
}

/// Puts the registry and the session in the app's hands. The runtime has to be there.
pub(crate) fn scope(app: &AppHandle) {
    let registry = SubscriptionRegistry::new(app.state::<AppRuntime>().subscribe());
    app.manage(SessionState::new(registry.clone()));
    app.manage(registry);
}

/// A page is loading, so the one that held the subscriptions is gone. The system can do that to a web view at any time.
pub(crate) fn page_replaced<R: Runtime>(app: &AppHandle<R>) {
    if let Some(session) = app.try_state::<SessionState>() {
        session.abandon();
    }
    if let Some(registry) = app.try_state::<SubscriptionRegistry>() {
        registry.abandon_all();
    }
}

/// Puts the accounts in the app's hands.
pub(crate) fn accounts(app: &AppHandle) {
    let handle = app.clone();
    app.manage(Accounts::new(Arc::new(move |notice| match notice {
        Notice::Accounts(list) => tell(&handle, AccountsChanged { list }),
        Notice::Scope(scope) => tell(&handle, AccountScopeChanged { scope }),
        Notice::Removed(removed) => tell(&handle, removed),
    })));
}

/// Puts what is known of people in the app's hands.
pub(crate) fn people(app: &AppHandle) {
    app.manage(People::new(PinnedFetcher::transport()));
}

/// Puts the link previews in the app's hands.
pub(crate) fn link_previews(app: &AppHandle) {
    app.manage(LinkPreviews::new(PinnedFetcher::page_transport()));
}

/// Puts the attachment policy in the app's hands, and follows the runtime and the accounts. The runtime has to be there.
pub(crate) fn attachment_policy(app: &AppHandle) {
    let file = app.path().app_data_dir().ok().map(|dir| dir.join(FILE));
    let handle = app.clone();
    app.manage(AttachmentPolicy::new(AutoDownload::open(file), move || {
        tell(&handle, AttachmentPermissionChanged {});
    }));
    let owner = app.state::<AppRuntime>().inner().clone();
    let bridge = app.state::<AttachmentPolicy>().bridge.clone();
    tauri::async_runtime::spawn(policy::follow(owner, bridge));
    let handle = app.clone();
    Told::<AccountsChanged>::listen(app, move |_| handle.state::<AttachmentPolicy>().changed());
    let handle = app.clone();
    AppFocusChanged::listen(app, move |event| {
        let policy = handle.state::<AttachmentPolicy>();
        if event.payload.focused && !policy.bridge.is_reconciled() {
            policy.changed();
        }
    });
}

/// Starts the sweeps. They end with the app.
pub(crate) fn sweeps(app: &AppHandle) {
    let handle = app.clone();
    let runtime = app.state::<AppRuntime>().inner().clone();
    tauri::async_runtime::spawn(sweep::run(runtime, move |expired| {
        tell(&handle, expired);
    }));
}

/// Starts telling of the groups. It ends with the app.
pub(crate) fn group_notices(app: &AppHandle) {
    let handle = app.clone();
    let runtime = app.state::<AppRuntime>().inner().clone();
    tauri::async_runtime::spawn(groups::lifecycle::events::follow(
        runtime,
        move |told| match told {
            GroupTold::Notice(raised) => tell(&handle, raised),
            GroupTold::Updated(updated) => tell(&handle, updated),
        },
    ));
}

/// Starts honouring tokens. It ends with the app.
pub(crate) fn invites(app: &AppHandle) {
    let handle = app.clone();
    let runtime = app.state::<AppRuntime>().inner().clone();
    tauri::async_runtime::spawn(invites::follow(runtime, move |joined| {
        tell(&handle, joined);
    }));
}

/// Puts the link requests in the app's hands, and starts telling of the devices. It ends with the app.
pub(crate) fn devices(app: &AppHandle) {
    app.manage(LinkRequests::default());
    let handle = app.clone();
    let runtime = app.state::<AppRuntime>().inner().clone();
    tauri::async_runtime::spawn(follow_events(runtime, move |event| {
        for told in told(event) {
            match told {
                DeviceTold::Changed(changed) => tell(&handle, changed),
                // Leaving an account can take a while, and holds up no other event.
                DeviceTold::Unlinked(unlinked) => {
                    let handle = handle.clone();
                    tauri::async_runtime::spawn(async move {
                        let accounts = handle.state::<Accounts>();
                        let (runtime, session) =
                            (handle.state::<AppRuntime>(), handle.state::<SessionState>());
                        let id = &unlinked.account_id_hex;
                        accounts.leave_unlinked(&runtime, &session, id).await;
                        tell(&handle, unlinked);
                    });
                }
            }
        }
    }));
}

/// Starts the updater, after the runtime knows its folder. Where there is none, the phase says why.
pub(crate) fn updates(app: &AppHandle) {
    let updates = Arc::new(updater(app, update_source(app)));
    app.manage(UpdatesState(updates.clone()));
    tauri::async_runtime::spawn(updates.run_automatic());
}

/// The updater of this app. The version it says it runs is this crate's, which is the app's: the core's crates have
/// versions of their own.
fn updater<R: Runtime>(
    app: &AppHandle<R>,
    source: Result<Arc<dyn UpdateSource>, UpdatesOff>,
) -> Updates {
    let store = app
        .state::<AppRuntime>()
        .host()
        .app_data()
        .map(UpdatesStore::in_folder);
    let handle = app.clone();
    Updates::new(
        env!("CARGO_PKG_VERSION"),
        source,
        store,
        Box::new(move |status| {
            let status = status.clone();
            tell(&handle, UpdateStatusChanged { status });
        }),
        Box::new(updates::now),
    )
}

#[cfg(all(feature = "updater", desktop))]
fn update_source(app: &AppHandle) -> Result<Arc<dyn UpdateSource>, UpdatesOff> {
    updates::plugin::source(app)
}

#[cfg(not(all(feature = "updater", desktop)))]
fn update_source<R: Runtime>(_app: &AppHandle<R>) -> Result<Arc<dyn UpdateSource>, UpdatesOff> {
    Err(UpdatesOff::NotInBuild)
}

/// Puts the remote signers in the app's hands.
pub(crate) fn remote_signers(app: &AppHandle) {
    app.manage(RemoteSigners::new(
        OFFER_RELAYS
            .iter()
            .map(|relay| (*relay).to_owned())
            .collect(),
    ));
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::runtime::{
        MarmotHost, RuntimeOwner,
        testing::{self, MemorySecretStore},
    };

    /// The updater compares what it finds with the app's version (the one of Cargo.toml and tauri.conf.json, as
    /// `commands::app`'s test holds), not with the version of the crate its code is in.
    #[test]
    fn the_updater_says_the_apps_version() {
        let app = tauri::test::mock_app();
        let owner: AppRuntime = RuntimeOwner::new(MarmotHost::new(
            None,
            testing::config(Vec::new(), MemorySecretStore::default()),
        ));
        app.manage(owner);
        let updates = updater(app.handle(), Err(UpdatesOff::NotInBuild));
        let conf: serde_json::Value =
            serde_json::from_str(include_str!("../tauri.conf.json")).expect("tauri.conf.json");
        assert_eq!(
            Some(updates.status().current_version.as_str()),
            conf["version"].as_str()
        );
    }

    /// Without the feature `updater` (as `npm run test:rust` builds), the app's source is off: not in the build.
    #[cfg(not(feature = "updater"))]
    #[test]
    fn without_the_feature_the_app_has_no_updater() {
        let app = tauri::test::mock_app();
        assert_eq!(
            update_source(app.handle()).err(),
            Some(UpdatesOff::NotInBuild)
        );
    }
}
