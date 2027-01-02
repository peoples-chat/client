// SPDX-License-Identifier: AGPL-3.0-only
// Not translated: White Noise offers no backup on its chat list, so it does not look for a first chat
// (whitenoise-ios/whitenoise-ios/Settings/IdentityView.swift has its export).
//! The profile's first real chat, after which the chat list offers the backup (#410, UI spec U8; `identity::backup`): a
//! chat besides the note to self with a message in it, among the newest active or archived chats. It is looked for while
//! the account's scope is open and nothing of it is recorded yet, whatever is on screen, and recorded once.

use std::{future::Future, sync::Arc, time::Duration};

use marmot_app::{self as app, ChatListWindowSnapshot as Snapshot};

use super::{ChatListView, ChatListViewQuery};
use crate::{
    Core,
    backup::{Backups, ProfileBackupChanged, now_ms},
    ports::CoreEvent,
    scope::AccountScope,
    subscriptions::{Received, SubscriptionSource},
};

/// The newest chats are where a first message is: enough rows to look past a note and a few empty invitations.
const LOOKED_AT: usize = 12;

/// How long it waits before it opens the windows again after MDK's runtime closed one or could not open it.
const AGAIN: Duration = Duration::from_secs(5);

/// The views looked in.
pub const VIEWS: [ChatListView; 2] = [ChatListView::Chats, ChatListView::Archived];

/// The ids and stored names of the rows with a message in them: one of them is real unless it is the note to self.
pub fn with_messages(snapshot: &Snapshot) -> Vec<(String, String)> {
    snapshot
        .rows
        .iter()
        .filter(|row| row.row.last_message.is_some())
        .map(|row| (row.row.group_id_hex.clone(), row.row.group_name.clone()))
        .collect()
}

/// Waits until `real` finds a real chat in one of the windows `open` opens, one for each of [`VIEWS`].
pub async fn until_real<S, O, OF, R, RF>(open: O, real: R, again: Duration)
where
    S: SubscriptionSource<Item = Snapshot>,
    O: Fn(ChatListView) -> OF,
    OF: Future<Output = Option<(S, Snapshot)>>,
    R: Fn(Snapshot) -> RF,
    RF: Future<Output = bool>,
{
    loop {
        let [chats, archived] = VIEWS;
        let (Some((mut chats, first_chats)), Some((mut archived, first_archived))) =
            (open(chats).await, open(archived).await)
        else {
            tokio::time::sleep(again).await;
            continue;
        };
        if real(first_chats).await || real(first_archived).await {
            return;
        }
        loop {
            let received = tokio::select! {
                received = chats.recv() => received,
                received = archived.recv() => received,
            };
            match received {
                Received::Item(snapshot) => {
                    if real(snapshot).await {
                        return;
                    }
                }
                Received::Failed(_) => {}
                Received::Ended(_) => {
                    tokio::time::sleep(again).await;
                    break;
                }
            }
        }
    }
}

/// Looks for the first real chat of the account of `scope` while its scope is open, unless one is recorded already or the
/// profile is backed up, and records it. Without a folder nothing can be recorded, so nothing is looked for.
pub fn start(core: &Core, scope: &Arc<AccountScope>) {
    let Some(folder) = core
        .runtime()
        .host()
        .app_data()
        .map(std::path::Path::to_path_buf)
    else {
        return;
    };
    let account = scope.account();
    let (account_ref, account_hex) = (account.account_ref.clone(), account.account_id_hex.clone());
    let record = Backups::in_folder(&folder).of(&account_hex);
    if record.real_chat_at.is_some() || record.backed_up.is_some() {
        return;
    }
    let scope_id = scope.id().wire();
    let (opening, settling, recording) = (core.clone(), core.clone(), core.clone());
    let (opened_by, settled_by) = (account_ref, account_hex.clone());
    let open = move |view: ChatListView| {
        let (core, account) = (opening.clone(), opened_by.clone());
        async move {
            let query = ChatListViewQuery {
                view,
                filter: Vec::new(),
            };
            let query = app::ChatListViewQuery::try_from(query).ok()?;
            let lease = core.runtime().lease().ok()?;
            let window = lease
                .runtime
                .open_chat_list_window(&account, query, Some(LOOKED_AT))
                .await
                .ok()?;
            let first = window.snapshot.clone();
            Some((window, first))
        }
    };
    let real = move |snapshot: Snapshot| {
        let (core, account) = (settling.clone(), settled_by.clone());
        async move {
            let rows = with_messages(&snapshot);
            // A row named "Note to self" is the note only when its members say so: they are read first.
            crate::api::chats::settle_notes(&core, scope_id, &account, rows.clone()).await;
            let known = core.notes_to_self();
            rows.iter().any(|(id, name)| !known.is(&account, id, name))
        }
    };
    scope.own(tokio::spawn(async move {
        until_real(open, real, AGAIN).await;
        let store = Backups::in_folder(&folder);
        let recorded = tokio::task::spawn_blocking({
            let account = account_hex.clone();
            move || store.real_chat(&account, now_ms())
        });
        if let Ok(Ok(true)) = recorded.await {
            recording
                .events()
                .tell(CoreEvent::ProfileBackupChanged(ProfileBackupChanged {
                    account_id_hex: account_hex,
                }));
        }
    }));
}

#[cfg(test)]
#[path = "real_chat_tests.rs"]
mod tests;
