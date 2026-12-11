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
}
