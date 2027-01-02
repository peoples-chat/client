// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise's MDK v0.19.0: crates/marmot-uniffi/src/conversions/chat_window.rs (queries)
//! What a chat list is asked for: one of MDK's views, narrowed by a filter.

use marmot_app as app;
use serde::{Deserialize, Serialize};
use specta::Type;

use crate::{error::CommandError, ipc::redact};

/// An enum that is the same in MDK, converted into it.
macro_rules! into_native {
    ($(#[$meta:meta])* $name:ident { $($(#[$variant_meta:meta])* $variant:ident),+ $(,)? }) => {
        $(#[$meta])*
        #[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
        #[serde(rename_all = "camelCase")]
        pub enum $name { $($(#[$variant_meta])* $variant),+ }

        impl From<$name> for app::$name {
            fn from(value: $name) -> Self {
                match value { $($name::$variant => Self::$variant),+ }
            }
        }

        impl From<app::$name> for $name {
            fn from(value: app::$name) -> Self {
                match value { $(app::$name::$variant => Self::$variant),+ }
            }
        }
    };
}
pub(super) use into_native;

into_native! {
    ChatListView { Chats, Unread, Archived, Left }
}

into_native! {
    /// Chat facts a filter can test. Each matches what the presented row shows.
    ChatListCondition {
        /// Neither archived nor departed, including invitations.
        Active,
        /// Archived and not departed.
        Archived,
        /// Departed, disbanded, or with a leave or disband outstanding.
        Left,
        /// An invitation not yet accepted or declined.
        PendingInvite,
        /// Shows an unread badge: unread messages or a manual mark. Never an invitation or a left chat.
        Unread,
        /// Unread because the user marked it so.
        ManualUnread,
        /// Unread with an unread mention of this account.
        Mention,
        Pinned,
        /// A leave request is still outstanding.
        PendingLeave,
        /// A local or inbound disband awaits convergence.
        Disbanding,
        /// A draft with non-blank text or an attachment.
        HasDraft,
        /// The last message shows a pending send.
        PendingSend,
        /// The last message shows a failed send.
        FailedSend,
        /// A one-to-one chat. One whose kind is still unknown never matches.
        Direct,
        /// A group chat. One whose kind is still unknown never matches.
        Group,
        /// Muted now. A live window testing it updates when a mute expires.
        Muted,
    }
}

/// A view narrowed by an optional filter, matched over every chat in the view before paging. Windows, select-all and
/// revalidation all take it, so list, count and selection agree.
#[derive(Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ChatListViewQuery {
    pub view: ChatListView,
    /// The filter as a flat list; empty is the whole view. Node 0 is the root, and every other node is the child of
    /// exactly one node before it. At most 64 nodes, 8 levels, 500 group ids and 1024 bytes of text in all.
    pub filter: Vec<ChatListFilterNode>,
}
redact!(ChatListViewQuery);

/// Children are indices into the query's list. An empty `all` matches every chat in the view; an empty `any` none.
#[derive(Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum ChatListFilterNode {
    All {
        children: Vec<u32>,
    },
    Any {
        children: Vec<u32>,
    },
    Not {
        child: u32,
    },
    Condition {
        condition: ChatListCondition,
    },
    /// Chats whose group id is listed (hex, any case). Never adds a chat from outside the view.
    GroupIds {
        group_ids: Vec<String>,
    },
    /// Chats whose title, group name, description or direct peer's profile name contains the text. Blank text matches
    /// nothing. Fails with `ChatPresentationNotReady` while MDK still prepares a chat in the view.
    Text {
        text: String,
    },
    /// Chats with a visible message that contains the text. A window refuses it (`messageTextInWindow`).
    MessageText {
        text: String,
    },
}
redact!(ChatListFilterNode);

impl TryFrom<ChatListViewQuery> for app::ChatListViewQuery {
    type Error = CommandError;

    fn try_from(query: ChatListViewQuery) -> Result<Self, CommandError> {
        use app::ChatListFilterNode as Native;
        let nodes = query
            .filter
            .into_iter()
            .map(|node| match node {
                ChatListFilterNode::All { children } => Native::All(children),
                ChatListFilterNode::Any { children } => Native::Any(children),
                ChatListFilterNode::Not { child } => Native::Not(child),
                ChatListFilterNode::Condition { condition } => Native::Condition(condition.into()),
                ChatListFilterNode::GroupIds { group_ids } => Native::GroupIds(group_ids),
                ChatListFilterNode::Text { text } => Native::Text(text),
                ChatListFilterNode::MessageText { text } => Native::MessageText(text),
            })
            .collect();
        Ok(Self {
            view: query.view.into(),
            filter: app::ChatListFilter::from_nodes(nodes).map_err(invalid_query)?,
        })
    }
}

fn invalid_query(reason: app::ChatListQueryError) -> CommandError {
    CommandError::InvalidChatListQuery {
        reason: reason.into(),
    }
}

#[cfg(test)]
mod tests {
    use serde_json::{Value, json};

    use super::*;

    fn native(query: Value) -> Result<app::ChatListViewQuery, CommandError> {
        serde_json::from_value::<ChatListViewQuery>(query)
            .expect("the query's shape")
            .try_into()
    }

    fn refusal(filter: Value) -> Value {
        // A filter that is too large is refused when it is run, with the same error.
        let error = native(json!({ "view": "chats", "filter": filter }))
            .and_then(|query| query.validate().map_err(invalid_query))
            .expect_err("refused");
        let error = serde_json::to_value(error).expect("serialise");
        assert_eq!(error["code"], "InvalidChatListQuery");
        error["reason"].clone()
    }

    #[test]
    fn every_view_and_condition_keeps_its_meaning() {
        for (wire, expected) in [
            ("chats", app::ChatListView::Chats),
            ("unread", app::ChatListView::Unread),
            ("archived", app::ChatListView::Archived),
            ("left", app::ChatListView::Left),
        ] {
            let query = native(json!({ "view": wire, "filter": [] })).expect("query");
            assert_eq!(query.view, expected);
            assert!(query.filter.is_none(), "an empty list is no filter");
        }
        use app::ChatListCondition as Native;
        for (wire, expected) in [
            ("active", Native::Active),
            ("archived", Native::Archived),
            ("left", Native::Left),
            ("pendingInvite", Native::PendingInvite),
            ("unread", Native::Unread),
            ("manualUnread", Native::ManualUnread),
            ("mention", Native::Mention),
            ("pinned", Native::Pinned),
            ("pendingLeave", Native::PendingLeave),
            ("disbanding", Native::Disbanding),
            ("hasDraft", Native::HasDraft),
            ("pendingSend", Native::PendingSend),
            ("failedSend", Native::FailedSend),
            ("direct", Native::Direct),
            ("group", Native::Group),
            ("muted", Native::Muted),
        ] {
            let query = native(json!({
                "view": "chats",
                "filter": [{ "type": "condition", "condition": wire }],
            }))
            .expect("query");
            assert!(query.references(expected), "{wire}");
        }
    }

    #[test]
    fn a_node_list_becomes_a_filter() {
        let query = native(json!({
            "view": "chats",
            "filter": [
                { "type": "all", "children": [1, 2] },
                { "type": "not", "child": 3 },
                { "type": "any", "children": [4, 5] },
                { "type": "groupIds", "groupIds": ["AB"] },
                { "type": "text", "text": "lunch" },
                { "type": "messageText", "text": "lunch" },
            ],
        }))
        .expect("query");
        assert!(query.references_text());
        assert!(matches!(
            query.validate_for_window(),
            Err(app::ChatListQueryError::MessageTextInWindow)
        ));
    }

    #[test]
    fn malformed_filters_say_why() {
        let pinned = json!({ "type": "condition", "condition": "pinned" });
        for (filter, reason) in [
            (
                json!([{ "type": "all", "children": [1, 1] }, pinned]),
                "sharedChild",
            ),
            (
                json!([{ "type": "all", "children": [9] }]),
                "childOutOfRange",
            ),
            (
                json!([{ "type": "not", "child": 0 }]),
                "childNotAfterParent",
            ),
            (json!([pinned, pinned]), "unreachableNode"),
            (
                json!([{ "type": "groupIds", "groupIds": vec!["ab"; 501] }]),
                "tooManyGroupIds",
            ),
            (
                json!([{ "type": "text", "text": "x".repeat(1025) }]),
                "textTooLong",
            ),
        ] {
            assert_eq!(refusal(filter), reason);
        }
        let mut deep: Vec<Value> = (1..10)
            .map(|child| json!({ "type": "not", "child": child }))
            .collect();
        deep.push(pinned.clone());
        assert_eq!(refusal(json!(deep)), "tooDeep");
        let mut wide = vec![json!({ "type": "any", "children": (1..65).collect::<Vec<_>>() })];
        wide.extend(vec![pinned; 64]);
        assert_eq!(refusal(json!(wide)), "tooManyNodes");
    }

    #[test]
    fn searched_text_is_not_in_debug_output() {
        let query = ChatListViewQuery {
            view: ChatListView::Chats,
            filter: vec![ChatListFilterNode::Text {
                text: "PRIVATE".into(),
            }],
        };
        assert_eq!(
            format!("{query:?} {:?}", query.filter),
            "ChatListViewQuery { .. } [ChatListFilterNode { .. }]"
        );
    }
}
