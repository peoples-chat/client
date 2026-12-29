// SPDX-License-Identifier: AGPL-3.0-only
//! The notify plugin's types and the core's of the same shape (`pc_domain::ports::notifier`), each way. Every field
//! and every case is named, so that a new one in either does not compile until it has a place in the other.

use pc_domain::ports::notifier::{
    ActionContext, ActionKind, ActionTitles, Delivered, LocalNotification, NotifierEvent, Route,
};

/// What the core made, as the native side takes it.
pub(crate) fn to_native(notification: LocalNotification) -> tauri_plugin_notify::LocalNotification {
    let LocalNotification {
        id,
        thread_id,
        title,
        body,
        delay_ms,
        timestamp_ms,
        route,
        account_id_hex,
        is_mention,
        is_message,
        is_action_failure,
        is_group_conversation,
        public_title,
        public_body,
        channel_id,
        channel_name,
    } = notification;
    tauri_plugin_notify::LocalNotification {
        id,
        thread_id,
        title,
        body,
        delay_ms,
        timestamp_ms,
        route: route_to_native(route),
        account_id_hex,
        is_mention,
        is_message,
        is_action_failure,
        is_group_conversation,
        public_title,
        public_body,
        channel_id,
        channel_name,
    }
}

fn route_to_native(route: Route) -> tauri_plugin_notify::Route {
    let Route {
        account_ref,
        group_id_hex,
        notification_key,
        message_id_hex,
    } = route;
    tauri_plugin_notify::Route {
        account_ref,
        group_id_hex,
        notification_key,
        message_id_hex,
    }
}

/// A route the native side gave, as the core reads it.
pub(crate) fn route(route: tauri_plugin_notify::Route) -> Route {
    let tauri_plugin_notify::Route {
        account_ref,
        group_id_hex,
        notification_key,
        message_id_hex,
    } = route;
    Route {
        account_ref,
        group_id_hex,
        notification_key,
        message_id_hex,
    }
}

/// A notification of the system's list.
pub(crate) fn delivered(delivered: tauri_plugin_notify::Delivered) -> Delivered {
    let tauri_plugin_notify::Delivered {
        id,
        route: carried,
        is_message,
        is_action_failure,
    } = delivered;
    Delivered {
        id,
        route: carried.map(route),
        is_message,
        is_action_failure,
    }
}

pub(crate) fn titles_to_native(titles: ActionTitles) -> tauri_plugin_notify::ActionTitles {
    let ActionTitles {
        reply,
        send,
        placeholder,
        mark_read,
        open_chat_to_try_again,
    } = titles;
    tauri_plugin_notify::ActionTitles {
        reply,
        send,
        placeholder,
        mark_read,
        open_chat_to_try_again,
    }
}

pub(crate) fn kind(kind: tauri_plugin_notify::ActionKind) -> ActionKind {
    match kind {
        tauri_plugin_notify::ActionKind::Reply => ActionKind::Reply,
        tauri_plugin_notify::ActionKind::MarkRead => ActionKind::MarkRead,
    }
}

pub(crate) fn context(context: tauri_plugin_notify::ActionContext) -> ActionContext {
    match context {
        tauri_plugin_notify::ActionContext::Foreground => ActionContext::Foreground,
        tauri_plugin_notify::ActionContext::Background => ActionContext::Background,
        tauri_plugin_notify::ActionContext::ColdBackgroundLaunch => {
            ActionContext::ColdBackgroundLaunch
        }
    }
}

/// What the native side tells, as the core hears it.
pub(crate) fn event(event: tauri_plugin_notify::NativeEvent) -> NotifierEvent {
    match event {
        tauri_plugin_notify::NativeEvent::Tapped { route: tapped } => NotifierEvent::Tapped {
            route: route(tapped),
        },
        tauri_plugin_notify::NativeEvent::Action {
            id,
            kind: chosen,
            route: acted_on,
            text,
            context: place,
            background_time_remaining,
        } => NotifierEvent::Action {
            id,
            kind: kind(chosen),
            route: route(acted_on),
            text,
            context: context(place),
            background_time_remaining,
        },
    }
}

#[cfg(test)]
mod tests {
    use pc_domain::notify::actions::action_titles;
    use serde_json::json;
    use tauri_plugin_notify::NativeEvent;

    use super::*;

    /// A notification of the core's with a value of its own in every field.
    fn notification() -> LocalNotification {
        LocalNotification {
            id: "the id".into(),
            thread_id: "the thread".into(),
            title: "the title".into(),
            body: "the body".into(),
            delay_ms: 7,
            timestamp_ms: 9,
            route: Route {
                account_ref: "the account".into(),
                group_id_hex: "the group".into(),
                notification_key: "the key".into(),
                message_id_hex: Some("the message".into()),
            },
            account_id_hex: "the receiver".into(),
            is_mention: true,
            is_message: false,
            is_action_failure: true,
            is_group_conversation: false,
            public_title: "the public title".into(),
            public_body: "the public body".into(),
            channel_id: "the channel".into(),
            channel_name: "the channel's name".into(),
        }
    }

    /// The shapes the Swift and Kotlin sides read: every field of the core's under the key they know.
    #[test]
    fn what_the_core_makes_reaches_the_native_sides_in_camel_case_field_for_field() {
        let sent = serde_json::to_value(to_native(notification())).expect("JSON");
        assert_eq!(
            sent,
            json!({
                "id": "the id",
                "threadId": "the thread",
                "title": "the title",
                "body": "the body",
                "delayMs": 7,
                "timestampMs": 9,
                "route": {
                    "accountRef": "the account",
                    "groupIdHex": "the group",
                    "notificationKey": "the key",
                    "messageIdHex": "the message",
                },
                "accountIdHex": "the receiver",
                "isMention": true,
                "isMessage": false,
                "isActionFailure": true,
                "isGroupConversation": false,
                "publicTitle": "the public title",
                "publicBody": "the public body",
                "channelId": "the channel",
                "channelName": "the channel's name",
            })
        );
        // The other way of each switch, so that no two are crossed.
        let mut other = notification();
        (other.is_mention, other.is_message) = (false, true);
        (other.is_action_failure, other.is_group_conversation) = (false, true);
        let sent = serde_json::to_value(to_native(other)).expect("JSON");
        assert_eq!(
            (&sent["isMention"], &sent["isMessage"]),
            (&json!(false), &json!(true))
        );
        assert_eq!(
            (&sent["isActionFailure"], &sent["isGroupConversation"]),
            (&json!(false), &json!(true))
        );
        assert_eq!(
            serde_json::to_value(titles_to_native(action_titles())).expect("JSON"),
            json!({
                "reply": "Reply",
                "send": "Send",
                "placeholder": "Message",
                "markRead": "Mark as read",
                "openChatToTryAgain": "Open the chat to try again.",
            })
        );
    }

    /// What both native sides send, as the core gets it.
    #[test]
    fn what_the_native_sides_say_reaches_the_core_as_it_is() {
        let tapped: NativeEvent = serde_json::from_str(
            r#"{"type":"tapped","route":{"accountRef":"me","groupIdHex":"aa","notificationKey":"k"}}"#,
        )
        .expect("a tap");
        let NativeEvent::Tapped { route: tapped } = tapped else {
            panic!("a tap");
        };
        let tapped = route(tapped);
        assert_eq!(
            (tapped.account_ref.as_str(), tapped.group_id_hex.as_str()),
            ("me", "aa")
        );
        assert_eq!(
            (tapped.notification_key.as_str(), tapped.message_id_hex),
            ("k", None)
        );

        let action: NativeEvent = serde_json::from_str(
            r#"{"type":"action","id":"a1","kind":"reply","text":" hi ","context":"coldBackgroundLaunch",
                "backgroundTimeRemaining":25.5,
                "route":{"accountRef":"me","groupIdHex":"aa","notificationKey":"k","messageIdHex":"m"}}"#,
        )
        .expect("an action");
        let NativeEvent::Action {
            id,
            kind: chosen,
            route: carried,
            text,
            context: where_it_was,
            background_time_remaining,
        } = action
        else {
            panic!("an action");
        };
        assert_eq!((id.as_str(), text.as_deref()), ("a1", Some(" hi ")));
        assert_eq!(kind(chosen), ActionKind::Reply);
        assert_eq!(context(where_it_was), ActionContext::ColdBackgroundLaunch);
        assert_eq!(background_time_remaining, Some(25.5));
        assert_eq!(route(carried).message_id_hex.as_deref(), Some("m"));

        for (wire, chosen, where_it_was) in [
            (
                "foreground",
                ActionKind::MarkRead,
                ActionContext::Foreground,
            ),
            (
                "background",
                ActionKind::MarkRead,
                ActionContext::Background,
            ),
        ] {
            let mark: NativeEvent = serde_json::from_value(json!({
                "type": "action", "id": "a2", "kind": "markRead", "context": wire,
                "route": { "accountRef": "me", "groupIdHex": "aa", "notificationKey": "k", "messageIdHex": "m" },
            }))
            .expect("an action");
            let NativeEvent::Action {
                kind: told,
                text: None,
                context: told_where,
                background_time_remaining: None,
                ..
            } = mark
            else {
                panic!("mark as read, without a text or a time");
            };
            assert_eq!((kind(told), context(told_where)), (chosen, where_it_was));
        }

        let list: Vec<tauri_plugin_notify::Delivered> = serde_json::from_str(
            r#"[{"id":"k","isMessage":true,"isActionFailure":false},
                {"id":"j","route":{"accountRef":"me","groupIdHex":"aa","notificationKey":"j","messageIdHex":"m"},
                 "isMessage":false,"isActionFailure":true}]"#,
        )
        .expect("a list");
        let list: Vec<Delivered> = list.into_iter().map(delivered).collect();
        assert_eq!((list[0].id.as_str(), &list[0].route), ("k", &None));
        assert!(list[0].is_message && !list[0].is_action_failure);
        let carried = list[1].route.as_ref().expect("a route");
        assert_eq!(
            (
                carried.notification_key.as_str(),
                carried.message_id_hex.as_deref()
            ),
            ("j", Some("m"))
        );
        assert!(!list[1].is_message && list[1].is_action_failure);
    }

    #[test]
    fn what_the_native_sides_say_says_nothing_in_debug_output() {
        let carried = tauri_plugin_notify::Route {
            account_ref: "me".into(),
            group_id_hex: "g1".into(),
            notification_key: "k".into(),
            message_id_hex: Some("m1".into()),
        };
        let tapped = NativeEvent::Tapped {
            route: carried.clone(),
        };
        let action = NativeEvent::Action {
            id: "a1".into(),
            kind: tauri_plugin_notify::ActionKind::Reply,
            route: carried,
            text: Some("see you at the wall".into()),
            context: tauri_plugin_notify::ActionContext::Background,
            background_time_remaining: None,
        };
        let sent = to_native(notification());
        let text = format!("{sent:?} {tapped:?} {action:?}");
        for private in ["the title", "the body", "see you at the wall", "g1", "m1"] {
            assert!(!text.contains(private), "{private} in {text}");
        }
        assert_eq!(
            text,
            "LocalNotification { .. } NativeEvent { .. } NativeEvent { .. }"
        );
    }
}
