// SPDX-License-Identifier: AGPL-3.0-only
//! The commands the front end can call: one module per area, each with its own list after its commands.
//! `all` joins the lists, so a new command touches its area's module only.

/// The list of an area's commands: `area_commands!($ people [normalize_member_ref]);`. The `$` is part of the call.
/// It becomes the macro `list`, which adds the area's commands to those collected so far, in the order they are named:
/// `bindings.ts` has them in that order.
macro_rules! area_commands {
    ($d:tt $area:ident [$($command:ident),* $(,)?]) => {
        area_commands!(@list $d $area [$({$command $command})*]);
    };
    // In an order that names both kinds: `table name` is a command of the area's module `table`.
    (@order $d:tt $area:ident [$($done:tt)*] table $name:ident $(, $($rest:tt)*)?) => {
        area_commands!(@order $d $area [$($done)* {table::$name $name}] $($($rest)*)?);
    };
    (@order $d:tt $area:ident [$($done:tt)*] $name:ident $(, $($rest:tt)*)?) => {
        area_commands!(@order $d $area [$($done)* {$name $name}] $($($rest)*)?);
    };
    (@order $d:tt $area:ident [$($done:tt)*]) => {
        area_commands!(@list $d $area [$($done)*]);
    };
    // Each command as its path in the area and its name.
    (@list $d:tt $area:ident [$({$($path:ident)::+ $name:ident})*]) => {
        macro_rules! list {
            ([$d($d rest:ident)*] [$d($d done:tt)*]) => {
                $crate::commands::collect_areas!(
                    [$d($d rest)*] [$d($d done)* $(commands::$area::$($path)::+,)*]
                )
            };
        }
        pub(crate) use list;

        /// The area's commands, each with the size of its future when it is an `async fn`.
        pub(crate) fn commands() -> Vec<$crate::dispatch::Command> {
            #[allow(unused_imports)] // an area can have commands of one kind only
            use $crate::dispatch::{WithFuture, WithoutFuture, answer};
            vec![$($crate::dispatch::Command {
                name: stringify!($name),
                future: (&answer(&$($path)::+)).future(),
            }),*]
        }
    };
}

/// Collects the commands of the areas named: `collect_areas!([app people] [])`. The caller needs `commands` in scope.
macro_rules! collect_areas {
    ([] [$($done:tt)*]) => { tauri_specta::collect_commands![$($done)*] };
    ([$area:ident $($rest:ident)*] $done:tt) => { $crate::commands::$area::list!([$($rest)*] $done) };
}
pub(crate) use collect_areas;

/// The commands of one of the core's tables, and the area's list: `pc_domain::app_api!(table_commands $);`, with the
/// table's types in scope. Each command is the call of the function of its name in `pc_domain::api`, and nothing else.
/// They are in the area's module `table`: the area's own names are the core's functions, as `pc_domain::api::<area>`
/// has them.
///
/// An area with commands that are not in a table yet names all its commands in brackets after the `$`, in the order
/// `bindings.ts` has them, each of the table's as `table name`:
/// `pc_domain::messages_api!(table_commands $ [table send_text, mark_read]);`.
macro_rules! table_commands {
    ([$d:tt] $area:ident; $({$(#[$meta:meta])* $waits:ident $name:ident $arguments:tt $sink:tt $answer:tt})*) => {
        $crate::commands::table_commands! {
            [$d [$(table $name),*]] $area; $({$(#[$meta])* $waits $name $arguments $sink $answer})*
        }
    };
    ([$d:tt [$($order:tt)*]] $area:ident;
        $({$(#[$meta:meta])* $waits:ident $name:ident $arguments:tt $sink:tt $answer:tt})*) => {
        /// The table's commands, as Tauri's.
        pub mod table {
            #[allow(unused_imports)] // a table may name no type
            use super::*;

            $($crate::commands::table_command! {
                $area {$(#[$meta])* $waits $name $arguments $sink $answer}
            })*
        }
        area_commands!(@order $d $area [] $($order)*);
    };
}
pub(crate) use table_commands;

/// One command of a table. A sink is a channel to the web view. A command that answers with nothing is written without
/// an answer: to specta `-> ()` is `null` in `bindings.ts`, and no answer is `void`.
macro_rules! table_command {
    ($area:ident {$(#[$meta:meta])* async $name:ident [$(($argument:ident : $type:ty))*]
        [$($sink:ident : $item:ty)?] [none $answer:ty]}) => {
        $(#[$meta])*
        #[tauri::command]
        #[specta::specta]
        #[allow(clippy::too_many_arguments)] // as many as the table says
        pub async fn $name(
            core: $crate::commands::Door,
            $($argument: $type,)*
            $($sink: $crate::channel::SubscriptionChannel<$item>,)?
        ) {
            pc_domain::api::$area::$name(&core.0, $($argument,)* $(Box::new($sink),)?).await
        }
    };
    ($area:ident {$(#[$meta:meta])* sync $name:ident [$(($argument:ident : $type:ty))*]
        [$($sink:ident : $item:ty)?] [none $answer:ty]}) => {
        $(#[$meta])*
        #[tauri::command]
        #[specta::specta]
        #[allow(clippy::too_many_arguments)] // as many as the table says
        pub fn $name(
            core: $crate::commands::Door,
            $($argument: $type,)*
            $($sink: $crate::channel::SubscriptionChannel<$item>,)?
        ) {
            pc_domain::api::$area::$name(&core.0, $($argument,)* $(Box::new($sink),)?)
        }
    };
    ($area:ident {$(#[$meta:meta])* async $name:ident [$(($argument:ident : $type:ty))*]
        [$($sink:ident : $item:ty)?] [$kind:ident $answer:ty]}) => {
        $(#[$meta])*
        #[tauri::command]
        #[specta::specta]
        #[allow(clippy::too_many_arguments)] // as many as the table says
        pub async fn $name(
            core: $crate::commands::Door,
            $($argument: $type,)*
            $($sink: $crate::channel::SubscriptionChannel<$item>,)?
        ) -> $answer {
            pc_domain::api::$area::$name(&core.0, $($argument,)* $(Box::new($sink),)?).await
        }
    };
    ($area:ident {$(#[$meta:meta])* sync $name:ident [$(($argument:ident : $type:ty))*]
        [$($sink:ident : $item:ty)?] [$kind:ident $answer:ty]}) => {
        $(#[$meta])*
        #[tauri::command]
        #[specta::specta]
        #[allow(clippy::too_many_arguments)] // as many as the table says
        pub fn $name(
            core: $crate::commands::Door,
            $($argument: $type,)*
            $($sink: $crate::channel::SubscriptionChannel<$item>,)?
        ) -> $answer {
            pc_domain::api::$area::$name(&core.0, $($argument,)* $(Box::new($sink),)?)
        }
    };
}
pub(crate) use table_command;

/// The core, as the argument of a command. It is a copy of the handle and borrows nothing, so a command that waits can
/// answer with something else than a `Result`, which Tauri refuses to one that borrows its state.
pub struct Door(pub pc_domain::Core);

impl<'de, R: tauri::Runtime> tauri::ipc::CommandArg<'de, R> for Door {
    fn from_command(
        command: tauri::ipc::CommandItem<'de, R>,
    ) -> Result<Self, tauri::ipc::InvokeError> {
        use tauri::Manager;
        let core = command.message.webview_ref().try_state::<pc_domain::Core>();
        core.map(|core| Self(core.inner().clone()))
            .ok_or_else(|| tauri::ipc::InvokeError::from("the app has no core yet"))
    }
}

/// No argument of the front end's function.
impl specta::function::FunctionArg for Door {
    fn to_datatype(_: &mut specta::Types) -> Option<specta::datatype::DataType> {
        None
    }
}

// The modules are declared one by one, outside any macro: rustfmt finds files through `mod` items only and does not
// see the ones a macro makes. `every_area_is_declared_for_rustfmt` keeps this list and the one of `areas!` the same.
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

/// Collects the commands of all the areas named. Their modules are declared above.
macro_rules! areas {
    ($($area:ident,)+) => {
        /// Every command of every area.
        pub(crate) fn all() -> tauri_specta::Commands<tauri::Wry> {
            use crate::commands;
            collect_areas!([$($area)+] [])
        }

        #[cfg(test)]
        pub(crate) const AREAS: &[&str] = &[$(stringify!($area)),+];

        /// Every command of every area: see `crate::dispatch`.
        pub(crate) fn all_commands() -> Vec<$crate::dispatch::Command> {
            [$($area::commands()),+].concat()
        }
    };
}

areas! {
    accounts,
    app,
    background,
    calls,
    chats,
    conversation,
    desktop,
    devices,
    emoji,
    forward,
    group_lifecycle,
    groups,
    invites,
    key_export,
    lifecycle,
    link_previews,
    linking,
    local_notifications,
    lock,
    media_read,
    media_write,
    messages,
    mutations,
    network,
    nip46,
    notifications,
    onboarding,
    people,
    phone,
    polls,
    radio,
    safety,
    search,
    settings,
    share,
    stickers,
    storage,
    subscriptions,
    threads,
    updates,
}

#[cfg(test)]
mod tests {
    use std::{collections::BTreeSet, fs, path::Path};

    use super::AREAS;

    #[test]
    fn every_file_here_is_an_area() {
        let folder = Path::new(env!("CARGO_MANIFEST_DIR")).join("src/commands");
        let files: BTreeSet<String> = fs::read_dir(folder)
            .expect("read src/commands")
            .map(|entry| entry.expect("entry").path())
            .filter_map(|path| Some(path.file_stem()?.to_str()?.to_owned()))
            .filter(|name| name != "mod")
            .collect();
        assert_eq!(files, AREAS.iter().map(|area| (*area).to_owned()).collect());
    }

    /// `cargo fmt` checks a file only when a `mod` item outside a macro names it, so every area needs its own line.
    #[test]
    fn every_area_is_declared_for_rustfmt() {
        let source = include_str!("mod.rs");
        let declared: BTreeSet<&str> = source
            .lines()
            .filter_map(|line| line.strip_prefix("pub mod ")?.strip_suffix(';'))
            .collect();
        assert_eq!(declared, AREAS.iter().copied().collect());
    }

    /// A command made from one of the core's tables is the call of the core's function, with the app's core.
    #[test]
    fn a_command_of_a_table_calls_the_core() {
        use pc_domain::Core;
        use serde_json::{Value, json};
        use tauri::{
            WebviewWindowBuilder,
            ipc::{CallbackFn, InvokeBody},
            test::{INVOKE_KEY, get_ipc_response, mock_builder, mock_context, noop_assets},
            webview::InvokeRequest,
        };

        use pc_marmot::runtime::{
            AppRuntime, MarmotHost, RuntimeOwner,
            testing::{self, MemorySecretStore},
        };

        let app_data = tempfile::tempdir().expect("temporary directory");
        let config = testing::config(Vec::new(), MemorySecretStore::default());
        let owner: AppRuntime =
            RuntimeOwner::new(MarmotHost::new(Some(app_data.path().to_owned()), config));
        let app = mock_builder()
            .invoke_handler(tauri::generate_handler![super::app::table::app_info])
            .build(mock_context(noop_assets()))
            .expect("build");
        let webview = WebviewWindowBuilder::new(&app, "main", Default::default())
            .build()
            .expect("window");
        let app_info = || -> Result<Value, Value> {
            let request = InvokeRequest {
                cmd: "app_info".to_owned(),
                callback: CallbackFn(0),
                error: CallbackFn(1),
                url: "tauri://localhost".parse().expect("url"),
                body: InvokeBody::Json(json!({})),
                headers: Default::default(),
                invoke_key: INVOKE_KEY.to_owned(),
            };
            get_ipc_response(&webview, request).map(|body| body.deserialize().expect("JSON"))
        };
        assert_eq!(app_info(), Err(json!("the app has no core yet")));

        let core =
            Core::builder(owner, crate::testing::about(), crate::events(app.handle())).build();
        let core = crate::hold(app.handle(), core);
        let told = serde_json::to_value(pc_domain::api::app::app_info(&core)).expect("JSON");
        assert_eq!(app_info(), Ok(told));
    }
}
