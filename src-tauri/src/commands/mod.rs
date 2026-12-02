// SPDX-License-Identifier: AGPL-3.0-only
//! The commands the front end can call: one module per area, each with its own list after its commands.
//! `all` joins the lists, so a new command touches its area's module only.

/// The list of an area's commands: `area_commands!($ people [normalize_member_ref]);`. The `$` is part of the call.
/// It becomes the macro `list`, which adds the area's commands to those collected so far.
macro_rules! area_commands {
    ($d:tt $area:ident [$($command:ident),* $(,)?]) => {
        macro_rules! list {
            ([$d($d rest:ident)*] [$d($d done:tt)*]) => {
                $crate::commands::collect_areas!(
                    [$d($d rest)*] [$d($d done)* $(commands::$area::$command,)*]
                )
            };
        }
        pub(crate) use list;

        /// The area's commands, each with the size of its future when it is an `async fn`.
        pub(crate) fn commands() -> Vec<$crate::dispatch::Command> {
            #[allow(unused_imports)] // an area can have commands of one kind only
            use $crate::dispatch::{WithFuture, WithoutFuture, answer};
            vec![$($crate::dispatch::Command {
                name: stringify!($command),
                future: (&answer(&$command)).future(),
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

/// Declares the areas' modules, and collects the commands of all of them.
macro_rules! areas {
    ($($area:ident,)+) => {
        $(pub mod $area;)+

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
    chats,
    conversation,
    desktop,
    devices,
    emoji,
    group_lifecycle,
    groups,
    lifecycle,
    local_notifications,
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
    safety,
    share,
    stickers,
    storage,
    subscriptions,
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
}
