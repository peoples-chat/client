// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise's MDK v0.19.0: crates/marmot-uniffi/src/lib.rs (timeline queries), conversions/common.rs
// (membership, tags) and conversions/mod.rs (counts, redaction).
//! What several areas need to put data on the wire.

use marmot_app::{TimelineAttachmentType, TimelinePagination};
use serde::{Deserialize, Deserializer, Serialize, Serializer, de::Error};
use specta::Type;

use crate::{
    error::CommandError,
    ids::{normalize_member_ref, optional_group_id_hex, optional_message_id_hex},
};

/// Gives a type a `Debug` that shows its name only. For types that hold text, keys, paths or bytes.
macro_rules! redact {
    ($type:ty) => {
        impl std::fmt::Debug for $type {
            fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
                formatter
                    .debug_struct(stringify!($type))
                    .finish_non_exhaustive()
            }
        }
    };
}
#[allow(unused_imports)] // for the areas to come
pub(crate) use redact;

/// A count that is only shown: the largest `u32` when it does not fit.
pub fn saturating_u32(value: usize) -> u32 {
    u32::try_from(value).unwrap_or(u32::MAX)
}

/// A `u64` as decimal text, for epochs, sequences and revisions: JavaScript numbers are exact only up to 2^53.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Type)]
#[specta(transparent)]
pub struct U64Text(#[specta(type = String)] pub u64);

impl std::fmt::Display for U64Text {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        self.0.fmt(formatter)
    }
}

impl Serialize for U64Text {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.collect_str(&self.0)
    }
}

impl<'de> Deserialize<'de> for U64Text {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        String::deserialize(deserializer)?
            .parse()
            .map(Self)
            .map_err(|_| D::Error::custom("expected a whole number as text"))
    }
}

/// The account's own membership in a group.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum SelfMembership {
    Member,
    /// It left, or declined the invitation.
    Left,
    /// Another member removed it.
    Removed,
    /// This device was removed while another device of the account stays. Not shown as "removed from the group".
    DeviceRemoved,
}

impl From<marmot_app::SelfMembership> for SelfMembership {
    fn from(value: marmot_app::SelfMembership) -> Self {
        use marmot_app::SelfMembership as Native;
        match value {
            Native::Member => Self::Member,
            Native::Left => Self::Left,
            Native::Removed => Self::Removed,
            Native::DeviceRemoved => Self::DeviceRemoved,
        }
    }
}

/// One Nostr tag of a message, such as `["e", "<id>"]`.
#[derive(Clone, PartialEq, Eq, Serialize, Type)]
pub struct MessageTag {
    pub values: Vec<String>,
}
redact!(MessageTag);

pub fn message_tags(tags: Vec<Vec<String>>) -> Vec<MessageTag> {
    tags.into_iter()
        .map(|values| MessageTag { values })
        .collect()
}

/// Which attachments a message must have to be found.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum TimelineAttachmentFilter {
    /// With or without one.
    #[default]
    Any,
    Image,
    Video,
    Audio,
    File,
    /// Any attachment, but at least one.
    Attachment,
}

/// A search for messages, or a page of them. Times are Unix seconds.
#[derive(Clone, Default, Deserialize, Type)]
#[serde(rename_all = "camelCase", default)]
pub struct TimelineMessageQuery {
    /// The chat to look in; all of them when absent or blank.
    pub group_id_hex: Option<String>,
    pub search: Option<String>,
    /// A person in any form `normalize_member_ref` takes.
    pub sender: Option<String>,
    #[specta(type = Option<u32>)]
    pub since: Option<u64>,
    #[specta(type = Option<u32>)]
    pub until: Option<u64>,
    pub attachment_type: TimelineAttachmentFilter,
    pub search_wall_clock: bool,
    pub cursor_group_id: Option<String>,
    #[specta(type = Option<u32>)]
    pub before: Option<u64>,
    pub before_message_id: Option<String>,
    #[specta(type = Option<u32>)]
    pub after: Option<u64>,
    pub after_message_id: Option<String>,
    pub limit: Option<u32>,
}
redact!(TimelineMessageQuery);

impl TryFrom<TimelineMessageQuery> for marmot_app::TimelineMessageQuery {
    type Error = CommandError;

    fn try_from(query: TimelineMessageQuery) -> Result<Self, CommandError> {
        Ok(Self {
            group_id_hex: optional_group_id_hex(query.group_id_hex)?,
            search: query.search.and_then(|value| {
                let value = value.trim().to_owned();
                (!value.is_empty()).then_some(value)
            }),
            sender: query
                .sender
                .map(|sender| normalize_member_ref(&sender).map(|member| member.account_id_hex))
                .transpose()?,
            since: query.since,
            until: query.until,
            attachment_type: match query.attachment_type {
                TimelineAttachmentFilter::Any => TimelineAttachmentType::Any,
                TimelineAttachmentFilter::Image => TimelineAttachmentType::Image,
                TimelineAttachmentFilter::Video => TimelineAttachmentType::Video,
                TimelineAttachmentFilter::Audio => TimelineAttachmentType::Audio,
                TimelineAttachmentFilter::File => TimelineAttachmentType::File,
                TimelineAttachmentFilter::Attachment => TimelineAttachmentType::Attachment,
            },
            search_wall_clock: query.search_wall_clock,
            cursor_group_id: optional_group_id_hex(query.cursor_group_id)?,
            pagination: TimelinePagination {
                before: query.before,
                before_message_id: optional_message_id_hex(query.before_message_id)?,
                before_inclusive: false,
                after: query.after,
                after_message_id: optional_message_id_hex(query.after_message_id)?,
                limit: query.limit.map(|value| value as usize),
            },
        })
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    fn native(query: serde_json::Value) -> Result<marmot_app::TimelineMessageQuery, CommandError> {
        serde_json::from_value::<TimelineMessageQuery>(query)
            .expect("the query's shape")
            .try_into()
    }

    #[test]
    fn counts_saturate_instead_of_wrapping() {
        assert_eq!(saturating_u32(1), 1);
        assert_eq!(saturating_u32(u32::MAX as usize), u32::MAX);
        assert_eq!(saturating_u32(usize::MAX), u32::MAX);
    }

    #[test]
    fn large_numbers_cross_as_text_and_come_back() {
        let text = serde_json::to_string(&U64Text(u64::MAX)).expect("serialise");
        assert_eq!(text, "\"18446744073709551615\"");
        assert_eq!(
            serde_json::from_str::<U64Text>(&text).expect("parse"),
            U64Text(u64::MAX)
        );
        for bad in ["\"-1\"", "\"1.5\"", "\"\"", "1", "\"18446744073709551616\""] {
            assert!(serde_json::from_str::<U64Text>(bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn membership_keeps_an_accounts_departure_apart_from_a_devices_removal() {
        use marmot_app::SelfMembership as Native;
        for (native, wire) in [
            (Native::Member, "member"),
            (Native::Left, "left"),
            (Native::Removed, "removed"),
            (Native::DeviceRemoved, "deviceRemoved"),
        ] {
            assert_eq!(
                serde_json::to_value(SelfMembership::from(native)).expect("serialise"),
                wire
            );
        }
    }

    #[test]
    fn tags_keep_their_order() {
        let tags = message_tags(vec![vec!["e".into(), "id".into()], vec![]]);
        assert_eq!(
            serde_json::to_value(&tags).expect("serialise"),
            json!([{ "values": ["e", "id"] }, { "values": [] }])
        );
    }

    #[test]
    fn an_empty_query_asks_for_everything() {
        let query = native(json!({})).expect("query");
        assert!(query.group_id_hex.is_none() && query.search.is_none() && query.sender.is_none());
        assert!(query.since.is_none() && query.until.is_none() && query.cursor_group_id.is_none());
        assert_eq!(query.attachment_type, TimelineAttachmentType::Any);
        assert!(!query.search_wall_clock && !query.pagination.before_inclusive);
        assert!(query.pagination.before.is_none() && query.pagination.after.is_none());
        assert!(query.pagination.limit.is_none());
        assert!(
            native(json!({ "search": "  " }))
                .expect("query")
                .search
                .is_none()
        );
    }

    #[test]
    fn a_full_query_is_trimmed_and_put_in_one_form() {
        let query = native(json!({
            "groupIdHex": format!(" {} ", "AB".repeat(16)),
            "search": "  needle  ",
            "sender": " 79BE667EF9DCBBAC55A06295CE870B07029BFCDB2DCE28D959F2815B16F81798 ",
            "since": 200,
            "until": 600,
            "attachmentType": "attachment",
            "searchWallClock": true,
            "cursorGroupId": " ABCD ",
            "before": 501,
            "beforeMessageId": format!(" {} ", "CD".repeat(32)),
            "after": 201,
            "afterMessageId": format!(" {} ", "EF".repeat(32)),
            "limit": 42,
        }))
        .expect("query");
        assert_eq!(query.group_id_hex, Some("ab".repeat(16)));
        assert_eq!(query.search.as_deref(), Some("needle"));
        assert_eq!(
            query.sender.as_deref(),
            Some("79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798")
        );
        assert_eq!((query.since, query.until), (Some(200), Some(600)));
        assert_eq!(query.attachment_type, TimelineAttachmentType::Attachment);
        assert!(query.search_wall_clock);
        assert_eq!(query.cursor_group_id.as_deref(), Some("abcd"));
        let page = query.pagination;
        assert_eq!((page.before, page.after), (Some(501), Some(201)));
        assert_eq!(page.before_message_id, Some("cd".repeat(32)));
        assert_eq!(page.after_message_id, Some("ef".repeat(32)));
        assert_eq!(page.limit, Some(42));
        assert!(!page.before_inclusive);
    }

    #[test]
    fn bad_queries_are_refused() {
        for (query, code) in [
            (json!({ "sender": "not-a-public-key" }), "InvalidIdentity"),
            (json!({ "groupIdHex": "not-hex" }), "InvalidHex"),
            (json!({ "cursorGroupId": "not-hex" }), "InvalidHex"),
            (json!({ "beforeMessageId": "abcd" }), "InvalidHex"),
            (json!({ "afterMessageId": "abcd" }), "InvalidHex"),
        ] {
            assert_eq!(native(query).expect_err("refused").code(), code);
        }
    }

    #[test]
    fn every_attachment_filter_has_its_own_meaning() {
        for (wire, expected) in [
            ("any", TimelineAttachmentType::Any),
            ("image", TimelineAttachmentType::Image),
            ("video", TimelineAttachmentType::Video),
            ("audio", TimelineAttachmentType::Audio),
            ("file", TimelineAttachmentType::File),
            ("attachment", TimelineAttachmentType::Attachment),
        ] {
            let query = native(json!({ "attachmentType": wire })).expect("query");
            assert_eq!(query.attachment_type, expected);
        }
        let unknown =
            serde_json::from_value::<TimelineMessageQuery>(json!({ "attachmentType": 6 }));
        assert!(unknown.is_err());
    }

    #[test]
    fn searched_text_and_tags_are_not_in_debug_output() {
        let query = TimelineMessageQuery {
            search: Some("PRIVATE".into()),
            ..Default::default()
        };
        let tag = MessageTag {
            values: vec!["PRIVATE".into()],
        };
        assert_eq!(
            format!("{query:?} {tag:?}"),
            "TimelineMessageQuery { .. } MessageTag { .. }"
        );
    }
}
