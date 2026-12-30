// SPDX-License-Identifier: AGPL-3.0-only
//! The commands of the core: one table per area, and the functions it names (docs/core-split/README.md, 4.4).
//!
//! A table is what an adapter is made from. The app makes a Tauri command of each entry, and `bindings.ts` from those;
//! the dev host makes a call by name with JSON arguments. So an entry says all that either needs: the text the front
//! end's function gets, whether the command waits, its arguments by name and type, and what it answers with. The
//! function of the same name in the same module does the work, and takes `&Core` first.
//!
//! An area's module names again every type its table names, so `use pc_domain::api::<area>::*` is all an adapter needs.

pub mod accounts;
pub mod app;
pub mod background;
pub mod calls;
pub mod chats;
pub mod conversation;
pub mod desktop;
pub mod devices;
pub mod emoji;
pub mod forward;
pub mod group_lifecycle;
pub mod groups;
pub mod invites;
pub mod key_export;
pub mod lifecycle;
pub mod link_previews;
pub mod linking;
pub mod local_notifications;
pub mod lock;
pub mod media_read;
pub mod media_write;
pub mod messages;
pub mod mutations;
pub mod network;
pub mod nip46;
pub mod notifications;
pub mod onboarding;
pub mod people;
pub mod phone;
pub mod polls;
pub mod radio;
pub mod safety;
pub mod search;
pub mod settings;
pub mod share;
pub mod stickers;
pub mod storage;
pub mod subscriptions;
pub mod threads;
pub mod updates;

pub use crate::subscriptions::{MessageSink, SubscriptionMessage};
// What an adapter's bindings name beside the tables: the codes of the errors, the answer of every open command, and
// the types of the next areas that both sides have before a command uses them.
pub use crate::{
    error::CommandError,
    ipc::{MessageTag, SelfMembership, TimelineMessageQuery},
    subscriptions::{OpenError, OpenedSubscription},
};

/// Where a subscription's messages go. The adapter makes it: the app from a Tauri channel. It is an entry's last
/// argument.
pub type Sink<T> = Box<dyn MessageSink<T>>;

/// An area's table: `api! { $ app as app_api; … }`. The `$` is part of the call.
///
/// An entry is a function's signature with `core` for the `&Core`, and its doc comment is the one in `bindings.ts`:
///
/// ```text
/// /// Sends text.
/// async fn send_text(core, scope_id: U64Text, text: String) -> Result<Sent, OpenError>;
/// ```
///
/// It becomes the macro named after `as`, at the crate's root, which hands the table to the macro it is called with:
/// `pc_domain::app_api!(callback extra…)` is `callback! { [extra…] app; entries… }`. An entry arrives as
/// `{ #[doc = "…"] async name [(argument: Type) …] [sink: Item] [result Result<A, B>] }`: `async` or `sync`; the sink
/// only when the entry has one; `result`, `plain` or `none` with the type the function returns.
#[macro_export]
macro_rules! api {
    ($d:tt $area:ident as $table:ident; $($entries:tt)*) => {
        $crate::api!(@entry [$d $area $table] [] $($entries)*);
    };

    // One entry: whether it waits, and what it answers with.
    (@entry $ctx:tt $done:tt $(#[$meta:meta])* async fn $name:ident (core $($arguments:tt)*)
        -> Result<$ok:ty, $error:ty>; $($rest:tt)*) => {
        $crate::api!(@arguments $ctx $done {$(#[$meta])* async $name} [] [$($arguments)*]
            [result Result<$ok, $error>] [$($rest)*]);
    };
    (@entry $ctx:tt $done:tt $(#[$meta:meta])* async fn $name:ident (core $($arguments:tt)*)
        -> $answer:ty; $($rest:tt)*) => {
        $crate::api!(@arguments $ctx $done {$(#[$meta])* async $name} [] [$($arguments)*]
            [plain $answer] [$($rest)*]);
    };
    (@entry $ctx:tt $done:tt $(#[$meta:meta])* async fn $name:ident (core $($arguments:tt)*); $($rest:tt)*) => {
        $crate::api!(@arguments $ctx $done {$(#[$meta])* async $name} [] [$($arguments)*] [none ()] [$($rest)*]);
    };
    (@entry $ctx:tt $done:tt $(#[$meta:meta])* fn $name:ident (core $($arguments:tt)*)
        -> Result<$ok:ty, $error:ty>; $($rest:tt)*) => {
        $crate::api!(@arguments $ctx $done {$(#[$meta])* sync $name} [] [$($arguments)*]
            [result Result<$ok, $error>] [$($rest)*]);
    };
    (@entry $ctx:tt $done:tt $(#[$meta:meta])* fn $name:ident (core $($arguments:tt)*)
        -> $answer:ty; $($rest:tt)*) => {
        $crate::api!(@arguments $ctx $done {$(#[$meta])* sync $name} [] [$($arguments)*]
            [plain $answer] [$($rest)*]);
    };
    (@entry $ctx:tt $done:tt $(#[$meta:meta])* fn $name:ident (core $($arguments:tt)*); $($rest:tt)*) => {
        $crate::api!(@arguments $ctx $done {$(#[$meta])* sync $name} [] [$($arguments)*] [none ()] [$($rest)*]);
    };

    // Its arguments, one at a time: the last can be a sink.
    (@arguments $ctx:tt [$($done:tt)*] {$($head:tt)*} $plain:tt [$(,)?] $answer:tt [$($rest:tt)*]) => {
        $crate::api!(@entry $ctx [$($done)* {$($head)* $plain [] $answer}] $($rest)*);
    };
    (@arguments $ctx:tt [$($done:tt)*] {$($head:tt)*} $plain:tt [, $sink:ident : Sink<$item:ty> $(,)?]
        $answer:tt [$($rest:tt)*]) => {
        $crate::api!(@entry $ctx [$($done)* {$($head)* $plain [$sink: $item] $answer}] $($rest)*);
    };
    (@arguments $ctx:tt $done:tt $head:tt [$($plain:tt)*] [, $argument:ident : $type:ty $(, $($more:tt)*)?]
        $answer:tt $rest:tt) => {
        $crate::api!(@arguments $ctx $done $head [$($plain)* ($argument: $type)] [$(, $($more)*)?] $answer $rest);
    };

    // No entry is left.
    (@entry [$d:tt $area:ident $table:ident] [$($done:tt)*]) => {
        #[doc(hidden)]
        #[macro_export]
        macro_rules! $table {
            ($d callback:ident $d($d extra:tt)*) => {
                $d callback! { [$d($d extra)*] $area; $($done)* }
            };
        }

        /// The names of the area's commands, in the table's order.
        pub const COMMANDS: &[&str] = &$crate::api!(@names $($done)*);

        $($crate::api!(@check $done);)*
    };

    // The function of an entry's name is what the entry says, also when no adapter is compiled: it waits or not, takes
    // these arguments, answers with this, and what waits can move between threads.
    (@check {$(#[$meta:meta])* async $name:ident [$(($argument:ident : $type:ty))*]
        [$($sink:ident : $item:ty)?] [$kind:ident $answer:ty]}) => {
        const _: () = {
            #[allow(dead_code, clippy::too_many_arguments)]
            fn entry(
                core: &$crate::Core,
                $($argument: $type,)*
                $($sink: $crate::api::Sink<$item>,)?
            ) -> impl ::core::future::Future<Output = $answer> + Send {
                $name(core, $($argument,)* $($sink,)?)
            }
        };
    };
    (@check {$(#[$meta:meta])* sync $name:ident [$(($argument:ident : $type:ty))*]
        [$($sink:ident : $item:ty)?] [$kind:ident $answer:ty]}) => {
        const _: () = {
            #[allow(dead_code, clippy::too_many_arguments)]
            fn entry(
                core: &$crate::Core,
                $($argument: $type,)*
                $($sink: $crate::api::Sink<$item>,)?
            ) -> $answer {
                $name(core, $($argument,)* $($sink,)?)
            }
        };
    };
    (@names $({$(#[$meta:meta])* $waits:ident $name:ident $($rest:tt)*})*) => {
        [$(stringify!($name)),*]
    };
}

/// Every table of the core: `pc_domain::api_tables!(callback)` hands each to `callback` as its own macro does, and then
/// the areas' names, as `callback! { areas app conversation … }`.
#[macro_export]
macro_rules! api_tables {
    ($callback:ident $($extra:tt)*) => {
        $crate::accounts_api!($callback $($extra)*);
        $crate::app_api!($callback $($extra)*);
        $crate::background_api!($callback $($extra)*);
        $crate::calls_api!($callback $($extra)*);
        $crate::chats_api!($callback $($extra)*);
        $crate::conversation_api!($callback $($extra)*);
        $crate::desktop_api!($callback $($extra)*);
        $crate::devices_api!($callback $($extra)*);
        $crate::emoji_api!($callback $($extra)*);
        $crate::forward_api!($callback $($extra)*);
        $crate::group_lifecycle_api!($callback $($extra)*);
        $crate::groups_api!($callback $($extra)*);
        $crate::invites_api!($callback $($extra)*);
        $crate::key_export_api!($callback $($extra)*);
        $crate::lifecycle_api!($callback $($extra)*);
        $crate::link_previews_api!($callback $($extra)*);
        $crate::linking_api!($callback $($extra)*);
        $crate::local_notifications_api!($callback $($extra)*);
        $crate::lock_api!($callback $($extra)*);
        $crate::media_read_api!($callback $($extra)*);
        $crate::media_write_api!($callback $($extra)*);
        $crate::messages_api!($callback $($extra)*);
        $crate::mutations_api!($callback $($extra)*);
        $crate::network_api!($callback $($extra)*);
        $crate::nip46_api!($callback $($extra)*);
        $crate::notifications_api!($callback $($extra)*);
        $crate::onboarding_api!($callback $($extra)*);
        $crate::people_api!($callback $($extra)*);
        $crate::phone_api!($callback $($extra)*);
        $crate::polls_api!($callback $($extra)*);
        $crate::radio_api!($callback $($extra)*);
        $crate::safety_api!($callback $($extra)*);
        $crate::search_api!($callback $($extra)*);
        $crate::settings_api!($callback $($extra)*);
        $crate::share_api!($callback $($extra)*);
        $crate::stickers_api!($callback $($extra)*);
        $crate::storage_api!($callback $($extra)*);
        $crate::subscriptions_api!($callback $($extra)*);
        $crate::threads_api!($callback $($extra)*);
        $crate::updates_api!($callback $($extra)*);
        $callback! { areas accounts app background calls chats conversation desktop devices emoji forward group_lifecycle groups invites key_export lifecycle link_previews linking local_notifications lock media_read media_write messages mutations network nip46 notifications onboarding people phone polls radio safety search settings share stickers storage subscriptions threads updates }
    };
}

#[cfg(test)]
mod tests {
    use super::Sink;
    use crate::Core;

    crate::api! { $ shapes as shapes_api;
        /// Waits and can refuse.
        async fn waits_and_refuses(core, one: u8, two: Vec<Option<u8>>,) -> Result<Vec<u8>, String>;
        async fn waits(core) -> Option<u8>;
        async fn waits_for_nothing(core, one: u8);
        fn refuses(core) -> Result<(), String>;
        /// Two lines
        /// of text.
        fn answers(core, one: u8) -> u8;
        fn does(core);
        async fn opens(core, one: u8, channel: Sink<Option<u8>>) -> Result<u8, String>;
        fn opens_at_once(core, updates: Sink<u8>,);
    }

    // What the table names. Nothing calls them: the table checks that each is what its entry says.
    async fn waits_and_refuses(_: &Core, _: u8, _: Vec<Option<u8>>) -> Result<Vec<u8>, String> {
        Ok(Vec::new())
    }
    async fn waits(_: &Core) -> Option<u8> {
        None
    }
    async fn waits_for_nothing(_: &Core, _: u8) {}
    fn refuses(_: &Core) -> Result<(), String> {
        Ok(())
    }
    fn answers(_: &Core, one: u8) -> u8 {
        one
    }
    fn does(_: &Core) {}
    async fn opens(_: &Core, one: u8, _: Sink<Option<u8>>) -> Result<u8, String> {
        Ok(one)
    }
    fn opens_at_once(_: &Core, _: Sink<u8>) {}

    /// What a table hands on, as text.
    macro_rules! said {
        ([$($extra:tt)*] $area:ident; $($entry:tt)*) => {
            [stringify!($($extra)*), stringify!($area), $(stringify!($entry)),*]
        };
    }

    /// Every shape of an entry, as an adapter gets it: this text is what the app's and the dev host's macros read.
    #[test]
    fn a_table_hands_on_every_shape_of_command() {
        // The compiler chooses the spaces of such text, and how it quotes a doc comment.
        let plain = |text: &str| text.replace(char::is_whitespace, "").replace("=r\"", "=\"");
        let said = shapes_api!(said with this).map(plain);
        assert_eq!(
            said,
            [
                "with this",
                "shapes",
                r#"{ #[doc = " Waits and can refuse."] async waits_and_refuses [(one: u8) (two: Vec<Option<u8>>)] [] [result Result<Vec<u8>, String>] }"#,
                "{ async waits [] [] [plain Option<u8>] }",
                "{ async waits_for_nothing [(one: u8)] [] [none ()] }",
                "{ sync refuses [] [] [result Result<(), String>] }",
                r#"{ #[doc = " Two lines"] #[doc = " of text."] sync answers [(one: u8)] [] [plain u8] }"#,
                "{ sync does [] [] [none ()] }",
                "{ async opens [(one: u8)] [channel: Option<u8>] [result Result<u8, String>] }",
                "{ sync opens_at_once [] [updates: u8] [none ()] }",
            ]
            .map(plain)
        );
    }

    #[test]
    fn a_table_names_its_commands_in_its_order() {
        assert_eq!(
            COMMANDS,
            [
                "waits_and_refuses",
                "waits",
                "waits_for_nothing",
                "refuses",
                "answers",
                "does",
                "opens",
                "opens_at_once",
            ]
        );
    }
}
