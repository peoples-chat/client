// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise's MDK v0.19.0: crates/marmot-uniffi/src/conversions/chat_window.rs (snapshots). The
// difference between two snapshots is ours.
//! A window over the chat list, sent as what changed in it.

use std::collections::{BTreeMap, HashMap};

use marmot_app as app;
use serde::{Deserialize, Serialize};
use specta::Type;

use super::{
    query::{ChatListView, into_native},
    row::PresentedChatRow,
    saying::RowNames,
};
use crate::ipc::{U64Text, redact, saturating_u32};
use crate::radio::overlay::{ChatOverlay, RowRadio};

into_native! {
    ChatListPageDirection { Forward, Backward }
}

/// Where the row the user is looking at is in the new window. `index` is its place in `order`.
#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum ChatListAnchorOutcome {
    /// No anchor: the window starts at the top of the list.
    Top,
    Retained {
        group_id_hex: String,
        index: u32,
    },
    /// The anchor left the list; this is the nearest row that stayed.
    Recovered {
        group_id_hex: String,
        index: u32,
    },
    /// The anchor left the list, and so did every row around it.
    Reset,
}
redact!(ChatListAnchorOutcome);

impl From<app::ChatListAnchorOutcome> for ChatListAnchorOutcome {
    fn from(value: app::ChatListAnchorOutcome) -> Self {
        use app::ChatListAnchorOutcome as Native;
        match value {
            Native::Top => Self::Top,
            Native::Reset => Self::Reset,
            Native::Retained {
                group_id_hex,
                index,
            } => Self::Retained {
                group_id_hex,
                index: saturating_u32(index),
            },
            Native::Recovered {
                group_id_hex,
                index,
            } => Self::Recovered {
                group_id_hex,
                index: saturating_u32(index),
            },
        }
    }
}

/// A window's new state, as what is different from the one before. The first has every row in `upserts`.
#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ChatListWindowUpdate {
    pub subscription_generation: String,
    /// What the window's commands take.
    pub sequence: U64Text,
    /// The query's view.
    pub view: ChatListView,
    /// The group ids of all rows, top to bottom.
    pub order: Vec<String>,
    /// The rows that are new or changed, in the window's order.
    pub upserts: Vec<PresentedChatRow>,
    /// The rows that are no longer in the window.
    pub removed: Vec<String>,
    pub has_more_before: bool,
    pub has_more_after: bool,
    pub anchor: ChatListAnchorOutcome,
}
redact!(ChatListWindowUpdate);

/// What a window's front end has. Every snapshot is given to it once, in order.
#[derive(Default)]
pub struct ChatListDiff {
    sent: HashMap<String, PresentedChatRow>,
}

impl ChatListDiff {
    pub fn update(&mut self, snapshot: app::ChatListWindowSnapshot) -> ChatListWindowUpdate {
        self.update_with(
            snapshot,
            &BTreeMap::new(),
            &|_, _| false,
            &RowNames::default(),
        )
    }

    /// MDK's rows as the account is shown them ([`PresentedChatRow::shown`]): with the radio's messages of each chat laid
    /// over them (`radio`, by the chat's id), marked when `note` says a row (its id and stored name) is the account's
    /// note to self, and named by `names`. A row is sent again when what is sent of it changed.
    pub fn update_with(
        &mut self,
        snapshot: app::ChatListWindowSnapshot,
        radio: &BTreeMap<String, ChatOverlay>,
        note: &dyn Fn(&str, &str) -> bool,
        names: &RowNames,
    ) -> ChatListWindowUpdate {
        let mut before = std::mem::take(&mut self.sent);
        let mut order = Vec::with_capacity(snapshot.rows.len());
        let mut upserts = Vec::new();
        for row in snapshot.rows {
            let id = row.row.group_id_hex.clone();
            let row_radio = radio
                .get(&id)
                .map(|overlay| {
                    let last = row.row.last_message.as_ref();
                    RowRadio::new(
                        overlay,
                        last.map(|last| (last.message_id_hex.as_str(), last.timeline_at)),
                        row.row.last_read_timeline_at,
                    )
                })
                .unwrap_or_default();
            let note_to_self = note(&id, &row.row.group_name);
            let presented = PresentedChatRow::shown(row, &row_radio, note_to_self, names);
            let same = before
                .remove(&id)
                .is_some_and(|earlier| same_content(earlier, &presented));
            if !same {
                upserts.push(presented.clone());
            }
            order.push(id.clone());
            self.sent.insert(id, presented);
        }
        let mut removed: Vec<String> = before.into_keys().collect();
        removed.sort_unstable();
        ChatListWindowUpdate {
            subscription_generation: snapshot.subscription_generation,
            sequence: U64Text(snapshot.sequence),
            view: snapshot.view.into(),
            order,
            upserts,
            removed,
            has_more_before: snapshot.has_more_before,
            has_more_after: snapshot.has_more_after,
            anchor: snapshot.anchor.into(),
        }
    }
}

/// MDK stamps `updated_at` each time it writes a row, also when nothing in it changed.
fn same_content(mut earlier: PresentedChatRow, row: &PresentedChatRow) -> bool {
    earlier.row.updated_at = row.row.updated_at;
    earlier == *row
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;
    use crate::chats::list::{presented_row, saying::ChatTitle};

    fn snapshot(sequence: u64, rows: Vec<app::PresentedChatRow>) -> app::ChatListWindowSnapshot {
        app::ChatListWindowSnapshot {
            subscription_generation: "generation".into(),
            sequence,
            view: app::ChatListView::Chats,
            rows,
            has_more_before: false,
            has_more_after: true,
            anchor: app::ChatListAnchorOutcome::Top,
        }
    }

    fn rows(ids: &[&str]) -> Vec<app::PresentedChatRow> {
        ids.iter().map(|id| presented_row(id)).collect()
    }

    fn ids(update: &ChatListWindowUpdate) -> Vec<&str> {
        update
            .upserts
            .iter()
            .map(|row| row.row.group_id_hex.as_str())
            .collect()
    }

    #[test]
    fn the_first_update_is_the_whole_window() {
        let update = ChatListDiff::default().update(snapshot(u64::MAX, rows(&["b", "a"])));
        assert_eq!(update.order, ["b", "a"]);
        assert_eq!(ids(&update), ["b", "a"]);
        assert!(update.removed.is_empty());
        let wire = serde_json::to_value(&update).expect("serialise");
        assert_eq!(wire["subscriptionGeneration"], "generation");
        assert_eq!(wire["sequence"], u64::MAX.to_string(), "exact as text");
        assert_eq!(wire["view"], "chats");
        assert_eq!(wire["hasMoreAfter"], true);
        assert_eq!(wire["hasMoreBefore"], false);
    }

    #[test]
    fn later_updates_have_new_and_changed_rows_only() {
        let mut diff = ChatListDiff::default();
        diff.update(snapshot(0, rows(&["a", "b", "c"])));
        let mut next = rows(&["d", "b", "a"]);
        next[1].row.muted = true;
        let update = diff.update(snapshot(1, next.clone()));
        assert_eq!(update.order, ["d", "b", "a"]);
        assert_eq!(ids(&update), ["d", "b"]);
        assert_eq!(update.removed, ["c"]);

        let again = diff.update(snapshot(2, next));
        assert!(again.upserts.is_empty() && again.removed.is_empty());
        assert_eq!(again.order.len(), 3);

        let back = diff.update(snapshot(3, rows(&["c"])));
        assert_eq!(ids(&back), ["c"], "a row that left is sent again");
        assert_eq!(back.removed, ["a", "b", "d"]);
        let empty = diff.update(snapshot(4, Vec::new()));
        assert_eq!(empty.removed, ["c"]);
        assert!(empty.order.is_empty());
    }

    #[test]
    fn moving_rows_sends_the_order_only() {
        let mut diff = ChatListDiff::default();
        diff.update(snapshot(0, rows(&["a", "b"])));
        let update = diff.update(snapshot(1, rows(&["b", "a"])));
        assert_eq!(update.order, ["b", "a"]);
        assert!(update.upserts.is_empty() && update.removed.is_empty());
    }

    #[test]
    fn a_row_is_marked_as_the_note_to_self_and_sent_again_when_that_changes() {
        let mut diff = ChatListDiff::default();
        let none = |_: &str, _: &str| false;
        let nobody = RowNames::default();
        let mut shown = |sequence, note: &dyn Fn(&str, &str) -> bool| {
            diff.update_with(
                snapshot(sequence, rows(&["a", "b"])),
                &BTreeMap::new(),
                note,
                &nobody,
            )
        };
        let first = shown(0, &none);
        assert!(first.upserts.iter().all(|row| !row.note_to_self));
        let note = |id: &str, _: &str| id == "a";
        let update = shown(1, &note);
        assert_eq!(ids(&update), ["a"]);
        assert!(update.upserts[0].note_to_self);
        assert!(shown(2, &note).upserts.is_empty());
        let wire = serde_json::to_value(&update.upserts[0]).expect("serialise");
        assert_eq!(wire["noteToSelf"], true);
    }

    #[test]
    fn a_row_is_sent_again_when_the_account_renames_its_other_person() {
        let mut diff = ChatListDiff::default();
        let mut direct = rows(&["a"]);
        direct[0].presentation.title_source = app::PresentationSource::PeerProfile;
        direct[0].presentation.peer_id = Some("cd".repeat(32));
        let none = |_: &str, _: &str| false;
        let own = "ab".repeat(32);
        let mut shown = |sequence, names: &RowNames| {
            diff.update_with(
                snapshot(sequence, direct.clone()),
                &BTreeMap::new(),
                &none,
                names,
            )
        };
        let first = shown(0, &RowNames::new(&own, BTreeMap::new()));
        assert!(matches!(first.upserts[0].title, ChatTitle::Named { .. }));
        let mum = RowNames::new(&own, BTreeMap::from([("cd".repeat(32), "Mum".to_owned())]));
        let renamed = shown(1, &mum);
        assert_eq!(
            renamed.upserts[0].title,
            ChatTitle::Nickname {
                name: "Mum".to_owned()
            }
        );
        assert!(shown(2, &mum).upserts.is_empty());
    }

    #[test]
    fn every_part_of_a_row_counts_except_the_time_it_was_written() {
        let mut diff = ChatListDiff::default();
        diff.update(snapshot(0, rows(&["a"])));
        let mut stamped = rows(&["a"]);
        stamped[0].row.updated_at += 1;
        assert!(diff.update(snapshot(1, stamped)).upserts.is_empty());
        let changes: [fn(&mut app::PresentedChatRow); 4] = [
            |row| row.preview = app::SelectedChatPreview::Invitation,
            |row| row.actions.can_pin = true,
            |row| row.presentation.peer_id = Some("peer".into()),
            |row| row.row.unread_count = 1,
        ];
        for change in changes {
            let mut diff = ChatListDiff::default();
            diff.update(snapshot(0, rows(&["a"])));
            let mut changed = rows(&["a"]);
            change(&mut changed[0]);
            assert_eq!(ids(&diff.update(snapshot(1, changed))), ["a"]);
        }
    }

    #[test]
    fn every_anchor_outcome_keeps_its_row() {
        use app::ChatListAnchorOutcome as Native;
        for (native, wire) in [
            (Native::Top, json!({ "type": "top" })),
            (Native::Reset, json!({ "type": "reset" })),
            (
                Native::Retained {
                    group_id_hex: "ab".into(),
                    index: 1,
                },
                json!({ "type": "retained", "groupIdHex": "ab", "index": 1 }),
            ),
            (
                Native::Recovered {
                    group_id_hex: "ab".into(),
                    index: usize::MAX,
                },
                json!({ "type": "recovered", "groupIdHex": "ab", "index": u32::MAX }),
            ),
        ] {
            let outcome = ChatListAnchorOutcome::from(native);
            assert_eq!(serde_json::to_value(&outcome).expect("serialise"), wire);
            assert_eq!(format!("{outcome:?}"), "ChatListAnchorOutcome { .. }");
        }
    }
}
