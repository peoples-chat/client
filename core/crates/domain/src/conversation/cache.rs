// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise's MDK v0.19.0: crates/marmot-uniffi/src/conversions/conversation_window.rs
// (ConversationConversionCache).
//! The rows of a window as they were converted last. A row that did not change is not converted again, and text that did
//! not change is not parsed again.

use std::collections::{HashMap, HashSet};

use marmot_app as app;

use super::{
    markdown::message_body,
    timeline::{TimelineMessageRecord, custom_tags, presented, sticker},
};

struct CachedRow {
    /// The row without what a window does not show: most tags, and who reacted.
    source: app::TimelineMessageRecord,
    /// Read from all tags. Without a sticker the kept tags can be the same as with one.
    sticker: Option<app::AppStickerRef>,
    converted: TimelineMessageRecord,
}

#[derive(Default)]
pub(super) struct ConversionCache {
    rows: HashMap<String, CachedRow>,
    /// The account that reads the window.
    own: Option<String>,
    #[cfg(test)]
    pub(super) conversions: usize,
    #[cfg(test)]
    pub(super) parses: usize,
}

impl ConversionCache {
    pub(super) fn for_account(own: Option<String>) -> Self {
        Self {
            own,
            ..Self::default()
        }
    }

    /// The row as a window shows it, and whether it is another one than the last time.
    pub(super) fn row(
        &mut self,
        row: &app::TimelineMessageRecord,
        trusted: bool,
    ) -> (&TimelineMessageRecord, bool) {
        let sticker = sticker(row);
        let same = self.rows.get(&row.message_id_hex).is_some_and(|cached| {
            cached.sticker == sticker
                && visible_key(&cached.source, true) == visible_key(row, trusted)
        });
        if !same {
            let converted = self.convert(row, trusted, sticker);
            self.rows.insert(row.message_id_hex.clone(), converted);
        }
        (&self.rows[&row.message_id_hex].converted, !same)
    }

    /// Forgets the rows that are no longer in the window.
    pub(super) fn retain(&mut self, ids: &HashSet<&str>) {
        self.rows.retain(|id, _| ids.contains(id.as_str()));
    }

    fn convert(
        &mut self,
        row: &app::TimelineMessageRecord,
        trusted: bool,
        sticker: Option<app::AppStickerRef>,
    ) -> CachedRow {
        let source = stripped(row, trusted);
        let parsed = self
            .rows
            .get(&row.message_id_hex)
            .filter(|cached| {
                cached.source.kind == row.kind && cached.source.plaintext == row.plaintext
            })
            .map(|cached| cached.converted.body.clone());
        #[cfg(test)]
        {
            self.conversions += 1;
            self.parses += usize::from(parsed.is_none());
        }
        let body = parsed.unwrap_or_else(|| message_body(row.kind, &row.tags, &row.plaintext));
        CachedRow {
            converted: presented(&source, trusted, body, sticker.clone(), self.own.as_deref()),
            source,
            sticker,
        }
    }

    #[cfg(test)]
    pub(super) fn source(&self, id: &str) -> Option<&app::TimelineMessageRecord> {
        self.rows.get(id).map(|row| &row.source)
    }
}

fn stripped(row: &app::TimelineMessageRecord, trusted: bool) -> app::TimelineMessageRecord {
    app::TimelineMessageRecord {
        client_token: row.client_token.clone(),
        message_id_hex: row.message_id_hex.clone(),
        source_message_id_hex: row.source_message_id_hex.clone(),
        source_epoch: row.source_epoch,
        retention_seconds: row.retention_seconds,
        retention_expires_at: row.retention_expires_at,
        direction: row.direction.clone(),
        group_id_hex: row.group_id_hex.clone(),
        sender: row.sender.clone(),
        plaintext: row.plaintext.clone(),
        kind: row.kind,
        tags: custom_tags(row).into_owned(),
        timeline_at: row.timeline_at,
        received_at: row.received_at,
        reply_to_message_id_hex: row.reply_to_message_id_hex.clone(),
        reply_preview: row.reply_preview.clone(),
        thread: row.thread.clone(),
        media: row.media.clone(),
        group_system: row.group_system.clone().filter(|_| trusted),
        poll: row.poll.clone(),
        reactions: Default::default(),
        edit: row.edit.clone(),
        has_reports: row.has_reports,
        deleted: row.deleted,
        deletion_source: row.deletion_source,
        deleted_by_message_id_hex: row.deleted_by_message_id_hex.clone(),
        invalidation_status: row.invalidation_status.clone(),
        recipient_confirmed: row.recipient_confirmed,
        imported_from: row.imported_from.clone(),
        history_import_provenance: row.history_import_provenance.clone(),
        agent_item: row.agent_item.clone(),
        agent_item_first_event_missing: row.agent_item_first_event_missing,
        timeline_order_seq: row.timeline_order_seq,
        lineage_hop_index: row.lineage_hop_index,
    }
}

/// What a window shows of a row. All fields are named, so that a new one in MDK does not compile until it is decided.
fn visible_key(row: &app::TimelineMessageRecord, trusted: bool) -> impl PartialEq + '_ {
    let app::TimelineMessageRecord {
        client_token,
        message_id_hex,
        source_message_id_hex,
        source_epoch,
        retention_seconds,
        retention_expires_at,
        direction,
        group_id_hex,
        sender,
        plaintext,
        kind,
        tags: _,
        timeline_at,
        received_at,
        reply_to_message_id_hex,
        reply_preview,
        thread,
        media,
        group_system,
        poll,
        reactions: _,
        edit,
        has_reports,
        deleted,
        deleted_by_message_id_hex,
        deletion_source,
        invalidation_status,
        recipient_confirmed,
        imported_from,
        history_import_provenance,
        // Agent items (kind 1201, new in MDK after v0.19.0): the app shows none; a change to one is still a change.
        agent_item,
        agent_item_first_event_missing,
        timeline_order_seq,
        lineage_hop_index,
    } = row;
    (
        (
            message_id_hex,
            client_token,
            source_message_id_hex,
            source_epoch,
            retention_seconds,
            retention_expires_at,
            direction,
            group_id_hex,
            sender,
            plaintext,
            kind,
        ),
        (
            timeline_at,
            received_at,
            reply_to_message_id_hex,
            reply_preview,
            media,
            edit,
            has_reports,
            deleted,
            deleted_by_message_id_hex,
            deletion_source,
            invalidation_status,
        ),
        (
            custom_tags(row),
            group_system.as_ref().filter(|_| trusted),
            poll,
            recipient_confirmed,
            imported_from,
            history_import_provenance,
            thread,
        ),
        (
            agent_item,
            agent_item_first_event_missing,
            timeline_order_seq,
            lineage_hop_index,
        ),
    )
}
