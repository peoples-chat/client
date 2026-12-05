// SPDX-License-Identifier: AGPL-3.0-only
//! What a subscription looks like to the front end.

use serde::{Deserialize, Serialize};
use specta::Type;
use tauri::{
    Runtime,
    ipc::{Channel, CommandArg, CommandItem, InvokeError},
};

use crate::{error::CommandError, ipc::U64Text, runtime::RuntimeError};

/// Names a subscription. Never used twice in one run of the app.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub struct SubscriptionId(pub(super) u64);

impl SubscriptionId {
    pub fn wire(self) -> U64Text {
        U64Text(self.0)
    }
}

impl From<U64Text> for SubscriptionId {
    fn from(value: U64Text) -> Self {
        Self(value.0)
    }
}

/// Names a scope. Never used twice in one run of the app.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct ScopeId(pub(super) u64);

impl ScopeId {
    pub fn wire(self) -> U64Text {
        U64Text(self.0)
    }
}

impl From<U64Text> for ScopeId {
    fn from(value: U64Text) -> Self {
        Self(value.0)
    }
}

/// A subscription that was just opened, with what it shows at first.
#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct OpenedSubscription<T> {
    pub sub_id: U64Text,
    pub snapshot: T,
}

/// What comes over a subscription's channel, in order. `ended` is the last.
#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum SubscriptionMessage<T> {
    /// Answer it with `ackSubscription` once it is handled.
    Update { sub_id: U64Text, data: T },
    /// A read failed. The subscription goes on, unless `ended` comes next.
    Failed {
        sub_id: U64Text,
        error: CommandError,
    },
    /// Nothing more comes. Open again for as long as it is needed. Not sent for a subscription that was closed.
    Ended { sub_id: U64Text },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum ScopeErrorCode {
    /// The account is no longer the active one, or another switch came in between. Do not try again.
    ScopeClosed,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ScopeError {
    pub code: ScopeErrorCode,
}

/// Why a scope or a subscription was not opened. `Debug` shows codes only.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Type)]
#[serde(untagged)]
pub enum OpenError {
    Scope(ScopeError),
    Runtime(RuntimeError),
    Command(CommandError),
}

impl OpenError {
    pub const SCOPE_CLOSED: Self = Self::Scope(ScopeError {
        code: ScopeErrorCode::ScopeClosed,
    });
}

impl From<RuntimeError> for OpenError {
    fn from(error: RuntimeError) -> Self {
        Self::Runtime(error)
    }
}

/// So that `?` works on MDK's errors as it does in commands that return `CommandError`.
impl<E: Into<CommandError>> From<E> for OpenError {
    fn from(error: E) -> Self {
        Self::Command(error.into())
    }
}

/// Where a subscription's messages go: a Tauri channel, which keeps their order.
pub trait MessageSink<T>: Send + 'static {
    /// False when nobody can receive any more.
    fn send(&self, message: SubscriptionMessage<T>) -> bool;
}

/// Names a channel of the front end: what its `Channel` is on the wire.
#[derive(Type)]
#[specta(transparent)]
#[allow(dead_code)] // only its TypeScript type is used
pub struct ChannelId(String);

/// The channel argument of an open command. In TypeScript it is a `ChannelId`: a `Channel<…>` would be typed as data the
/// front end sends, where every optional field differs from the same field of the snapshot.
pub struct SubscriptionChannel<T>(pub Channel<SubscriptionMessage<T>>);

impl<T> Type for SubscriptionChannel<T> {
    fn definition(types: &mut specta::Types) -> specta::datatype::DataType {
        ChannelId::definition(types)
    }
}

impl<'de, R: Runtime, T> CommandArg<'de, R> for SubscriptionChannel<T> {
    fn from_command(command: CommandItem<'de, R>) -> Result<Self, InvokeError> {
        Channel::from_command(command).map(Self)
    }
}

impl<T: Serialize + Send + 'static> MessageSink<T> for SubscriptionChannel<T> {
    fn send(&self, message: SubscriptionMessage<T>) -> bool {
        self.0.send(message).is_ok()
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;
    use crate::runtime::RuntimeErrorCode;

    #[test]
    fn messages_are_tagged_and_in_camel_case() {
        let sub_id = U64Text(u64::MAX);
        let id = "18446744073709551615";
        for (message, wire) in [
            (
                SubscriptionMessage::Update { sub_id, data: 7 },
                json!({ "type": "update", "subId": id, "data": 7 }),
            ),
            (
                SubscriptionMessage::Failed {
                    sub_id,
                    error: CommandError::RuntimeBusy,
                },
                json!({ "type": "failed", "subId": id, "error": { "code": "RuntimeBusy" } }),
            ),
            (
                SubscriptionMessage::Ended { sub_id },
                json!({ "type": "ended", "subId": id }),
            ),
        ] {
            assert_eq!(serde_json::to_value(message).expect("serialise"), wire);
        }
        let opened = OpenedSubscription {
            sub_id,
            snapshot: "first",
        };
        assert_eq!(
            serde_json::to_value(opened).expect("serialise"),
            json!({ "subId": id, "snapshot": "first" })
        );
    }

    #[test]
    fn every_open_error_is_an_object_with_a_code() {
        for (error, wire) in [
            (OpenError::SCOPE_CLOSED, json!({ "code": "scopeClosed" })),
            (
                RuntimeError::new(RuntimeErrorCode::RuntimeUnavailable).into(),
                json!({ "code": "runtimeUnavailable" }),
            ),
            (
                CommandError::UnknownAccount {
                    account_ref: "x".into(),
                }
                .into(),
                json!({ "code": "UnknownAccount", "accountRef": "x" }),
            ),
        ] {
            assert_eq!(serde_json::to_value(error).expect("serialise"), wire);
        }
    }

    #[test]
    fn an_errors_data_is_not_in_debug_output() {
        let error = OpenError::from(CommandError::UnknownAccount {
            account_ref: "PRIVATE".into(),
        });
        assert!(!format!("{error:?}").contains("PRIVATE"));
    }
}
