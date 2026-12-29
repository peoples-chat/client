// SPDX-License-Identifier: AGPL-3.0-only
//! A subscription's channel to the web view.

use serde::Serialize;
use specta::Type;
use tauri::{
    Runtime,
    ipc::{Channel, CommandArg, CommandItem, InvokeError},
};

use pc_domain::api::{MessageSink, SubscriptionMessage};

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
    use tauri::ipc::InvokeResponseBody;

    use super::*;
    use pc_marmot::{
        subscriptions::{
            Opening, SubscriptionRegistry,
            testing::{Item, Script, Scripted, Step, item, running, script},
        },
        wire::U64Text,
    };

    /// What the web view gets, as JSON text.
    #[tokio::test]
    async fn a_tauri_channel_carries_the_messages() {
        let runtime = running();
        let registry = SubscriptionRegistry::new(runtime.subscribe());
        let (sent, mut received) = tokio::sync::mpsc::unbounded_channel();
        let channel = Channel::<SubscriptionMessage<Item>>::new(move |body| {
            let InvokeResponseBody::Json(json) = body else {
                panic!("not JSON")
            };
            let _ = sent.send(json);
            Ok(())
        });
        let (source, script): (Scripted, Script) = script();
        let opened = registry
            .open(
                registry.ticket(registry.app_scope()).expect("ticket"),
                Opening {
                    source,
                    snapshot: item(0),
                    commands: (),
                    convert: |item: Item| item,
                    sink: SubscriptionChannel(channel),
                },
            )
            .expect("open");
        let U64Text(id) = opened.sub_id;
        script.send(u64::MAX);
        script.step(Step::Ended(None));
        let mut messages = Vec::new();
        while let Some(json) = received.recv().await {
            messages.push(serde_json::from_str::<serde_json::Value>(&json).expect("JSON"));
        }
        assert_eq!(
            messages,
            [
                serde_json::json!({ "type": "update", "subId": id.to_string(), "data": {
                    "generation": "a", "sequence": "18446744073709551615", "text": "item 18446744073709551615",
                }}),
                serde_json::json!({ "type": "ended", "subId": id.to_string() }),
            ]
        );
    }
}
