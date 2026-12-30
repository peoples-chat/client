// SPDX-License-Identifier: AGPL-3.0-only
//! A command by its name. The arguments are an object with the names the front end's functions give them, in camel
//! case, as Tauri reads them.

use std::{future::Future, marker::PhantomData, pin::Pin, sync::Arc};

use pc_domain::{
    Core,
    api::{MessageSink, Sink, SubscriptionMessage},
};
use serde::Serialize;
use serde_json::{Value, json};

/// What a command answers with, or what it refuses with.
pub type Answer = Result<Value, Value>;

/// A command that was called. One that does not wait has its answer already.
pub type Waiting = Pin<Box<dyn Future<Output = Answer> + Send>>;

/// Where the messages of the subscriptions a call opens go, as JSON, each with the channel its call named. False when
/// nobody can receive any more.
#[derive(Clone)]
pub struct Outbox(Arc<ToChannel>);

/// Takes a channel's id and a message for it.
type ToChannel = dyn Fn(&str, Value) -> bool + Send + Sync;

/// The argument a command that opens a subscription names its channel with, as the front end's functions call it. In
/// the app it is Tauri's channel; here it is an id the caller made up.
const CHANNEL: &str = "channel";

impl Outbox {
    pub fn new(send: impl Fn(&str, Value) -> bool + Send + Sync + 'static) -> Self {
        Self(Arc::new(send))
    }

    /// The sink of a call with these arguments. A call that names no channel gets the empty id.
    fn sink<T: Serialize + Send + 'static>(&self, arguments: &Value) -> Sink<T> {
        let channel = arguments.get(CHANNEL).and_then(Value::as_str);
        Box::new(JsonSink(
            self.clone(),
            channel.unwrap_or_default().to_owned(),
            PhantomData,
        ))
    }
}

struct JsonSink<T>(Outbox, String, PhantomData<fn(T)>);

impl<T: Serialize + Send + 'static> MessageSink<T> for JsonSink<T> {
    fn send(&self, message: SubscriptionMessage<T>) -> bool {
        (self.0.0)(&self.1, to_json(message))
    }
}

/// Calls the command `name`, or answers nothing when the core has none of that name.
pub fn call(core: &Core, name: &str, arguments: Value, outbox: &Outbox) -> Option<Waiting> {
    // A command without arguments is called without any.
    let arguments = if arguments.is_null() {
        json!({})
    } else {
        arguments
    };
    by_area(core, name, arguments, outbox)
}

/// The calls of one table, as `<area>::call`, and after the last table the choice between the areas.
macro_rules! json_calls {
    ([] $area:ident; $($entry:tt)*) => {
        mod $area {
            #[allow(unused_imports)] // a table may name no type of its own
            use pc_domain::api::$area::*;

            use super::*;

            pub(super) fn call(core: &Core, name: &str, arguments: Value, outbox: &Outbox) -> Option<Waiting> {
                let _ = outbox; // only a subscription needs it
                $(json_call!(core name arguments outbox $area $entry);)*
                None
            }
        }
    };
    (areas $($area:ident)*) => {
        fn by_area(core: &Core, name: &str, arguments: Value, outbox: &Outbox) -> Option<Waiting> {
            $(if pc_domain::api::$area::COMMANDS.contains(&name) {
                return $area::call(core, name, arguments, outbox);
            })*
            None
        }
    };
}

/// One command of a table: when it is the one called, reads its arguments and calls the function of its name.
macro_rules! json_call {
    ($core:ident $called:ident $arguments:ident $outbox:ident $area:ident
        {$(#[$meta:meta])* async $name:ident [$(($argument:ident : $type:ty))*]
        [$($sink:ident : $item:ty)?] [$kind:ident $answer:ty]}) => {
        if $called == stringify!($name) {
            #[derive(serde::Deserialize)]
            #[serde(rename_all = "camelCase")]
            struct Arguments {
                $($argument: $type,)*
            }
            let core = $core.clone();
            $(let $sink = $outbox.sink::<$item>(&$arguments);)?
            return Some(Box::pin(async move {
                let Arguments { $($argument,)* } = serde_json::from_value($arguments).map_err(invalid)?;
                answer::$kind(pc_domain::api::$area::$name(&core, $($argument,)* $($sink,)?).await)
            }));
        }
    };
    ($core:ident $called:ident $arguments:ident $outbox:ident $area:ident
        {$(#[$meta:meta])* sync $name:ident [$(($argument:ident : $type:ty))*]
        [$($sink:ident : $item:ty)?] [$kind:ident $answer:ty]}) => {
        if $called == stringify!($name) {
            #[derive(serde::Deserialize)]
            #[serde(rename_all = "camelCase")]
            struct Arguments {
                $($argument: $type,)*
            }
            $(let $sink = $outbox.sink::<$item>(&$arguments);)?
            // Where it is called, as Tauri promises for a command that does not wait.
            let answer = serde_json::from_value($arguments).map_err(invalid).and_then(
                |Arguments { $($argument,)* }| {
                    answer::$kind(pc_domain::api::$area::$name($core, $($argument,)* $($sink,)?))
                },
            );
            return Some(Box::pin(std::future::ready(answer)));
        }
    };
}

pc_domain::api_tables!(json_calls);

/// What the function returned, by the kind of answer its entry says.
mod answer {
    use super::*;

    pub(super) fn result<T: Serialize, E: Serialize>(answer: Result<T, E>) -> Answer {
        answer.map(to_json).map_err(to_json)
    }

    pub(super) fn plain<T: Serialize>(answer: T) -> Answer {
        Ok(to_json(answer))
    }

    pub(super) fn none((): ()) -> Answer {
        Ok(Value::Null)
    }
}

fn to_json(value: impl Serialize) -> Value {
    serde_json::to_value(value).unwrap_or_else(|error| json!({ "notJson": error.to_string() }))
}

/// The arguments are not the command's, in Tauri's words for it.
fn invalid(error: serde_json::Error) -> Value {
    Value::String(format!("invalid args for command: {error}"))
}

#[cfg(test)]
mod tests;
