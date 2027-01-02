// SPDX-License-Identifier: AGPL-3.0-only
// After whitenoise-ios/whitenoise-ios/Chats/ChatsListView.swift (setArchived, the archive of the row's menu)
//! "Keep muted chats archived" (m-storage, 1.8.10), which White Noise does not have. While the device's setting is on,
//! each chat of the active account that is muted is archived, so that the Archived chip, its count and every device agree.
//! A muted chat that comes back among the chats, because it was unarchived or for any other reason, is archived again.
//! Unmuting does not unarchive: it is the user's to bring back. It runs while the account's scope is open, whether the
//! chat list is on screen or not.

use std::{collections::HashSet, future::Future, sync::Arc, time::Duration};

use marmot_app::{self as app, ChatListWindowSnapshot as Snapshot};
use tokio::sync::watch;

use super::{ChatListCondition, ChatListFilterNode, ChatListView, ChatListViewQuery};
use crate::{
    Core,
    scope::{AccountScope, settings::SettingsStore},
    subscriptions::{Received, SubscriptionSource},
};

/// MDK's largest window: muted chats are few, and the next ones come as these leave it.
const ROWS: usize = 100;

/// How long it waits before it opens the window again after MDK's runtime closed it or could not open it.
const AGAIN: Duration = Duration::from_secs(5);

/// The muted chats among the active ones, which MDK keeps up to date as mutes start and end.
pub fn muted_chats() -> ChatListViewQuery {
    ChatListViewQuery {
        view: ChatListView::Chats,
        filter: vec![ChatListFilterNode::Condition {
            condition: ChatListCondition::Muted,
        }],
    }
}

/// The chats already asked to be archived: each is asked once while it stays among the muted chats, so that a refusal
/// is not asked again in a loop.
#[derive(Default)]
pub struct Archiving {
    asked: HashSet<String>,
}

impl Archiving {
    /// Those of the muted chats `rows` to archive now.
    pub fn due(&mut self, rows: &[app::PresentedChatRow]) -> Vec<String> {
        let present: HashSet<&str> = rows
            .iter()
            .map(|row| row.row.group_id_hex.as_str())
            .collect();
        self.asked.retain(|id| present.contains(id.as_str()));
        rows.iter()
            .filter(|row| row.actions.can_archive && !row.row.archived)
            .map(|row| row.row.group_id_hex.clone())
            .filter(|id| self.asked.insert(id.clone()))
            .collect()
    }
}

/// Archives what `window` shows muted while `on` says the setting is on, as `changes` tells of each change. `open` opens
/// the window of the muted chats; `archive` archives one. It ends when nobody can tell of a change any more.
pub async fn keep_archived<S, O, OF, A, AF>(
    on: impl Fn() -> bool,
    mut changes: watch::Receiver<()>,
    open: O,
    archive: A,
    again: Duration,
) where
    S: SubscriptionSource<Item = Snapshot>,
    O: Fn() -> OF,
    OF: Future<Output = Option<(S, Snapshot)>>,
    A: Fn(String) -> AF,
    AF: Future<Output = ()>,
{
    loop {
        while !on() {
            if changes.changed().await.is_err() {
                return;
            }
        }
        let Some((mut window, first)) = open().await else {
            tokio::time::sleep(again).await;
            continue;
        };
        let mut archiving = Archiving::default();
        for id in archiving.due(&first.rows) {
            archive(id).await;
        }
        loop {
            tokio::select! {
                changed = changes.changed() => {
                    if changed.is_err() {
                        return;
                    }
                    if !on() {
                        break;
                    }
                }
                received = window.recv() => match received {
                    Received::Item(snapshot) => {
                        for id in archiving.due(&snapshot.rows) {
                            archive(id).await;
                        }
                    }
                    Received::Failed(_) => {}
                    Received::Ended(_) => {
                        tokio::time::sleep(again).await;
                        break;
                    }
                },
            }
        }
    }
}

/// Keeps the muted chats of the account of `scope` archived while its scope is open.
pub fn start(core: &Core, scope: &Arc<AccountScope>) {
    let store = SettingsStore::in_folder(core.device_folder());
    let changes = core.settings_changes().follow();
    let account = scope.account().account_ref.clone();
    let (opening, archiving) = (core.clone(), core.clone());
    let (opened_by, archived_by) = (account.clone(), account);
    let open = move || {
        let (core, account) = (opening.clone(), opened_by.clone());
        async move {
            let query = app::ChatListViewQuery::try_from(muted_chats()).ok()?;
            let lease = core.runtime().lease().ok()?;
            let window = lease
                .runtime
                .open_chat_list_window(&account, query, Some(ROWS))
                .await
                .ok()?;
            let first = window.snapshot.clone();
            Some((window, first))
        }
    };
    let archive = move |group_id_hex: String| {
        let (core, account) = (archiving.clone(), archived_by.clone());
        async move {
            // In the background: a suspended runtime is not brought back for it. Nothing to say when it fails: the
            // chat stays among the chats, as it would without the setting.
            if let Ok(lease) = core.runtime().lease() {
                let _ = lease
                    .runtime
                    .set_group_archived(&account, &group_id_hex, true)
                    .await;
            }
        }
    };
    let on = move || store.read().keep_muted_archived;
    scope.own(tokio::spawn(keep_archived(
        on, changes, open, archive, AGAIN,
    )));
}

#[cfg(test)]
#[path = "muted_tests.rs"]
mod tests;
